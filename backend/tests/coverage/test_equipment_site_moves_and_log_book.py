"""Machines on sites, the way a piling contractor runs them.

A rotary rig moves from site to site. Each move must close the stint at the
old site at the hour meter reading taken when it leaves, the head office is
not a site, a machine cannot come back twice, and the daily log book is what
the site pays for. Each test here failed on the code before this change.
"""
import uuid
from datetime import date, datetime, timedelta, timezone

from app import models
from app.project_money import project_money

_S = uuid.uuid4().hex[:6]


def _setup(db, make_tenant, auth_headers, tag):
    comp, user, team = make_tenant(
        company_name=f"Rig {tag}", user_name=f"U{tag}",
        mobile=f"+9198{uuid.uuid4().int % 10**8:08d}", email=f"rig-{tag}-{_S}@test.com",
    )
    hdr = auth_headers(user, comp)
    a = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Site A", status="Ongoing")
    b = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Site B", status="Ongoing")
    ho = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Head Office", status="Ongoing", is_head_office=True)
    db.add_all([a, b, ho])
    eq = models.Equipment(
        id=uuid.uuid4(), company_id=comp.id, name="Rotary Rig 1", code=f"RR-{tag}-{_S}",
        category="Piling Rig", ownership_type="Owned", status="available", hourly_rate=1000,
    )
    db.add(eq)
    db.commit()
    return comp, hdr, a, b, ho, eq


def _iso(dt):
    return dt.isoformat()


def test_head_office_is_not_a_site(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "ho")
    r = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                    json={"project_id": str(ho.id), "start_date": _iso(datetime.now(timezone.utc))})
    assert r.status_code == 400, r.text
    assert "head office" in r.json()["detail"]


def test_moving_a_rig_closes_the_old_site_at_the_meter(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "mv")
    t0 = datetime.now(timezone.utc) - timedelta(days=5)
    r = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                    json={"project_id": str(a.id), "start_date": _iso(t0), "start_meter": 100})
    assert r.status_code == 201, r.text
    dep_a = r.json()["id"]
    # Moving without a reading would leave Site A billed by the clock (5 days x 24 h).
    r = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                    json={"project_id": str(b.id), "start_date": _iso(datetime.now(timezone.utc))})
    assert r.status_code == 400, r.text
    r = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                    json={"project_id": str(b.id), "start_date": _iso(datetime.now(timezone.utc)), "start_meter": 140})
    assert r.status_code == 201, r.text
    db.expire_all()
    old = db.query(models.EquipmentDeployment).filter_by(id=uuid.UUID(dep_a)).one()
    assert old.end_date is not None
    assert float(old.end_meter) == 140
    assert float(old.hours_used) == 40
    assert project_money(db, a.id)["equipment"] == 40 * 1000
    # The fleet list says where the rig is now.
    fleet = client.get(f"/apis/v3/equipment/{comp.id}", headers=hdr).json()
    rig = next(e for e in fleet if e["id"] == str(eq.id))
    assert rig["current_project_name"] == "Site B"
    assert rig["last_meter"] == 140


def test_return_guards(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "rt")
    start = datetime.now(timezone.utc) - timedelta(days=2)
    dep = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                      json={"project_id": str(a.id), "start_date": _iso(start)}).json()
    r = client.patch(f"/apis/v3/equipment/deployments/{dep['id']}/return", headers=hdr,
                     json={"end_date": _iso(start - timedelta(days=1)), "hours_used": 5})
    assert r.status_code == 400, r.text
    r = client.patch(f"/apis/v3/equipment/deployments/{dep['id']}/return", headers=hdr, json={"hours_used": 5})
    assert r.status_code == 200, r.text
    r = client.patch(f"/apis/v3/equipment/deployments/{dep['id']}/return", headers=hdr, json={"hours_used": 50})
    assert r.status_code == 400, r.text
    db.expire_all()
    assert float(db.query(models.EquipmentDeployment).filter_by(id=uuid.UUID(dep["id"])).one().hours_used) == 5


