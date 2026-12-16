"""Read a company's masters out of a TallyPrime ledger export.

TallyPrime holds a company's books as ledgers grouped under a tree (Sundry
Creditors, Sundry Debtors, Bank Accounts, Cash-in-Hand and so on). This turns
one ledger-master XML export into the people and accounts SiteFlow keeps:
suppliers, clients, and bank accounts, each with its GSTIN, PAN and the amount
it owes or is owed right now.

Pure parsing only: no database, so it can be tested on a fixed file. The
caller decides what to create.
"""
from __future__ import annotations

import html
import re
from dataclasses import dataclass, field
from typing import Optional

# A GSTIN is 15 chars; the 13th-15th identify the taxpayer. PAN sits inside it
# (chars 3-12), so a PAN can be read off a GSTIN when the PAN field is blank.
_GSTIN_RE = re.compile(r"\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]{3}\b")
_PAN_RE = re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b")
_IFSC_RE = re.compile(r"\b[A-Z]{4}0[A-Z0-9]{6}\b")
# A run of 6+ digits in a bank ledger's name is almost always the account no.
_ACCT_RE = re.compile(r"\b\d{6,}\b")


@dataclass
class PartyRow:
    name: str
    party_type: str  # "Supplier" or "Client"
    group: str
    gstin: Optional[str] = None
    pan: Optional[str] = None
    state: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    address: Optional[str] = None
    # Always a magnitude; direction is carried by balance_type.
    opening_balance: float = 0.0
    # "pay" = we owe them (supplier), "receive" = they owe us (client).
    balance_type: Optional[str] = None


@dataclass
class BankRow:
    name: str
    group: str
    account_number: Optional[str] = None
    ifsc: Optional[str] = None
    balance: float = 0.0


@dataclass
class CashRow:
    name: str
    balance: float = 0.0


@dataclass
class ParsedMasters:
    parties: list[PartyRow] = field(default_factory=list)
    banks: list[BankRow] = field(default_factory=list)
    cash: list[CashRow] = field(default_factory=list)
    skipped_groups: dict[str, int] = field(default_factory=dict)

    @property
    def suppliers(self) -> list[PartyRow]:
        return [p for p in self.parties if p.party_type == "Supplier"]

    @property
    def clients(self) -> list[PartyRow]:
        return [p for p in self.parties if p.party_type == "Client"]


def _inner(block: str, tag: str) -> str:
    """Text of the FIRST <tag>...</tag> directly carrying a value.

    Tally repeats some names inside a LANGUAGENAME.LIST block, so the ledger's
    own <NAME> attribute is used for its name, not this helper.
    """
    m = re.search(rf"<{tag}[^>]*>(.*?)</{tag}>", block, re.S)
    return html.unescape(m.group(1).strip()) if m else ""


def _amount(block: str, tag: str) -> float:
    raw = _inner(block, tag).replace(",", "")
    if not raw:
        return 0.0
    try:
        return float(raw)
    except ValueError:
        return 0.0


def classify_group(parent: str) -> Optional[str]:
    """What a ledger under this Tally group becomes in SiteFlow.

    Returns "Supplier", "Client", "Bank", "Cash", or None to skip (salary
    heads, tax ledgers, assets, provisions and the like are not parties).
    """
    p = parent.lower()
    if "creditor" in p:
        return "Supplier"
    if "debtor" in p:
        return "Client"
    # "Bank Accounts", "Bank OD A/c", "Bank OCC A/c".
    if p.startswith("bank "):
        return "Bank"
    if p == "cash-in-hand":
        return "Cash"
    return None


def parse_masters(xml_text: str) -> ParsedMasters:
    out = ParsedMasters()
    for block in re.findall(r"<LEDGER [^>]*>.*?</LEDGER>", xml_text, re.S):
        nm = re.search(r'<LEDGER NAME="([^"]*)"', block)
        name = html.unescape(nm.group(1).strip()) if nm else ""
        if not name:
            continue
        parent = _inner(block, "PARENT")
        kind = classify_group(parent)
        if kind is None:
            out.skipped_groups[parent] = out.skipped_groups.get(parent, 0) + 1
            continue
        closing = _amount(block, "CLOSINGBALANCE")
        if kind in ("Supplier", "Client"):
            gstin = _inner(block, "PARTYGSTIN") or None
            if gstin and not _GSTIN_RE.search(gstin):
                gstin = None
            pan = _inner(block, "INCOMETAXNUMBER") or None
            if (not pan) and gstin:
                pan = gstin[2:12]  # PAN is GSTIN chars 3-12.
            out.parties.append(PartyRow(
                name=name,
                party_type=kind,
                group=parent,
                gstin=gstin,
                pan=pan,
                state=_inner(block, "LEDSTATENAME") or None,
                email=_inner(block, "EMAIL") or None,
                phone=_inner(block, "LEDGERMOBILE") or None,
                address=_inner(block, "ADDRESS") or None,
                opening_balance=round(abs(closing), 2),
                balance_type="pay" if kind == "Supplier" else "receive",
            ))
        elif kind == "Bank":
            acct = _ACCT_RE.search(name)
            ifsc = _IFSC_RE.search(name)
            out.banks.append(BankRow(
                name=name,
                group=parent,
                account_number=acct.group(0) if acct else None,
                ifsc=ifsc.group(0) if ifsc else None,
                balance=round(closing, 2),
            ))
        else:  # Cash
            out.cash.append(CashRow(name=name, balance=round(closing, 2)))
    return out


