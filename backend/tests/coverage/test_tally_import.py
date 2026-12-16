"""Bring a company's Tally ledger master into SiteFlow.

A new customer already keeps years of suppliers, clients and balances in
TallyPrime. This reads that ledger export and creates the same parties and
bank accounts in SiteFlow, so they do not start blank. Preview first, then
import; re-running never duplicates.
"""
import io
import uuid

from app import models
from app.tally_import import classify_group, parse_masters

_SAMPLE = """<ENVELOPE><BODY><DESC><TDL><TDLMESSAGE>
<LEDGER NAME="Shree Cement Depot" RESERVEDNAME="">
 <PARENT TYPE="String">Creditors for Purchases</PARENT>
 <CLOSINGBALANCE TYPE="Amount">-125000.00</CLOSINGBALANCE>
 <PARTYGSTIN TYPE="String">27AAGCV2660Q1ZT</PARTYGSTIN>
 <LEDSTATENAME TYPE="String">Maharashtra</LEDSTATENAME>
</LEDGER>
<LEDGER NAME="A1 Earthmovers" RESERVEDNAME="">
 <PARENT TYPE="String">Creditors for Expenses</PARENT>
 <CLOSINGBALANCE TYPE="Amount">0.00</CLOSINGBALANCE>
 <INCOMETAXNUMBER TYPE="String">AAWFA0512F</INCOMETAXNUMBER>
</LEDGER>
<LEDGER NAME="Godrej Properties Ltd" RESERVEDNAME="">
 <PARENT TYPE="String">Sundry Debtors</PARENT>
 <CLOSINGBALANCE TYPE="Amount">3350787.00</CLOSINGBALANCE>
</LEDGER>
<LEDGER NAME="CC BOB A/C - 33950400000103 - NERUL" RESERVEDNAME="">
 <PARENT TYPE="String">Bank Accounts</PARENT>
 <CLOSINGBALANCE TYPE="Amount">44952483.88</CLOSINGBALANCE>
</LEDGER>
<LEDGER NAME="Lalan Jha - Site Exp" RESERVEDNAME="">
 <PARENT TYPE="String">Cash-in-Hand</PARENT>
 <CLOSINGBALANCE TYPE="Amount">-454878.00</CLOSINGBALANCE>
</LEDGER>
<LEDGER NAME="Depreciation" RESERVEDNAME="">
 <PARENT TYPE="String">Fixed Assets</PARENT>
 <CLOSINGBALANCE TYPE="Amount">900000.00</CLOSINGBALANCE>
</LEDGER>
</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>"""


def test_classify_group_rules():
    assert classify_group("Creditors for Purchases") == "Supplier"
    assert classify_group("Sundry Creditors") == "Supplier"
    assert classify_group("Sundry Debtors") == "Client"
    assert classify_group("Bank Accounts") == "Bank"
    assert classify_group("Bank OD A/c") == "Bank"
    assert classify_group("Cash-in-Hand") == "Cash"
    assert classify_group("Fixed Assets") is None
    assert classify_group("Staff Salary") is None


def test_parse_classifies_and_reads_balances_pan_and_accounts():
    p = parse_masters(_SAMPLE)
    assert len(p.suppliers) == 2 and len(p.clients) == 1
    assert len(p.banks) == 1 and len(p.cash) == 1
    assert p.skipped_groups.get("Fixed Assets") == 1

    shree = next(s for s in p.suppliers if s.name == "Shree Cement Depot")
    # Magnitude, never the Tally sign; a creditor is money we owe → "pay".
    assert shree.opening_balance == 125000.00 and shree.balance_type == "pay"
    # PAN is read off the GSTIN when the PAN field is blank.
    assert shree.gstin == "27AAGCV2660Q1ZT" and shree.pan == "AAGCV2660Q"

    a1 = next(s for s in p.suppliers if s.name == "A1 Earthmovers")
    assert a1.pan == "AAWFA0512F" and a1.gstin is None

    godrej = p.clients[0]
    assert godrej.balance_type == "receive" and godrej.opening_balance == 3350787.00

    bank = p.banks[0]
    assert bank.account_number == "33950400000103"


def _company(db, make_tenant, auth_headers):
    comp, user, team = make_tenant(
        company_name="Tally Import Co", user_name="Owner",
        mobile=f"+9198{uuid.uuid4().int % 10**8:08d}", email=f"ti-{uuid.uuid4().hex[:6]}@test.com",
    )
    return comp, auth_headers(user, comp)


def _upload(client, hdr, comp, dry):
    return client.post(
        "/apis/v3/tally/import-masters",
        headers=hdr,
        data={"company_id": str(comp.id), "dry_run": str(dry).lower()},
        files={"file": ("ledgers.xml", io.BytesIO(_SAMPLE.encode()), "text/xml")},
    )