def test_deleting_the_open_stint_frees_the_machine(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "dl")
    dep = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                      json={"project_id": str(a.id), "start_date": _iso(datetime.now(timezone.utc))}).json()
    r = client.delete(f"/apis/v3/equipment/deployments/{dep['id']}", headers=hdr)
    assert r.status_code == 204
    db.expire_all()
    assert db.query(models.Equipment).filter_by(id=eq.id).one().status == "available"


def test_status_deployed_only_by_sending_to_a_site(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "st")
    r = client.put(f"/apis/v3/equipment/{eq.id}", headers=hdr, json={"status": "deployed"})
    assert r.status_code == 422, r.text


def test_machine_with_site_history_is_not_deleted(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "hx")
    start = datetime.now(timezone.utc) - timedelta(days=3)
    dep = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                      json={"project_id": str(a.id), "start_date": _iso(start)}).json()
    client.patch(f"/apis/v3/equipment/deployments/{dep['id']}/return", headers=hdr, json={"hours_used": 10})
    assert project_money(db, a.id)["equipment"] == 10 * 1000
    r = client.delete(f"/apis/v3/equipment/{eq.id}", headers=hdr)
    assert r.status_code == 409, r.text
    assert project_money(db, a.id)["equipment"] == 10 * 1000


def test_log_book_hours_are_what_the_site_pays(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "lb")
    today = datetime.now(timezone.utc)
    client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                json={"project_id": str(a.id), "start_date": _iso(today - timedelta(days=4)), "start_meter": 500})
    d1 = (today - timedelta(days=2)).astimezone(timezone(timedelta(hours=5, minutes=30))).date()
    d2 = d1 + timedelta(days=1)
    # Day 1: meter 508 -> 8 hours from the reading at arrival.
    r = client.post(f"/apis/v3/equipment/{eq.id}/daily-logs", headers=hdr,
                    json={"log_date": d1.isoformat(), "meter_reading": 508, "diesel_litres": 40, "diesel_rate": 90})
    assert r.status_code == 201, r.text
    assert r.json()["hours_worked"] == 8
    assert r.json()["diesel_cost"] == 3600
    assert r.json()["project_name"] == "Site A"
    # Same day twice is refused.
    r = client.post(f"/apis/v3/equipment/{eq.id}/daily-logs", headers=hdr,
                    json={"log_date": d1.isoformat(), "hours_worked": 3})
    assert r.status_code == 409, r.text
    # A meter going backwards is refused.
    r = client.post(f"/apis/v3/equipment/{eq.id}/daily-logs", headers=hdr,
                    json={"log_date": d2.isoformat(), "meter_reading": 505})
    assert r.status_code == 400, r.text
    # Breakdown day: no hours.
    r = client.post(f"/apis/v3/equipment/{eq.id}/daily-logs", headers=hdr,
                    json={"log_date": d2.isoformat(), "work_status": "breakdown", "remarks": "Kelly bar hose burst"})
    assert r.status_code == 201, r.text
    assert r.json()["hours_worked"] == 0
    # The open stint costs the log book hours (8 h), not 4 days of clock time,
    # plus the diesel.
    money = project_money(db, a.id)
    assert money["equipment"] == 8 * 1000 + 3600, money
    # A day the rig was not on any site is refused.
    r = client.post(f"/apis/v3/equipment/{eq.id}/daily-logs", headers=hdr,
                    json={"log_date": (d1 - timedelta(days=30)).isoformat(), "hours_worked": 3})
    assert r.status_code == 400, r.text
    logs = client.get(f"/apis/v3/equipment/{comp.id}/daily-logs?project_id={a.id}", headers=hdr).json()
    assert [l["work_status"] for l in logs] == ["breakdown", "worked"]


def test_repair_cost_goes_to_the_site_the_rig_was_on(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "rp")
    start = datetime.now(timezone.utc) - timedelta(days=6)
    dep = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                      json={"project_id": str(a.id), "start_date": _iso(start)}).json()
    client.patch(f"/apis/v3/equipment/deployments/{dep['id']}/return", headers=hdr,
                 json={"end_date": _iso(start + timedelta(days=3)), "hours_used": 10})
    r = client.post(f"/apis/v3/equipment/{eq.id}/maintenance", headers=hdr, json={
        "service_type": "Hydraulic hose", "scheduled_date": _iso(start + timedelta(days=1)),
        "cost": 25000, "status": "completed"})
    assert r.status_code == 201, r.text
    # A service in the yard, after it came back, charges no site.
    client.post(f"/apis/v3/equipment/{eq.id}/maintenance", headers=hdr, json={
        "service_type": "Engine oil", "scheduled_date": _iso(start + timedelta(days=5)),
        "cost": 8000, "status": "completed"})
    assert project_money(db, a.id)["equipment"] == 10 * 1000 + 25000