# ── Retention money and deposits ────────────────────────────────────────────
# Tally keeps these in their own groups, not under Sundry Creditors/Debtors,
# so parse_masters skips them. VCPL's books use:
#   "Retention Money Receivable"  client holds back part of our running bills
#   "Security Deposit Payable"    we hold back part of a subcontractor's bills
#   "Deposits (Asset)"            EMD / security deposits we have paid out
HELD_KINDS = ("retention_receivable", "retention_payable", "deposit_paid", "fixed_deposit")


@dataclass
class HeldRow:
    name: str
    group: str
    kind: str
    party_name: str
    amount: float


def classify_held_group(parent: str) -> Optional[str]:
    p = parent.lower()
    if "retention" in p and "receivable" in p:
        return "retention_receivable"
    if ("retention" in p or "security deposit" in p) and "payable" in p:
        return "retention_payable"
    if p.startswith("deposits") and "asset" in p:
        return "deposit_paid"
    return None


def _party_from_ledger(name: str) -> str:
    """'Retention Money - KVJ Builders' -> 'KVJ Builders'; 'X - Deposit' -> 'X'."""
    parts = [s.strip() for s in re.split(r"\s+-\s+", name) if s.strip()]
    generic = re.compile(r"^(retention( money)?( receivable| payable)?|security deposit|earnest money deposit|emd|deposit)$", re.I)
    rest = [s for s in parts if not generic.match(s)]
    return " - ".join(rest) if rest else name.strip()


def parse_held_balances(xml_text: str) -> list[HeldRow]:
    """Retention and deposit ledgers with a non-zero closing balance."""
    rows: list[HeldRow] = []
    for block in re.findall(r"<LEDGER [^>]*>.*?</LEDGER>", xml_text, re.S):
        nm = re.search(r'<LEDGER NAME="([^"]*)"', block)
        name = html.unescape(nm.group(1).strip()) if nm else ""
        if not name:
            continue
        parent = _inner(block, "PARENT")
        kind = classify_held_group(parent)
        if kind is None:
            continue
        # Bank fixed deposits (FDR) sit under Deposits (Asset) too. They are the
        # company's own money in the bank (often lodged as a guarantee), so they
        # are their own kind rather than a deposit with a party.
        if kind == "deposit_paid" and re.match(r"(?i)\s*(fdr|fd\b|fixed deposit)", name):
            kind = "fixed_deposit"
        # Tally exports debits as negative. Receivable retention and deposits
        # are assets (normally debit), retention we hold is a liability
        # (normally credit). A balance on the "wrong" side (e.g. a PBG credit
        # sitting in Retention Money Receivable) reduces the total, so it is
        # kept as a negative amount rather than flipped by abs().
        closing = _amount(block, "CLOSINGBALANCE")
        amount = round(closing if kind == "retention_payable" else -closing, 2)
        if amount == 0:
            continue
        rows.append(HeldRow(name=name, group=parent, kind=kind, party_name=_party_from_ledger(name), amount=amount))
    return rows


# ── Tally Books mirror: every ledger and every voucher ──────────────────────
# Tally's reserved primary groups and the side of the balance sheet / P&L they
# belong to. A sub-group (e.g. "Bank Accounts" under "Current Assets") takes
# its primary group by walking up the PARENT chain.
PRIMARY_NATURE = {
    "capital account": "Liabilities", "loans (liability)": "Liabilities",
    "current liabilities": "Liabilities", "suspense a/c": "Liabilities",
    "branch / divisions": "Liabilities", "reserves & surplus": "Liabilities",
    "fixed assets": "Assets", "investments": "Assets", "current assets": "Assets",
    "misc. expenses (asset)": "Assets",
    "sales accounts": "Income", "direct incomes": "Income", "indirect incomes": "Income",
    "purchase accounts": "Expenses", "direct expenses": "Expenses", "indirect expenses": "Expenses",
}


@dataclass
class BookLedger:
    name: str
    parent: str
    primary_group: str
    nature: Optional[str]
    opening_balance: float
    closing_balance: float
    gstin: Optional[str] = None
    pan: Optional[str] = None


def _group_tree(xml_text: str) -> dict[str, str]:
    tree: dict[str, str] = {}
    for block in re.findall(r"<GROUP [^>]*>.*?</GROUP>", xml_text, re.S):
        nm = re.search(r'<GROUP NAME="([^"]*)"', block)
        if nm:
            tree[html.unescape(nm.group(1).strip())] = _inner(block, "PARENT")
    return tree


