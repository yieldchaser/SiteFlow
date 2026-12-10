"""Subcontractors module, swept as a piling company uses it.

1. Removing a subcontractor deleted them even with work orders or attendance
   on record. Their attendance and scorecards cascade, so a day's crew counts
   vanished with them; with a work order on Postgres the delete failed. It is
   now refused, saying what they have.
2. A work order line could only point at a BOQ item or a task. A piling
   subcontract is priced per rmt of boring with no BOQ line to point at, so a
   line carried a bare quantity and rate. Lines now keep a description and unit.
3. The subcontractor list returned only name, GSTIN and phone, so the page had
   no way to edit the rest of a subcontractor's details.
4. Finance's "Sub Con Bill" opened the Subcontractors page, which cannot raise
   a bill. It now opens the RA bill form on Billing, and each work order has a
   "Raise bill" that opens it with the subcontractor and order filled in.
5. The site's Subcon tab was an older copy of the page with no attendance or
   performance, falling back to a demo site. It now opens the real page.
"""
import pathlib
import uuid

from app import models

_SFX = uuid.uuid4().hex[:6]
_ROOT = pathlib.Path(__file__).resolve().parents[3]
_FE = _ROOT / "frontend" / "src" / "app" / "c" / "[company_id]"


def _setup(db, make_tenant, auth_headers, tag):
    comp, user, _team = make_tenant(
        company_name=f"SPS-{tag}-{_SFX}", user_name=f"SPS-{tag}",
        mobile=f"+9178{_SFX}{tag:02d}", email=f"sps-{tag}-{_SFX}@test.com",
    )
    project = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Dwarka Piling", status="Ongoing", state="Delhi")
    db.add(project)
    db.commit()
    return comp, project, auth_headers(user, comp)


def _add_sub(client, hdr, comp, name):
    r = client.post("/apis/v3/billing/subcontractors", headers=hdr, json={
        "company_id": str(comp.id), "name": f"{name} {_SFX}", "phone": "9800000001",
        "email": "crew@example.com", "bank_name": "SBI", "account_number": "1234567890",
        "ifsc_code": "SBIN0001234", "address": "Dwarka Sector 21",
    })
    assert r.status_code == 201, r.text
    return r.json()["company_team_id"]


def test_subcontractor_with_attendance_is_not_removed(client, db, make_tenant, auth_headers):
    comp, project, hdr = _setup(db, make_tenant, auth_headers, 1)
    sub_id = _add_sub(client, hdr, comp, "Shree Ram Labour")
    r = client.post("/apis/v3/subcon/attendance", headers=hdr, json={
        "project_id": str(project.id), "subcontractor_id": sub_id,
        "attendance_date": "2026-12-09T00:00:00Z", "labor_role": "Rig helper", "worker_count": 6,
    })
    assert r.status_code == 201, r.text

    r = client.delete(f"/apis/v3/billing/subcontractors/{sub_id}", headers=hdr)
    assert r.status_code == 409, r.text
    assert "1 day of attendance" in r.json()["detail"]
    db.expire_all()
    assert db.query(models.SubcontractorAttendance).filter_by(subcontractor_id=uuid.UUID(sub_id)).count() == 1


def test_subcontractor_with_a_work_order_is_not_removed(client, db, make_tenant, auth_headers):
    comp, project, hdr = _setup(db, make_tenant, auth_headers, 2)
    sub_id = _add_sub(client, hdr, comp, "Konkan Boring")
    r = client.post("/apis/v3/billing/work-orders", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(project.id), "subcontractor_id": sub_id,
        "wo_date": "2026-12-10T00:00:00Z",
        "items": [{"description": "Boring 600 mm dia pile", "unit": "rmt", "quantity": 1200, "rate": 180}],
    })
    assert r.status_code == 201, r.text
    r = client.delete(f"/apis/v3/billing/subcontractors/{sub_id}", headers=hdr)
    assert r.status_code == 409, r.text
    assert "1 work order" in r.json()["detail"]


