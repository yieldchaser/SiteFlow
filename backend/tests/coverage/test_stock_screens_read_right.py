"""Site stock screens say what is true.

Before:
- Inventory had a "Reorder Level" column that was always 0, so every row,
  including cement with nothing free to use, read "Healthy".
- The ledger showed material sent to another site as a green "+20 Bag", and
  the reference column held a raw record id instead of the GRN or the note.
- Logging usage offered every library material with no unit and no stock
  shown, and could take stock below zero without a word.
"""
from pathlib import Path

PAGE = Path(__file__).resolve().parents[3] / "frontend" / "src" / "app" / "c" / "[company_id]" / "d" / "procurement" / "page.tsx"


def _src():
    return PAGE.read_text(encoding="utf-8")


def test_inventory_has_no_fake_reorder_level_and_real_status():
    src = _src()
    assert "Reorder Level" not in src, "the always-zero reorder column is back"
    assert '"All kept for requests"' in src and '"Out of stock"' in src
    assert "openUsageFor(inv.name)" in src and "openIndentFor(inv.name, inv.unit)" in src


def test_ledger_counts_transfers_out_as_minus_and_names_the_grn():
    src = _src()
    assert '["used", "transferred", "grn_cancellation"].includes(txn.type)' in src
    assert "grns.find((g) => g.id === txn.sourceRef)" in src


def test_usage_form_shows_site_stock_and_warns_before_going_below_zero():
    src = _src()
    assert 'optgroup label="In stock at this site"' in src
    assert "will take its stock below zero" in src


def test_root_html_expects_the_theme_class_added_before_react_loads():
    layout = PAGE.parents[4] / "layout.tsx"
    src = layout.read_text(encoding="utf-8")
    assert 'classList.add("light-theme")' in src
    assert "<html lang=\"en\" suppressHydrationWarning" in src, "every light-theme page load logs a hydration mismatch again"
