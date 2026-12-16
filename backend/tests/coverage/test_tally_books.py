"""Tally Books: the whole set of Tally books readable inside SiteFlow.

Every ledger (with its group) and every voucher are mirrored, read-only, per
Tally company. Re-importing the same export never duplicates, and a ledger's
statement reconciles with Tally's own opening and closing balances.
"""
import io
import uuid

from app import models

_MASTERS = """<ENVELOPE>
<GROUP NAME="Current Assets"><PARENT>&#4; Primary</PARENT></GROUP>
<GROUP NAME="Bank Accounts"><PARENT>Current Assets</PARENT></GROUP>
<GROUP NAME="Current Liabilities"><PARENT>&#4; Primary</PARENT></GROUP>
<GROUP NAME="Creditors for Expenses"><PARENT>Current Liabilities</PARENT></GROUP>
<GROUP NAME="Indirect Expenses"><PARENT>&#4; Primary</PARENT></GROUP>
<LEDGER NAME="BOB CC"><PARENT>Bank Accounts</PARENT><OPENINGBALANCE>-1000.00</OPENINGBALANCE><CLOSINGBALANCE>-700.00</CLOSINGBALANCE></LEDGER>
<LEDGER NAME="3m Inspection &amp; Testing"><PARENT>Creditors for Expenses</PARENT><OPENINGBALANCE>9440.00</OPENINGBALANCE><CLOSINGBALANCE>0.00</CLOSINGBALANCE></LEDGER>
<LEDGER NAME="Testing Charges"><PARENT>Indirect Expenses</PARENT><OPENINGBALANCE>0.00</OPENINGBALANCE><CLOSINGBALANCE>-300.00</CLOSINGBALANCE></LEDGER>
</ENVELOPE>"""


