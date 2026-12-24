"""Quotations and work orders download as PDFs; RFQs number themselves."""
import datetime
import io
import uuid

from pypdf import PdfReader

from app import models

A = "/apis/v3"


def _text(content):
    return "\n".join(p.extract_text() for p in PdfReader(io.BytesIO(content)).pages)


def _setup(db, make_tenant, auth_headers, mobile):
    comp, user, team = make_tenant(company_name=f"PDF {mobile}", user_name="Owner", mobile=mobile)
    proj = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Bridge", code=uuid.uuid4().hex[:6], status="Ongoing", state="Goa")
    db.add(proj)
    db.commit()
    return comp, proj, team, auth_headers(user, comp)


def test_quotation_pdf_hides_cost(client, db, make_tenant, auth_headers):
    comp, _, _, h = _setup(db, make_tenant, auth_headers, "+917000000101")
    _, _, _, other = _setup(db, make_tenant, auth_headers, "+917000000102")
    lead = client.post(f"{A}/crm/leads", headers=h, json={"company_id": str(comp.id), "lead_type": "Client", "contact_name": "Vikram", "phone_no": "9820011122"}).json()
    q = client.post(f"{A}/crm/leads/{lead['id']}/quotations", headers=h, json={
        "subject": "Piling", "tax_type": "GST", "gst_pct": 18.0, "terms": "Valid 30 days",
        "items": [{"item_name": "Boring", "qty": 10, "unit": "rmt", "cost_price": 777, "selling_price": 1000, "supply_rate": 0, "installation_rate": 0}]}).json()
    r = client.get(f"{A}/crm/quotations/{q['id']}/pdf", headers=h)
    assert r.status_code == 200, r.text
    text = _text(r.content)
    for want in ("Quotation", "Vikram", "Boring", "10,000.00", "CGST: 900", "11,800.00", "Valid 30 days"):
        assert want in text, (want, text)
    assert "777" not in text
    assert client.get(f"{A}/crm/quotations/{q['id']}/pdf", headers=other).status_code == 403


def test_work_order_pdf(client, db, make_tenant, auth_headers):
    comp, proj, team, h = _setup(db, make_tenant, auth_headers, "+917000000103")
    _, _, _, other = _setup(db, make_tenant, auth_headers, "+917000000104")
    r = client.post(f"{A}/billing/work-orders", headers=h, json={
        "company_id": str(comp.id), "project_id": str(proj.id), "subcontractor_id": str(team.id), "wo_number": "WO-7",
        "wo_date": datetime.datetime.now(datetime.timezone.utc).isoformat(), "terms": "Safety gear needed",
        "items": [{"description": "Boring 600 mm", "unit": "rmt", "quantity": 12, "rate": 500}]})
    assert r.status_code == 201, r.text
    url = f"{A}/billing/work-orders/{r.json()['id']}/pdf"
    r = client.get(url, headers=h)
    assert r.status_code == 200, r.text
    text = _text(r.content)
    for want in ("Work Order", "WO-7", "Boring 600 mm", "6,000.00", "Bridge", "Safety gear needed"):
        assert want in text, (want, text)
    assert client.get(url, headers=other).status_code == 403


def test_rfq_numbers_itself(client, db, make_tenant, auth_headers):
    comp, proj, _, h = _setup(db, make_tenant, auth_headers, "+917000000105")
    body = {"company_id": str(comp.id), "project_id": str(proj.id), "items": [{"material_name": "Not in library", "quantity": 1, "unit": "nos"}]}
    got = [client.post(f"{A}/procurement/rfq", headers=h, json=body).json()["rfq_number"] for _ in range(2)]
    assert got == ["RFQ-0001", "RFQ-0002"]
