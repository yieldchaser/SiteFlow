"""Money fixes: cancelled bills leave party balances; paying a payment request
moves cash/bank and the transaction list once, cannot overpay, and Mark Paid
needs a recorded payment."""
import uuid
from datetime import datetime, timezone

from app import models

NOW = datetime(2026, 12, 1, tzinfo=timezone.utc).isoformat()


def _party(db, comp):
    lp = models.LibraryParty(id=uuid.uuid4(), company_id=comp.id, name="Cancel Test Vendor")
    team = models.CompanyTeam(id=uuid.uuid4(), company_id=comp.id, user_id=None,
                              priority_type="subcontractor", library_party_id=lp.id)
    db.add_all([lp, team])
    db.commit()
    return lp, team


def _request(client, hdr, comp, team, amount=1000.0):
    r = client.post(f"/apis/v3/finance/payment-requests/{comp.id}",
                    json={"party_company_user_id": str(team.id), "amount": amount}, headers=hdr)
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _approve(client, hdr, rid):
    r = client.put(f"/apis/v3/finance/payment-requests/approve/{rid}", json={"status": "Approved"}, headers=hdr)
    assert r.status_code == 200, r.text


def _pay(client, hdr, rid, amount, mode="Cash", **extra):
    body = {"payment_date": NOW, "payment_mode": mode, "paid_amount": amount}
    body.update(extra)
    return client.post(f"/apis/v3/finance/payment-requests/pay/{rid}", json=body, headers=hdr)


def _summary(client, hdr, comp):
    r = client.get(f"/apis/v3/finance/transactions/{comp.id}", headers=hdr)
    assert r.status_code == 200, r.text
    return r.json()


def test_cancelled_bill_is_not_to_pay(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="CXB", user_name="UCXB")
    lp, team = _party(db, comp)
    proj = models.Project(id=uuid.uuid4(), company_id=comp.id, name="P1")
    db.add(proj)
    db.commit()
    for status in ("Unpaid", "Cancelled"):
        db.add(models.Bill(
            id=uuid.uuid4(), company_id=comp.id, project_id=proj.id, party_company_user_id=team.id,
            invoice_number=f"INV-{status}", invoice_date=datetime.now(timezone.utc), invoice_type="purchase",
            status=status, subtotal=100000, gst_amount=0, total_payable=100000, paid_amount=0,
        ))
    db.commit()
    hdr = auth_headers(user, comp)
    r = client.get(f"/apis/v3/finance/parties/{comp.id}", headers=hdr)
    assert r.status_code == 200, r.text
    row = next(x for x in r.json() if x["id"] == str(lp.id))
    assert row["to_pay"] == 100000.0  # only the live bill, not 2,00,000
    from app.routers.finance import _company_party_totals
    assert _company_party_totals(db, comp.id)["to_pay"] == 100000.0


def test_request_payment_moves_cash_once(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="CXC", user_name="UCXC")
    _lp, team = _party(db, comp)
    hdr = auth_headers(user, comp)
    before = _summary(client, hdr, comp)
    rid = _request(client, hdr, comp, team, 1000.0)
    _approve(client, hdr, rid)
    r = _pay(client, hdr, rid, 400.0)
    assert r.status_code == 200, r.text
    after = _summary(client, hdr, comp)
    assert after["cash_balance"] == before["cash_balance"] - 400.0
    assert after["out_total"] == before["out_total"] + 400.0
    assert sum(1 for t in after["transactions"] if t["kind"] == "payment") == 1
    # a second part payment adds its own amount only, not a repeat of the first
    assert _pay(client, hdr, rid, 600.0).status_code == 200
    final = _summary(client, hdr, comp)
    assert final["cash_balance"] == before["cash_balance"] - 1000.0
    assert final["out_total"] == before["out_total"] + 1000.0


def test_request_payment_from_bank_account(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="CXD", user_name="UCXD")
    _lp, team = _party(db, comp)
    hdr = auth_headers(user, comp)
    acc = models.BankAccount(id=uuid.uuid4(), company_id=comp.id, account_holder_name="H",
                             bank_name="HDFC", account_number="123", ifsc_code="HDFC0000001", balance=5000.0)
    db.add(acc)
    db.commit()
    rid = _request(client, hdr, comp, team, 1000.0)
    _approve(client, hdr, rid)
    r = _pay(client, hdr, rid, 700.0, mode="Bank", account_id=str(acc.id))
    assert r.status_code == 200, r.text
    db.expire_all()
    assert float(db.get(models.BankAccount, acc.id).balance) == 4300.0
    assert _summary(client, hdr, comp)["company_balance"] == 4300.0
    # Held as an advance to the party until a bill is set against it.
    pay = db.query(models.Payment).filter(models.Payment.company_id == comp.id).one()
    assert float(pay.unsettled_amount) == 700.0 and pay.party_company_user_id == team.id

    # Deleting the request takes its payment back out and returns the money.
    r = client.delete(f"/apis/v3/finance/payment-requests/{rid}", headers=hdr)
    assert r.status_code == 204, r.text
    db.expire_all()
    assert float(db.get(models.BankAccount, acc.id).balance) == 5000.0
    assert db.query(models.Payment).filter(models.Payment.company_id == comp.id).count() == 0


