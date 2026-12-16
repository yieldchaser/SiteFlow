"""A Purchase Order names the RFQ it was placed against and the vendor's
quotation, and its PDF prints GST split by rate (CGST/SGST or IGST)."""
import uuid
import datetime

from app import models


def _setup(db, make_tenant, auth_headers, state="Maharashtra"):
    comp, user, _ = make_tenant(company_name="PO RFQ Co", user_name="Buyer")
    hdr = auth_headers(user, comp)
    proj = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Worli", code=f"P-{uuid.uuid4().hex[:4]}",
                          status="active", state=state)
    db.add(proj)
    db.commit()
    rfq = models.RFQ(company_id=comp.id, project_id=proj.id, rfq_number="RFQ-0007", status="sent")
    db.add(rfq)
    db.commit()
    return comp, hdr, proj, rfq


def _po(client, hdr, comp, proj, **extra):
    body = {
        "company_id": str(comp.id), "project_id": str(proj.id),
        "po_date": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "items": [{"material_name": "TMT Bar 25 MM", "quantity": 25, "unit": "Ton", "rate": 60500, "tax_pct": 18}],
    }
    body.update(extra)
    return client.post("/apis/v3/procurement/pos", json=body, headers=hdr)


def test_po_carries_rfq_and_vendor_quote(client, db, make_tenant, auth_headers, monkeypatch):
    comp, hdr, proj, rfq = _setup(db, make_tenant, auth_headers)
    r = _po(client, hdr, comp, proj, rfq_id=str(rfq.id), vendor_quote_ref="BSPL/SALES/VI/DEC/2026-27",
            vendor_quote_date="2026-12-10")
    assert r.status_code == 201, r.text
    po = r.json()
    assert po["rfq_number"] == "RFQ-0007" and po["vendor_quote_ref"] == "BSPL/SALES/VI/DEC/2026-27"

    seen = {}
    import app.routers.procurement as proc

    def fake_pdf(**kw):
        seen.update(kw)
        return b"%PDF-1.4"
    monkeypatch.setattr(proc, "generate_document_pdf", fake_pdf)
    r = client.get(f"/apis/v3/procurement/pos/{po['id']}/pdf", headers=hdr)
    assert r.status_code == 200, r.text
    assert "Against RFQ: RFQ-0007" in seen["party_lines"]
    assert "Vendor Quotation: BSPL/SALES/VI/DEC/2026-27 dated 10 Dec 2026" in seen["party_lines"]
    assert "GST %" in seen["table_headers"]
    # No vendor GSTIN known: same-state split, labelled with the rate.
    assert "CGST @ 9%: 136125.00" in seen["totals_lines"] and "SGST @ 9%: 136125.00" in seen["totals_lines"]
    assert any(l.startswith("Amount in Words:") for l in seen["totals_lines"])


def test_po_refuses_rfq_from_another_project(client, db, make_tenant, auth_headers):
    comp, hdr, proj, rfq = _setup(db, make_tenant, auth_headers)
    other = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Nerul", code=f"P-{uuid.uuid4().hex[:4]}", status="active")
    db.add(other)
    db.commit()
    r = _po(client, hdr, comp, other, rfq_id=str(rfq.id))
    assert r.status_code == 422 and "different project" in r.json()["detail"]