def _primary_of(group: str, tree: dict[str, str]) -> str:
    seen = set()
    g = group
    while g and g in tree and tree[g] and tree[g].strip("\x04 ").lower() != "primary" and g not in seen:
        seen.add(g)
        g = tree[g]
    return g or group


def parse_book_ledgers(xml_text: str) -> list[BookLedger]:
    """Every ledger in a Tally masters export, with its primary group.

    The export should carry the <GROUP> masters too (Tally's "All Masters"
    export does); without them a ledger's primary group is its direct parent.
    Balances keep Tally's sign: negative = debit, positive = credit.
    """
    tree = _group_tree(xml_text)
    out: list[BookLedger] = []
    for block in re.findall(r"<LEDGER [^>]*>.*?</LEDGER>", xml_text, re.S):
        nm = re.search(r'<LEDGER NAME="([^"]*)"', block)
        name = html.unescape(nm.group(1).strip()) if nm else ""
        if not name:
            continue
        parent = _inner(block, "PARENT").strip("\x04 ")
        primary = (_primary_of(parent, tree) if parent else "").strip("\x04 ")
        if primary.lower() == "primary":
            primary = name
        gstin = _inner(block, "PARTYGSTIN") or None
        if gstin and not _GSTIN_RE.search(gstin):
            gstin = None
        out.append(BookLedger(
            name=name[:255], parent=parent[:255], primary_group=primary[:255],
            nature=PRIMARY_NATURE.get(primary.lower()),
            opening_balance=round(_amount(block, "OPENINGBALANCE"), 2),
            closing_balance=round(_amount(block, "CLOSINGBALANCE"), 2),
            gstin=gstin, pan=(_inner(block, "INCOMETAXNUMBER") or None),
        ))
    return out


@dataclass
class BookVoucher:
    guid: str
    date: str  # YYYYMMDD
    voucher_type: str
    voucher_number: str
    party: str
    narration: str
    reference: str
    cancelled: bool
    entries: list[tuple[str, float]] = field(default_factory=list)
    items: list[dict] = field(default_factory=list)

    @property
    def amount(self) -> float:
        return round(sum(-a for _, a in self.entries if a < 0), 2)


_ENTRY_RE = re.compile(r"<(ALLLEDGERENTRIES|LEDGERENTRIES)\.LIST>(.*?)</\1\.LIST>", re.S)
_ITEM_RE = re.compile(r"<(ALLINVENTORYENTRIES|INVENTORYENTRIES)\.LIST>(.*?)</\1\.LIST>", re.S)


def parse_book_vouchers(xml_text: str) -> list[BookVoucher]:
    """Every voucher in a Tally Day Book / voucher export.

    Optional (memo) vouchers are skipped; cancelled ones are kept and flagged.
    Ledger amounts keep Tally's sign: negative = debit.
    """
    out: list[BookVoucher] = []
    for block in re.findall(r"<VOUCHER [^>]*>.*?</VOUCHER>", xml_text, re.S):
        if _inner(block, "ISOPTIONAL").lower() == "yes" or _inner(block, "ISDELETED").lower() == "yes":
            continue
        # Memorandum vouchers never touch the accounts.
        if (_inner(block, "VOUCHERTYPENAME") or "").strip().lower() == "memorandum":
            continue
        guid = _inner(block, "GUID")
        d = re.search(r"<DATE[^>]*>(\d{8})</DATE>", block)
        if not guid or not d:
            continue
        head = block
        # Header fields live before the first entry list.
        cut = re.search(r"<(ALL)?(LEDGER|INVENTORY)ENTRIES\.LIST>", block)
        if cut:
            head = block[:cut.start()]
        v = BookVoucher(
            guid=guid[:120], date=d.group(1),
            voucher_type=(_inner(head, "VOUCHERTYPENAME") or "")[:100],
            voucher_number=(_inner(head, "VOUCHERNUMBER") or "")[:100],
            party=(_inner(head, "PARTYLEDGERNAME") or "")[:255],
            narration=_inner(head, "NARRATION"),
            reference=(_inner(head, "REFERENCE") or "")[:255],
            cancelled=_inner(head, "ISCANCELLED").lower() == "yes",
        )
        for _, body in _ITEM_RE.findall(block):
            # Inventory lines carry their own nested ledger lists; take them out
            # so their accounting lines are not read twice below.
            item = _inner(body, "STOCKITEMNAME")
            if item:
                v.items.append({
                    "item": item, "qty": _inner(body, "ACTUALQTY") or _inner(body, "BILLEDQTY"),
                    "rate": _inner(body, "RATE"), "amount": round(_amount(body, "AMOUNT"), 2),
                })
        acct = _ITEM_RE.sub("", block)
        for _, body in _ENTRY_RE.findall(acct):
            ledger = _inner(body, "LEDGERNAME")
            if ledger:
                v.entries.append((ledger[:255], round(_amount(body, "AMOUNT"), 2)))
        out.append(v)
    return out