def test_cannot_overpay_or_pay_twice(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="CXE", user_name="UCXE")
    _lp, team = _party(db, comp)
    hdr = auth_headers(user, comp)
    rid = _request(client, hdr, comp, team, 1000.0)
    _approve(client, hdr, rid)
    assert _pay(client, hdr, rid, 600.0).status_code == 200
    r = _pay(client, hdr, rid, 500.0)
    assert r.status_code == 400
    assert "400.00" in r.json()["detail"]
    assert _pay(client, hdr, rid, 400.0).status_code == 200
    r = _pay(client, hdr, rid, 1.0)
    assert r.status_code == 400
    assert _summary(client, hdr, comp)["out_total"] == 1000.0


def test_mark_paid_needs_recorded_payment(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="CXF", user_name="UCXF")
    _lp, team = _party(db, comp)
    hdr = auth_headers(user, comp)
    rid = _request(client, hdr, comp, team, 1000.0)
    r = client.put(f"/apis/v3/finance/payment-requests/approve/{rid}", json={"status": "Paid"}, headers=hdr)
    assert r.status_code == 400
    assert "1,000.00" in r.json()["detail"]
    row = next(x for x in client.get(f"/apis/v3/finance/payment-requests/{comp.id}", headers=hdr).json() if x["id"] == rid)
    assert row["status"] != "Paid"
    _approve(client, hdr, rid)
    assert _pay(client, hdr, rid, 1000.0).status_code == 200
    r = client.put(f"/apis/v3/finance/payment-requests/approve/{rid}", json={"status": "Paid"}, headers=hdr)
    assert r.status_code == 200, r.text


def test_rejected_request_cannot_be_paid(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="CXG", user_name="UCXG")
    _lp, team = _party(db, comp)
    hdr = auth_headers(user, comp)
    rid = _request(client, hdr, comp, team, 1000.0)
    r = client.put(f"/apis/v3/finance/payment-requests/approve/{rid}", json={"status": "Rejected"}, headers=hdr)
    assert r.status_code == 200, r.text
    assert _pay(client, hdr, rid, 100.0).status_code == 400


def test_request_to_a_library_party_names_it_and_points_at_its_team_row(client, db, make_tenant, auth_headers):
    # The finance party picker sends Party Library ids; the request's party
    # column is a foreign key to company_team, so the id must be turned into
    # that party's team row (made on first use), and the name must show.
    comp, user, _t = make_tenant(company_name="CXH", user_name="UCXH")
    hdr = auth_headers(user, comp)
    lp = models.LibraryParty(id=uuid.uuid4(), company_id=comp.id, name="Shree Ram Piling Labour", party_type="Subcontractor")
    db.add(lp)
    db.commit()
    r = client.post(f"/apis/v3/finance/payment-requests/{comp.id}",
                    json={"party_company_user_id": str(lp.id), "amount": 5000}, headers=hdr)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["party_name"] == "Shree Ram Piling Labour", body
    team = db.query(models.CompanyTeam).filter_by(id=uuid.UUID(body["party_company_user_id"])).first()
    assert team is not None and team.library_party_id == lp.id
    # A second request reuses the same team row.
    r2 = client.post(f"/apis/v3/finance/payment-requests/{comp.id}",
                     json={"party_company_user_id": str(lp.id), "amount": 100}, headers=hdr)
    assert r2.json()["party_company_user_id"] == body["party_company_user_id"]
    # Another company's party is refused.
    other = models.Company(id=uuid.uuid4(), name=f"O-{uuid.uuid4().hex[:6]}", currency_decimal_places=2)
    db.add(other)
    db.commit()
    foreign = models.LibraryParty(id=uuid.uuid4(), company_id=other.id, name="Foreign")
    db.add(foreign)
    db.commit()
    r3 = client.post(f"/apis/v3/finance/payment-requests/{comp.id}",
                     json={"party_company_user_id": str(foreign.id), "amount": 100}, headers=hdr)
    # Another company's party is not linked to this company.
    assert r3.status_code != 200 or r3.json()["party_name"] != "Foreign", r3.text