def test_equipment_reports_follow_the_log_book(client, db, make_tenant, auth_headers):
    from app.routers.reports import _rep_daily_based_equipment_used, _rep_equipment_usage_detail
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "rq")
    today = datetime.now(timezone.utc)
    client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                json={"project_id": str(a.id), "start_date": _iso(today - timedelta(days=4))})
    d1 = (today - timedelta(days=2)).astimezone(timezone(timedelta(hours=5, minutes=30))).date()
    for i, h in enumerate((7, 9)):
        r = client.post(f"/apis/v3/equipment/{eq.id}/daily-logs", headers=hdr,
                        json={"log_date": (d1 + timedelta(days=i)).isoformat(), "hours_worked": h})
        assert r.status_code == 201, r.text
    db.expire_all()
    daily = _rep_daily_based_equipment_used(db, comp.id, a.id)
    assert sorted(float(r["Hours Used"]) for r in daily) == [7.0, 9.0], daily
    usage = _rep_equipment_usage_detail(db, comp.id, a.id)
    assert [float(r["Qty"]) for r in usage] == [16.0], usage


def test_move_and_return_meter_cannot_go_below_the_log_book(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "mb")
    today = datetime.now(timezone.utc)
    dep = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                      json={"project_id": str(a.id), "start_date": _iso(today - timedelta(days=3)), "start_meter": 100}).json()
    d1 = (today - timedelta(days=1)).astimezone(timezone(timedelta(hours=5, minutes=30))).date()
    assert client.post(f"/apis/v3/equipment/{eq.id}/daily-logs", headers=hdr,
                       json={"log_date": d1.isoformat(), "meter_reading": 108}).status_code == 201
    r = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                    json={"project_id": str(b.id), "start_date": _iso(today), "start_meter": 105})
    assert r.status_code == 400, r.text
    r = client.patch(f"/apis/v3/equipment/deployments/{dep['id']}/return", headers=hdr, json={"end_meter": 104})
    assert r.status_code == 400, r.text
    r = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                    json={"project_id": str(b.id), "start_date": _iso(today), "start_meter": 110})
    assert r.status_code == 201, r.text


def test_days_nobody_wrote_up_still_count_by_the_meter(client, db, make_tenant, auth_headers):
    """Log book says 8 h, but the rig left at meter 1270 after arriving at 1250:
    it worked 20 h on that site. The site pays 20 h, and the history says so."""
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "gap")
    today = datetime.now(timezone.utc)
    client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                json={"project_id": str(a.id), "start_date": _iso(today - timedelta(days=5)), "start_meter": 1250})
    d1 = (today - timedelta(days=4)).astimezone(timezone(timedelta(hours=5, minutes=30))).date()
    assert client.post(f"/apis/v3/equipment/{eq.id}/daily-logs", headers=hdr,
                       json={"log_date": d1.isoformat(), "meter_reading": 1258}).status_code == 201
    assert client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                       json={"project_id": str(b.id), "start_date": _iso(today), "start_meter": 1270}).status_code == 201
    assert project_money(db, a.id)["equipment"] == 20 * 1000
    hist = client.get(f"/apis/v3/equipment/deployments/{a.id}", headers=hdr).json()
    assert hist[0]["charged_hours"] == 20
    fleet = client.get(f"/apis/v3/equipment/{comp.id}", headers=hdr).json()
    assert next(e for e in fleet if e["id"] == str(eq.id))["last_meter"] == 1270


def test_metered_rig_on_site_is_not_charged_by_the_clock(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, ho, eq = _setup(db, make_tenant, auth_headers, "clk")
    client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                json={"project_id": str(a.id), "start_date": _iso(datetime.now(timezone.utc) - timedelta(days=2)), "start_meter": 300})
    assert project_money(db, a.id)["equipment"] == 0
