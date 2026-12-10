"""Tools and attachments kept with each machine.

A piling rig works with expensive tools (kelly bar, augers, buckets, casing)
that travel with it and sometimes go missing. A tool goes wherever its
machine goes; a check marks the ones not there as missing at that site; one
written off as lost is charged to that site's machine cost, and a tool found
again takes the charge back off.
"""
import uuid
from datetime import date, datetime, timedelta, timezone

from app import models
from app.project_money import project_money

_S = uuid.uuid4().hex[:6]


def _setup(db, make_tenant, auth_headers, client, tag):
    comp, user, team = make_tenant(
        company_name=f"Tools {tag}", user_name=f"U{tag}",
        mobile=f"+9197{uuid.uuid4().int % 10**8:08d}", email=f"tools-{tag}-{_S}@test.com",
    )
    hdr = auth_headers(user, comp)
    a = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Godrej Piling", status="Ongoing")
    b = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Birla Niyara", status="Ongoing")
    db.add_all([a, b])
    eq = models.Equipment(
        id=uuid.uuid4(), company_id=comp.id, name="Rotary Rig", code=f"XR-{tag}-{_S}",
        category="Piling Rig", ownership_type="Owned", status="available", hourly_rate=1000,
    )
    db.add(eq)
    db.commit()
    return comp, hdr, a, b, eq


def _add(client, hdr, comp, eq, name, value):
    r = client.post("/apis/v3/equipment/tools", headers=hdr, json={
        "company_id": str(comp.id), "equipment_id": str(eq.id) if eq else None,
        "name": name, "tool_type": "Auger", "value": value,
    })
    assert r.status_code == 201, r.text
    return r.json()


def _deploy(client, hdr, eq, site, when):
    r = client.post(f"/apis/v3/equipment/{eq.id}/deploy", headers=hdr,
                    json={"project_id": str(site.id), "start_date": when.isoformat(), "start_meter": 1000})
    assert r.status_code == 201, r.text


