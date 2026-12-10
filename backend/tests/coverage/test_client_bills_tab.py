"""Billing has a Client Bills tab.

Before: the Billing page listed only subcontractor bills. Bills raised to the
client lived only inside each site's Transaction list, so there was no one
place to see what was billed to the client, what came in and what is still
due. The bill list also carried no party name, so a list could not say who a
bill was to.
"""
import uuid
from datetime import datetime, timezone
from pathlib import Path

from app import models

FRONTEND = Path(__file__).resolve().parents[3] / "frontend" / "src"


def test_bill_list_names_the_client(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="Client Bill Co", user_name="Owner")
    h = auth_headers(user, comp)
    proj = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Pile Site")
    lp = models.LibraryParty(id=uuid.uuid4(), company_id=comp.id, name="Metro Client Ltd", party_type="Client")
    team = models.CompanyTeam(id=uuid.uuid4(), company_id=comp.id, user_id=None,
                              priority_type="client", library_party_id=lp.id)
    db.add_all([proj, lp, team])
    db.commit()
    db.add(models.Bill(
        id=uuid.uuid4(), company_id=comp.id, project_id=proj.id, party_company_user_id=team.id,
        invoice_number="RA-01", invoice_date=datetime.now(timezone.utc), invoice_type="sale",
        status="Unpaid", subtotal=100000, gst_amount=18000, total_payable=118000, paid_amount=40000,
        approval_flag="approved",
    ))
    db.commit()
    r = client.get(f"/apis/v3/billing/bills?project_id={proj.id}&invoice_type=sale", headers=h)
    assert r.status_code == 200, r.text
    rows = r.json()
    assert len(rows) == 1
    assert rows[0]["party_name"] == "Metro Client Ltd"
    assert rows[0]["paid_amount"] == 40000


def test_billing_page_has_client_bills_tab():
    src = (FRONTEND / "app" / "c" / "[company_id]" / "d" / "billing" / "page.tsx").read_text(encoding="utf-8")
    assert '{ id: "client", label: "Client Bills" }' in src, "Client Bills tab missing"
    assert "invoice_type=sale" in src, "Client Bills tab does not load sales bills"
    assert "transaction?new=sales_invoice" in src, "New Client Bill button does not open the bill form"
    assert '"Pick the site"' in src or "Pick the site" in src, "billing page has no site picker"


def _client_bill(db, comp, approval="pending"):
    proj = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Pile Site", state="Goa")
    lp = models.LibraryParty(id=uuid.uuid4(), company_id=comp.id, name="Bridge Client", party_type="Client")
    team = models.CompanyTeam(id=uuid.uuid4(), company_id=comp.id, user_id=None,
                              priority_type="client", library_party_id=lp.id)
    db.add_all([proj, lp, team])
    db.commit()
    bill = models.Bill(
        id=uuid.uuid4(), company_id=comp.id, project_id=proj.id, party_company_user_id=team.id,
        invoice_number="RA-02", invoice_date=datetime(2026, 12, 1, tzinfo=timezone.utc), invoice_type="sale",
        status="Unpaid", subtotal=100000, gst_amount=18000, total_payable=118000, paid_amount=0,
        approval_flag=approval,
    )
    db.add(bill)
    db.commit()
    return proj, team, bill


def _receipt(client, h, comp, proj, team, amount):
    r = client.post("/apis/v3/finance/payments", headers=h, json={
        "company_id": str(comp.id), "project_id": str(proj.id), "party_company_user_id": str(team.id),
        "payment_type": "in", "amount": amount, "payment_method": "Cash",
        "payment_date": datetime(2026, 12, 5, tzinfo=timezone.utc).isoformat(),
    })
    assert r.status_code in (200, 201), r.text
    return r.json()


def test_money_received_before_approval_is_applied_when_the_bill_is_approved(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="Early Money Co", user_name="Owner")
    h = auth_headers(user, comp)
    proj, team, bill = _client_bill(db, comp)
    _receipt(client, h, comp, proj, team, 50000)
    db.expire_all()
    assert float(db.get(models.Bill, bill.id).paid_amount) == 0.0  # not approved yet, so not applied

    r = client.post(f"/apis/v3/billing/bills/{bill.id}/approve", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["paid_amount"] == 50000
    assert r.json()["status"] == "Partially Paid"


def test_finance_approval_applies_waiting_money_too(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="Early Money Co 2", user_name="Owner")
    h = auth_headers(user, comp)
    proj, team, bill = _client_bill(db, comp)
    _receipt(client, h, comp, proj, team, 200000)  # more than the bill
    r = client.patch(f"/apis/v3/finance/approve/{bill.id}", headers=h)
    assert r.status_code == 200, r.text
    db.expire_all()
    fresh = db.get(models.Bill, bill.id)
    assert float(fresh.paid_amount) == 118000 and fresh.status == "Paid"
    pay = db.query(models.Payment).filter(models.Payment.company_id == comp.id).one()
    assert float(pay.unsettled_amount) == 82000


def test_other_partys_money_is_not_applied(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="Early Money Co 3", user_name="Owner")
    h = auth_headers(user, comp)
    proj, team, bill = _client_bill(db, comp)
    other_lp = models.LibraryParty(id=uuid.uuid4(), company_id=comp.id, name="Other Client", party_type="Client")
    other = models.CompanyTeam(id=uuid.uuid4(), company_id=comp.id, user_id=None, priority_type="client", library_party_id=other_lp.id)
    db.add_all([other_lp, other])
    db.commit()
    _receipt(client, h, comp, proj, other, 50000)
    r = client.post(f"/apis/v3/billing/bills/{bill.id}/approve", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["paid_amount"] == 0


def test_client_bills_tab_can_approve():
    src = (FRONTEND / "app" / "c" / "[company_id]" / "d" / "billing" / "page.tsx").read_text(encoding="utf-8")
    assert "approveClientBill(b.id)" in src, "Client Bills rows lost their Approve button"


def test_procurement_and_billing_say_which_site():
    comp = (FRONTEND / "components" / "SitePicker.tsx").read_text(encoding="utf-8")
    assert 'aria-label="Site"' in comp
    for page in ("billing", "procurement"):
        src = (FRONTEND / "app" / "c" / "[company_id]" / "d" / page / "page.tsx").read_text(encoding="utf-8")
        assert "<SitePicker" in src, f"{page} page lost its site picker"


def test_material_category_suggests_existing_groups():
    src = (FRONTEND / "app" / "c" / "[company_id]" / "d" / "library" / "page.tsx").read_text(encoding="utf-8")
    assert 'list="material-category-suggestions"' in src, "material category is free text again"
