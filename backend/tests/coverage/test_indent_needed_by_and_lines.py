"""A material request says when it is needed, what for, and can ask for several materials.

Before: the request carried one material and a quantity. The office could not
tell concrete needed tomorrow from concrete needed next month, nor which pours
it was for, and a request with no material at all was accepted.
"""
import uuid
from pathlib import Path

from app import models

FRONTEND = Path(__file__).resolve().parents[3] / "frontend" / "src"


def _site(db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="Indent Co", user_name="Owner")
    proj = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Pile Site")
    db.add(proj)
    db.commit()
    return comp, proj, auth_headers(user, comp)


def test_indent_keeps_needed_by_note_and_every_line(client, db, make_tenant, auth_headers):
    comp, proj, h = _site(db, make_tenant, auth_headers)
    r = client.post("/apis/v3/procurement/indents", headers=h, json={
        "company_id": str(comp.id), "project_id": str(proj.id),
        "items": [
            {"material_name": "RMC M30", "quantity": 45, "unit": "cum"},
            {"material_name": "Cement OPC 53", "quantity": 200, "unit": "bag"},
        ],
        "required_by": "2027-01-05", "notes": "  Pile P-14 to P-20 pour  ",
    })
    assert r.status_code == 201, r.text
    assert r.json()["required_by"] == "2027-01-05"
    assert r.json()["notes"] == "Pile P-14 to P-20 pour"

    listed = client.get(f"/apis/v3/procurement/indents?project_id={proj.id}", headers=h)
    assert listed.status_code == 200, listed.text
    ind = listed.json()[0]
    assert ind["required_by"] == "2027-01-05"
    assert ind["notes"] == "Pile P-14 to P-20 pour"
    assert [i["material_name"] for i in ind["items"]] == ["RMC M30", "Cement OPC 53"]


def test_indent_with_no_material_is_refused(client, db, make_tenant, auth_headers):
    comp, proj, h = _site(db, make_tenant, auth_headers)
    r = client.post("/apis/v3/procurement/indents", headers=h, json={
        "company_id": str(comp.id), "project_id": str(proj.id), "items": [],
    })
    assert r.status_code == 422, r.text


def test_indent_form_takes_several_materials_and_a_date():
    src = (FRONTEND / "app" / "c" / "[company_id]" / "d" / "procurement" / "page.tsx").read_text(encoding="utf-8")
    assert "+ Add another material" in src, "indent form is back to one material"
    assert "required_by: newIndentRequiredBy" in src, "indent form no longer sends the needed-by date"