def test_unused_subcontractor_is_still_removed(client, db, make_tenant, auth_headers):
    comp, _project, hdr = _setup(db, make_tenant, auth_headers, 3)
    sub_id = _add_sub(client, hdr, comp, "Typo Entry")
    r = client.delete(f"/apis/v3/billing/subcontractors/{sub_id}", headers=hdr)
    assert r.status_code == 200, r.text


def test_work_order_line_keeps_its_description_and_unit(client, db, make_tenant, auth_headers):
    comp, project, hdr = _setup(db, make_tenant, auth_headers, 4)
    sub_id = _add_sub(client, hdr, comp, "Deccan Piling")
    r = client.post("/apis/v3/billing/work-orders", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(project.id), "subcontractor_id": sub_id,
        "wo_date": "2026-12-10T00:00:00Z",
        "items": [{"description": "  Boring 600 mm dia pile ", "unit": "rmt", "quantity": 1200, "rate": 180}],
    })
    assert r.status_code == 201, r.text
    wo = r.json()
    assert wo["items"][0]["description"] == "Boring 600 mm dia pile"
    assert wo["items"][0]["unit"] == "rmt"
    assert float(wo["estimated_work_amount"]) == 216000.0

    listed = client.get(f"/apis/v3/billing/work-orders?project_id={project.id}", headers=hdr).json()
    assert listed[0]["items"][0]["description"] == "Boring 600 mm dia pile"

    r = client.put(f"/apis/v3/billing/work-orders/{wo['id']}", headers=hdr, json={
        "subcontractor_id": sub_id, "wo_number": wo["wo_number"], "wo_date": "2026-12-10T00:00:00Z",
        "items": [{"description": "Chipping pile heads", "unit": "nos", "quantity": 40, "rate": 900}],
    })
    assert r.status_code == 200, r.text
    assert r.json()["items"][0]["description"] == "Chipping pile heads"
    assert r.json()["items"][0]["unit"] == "nos"


def test_subcontractor_list_carries_details_for_editing(client, db, make_tenant, auth_headers):
    comp, _project, hdr = _setup(db, make_tenant, auth_headers, 5)
    sub_id = _add_sub(client, hdr, comp, "Malwa Welders")
    rows = client.get(f"/apis/v3/billing/subcontractors?company_id={comp.id}", headers=hdr).json()
    row = next(r for r in rows if r["company_team_id"] == sub_id)
    assert row["email"] == "crew@example.com"
    assert row["bank_name"] == "SBI"
    assert row["account_number"] == "1234567890"
    assert row["ifsc_code"] == "SBIN0001234"
    assert row["address"] == "Dwarka Sector 21"


def test_sub_con_bill_and_raise_bill_open_the_bill_form():
    finance = (_FE / "d" / "finance" / "page.tsx").read_text(encoding="utf-8")
    assert "d/billing?tab=ra-bills&new=1" in finance
    billing = (_FE / "d" / "billing" / "page.tsx").read_text(encoding="utf-8")
    assert 'q.get("new") !== "1"' in billing
    assert "setNewBillWo(q.get(\"wo\")" in billing
    subcon = (_FE / "d" / "subcon" / "page.tsx").read_text(encoding="utf-8")
    assert "d/billing?tab=ra-bills&new=1&sub=" in subcon


def test_site_subcon_tab_opens_the_real_page():
    page = (_FE / "p" / "[project_id]" / "subcon" / "page.tsx").read_text(encoding="utf-8")
    assert "d/subcon?project=" in page
    assert "d0000000-0000-0000-0000-000000000001" not in page


def test_subcontractors_page_is_site_aware_and_copies_crews():
    subcon = (_FE / "d" / "subcon" / "page.tsx").read_text(encoding="utf-8")
    assert "<SitePicker />" in subcon
    assert "copyPreviousDay" in subcon
    assert '"Describe it"' in subcon
    assert "openEditSubcontractor" in subcon
