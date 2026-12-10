"""Finance > Transaction list and its detail drawer say what each entry is.

Before: no date column; a receipt with no description showed a blank
details cell and a bare "PENDING" status; the drawer showed an empty
"Ledger Classification" and no party, date, mode or reference; the date
filter matched one exact day.
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PAGE = ROOT / "frontend" / "src" / "app" / "c" / "[company_id]" / "d" / "finance" / "page.tsx"
FINANCE = ROOT / "backend" / "app" / "routers" / "finance.py"


def _src():
    return PAGE.read_text(encoding="utf-8")


def test_transaction_rows_carry_the_payment_mode():
    src = FINANCE.read_text(encoding="utf-8")
    assert 'mode=p.payment_method or ""' in src


def test_list_has_a_date_column_and_a_month_filter():
    src = _src()
    assert '<th className="p-3 font-semibold w-24">Date</th>' in src
    assert 'type="month" aria-label="Month"' in src
    assert "Nothing matches these filters." in src


def test_payment_status_and_details_are_spelled_out():
    src = _src()
    assert 'return "Waiting approval";' in src
    assert '{rowDetails(t)}' in src
    assert 't.type === "Payment In" ? "Received" : "Paid"' in src


def test_drawer_names_party_date_mode_and_reference():
    src = _src()
    assert "Ledger Classification" not in src
    assert '{selectedVoucher.party || selectedVoucher.ref}' in src
    assert '<dt className="text-muted">Paid by</dt>' in src
    assert 'onClick={() => setSelectedVoucher(null)}>' in src


def test_rows_name_their_library_party_so_one_party_can_be_listed(client, db, make_tenant, auth_headers):
    import datetime
    import uuid

    from app import models

    comp, user, team = make_tenant(company_name=f"Stmt Co {uuid.uuid4().hex[:6]}", user_name="Owner")
    hdr = auth_headers(user, comp)
    project = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Pile Site", status="Ongoing")
    party = models.LibraryParty(id=uuid.uuid4(), company_id=comp.id, name="Godrej Client", party_type="Client")
    db.add_all([project, party])
    db.commit()
    team.library_party_id = party.id
    db.add(models.Bill(
        id=uuid.uuid4(), company_id=comp.id, project_id=project.id, party_company_user_id=team.id,
        invoice_number="RA-01", invoice_date=datetime.datetime.now(), invoice_type="sale",
        status="Unpaid", subtotal=1000.0, total_payable=1000.0,
    ))
    db.add(models.Payment(
        id=uuid.uuid4(), company_id=comp.id, project_id=project.id, party_company_user_id=team.id,
        amount=400.0, unsettled_amount=400.0, payment_type="in", payment_method="bank_transfer", payment_date=datetime.datetime.now(),
    ))
    db.commit()

    r = client.get(f"/apis/v3/finance/transactions/{comp.id}", headers=hdr)
    assert r.status_code == 200, r.text
    rows = r.json()["transactions"]
    assert len(rows) == 2
    assert {row["party_id"] for row in rows} == {str(party.id)}
    pay = next(row for row in rows if row["kind"] == "payment")
    assert pay["mode"] == "bank_transfer"


def test_party_rows_open_a_statement():
    src = _src()
    assert 'onClick={() => setStatementParty(p)}' in src
    assert '.filter((t) => String(t.party_id || "") === String(sp.id))' in src
    assert "Download statement" in src
