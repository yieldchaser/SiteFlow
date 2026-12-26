"""Reading a BOQ spreadsheet the way people actually send them, and writing one back.

Client BOQs arrive with a title above the headings, "Item Name" or "Description
of Work" for the same column, quantities typed as text, and descriptions copied
out of a PDF with stray spaces and line breaks.
"""
import io
import math
import re
from dataclasses import dataclass, field
from typing import List, Optional

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill

NAME_HEADERS = (
    "item name", "item description", "description of item", "description of items", "description of work",
    "description", "particulars", "item of work", "name of item", "name of work", "scope of work", "work description",
    "item", "items", "name",
)
QTY_HEADERS = ("qty", "quantity", "boq qty", "boq quantity", "tender qty", "tender quantity", "total qty", "total quantity", "estimated quantity", "estimated qty")
UNIT_HEADERS = ("unit", "units", "uom", "unit of measurement")
RATE_HEADERS = ("rate", "unit rate", "rate rs", "rate in rs", "rate inr", "rate per unit", "unit price", "price", "quoted rate", "boq rate")
SUPPLY_HEADERS = ("supply rate",)
INSTALL_HEADERS = ("installation rate", "install rate")
SECTION_HEADERS = ("section", "section name")
COST_CODE_HEADERS = ("cost code",)

HEADER_SEARCH_ROWS = 25
SECTION_MAX = 100


class BoqSheetError(ValueError):
    """The sheet cannot be read as a BOQ. The message is shown to the user."""


@dataclass
class BoqLine:
    row_no: int
    item_name: str
    unit: str
    quantity: float
    rate: float = 0.0
    supply_rate: float = 0.0
    installation_rate: float = 0.0
    section_name: Optional[str] = None
    cost_code: Optional[str] = None


@dataclass
class BoqSheet:
    lines: List[BoqLine] = field(default_factory=list)
    skipped: List[str] = field(default_factory=list)
    notes: List[str] = field(default_factory=list)


def _header_key(value) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(value or "").lower()).strip()


def _clean(value) -> str:
    """One line of text, without the runs of spaces a PDF copy leaves behind."""
    return " ".join(str(value).split()) if value is not None else ""