def _v(guid, d, vtype, num, lines, narr=""):
    ents = "".join(
        f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{l}</LEDGERNAME><AMOUNT>{a:.2f}</AMOUNT></ALLLEDGERENTRIES.LIST>" for l, a in lines)
    return (f'<VOUCHER VCHTYPE="{vtype}"><DATE TYPE="Date">{d}</DATE><GUID>{guid}</GUID><NARRATION>{narr}</NARRATION>'
            f"<VOUCHERTYPENAME>{vtype}</VOUCHERTYPENAME><PARTYLEDGERNAME>{lines[0][0]}</PARTYLEDGERNAME>"
            f"<VOUCHERNUMBER>{num}</VOUCHERNUMBER>{ents}</VOUCHER>")


_VOUCHERS = "<ENVELOPE>" + "".join([
    # Before the current period (1 Apr 2026): books a bill of 9440.
    _v("g1", "20260331", "Journal", "J1", [("3m Inspection &amp; Testing", 9440.0), ("Testing Charges", -9440.0)]),
    # In the period: pay it off from the bank, and a new expense.
    _v("g2", "20260808", "Payment", "157", [("3m Inspection &amp; Testing", -9440.0), ("BOB CC", 9440.0)], "paid 3m"),
    _v("g3", "20260901", "Payment", "158", [("Testing Charges", -300.0), ("BOB CC", 300.0)]),
    # Memorandum vouchers never touch the accounts.
    _v("g4", "20260902", "Memorandum", "M1", [("Testing Charges", -50.0), ("BOB CC", 50.0)]),
]) + "</ENVELOPE>"


def _company(make_tenant, auth_headers):
    comp, user, team = make_tenant(
        company_name="Tally Books Co", user_name="Owner",
        mobile=f"+9197{uuid.uuid4().int % 10**8:08d}", email=f"tb-{uuid.uuid4().hex[:6]}@test.com",
    )
    return comp, auth_headers(user, comp)


def _up(client, hdr, comp, kind, body):
    return client.post("/apis/v3/tally/books/import", headers=hdr,
                       data={"company_id": str(comp.id), "source": "Tally - Mumbai", "kind": kind, "period_start": "2026-04-01"},
                       files={"file": (f"{kind}.xml", io.BytesIO(body.encode()), "text/xml")})


def test_parse_book_ledgers_primary_groups_and_nature():
    from app.tally_import import parse_book_ledgers
    rows = {r.name: r for r in parse_book_ledgers(_MASTERS)}
    assert rows["BOB CC"].primary_group == "Current Assets" and rows["BOB CC"].nature == "Assets"
    assert rows["3m Inspection & Testing"].primary_group == "Current Liabilities"
    assert rows["Testing Charges"].nature == "Expenses"


def test_import_is_idempotent_and_ledger_reconciles(client, db, make_tenant, auth_headers):
    comp, hdr = _company(make_tenant, auth_headers)
    r = _up(client, hdr, comp, "ledgers", _MASTERS)
    assert r.status_code == 200, r.text
    assert r.json()["created"] == 3
    r = _up(client, hdr, comp, "vouchers", _VOUCHERS)
    assert r.status_code == 200, r.text
    assert r.json()["vouchers"] == 3  # memorandum skipped
    # Same export again: replaced, not duplicated.
    r = _up(client, hdr, comp, "vouchers", _VOUCHERS)
    assert r.json()["replaced"] == 3 and r.json()["created"] == 0
    assert db.query(models.TallyBookVoucher).filter_by(company_id=comp.id).count() == 3
    assert db.query(models.TallyBookEntry).filter_by(company_id=comp.id).count() == 6

    s = client.get(f"/apis/v3/tally/books/summary?company_id={comp.id}", headers=hdr).json()
    assert s[0]["ledgers"] == 3 and s[0]["vouchers"] == 3

    # Statement from the period start: opening 9440 (Tally's), paid -> 0 = Tally closing.
    led = client.get("/apis/v3/tally/books/ledger", headers=hdr,
                     params={"company_id": str(comp.id), "source": "Tally - Mumbai", "name": "3m Inspection & Testing"}).json()
    assert led["opening_balance"] == 9440.0
    assert led["lines"][-1]["balance"] == led["closing_balance"] == 0.0
    # From an earlier date the opening is walked back: before the 31 Mar bill it was 0.
    led = client.get("/apis/v3/tally/books/ledger", headers=hdr,
                     params={"company_id": str(comp.id), "source": "Tally - Mumbai", "name": "3m Inspection & Testing",
                             "date_from": "2026-03-01"}).json()
    assert led["opening_balance"] == 0.0 and [l["balance"] for l in led["lines"]] == [9440.0, 0.0]

    day = client.get("/apis/v3/tally/books/daybook", headers=hdr,
                     params={"company_id": str(comp.id), "source": "Tally - Mumbai", "q": "paid 3m"})
    assert day.headers["X-Total-Count"] == "1" and day.json()[0]["voucher_number"] == "157"
    assert day.json()[0]["amount"] == 9440.0


def test_books_are_tenant_scoped(client, db, make_tenant, auth_headers):
    comp, hdr = _company(make_tenant, auth_headers)
    other, ohdr = _company(make_tenant, auth_headers)
    _up(client, hdr, comp, "ledgers", _MASTERS)
    r = client.get(f"/apis/v3/tally/books/ledgers?company_id={comp.id}&source=Tally%20-%20Mumbai", headers=ohdr)
    assert r.status_code in (403, 404)


def test_ledger_import_refreshes_retention_and_fdr(client, db, make_tenant, auth_headers):
    comp, hdr = _company(make_tenant, auth_headers)
    masters = _MASTERS.replace("</ENVELOPE>", (
        '<GROUP NAME="Deposits (Asset)"><PARENT>Current Assets</PARENT></GROUP>'
        '<LEDGER NAME="FDR with BOB - 33950300018448"><PARENT>Deposits (Asset)</PARENT><OPENINGBALANCE>-5000000.00</OPENINGBALANCE><CLOSINGBALANCE>-5000000.00</CLOSINGBALANCE></LEDGER>'
        "</ENVELOPE>"))
    r = _up(client, hdr, comp, "ledgers", masters)
    assert r.status_code == 200, r.text
    assert r.json()["retention_created"] == 1
    rows = db.query(models.RetentionDepositBalance).filter_by(company_id=comp.id).all()
    assert [(x.kind, float(x.amount), x.source) for x in rows] == [("fixed_deposit", 5000000.0, "Tally - Mumbai")]
    # Again: nothing new.
    assert _up(client, hdr, comp, "ledgers", masters).json()["retention_created"] == 0
