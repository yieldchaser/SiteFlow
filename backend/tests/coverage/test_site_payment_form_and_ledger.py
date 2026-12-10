"""Site Transactions forms and the Site Ledger.

- A Payment In / Out marked Bank or Cheque on a site never named a company
  bank account (only a free-text bank name), so no bank balance moved.
- A supplier's bill showed a client-BOQ link and a ship-to address, and
  every bill opened with no item line.
- The ledger tab had no site picker, filtered one exact day, and labelled
  accrual margin as "Money in / Money out / Project Balance".
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3] / "frontend" / "src" / "app" / "c" / "[company_id]"
TXN = (ROOT / "p" / "[project_id]" / "transaction" / "page.tsx").read_text(encoding="utf-8")
FIN = (ROOT / "d" / "finance" / "page.tsx").read_text(encoding="utf-8")


def test_bank_payment_names_the_company_bank_account():
    assert "/finance/accounts/${companyId}" in TXN
    assert 'account_id: payMode !== "Cash" && acct ? acct.id : null' in TXN
    assert "Pick the bank account the money" in TXN


def test_payment_form_says_what_is_still_due():
    assert "Still to pay them" in TXN and "Use this amount" in TXN


def test_supplier_bill_hides_client_only_fields_and_opens_with_a_line():
    assert '{cfg.endpoint === "bill" && isClientBill && (' in TXN
    assert "boq_document_id: isClientBill ? boqDocId || null : null" in TXN
    assert 'useState<{ desc: string; hsn: string; costCodeId: string; unit: string; qty: string; rate: string }[]>([\n' in TXN.replace("\r\n", "\n")


def test_site_ledger_has_site_picker_month_and_plain_labels():
    assert "<SitePicker />" in FIN
    assert 'type="month"\n                    aria-label="Month"' in FIN.replace("\r\n", "\n")
    assert "Margin so far" in FIN and "Running margin (₹)" in FIN
    assert "Project Balance" not in FIN
