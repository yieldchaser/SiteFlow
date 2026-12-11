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
