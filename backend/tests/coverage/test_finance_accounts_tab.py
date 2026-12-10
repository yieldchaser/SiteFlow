"""Finance > Accounts.

- A bank account could be deleted while payments still pointed at it; the
  money silently left the company balance.
- Rows did not say which account a payment went through, so there was no
  way to list one account's movements.
- No edit, no totals, and cash in hand was hidden until an opening cash
  balance was set.
"""
import uuid
from pathlib import Path

from app import models
from tests.coverage.test_finance_party_and_request_money import _approve, _party, _pay, _request


def _bank(db, comp):
    acc = models.BankAccount(id=uuid.uuid4(), company_id=comp.id, account_holder_name="H",
                             bank_name="HDFC", account_number="123", ifsc_code="HDFC0000001", balance=5000.0)
    db.add(acc)
    db.commit()
    return acc


def test_account_with_payments_cannot_be_deleted(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="ACC1", user_name="UACC1")
    _lp, team = _party(db, comp)
    hdr = auth_headers(user, comp)
    acc = _bank(db, comp)
    rid = _request(client, hdr, comp, team, 1000.0)
    _approve(client, hdr, rid)
    assert _pay(client, hdr, rid, 700.0, mode="Bank", account_id=str(acc.id)).status_code == 200

    r = client.delete(f"/apis/v3/finance/accounts/{acc.id}", headers=hdr)
    assert r.status_code == 400, r.text
    assert "cannot be deleted" in r.json()["detail"]
    db.expire_all()
    assert db.get(models.BankAccount, acc.id) is not None

    rows = client.get(f"/apis/v3/finance/transactions/{comp.id}", headers=hdr).json()["transactions"]
    assert [row["account_id"] for row in rows if row["kind"] == "payment"] == [str(acc.id)]


def test_unused_account_can_still_be_deleted(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="ACC2", user_name="UACC2")
    hdr = auth_headers(user, comp)
    acc = _bank(db, comp)
    r = client.delete(f"/apis/v3/finance/accounts/{acc.id}", headers=hdr)
    assert r.status_code == 200, r.text


def test_accounts_screen_has_totals_edit_and_movements():
    src = (Path(__file__).resolve().parents[3] / "frontend" / "src" / "app" / "c" / "[company_id]" / "d" / "finance" / "page.tsx").read_text(encoding="utf-8")
    assert "Total money" in src and "Cash in hand {inr(cashNow)}" in src
    assert "handleSaveBankEdit" in src and "Edit bank account" in src
    assert 'String(t.account_id || "") === movementsOf.accountId' in src
    assert '{acc.iban || "Not provided"}' not in src