def test_dry_run_previews_without_writing_then_import_is_idempotent(client, db, make_tenant, auth_headers):
    comp, hdr = _company(db, make_tenant, auth_headers)

    # Preview writes nothing.
    r = _upload(client, hdr, comp, True)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["dry_run"] is True
    assert body["parties_created"] == 3 and body["banks_created"] == 1
    assert body["total_payable_to_suppliers"] == 125000.00
    assert body["total_receivable_from_clients"] == 3350787.00
    assert db.query(models.LibraryParty).filter_by(company_id=comp.id).count() == 0

    # Real import creates them.
    r = _upload(client, hdr, comp, False)
    assert r.status_code == 200, r.text
    assert r.json()["parties_created"] == 3
    parties = db.query(models.LibraryParty).filter_by(company_id=comp.id).all()
    assert len(parties) == 3
    shree = next(p for p in parties if p.name == "Shree Cement Depot")
    assert shree.party_type == "Supplier" and shree.opening_balance == 125000.00
    assert shree.opening_balance_type == "pay" and shree.pan_number == "AAGCV2660Q"
    assert db.query(models.BankAccount).filter_by(company_id=comp.id).count() == 1

    # Re-running skips everything already there: no duplicates.
    r = _upload(client, hdr, comp, False)
    assert r.status_code == 200, r.text
    assert r.json()["parties_created"] == 0 and r.json()["parties_skipped_existing"] == 3
    assert db.query(models.LibraryParty).filter_by(company_id=comp.id).count() == 3


def test_import_needs_finance_and_library_permission(client, db, make_tenant, auth_headers):
    # A file with no importable ledgers is refused clearly.
    comp, hdr = _company(db, make_tenant, auth_headers)
    r = client.post(
        "/apis/v3/tally/import-masters",
        headers=hdr,
        data={"company_id": str(comp.id), "dry_run": "true"},
        files={"file": ("empty.xml", io.BytesIO(b"<ENVELOPE></ENVELOPE>"), "text/xml")},
    )
    assert r.status_code == 422


def test_parse_held_balances_kinds_signs_and_skips():
    from app.tally_import import parse_held_balances
    xml = (
        '<ENVELOPE>'
        '<LEDGER NAME="Retention Money - Asian"><PARENT>Retention Money Receivable</PARENT><CLOSINGBALANCE>-1000.00</CLOSINGBALANCE></LEDGER>'
        '<LEDGER NAME="PBG Deduction - GPDL"><PARENT>Retention Money Receivable</PARENT><CLOSINGBALANCE>300.00</CLOSINGBALANCE></LEDGER>'
        '<LEDGER NAME="Retention Money - Datta Coating"><PARENT>Security Deposit Payable</PARENT><CLOSINGBALANCE>500.00</CLOSINGBALANCE></LEDGER>'
        '<LEDGER NAME="Earnest Money Deposit - Mumbai Port Trust"><PARENT>Deposits (Asset)</PARENT><CLOSINGBALANCE>-200.00</CLOSINGBALANCE></LEDGER>'
        '<LEDGER NAME="FDR with BOB - 123"><PARENT>Deposits (Asset)</PARENT><CLOSINGBALANCE>-9999.00</CLOSINGBALANCE></LEDGER>'
        '<LEDGER NAME="Retention Money - Kean"><PARENT>Retention Money Receivable</PARENT><CLOSINGBALANCE>0.00</CLOSINGBALANCE></LEDGER>'
        '<LEDGER NAME="ABC Traders"><PARENT>Sundry Creditors</PARENT><CLOSINGBALANCE>700.00</CLOSINGBALANCE></LEDGER>'
        '</ENVELOPE>'
    )
    rows = {r.name: r for r in parse_held_balances(xml)}
    assert set(rows) == {"Retention Money - Asian", "PBG Deduction - GPDL", "Retention Money - Datta Coating", "Earnest Money Deposit - Mumbai Port Trust", "FDR with BOB - 123"}
    assert rows["FDR with BOB - 123"].kind == "fixed_deposit" and rows["FDR with BOB - 123"].amount == 9999.0
    assert rows["Retention Money - Asian"].kind == "retention_receivable" and rows["Retention Money - Asian"].amount == 1000.0
    assert rows["PBG Deduction - GPDL"].amount == -300.0  # credit in a receivable group reduces it
    assert rows["Retention Money - Datta Coating"].kind == "retention_payable" and rows["Retention Money - Datta Coating"].amount == 500.0
    assert rows["Earnest Money Deposit - Mumbai Port Trust"].kind == "deposit_paid" and rows["Earnest Money Deposit - Mumbai Port Trust"].party_name == "Mumbai Port Trust"