def _number(value) -> Optional[float]:
    """None for an empty cell. Raises ValueError for anything that is not a number."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        out = float(value)
    elif isinstance(value, str):
        text = re.sub(r"^(rs\.?|inr|₹)\s*", "", value.strip(), flags=re.I).replace(",", "").strip()
        if text in ("", "-"):
            return None
        out = float(text)
    else:
        raise ValueError("not a number")
    if not math.isfinite(out) or out < 0:
        raise ValueError("not a usable number")
    return out


def _find_columns(row) -> Optional[dict]:
    keys = {}
    for idx, value in enumerate(row):
        key = _header_key(value)
        if key and key not in keys:
            keys[key] = idx

    def pick(names):
        return next((keys[n] for n in names if n in keys), None)

    cols = {
        "name": pick(NAME_HEADERS), "qty": pick(QTY_HEADERS), "unit": pick(UNIT_HEADERS), "rate": pick(RATE_HEADERS),
        "supply": pick(SUPPLY_HEADERS), "install": pick(INSTALL_HEADERS),
        "section": pick(SECTION_HEADERS), "cost_code": pick(COST_CODE_HEADERS),
    }
    if None in (cols["name"], cols["qty"], cols["unit"]) or (cols["rate"] is None and cols["supply"] is None):
        return None
    return cols


def read_boq_sheet(contents: bytes) -> BoqSheet:
    # data_only: the figure a formula worked out, not the formula.
    wb = load_workbook(filename=io.BytesIO(contents), read_only=True, data_only=True)
    active = wb.active
    sheets = ([active] if active is not None else []) + [ws for ws in wb.worksheets if ws is not active]
    any_rows = False
    for ws in sheets:
        rows = []
        for i, row in enumerate(ws.iter_rows(values_only=True)):
            rows.append(row)
            any_rows = any_rows or any(v is not None for v in row)
            if i + 1 >= HEADER_SEARCH_ROWS:
                break
        for i, row in enumerate(rows):
            cols = _find_columns(row)
            if cols:
                return _read_lines(ws, i + 1, cols)
    if not any_rows:
        raise BoqSheetError("Excel file is empty")
    raise BoqSheetError(
        "Invalid headers. The sheet needs a heading row with Item Name (or Description), Unit, Qty and Rate. "
        "Download the sample sheet to see the layout."
    )


def _read_lines(ws, header_row_no: int, cols: dict) -> BoqSheet:
    out = BoqSheet()
    heading = None

    def cell(row, key):
        idx = cols[key]
        return row[idx] if idx is not None and idx < len(row) else None

    for row_no, row in enumerate(ws.iter_rows(values_only=True), start=1):
        if row_no <= header_row_no:
            continue
        name = _clean(cell(row, "name"))
        if not name:
            # A blank row is padding. One that carries figures under a blank
            # name (merged cells) would otherwise vanish from the totals unseen.
            if any(v is not None and str(v).strip() for v in row):
                out.skipped.append(f"Row {row_no}: item name is blank, skipped")
            continue

        unit = _clean(cell(row, "unit"))
        qty_raw = cell(row, "qty")
        try:
            qty = _number(qty_raw)
            rate, supply, install = (_number(cell(row, k)) for k in ("rate", "supply", "install"))
        except (TypeError, ValueError):
            out.skipped.append(f"Row {row_no}: quantity or rate is not numeric ({qty_raw!r}), skipped")
            continue

        if not unit and qty is None and rate is None and supply is None and install is None:
            if re.match(r"(sub|grand)?\s*-?\s*total\b", name, flags=re.I):
                continue
            # Text on its own row with nothing beside it heads the lines below.
            if cols["section"] is None and len(name) <= SECTION_MAX:
                heading = name
                continue
        if qty is None:
            out.notes.append(f"Row {row_no}: no quantity in the sheet, brought in as 0")
        elif rate is None and supply is None and install is None:
            out.notes.append(f"Row {row_no}: no rate in the sheet, brought in as 0")

        section = _clean(cell(row, "section")) if cols["section"] is not None else heading
        out.lines.append(BoqLine(
            row_no=row_no, item_name=name, unit=(unit or "Nos")[:50], quantity=qty or 0.0, rate=rate or 0.0,
            supply_rate=supply or 0.0, installation_rate=install or 0.0,
            section_name=(section or None) and section[:SECTION_MAX],
            cost_code=_clean(cell(row, "cost_code")) or None,
        ))
    return out


def write_boq_sheet(lines, title: str = "BOQ") -> bytes:
    """An Excel sheet in the layout read_boq_sheet accepts, so it can go out for
    changes and come straight back in. ``lines`` are dicts."""
    wb = Workbook()
    ws = wb.active
    ws.title = (re.sub(r"[\[\]:*?/\\]", " ", title).strip() or "BOQ")[:31]
    split = any(ln.get("supply_rate") or ln.get("installation_rate") for ln in lines)
    heads = ["Section", "Item Name", "Cost Code", "Unit", "Qty", "Rate"]
    if split:
        heads += ["Supply Rate", "Installation Rate"]
    heads.append("Amount")
    ws.append(heads)
    for c in ws[1]:
        c.font = Font(bold=True)
        c.fill = PatternFill("solid", fgColor="DDEBF7")
    for ln in lines:
        row = [ln.get("section_name") or "", ln["item_name"], ln.get("cost_code") or "", ln["unit"], ln["quantity"], ln["rate"]]
        if split:
            row += [ln.get("supply_rate") or 0, ln.get("installation_rate") or 0]
        row.append(ln["amount"])
        ws.append(row)
        r = ws.max_row
        for i, value in enumerate(row, start=1):
            c = ws.cell(row=r, column=i)
            c.alignment = Alignment(vertical="top", wrap_text=i == 2)
            if isinstance(value, str):
                c.data_type = "s"  # a description starting with "=" is text, never a formula
            elif i >= 6:
                c.number_format = "#,##0.00"
    for letter, width in zip("ABCDEFGHI", [18, 80, 12, 12, 12, 16, 16, 16, 18]):
        ws.column_dimensions[letter].width = width
    ws.freeze_panes = "A2"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


SAMPLE_LINES = [
    {"section_name": "Foundation", "item_name": "Bored cast-in-situ M35 pile, 1200 mm dia", "unit": "Metre", "quantity": 560, "rate": 19865.6, "amount": 11124736.0},
    {"section_name": "Foundation", "item_name": "HYSD bar reinforcement in foundation", "unit": "Tonne", "quantity": 128.82, "rate": 107969.49, "amount": 13908629.7},
    {"section_name": "Substructure", "item_name": "RCC M35 in pile cap", "unit": "Cum", "quantity": 264.38, "rate": 12974.96, "amount": 3430319.92},
]