def test_a_check_marks_missing_tools_at_the_site_and_a_write_off_charges_it(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, eq = _setup(db, make_tenant, auth_headers, client, "wo")
    auger = _add(client, hdr, comp, eq, "Auger 600 mm", 250000)
    kelly = _add(client, hdr, comp, eq, "Kelly bar", 900000)
    _deploy(client, hdr, eq, a, datetime.now(timezone.utc) - timedelta(days=3))
    before = project_money(db, a.id)["equipment"]

    # The tool goes where the machine goes.
    tools = {t["id"]: t for t in client.get(f"/apis/v3/equipment/{comp.id}/tools", headers=hdr).json()}
    assert tools[auger["id"]]["where"] == "Godrej Piling"

    # Today's check: the auger is not there.
    r = client.post(f"/apis/v3/equipment/{eq.id}/tool-check", headers=hdr,
                    json={"check_date": date.today().isoformat(), "present_ids": [kelly["id"]]})
    assert r.status_code == 200, r.text
    assert r.json()["missing"] == ["Auger 600 mm"]
    fleet = client.get(f"/apis/v3/equipment/{comp.id}", headers=hdr).json()
    rig = next(e for e in fleet if e["id"] == str(eq.id))
    assert rig["tools_count"] == 2 and rig["tools_missing"] == 1
    # Missing is a warning, not yet a cost.
    db.expire_all()
    assert project_money(db, a.id)["equipment"] == before

    # Written off: charged to the site where it went missing.
    r = client.post(f"/apis/v3/equipment/tools/{auger['id']}/write-off", headers=hdr,
                    json={"lost_on": date.today().isoformat()})
    assert r.status_code == 200, r.text
    assert r.json()["missing_at"] == "Godrej Piling"
    db.expire_all()
    assert project_money(db, a.id)["equipment"] == before + 250000
    assert project_money(db, b.id)["equipment"] == 0

    # The site's report sees it.
    ev = client.get(f"/apis/v3/equipment/{comp.id}/tool-events?project_id={a.id}", headers=hdr).json()
    assert {e["event"] for e in ev} == {"missing", "lost"}
    assert all(e["project_name"] == "Godrej Piling" for e in ev)

    # A written-off tool keeps its record.
    assert client.delete(f"/apis/v3/equipment/tools/{auger['id']}", headers=hdr).status_code == 409

    # Found after all: the charge comes off the site.
    r = client.post(f"/apis/v3/equipment/tools/{auger['id']}/found", headers=hdr,
                    json={"found_on": date.today().isoformat(), "equipment_id": str(eq.id)})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "ok"
    db.expire_all()
    assert project_money(db, a.id)["equipment"] == before


def test_ticking_it_again_marks_a_missing_tool_found(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, eq = _setup(db, make_tenant, auth_headers, client, "fd")
    bucket = _add(client, hdr, comp, eq, "Drilling bucket", 180000)
    _deploy(client, hdr, eq, a, datetime.now(timezone.utc) - timedelta(days=1))
    today = date.today().isoformat()
    client.post(f"/apis/v3/equipment/{eq.id}/tool-check", headers=hdr, json={"check_date": today, "present_ids": []})
    r = client.post(f"/apis/v3/equipment/{eq.id}/tool-check", headers=hdr, json={"check_date": today, "present_ids": [bucket["id"]]})
    assert r.json()["found"] == ["Drilling bucket"]
    db.expire_all()
    assert db.query(models.EquipmentTool).filter_by(id=uuid.UUID(bucket["id"])).one().status == "ok"


def test_in_the_yard_an_unticked_tool_stays_in_the_yard_and_a_yard_tool_can_go_along(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, eq = _setup(db, make_tenant, auth_headers, client, "yd")
    casing = _add(client, hdr, comp, eq, "Casing 1 m", 120000)
    spare = _add(client, hdr, comp, None, "Spare auger", 90000)
    assert spare["where"] == "Yard"
    r = client.post(f"/apis/v3/equipment/{eq.id}/tool-check", headers=hdr,
                    json={"check_date": date.today().isoformat(), "present_ids": [spare["id"]]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["missing"] == []
    assert body["left_in_yard"] == ["Casing 1 m"]
    assert body["taken_from_yard"] == ["Spare auger"]
    db.expire_all()
    assert db.query(models.EquipmentTool).filter_by(id=uuid.UUID(casing["id"])).one().equipment_id is None
    assert db.query(models.EquipmentTool).filter_by(id=uuid.UUID(spare["id"])).one().equipment_id == eq.id


def test_a_missing_tool_cannot_simply_be_moved_or_deleted(client, db, make_tenant, auth_headers):
    comp, hdr, a, b, eq = _setup(db, make_tenant, auth_headers, client, "mv")
    chisel = _add(client, hdr, comp, eq, "Chisel", 60000)
    _deploy(client, hdr, eq, a, datetime.now(timezone.utc) - timedelta(days=1))
    client.post(f"/apis/v3/equipment/{eq.id}/tool-check", headers=hdr,
                json={"check_date": date.today().isoformat(), "present_ids": []})
    r = client.put(f"/apis/v3/equipment/tools/{chisel['id']}", headers=hdr, json={"equipment_id": None})
    assert r.status_code == 400, r.text
    assert client.delete(f"/apis/v3/equipment/tools/{chisel['id']}", headers=hdr).status_code == 409
    # A future check date is refused.
    r = client.post(f"/apis/v3/equipment/{eq.id}/tool-check", headers=hdr,
                    json={"check_date": (date.today() + timedelta(days=3)).isoformat(), "present_ids": []})
    assert r.status_code == 400, r.text


# ─── Screens ─────────────────────────────────────────────────────────────────
from pathlib import Path

_FE = Path(__file__).resolve().parents[3] / "frontend" / "src" / "app" / "c" / "[company_id]"


def _src(rel):
    return (_FE / rel).read_text(encoding="utf-8")


def test_screens_carry_the_tools():
    page = _src("d/equipment/page.tsx")
    assert '"Tools & attachments"' in page and "<ToolsTab" in page, "Machines page has no Tools tab"
    shared = _src("d/equipment/shared.tsx")
    assert "onTools" in shared and "tools_missing" in shared, "machine card shows no tools or missing count"
    modals = _src("d/equipment/Modals.tsx")
    # A move ticks off the tools before the machine leaves, both ways.
    assert modals.count("saveToolCheck(") >= 2, "Send/Move and Back to yard do not tick off the tools"
    assert modals.index("saveToolCheck(") < modals.index("/deploy`"), "tools must be checked before the move is saved"
    site = _src("p/[project_id]/equipment/page.tsx")
    assert "MachineToolsModal" in site, "site Machines page cannot open a machine's tools"
    dpr = _src("d/dpr/page.tsx")
    assert "/tool-events?" in dpr and "Tool written off" in dpr, "DPR does not show tools lost at the site"


def test_tools_dialog_shows_nothing_to_save_while_loading():
    tools = _src("d/equipment/Tools.tsx")
    body = tools[tools.index("export function MachineToolsModal"):]
    # The date box and Save check flashed up before the list loaded.
    assert body.index("tools === null ?") < body.index("Checked on"), "tools dialog shows the check form before the tools load"
