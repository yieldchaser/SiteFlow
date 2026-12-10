"""Finance > Payment Requests.

- The request showed only its latest payment, so a 50,000 request paid as
  20,000 + 30,000 read "30,000 paid".
- Approving a request already paid in part reset it to plain "Approved",
  hiding the money, and a fully paid one could not be approved at all.
- The list came back in no order.
"""
from pathlib import Path

from tests.coverage.test_finance_party_and_request_money import _party, _pay, _request


def _row(client, hdr, comp, rid):
    r = client.get(f"/apis/v3/finance/payment-requests/{comp.id}", headers=hdr)
    assert r.status_code == 200, r.text
    return next(x for x in r.json() if x["id"] == rid)


def test_request_lists_every_payment_and_what_is_still_due(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="PRP1", user_name="UPRP1")
    _lp, team = _party(db, comp)
    hdr = auth_headers(user, comp)
    rid = _request(client, hdr, comp, team, amount=50000)
    assert _pay(client, hdr, rid, 20000).status_code == 200
    assert _pay(client, hdr, rid, 10000).status_code == 200
    row = _row(client, hdr, comp, rid)
    assert sorted(p["paid_amount"] for p in row["payments"]) == [10000, 20000]
    assert (row["settled_total"], row["still_due"]) == (30000, 20000)


def test_approving_after_part_payment_keeps_it_part_paid(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="PRP2", user_name="UPRP2")
    _lp, team = _party(db, comp)
    hdr = auth_headers(user, comp)
    rid = _request(client, hdr, comp, team, amount=50000)
    assert _pay(client, hdr, rid, 20000).status_code == 200
    r = client.put(f"/apis/v3/finance/payment-requests/approve/{rid}", json={"status": "Approved"}, headers=hdr)
    assert r.status_code == 200, r.text
    assert (r.json()["status"], r.json()["approval_status"]) == ("Partially Paid", "Approved")


def test_approving_a_fully_paid_request_keeps_it_paid(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="PRP3", user_name="UPRP3")
    _lp, team = _party(db, comp)
    hdr = auth_headers(user, comp)
    rid = _request(client, hdr, comp, team, amount=5000)
    assert _pay(client, hdr, rid, 5000).status_code == 200
    r = client.put(f"/apis/v3/finance/payment-requests/approve/{rid}", json={"status": "Approved"}, headers=hdr)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "Paid"


def test_screen_shows_all_payments_and_plain_status():
    src = (Path(__file__).resolve().parents[3] / "frontend" / "src" / "app" / "c" / "[company_id]" / "d" / "finance" / "page.tsx").read_text(encoding="utf-8")
    assert "selectedPR.payments.length ? selectedPR.payments : [selectedPR.payment]" in src
    assert '"Paid, not approved"' in src and '"Waiting approval"' in src
    assert "Appr: " not in src
    assert 'confirm("This request is not approved yet. Record a payment anyway?")' in src
