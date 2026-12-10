"""A depreciation schedule may only point at the company's own asset, and an
entry only at the company's own project. Both were taken on trust."""
import uuid
from datetime import datetime, timezone

from app import models


def _tenant(make_tenant, auth_headers, tag):
    sfx = uuid.uuid4().hex[:6]
    comp, user, _ = make_tenant(company_name=f"AS-{tag}-{sfx}", user_name=f"AS{tag}",
                                mobile=f"+9177{uuid.uuid4().int % 10**8:08d}", email=f"as-{tag}-{sfx}@test.com")
    return comp, auth_headers(user, comp)


def test_schedule_refuses_another_companys_asset(client, db, make_tenant, auth_headers):
    a, hdr_a = _tenant(make_tenant, auth_headers, "a")
    b, _ = _tenant(make_tenant, auth_headers, "b")
    theirs = models.Equipment(id=uuid.uuid4(), company_id=b.id, name="Their rig", code=f"T-{uuid.uuid4().hex[:5]}",
                              category="Rig", ownership_type="Owned", status="available", hourly_rate=0)
    mine = models.Equipment(id=uuid.uuid4(), company_id=a.id, name="My rig", code=f"M-{uuid.uuid4().hex[:5]}",
                            category="Rig", ownership_type="Owned", status="available", hourly_rate=0)
    other_site = models.Project(id=uuid.uuid4(), company_id=b.id, name="Their site", status="Ongoing")
    db.add_all([theirs, mine, other_site])
    db.commit()
    body = {"company_id": str(a.id), "method": "straight_line", "useful_life_years": 10,
            "salvage_value": 0, "depreciation_pct": 10, "start_date": datetime(2026, 4, 1, tzinfo=timezone.utc).isoformat()}
    r = client.post("/apis/v3/assets/schedules", headers=hdr_a, json={**body, "asset_id": str(theirs.id)})
    assert r.status_code == 404, r.text
    r = client.post("/apis/v3/assets/schedules", headers=hdr_a, json={**body, "asset_id": str(mine.id)})
    assert r.status_code == 201, r.text
    sched = r.json()
    r = client.post("/apis/v3/assets/entries", headers=hdr_a, json={
        "company_id": str(a.id), "schedule_id": sched["id"], "asset_id": str(mine.id),
        "project_id": str(other_site.id), "entry_date": datetime(2026, 5, 1, tzinfo=timezone.utc).isoformat(),
        "depreciation_amount": 100, "accumulated_depreciation": 100, "book_value": 900})
    assert r.status_code == 404, r.text
