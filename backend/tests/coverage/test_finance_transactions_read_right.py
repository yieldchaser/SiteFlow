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
