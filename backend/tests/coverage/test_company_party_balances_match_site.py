"""Finance > Party (company-wide) disagreed with the site Party tab.

It counted bills only, so money paid ahead of any bill (a labour advance
from a payment request) left the party "Settled", and it booked the opening
balance backwards: "Party will pay (To Pay)" landed under Advance paid.
"""
import datetime
import uuid

from app import models


def _party(db, comp, team, **kw):
    lp = models.LibraryParty(id=uuid.uuid4(), company_id=comp.id, **kw)
    db.add(lp)
    db.commit()
    team.library_party_id = lp.id
    db.commit()
    return lp


def _row(client, hdr, comp, lp):
    r = client.get(f"/apis/v3/finance/parties/{comp.id}", headers=hdr)
    assert r.status_code == 200, r.text
    return next(p for p in r.json() if p["id"] == str(lp.id))


def test_opening_balance_we_owe_shows_as_to_pay(client, db, make_tenant, auth_headers):
    comp, user, team = make_tenant(company_name=f"Open Co {uuid.uuid4().hex[:6]}", user_name="Owner")
    hdr = auth_headers(user, comp)
    lp = _party(db, comp, team, name="Old Supplier", party_type="Supplier", opening_balance=25000, opening_balance_type="pay")
    row = _row(client, hdr, comp, lp)
    assert (row["to_pay"], row["advance_paid"], row["status"]) == (25000, 0, "To Pay")


def test_opening_balance_they_owe_shows_as_to_receive(client, db, make_tenant, auth_headers):
    comp, user, team = make_tenant(company_name=f"Open Co {uuid.uuid4().hex[:6]}", user_name="Owner")
    hdr = auth_headers(user, comp)
    lp = _party(db, comp, team, name="Old Client", party_type="Client", opening_balance=40000, opening_balance_type="receive")
    row = _row(client, hdr, comp, lp)
    assert (row["to_receive"], row["advance_received"], row["status"]) == (40000, 0, "To Receive")


def test_money_paid_ahead_of_any_bill_is_an_advance(client, db, make_tenant, auth_headers):
    comp, user, team = make_tenant(company_name=f"Adv Co {uuid.uuid4().hex[:6]}", user_name="Owner")
    hdr = auth_headers(user, comp)
    lp = _party(db, comp, team, name="Shree Ram Labour", party_type="Subcontractor")
    db.add(models.Payment(
        id=uuid.uuid4(), company_id=comp.id, party_company_user_id=team.id,
        amount=50000, unsettled_amount=50000, payment_type="out", payment_method="cash",
        payment_date=datetime.datetime.now(), approval_flag="approved",
    ))
    db.commit()
    row = _row(client, hdr, comp, lp)
    assert (row["advance_paid"], row["to_pay"]) == (50000, 0)


def test_opening_balance_buttons_say_who_owes_whom():
    from pathlib import Path
    root = Path(__file__).resolve().parents[3]
    src = (root / "frontend" / "src" / "app" / "c" / "[company_id]" / "d" / "finance" / "page.tsx").read_text(encoding="utf-8")
    assert ">We have to pay them</button>" in src and ">They have to pay us</button>" in src
    assert "Party will pay (To Pay)" not in src
