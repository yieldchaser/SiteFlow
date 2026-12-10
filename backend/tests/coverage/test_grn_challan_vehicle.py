"""A goods receipt keeps the supplier's challan number and the vehicle it came on.

Before: the receipt had no place for either. A store keeper had to keep the
challan in a file, and an RMC load could not be traced to its transit mixer
or matched to the supplier's bill line by challan.
"""
import datetime
from pathlib import Path

from tests.coverage.test_procurement_walkthrough import _approved_indent, _po_from, _setup

FRONTEND = Path(__file__).resolve().parents[3] / "frontend" / "src"


def test_grn_keeps_challan_and_vehicle(client, db, make_tenant, auth_headers):
    comp, project, _team, hdr = _setup(db, make_tenant, auth_headers, 41)
    po = _po_from(client, hdr, comp, project, _approved_indent(client, hdr, comp, project))
    assert client.post(f"/apis/v3/procurement/pos/{po['id']}/approve", headers=hdr).status_code == 200

    r = client.post("/apis/v3/procurement/grns", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(project.id), "po_id": po["id"],
        "received_date": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "challan_number": " UTC/4471 ", "vehicle_number": "mh 12-ab 1234",
        "items": [{"po_item_id": po["items"][0]["id"], "received_qty": 8}]})
    assert r.status_code == 201, r.text
    assert r.json()["challan_number"] == "UTC/4471"
    assert r.json()["vehicle_number"] == "MH12AB1234"

    listed = client.get(f"/apis/v3/procurement/grns?project_id={project.id}", headers=hdr)
    assert listed.status_code == 200, listed.text
    g = listed.json()[0]
    assert (g["challan_number"], g["vehicle_number"]) == ("UTC/4471", "MH12AB1234")


def test_grn_form_asks_for_challan_vehicle_and_date():
    src = (FRONTEND / "app" / "c" / "[company_id]" / "d" / "procurement" / "page.tsx").read_text(encoding="utf-8")
    assert "Supplier challan no." in src and "challan_number: grnChallan" in src
    assert "vehicle_number: grnVehicle" in src
    assert "received_date: grnDate || todayLocalISO()" in src, "the receipt date is fixed to today again"
    assert "lastRateFor(" in src, "PO form no longer offers the last rate paid"
