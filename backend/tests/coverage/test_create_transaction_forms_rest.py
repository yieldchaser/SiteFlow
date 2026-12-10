"""Remaining Create Transaction forms.

- Material Transfer booked a bill and moved no stock; the menu now opens the
  site's real stock Transfer, and the bill form says so.
- Debit and credit notes did not say what they do, and their "link to bill"
  list mixed client and supplier bills (and printed a raw amount and type).
- Party to Party used Debit/Credit jargon and let one party pay itself.
- A bill's item line crammed seven boxes into one row; Description and
  HSN were cut off.
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3] / "frontend" / "src" / "app" / "c" / "[company_id]"
TXN = (ROOT / "p" / "[project_id]" / "transaction" / "page.tsx").read_text(encoding="utf-8")
FIN = (ROOT / "d" / "finance" / "page.tsx").read_text(encoding="utf-8")
MAT = (ROOT / "p" / "[project_id]" / "material" / "page.tsx").read_text(encoding="utf-8")


def test_material_transfer_opens_the_stock_transfer():
    assert "/material?transfer=1" in FIN
    assert 'get("transfer") !== "1") return;' in MAT and 'setModalType("transferred"), 0)' in MAT
    assert "This records a bill only and does not move any stock" in TXN


def test_notes_explain_themselves_and_link_the_right_bills():
    assert "It lowers what you owe them." in TXN and "It lowers what they owe you." in TXN
    assert '(cfg.endpoint === "debit" ? EXPENSE_TYPES : REVENUE_TYPES).includes(b.invoice_type)' in TXN
    assert '({b.invoice_type || "Invoice"})' not in TXN


def test_party_to_party_is_plain_and_refuses_one_party():
    assert "Payment From (Debit)" not in FIN and "Paid by*" in FIN
    assert "cannot be the same" in FIN
    assert "usersList.filter((u: { id: string }) => u.id !== paymentFromParty)" in FIN


def test_bill_lines_use_two_rows():
    assert '? "col-span-9" : "col-span-12") + " rounded-md' in TXN
