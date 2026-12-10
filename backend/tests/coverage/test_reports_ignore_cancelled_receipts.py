"""Reports must not count goods from a cancelled receipt (GRN) as received.

A cancelled GRN keeps its rows and gets a grn_cancellation stock entry. The
purchase-order item report and the material flow (ordered / received / used)
summed every GRN line, so a cancelled receipt still showed as received.
"""
import uuid

from app.routers.reports import _material_flow, _rep_po_item
from tests.coverage.test_procurement_stock_fixes import BASE, _grn, _po, _project, _setup


def test_reports_drop_a_cancelled_receipt(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "rep")
    proj = _project(db, comp)
    po = _po(client, hdr, comp, proj, qty=100)
    g = _grn(client, hdr, comp, proj, po, 60)
    assert g.status_code == 201, g.text
    assert client.post(f"{BASE}/grns/{g.json()['id']}/cancel", headers=hdr).status_code == 200
    db.expire_all()
    rows = _rep_po_item(db, comp.id, proj.id)
    assert len(rows) == 1
    assert float(rows[0]["PO Received Qty"]) == 0, rows[0]
    assert rows[0]["Item Status"] == "pending", rows[0]
    flow = _material_flow(db, [proj.id], proj.id)
    cement = next(f for f in flow if f["material"].lower() == "cement")
    assert cement["received"] == 0, cement
