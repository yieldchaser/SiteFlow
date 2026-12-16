"""Tally Books: a read-only copy of a company's TallyPrime books inside SiteFlow.

Every ledger (with its group and balances) and every voucher (with its ledger
lines) from each Tally company VCPL keeps (Mumbai, Goa, Gujarat). Nothing here
feeds SiteFlow's own bills or party balances, so nothing is counted twice.
Imports are idempotent: ledgers are matched by name and vouchers by Tally's
GUID, so the same export can be brought in again safely.
"""
import json
import uuid
from datetime import date, datetime
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session

from app.auth import get_company_membership, get_current_user, require_module_view, require_permission
from app.database import get_db
from app.models import TallyBookEntry, TallyBookLedger, TallyBookVoucher, User
from app.tally_import import parse_book_ledgers, parse_book_vouchers

router = APIRouter(prefix="/tally/books", tags=["Tally Books"])

MAX_UPLOAD = 60 * 1024 * 1024


def _decode(raw: bytes) -> str:
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff") or b"\x00" in raw[:4]:
        return raw.decode("utf-16", errors="replace")
    return raw.decode("utf-8", errors="replace")


@router.post("/import")
async def import_books(
    company_id: uuid.UUID = Form(...),
    source: str = Form(..., min_length=1, max_length=100),
    kind: str = Form("auto", pattern="^(ledgers|vouchers|auto)$"),
    period_start: Optional[date] = Form(None),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Bring a Tally export in. kind=ledgers: an All Masters export (groups +
    ledgers). kind=vouchers: a Day Book / voucher export for any period."""
    get_company_membership(db, current_user, company_id)
    require_permission(db, current_user, company_id, "finance:edit")
    raw = await file.read()
    if len(raw) > MAX_UPLOAD:
        raise HTTPException(status_code=413, detail="That file is too large. Export a shorter period from Tally (one quarter at a time) and try again.")
    text = _decode(raw)
    del raw
    src = source.strip()
    if kind == "auto":
        # A Day Book export carries <VOUCHER> blocks; a masters export does not.
        kind = "vouchers" if "<VOUCHER " in text else "ledgers"

    if kind == "ledgers":
        # Tally's balances are for its current period; default to the
        # financial year (1 April) that today falls in.
        if period_start is None:
            t = date.today()
            period_start = date(t.year if t.month >= 4 else t.year - 1, 4, 1)
        rows = parse_book_ledgers(text)
        if not rows:
            raise HTTPException(status_code=422, detail="No ledgers found in that file. In Tally use Export > Masters (All Masters) as XML.")
        existing = {r.name: r for r in db.query(TallyBookLedger).filter(
            TallyBookLedger.company_id == company_id, TallyBookLedger.source == src).all()}
        created = updated = 0
        for r in rows:
            cur = existing.get(r.name)
            if cur is None:
                db.add(TallyBookLedger(
                    company_id=company_id, source=src, name=r.name, parent=r.parent,
                    primary_group=r.primary_group, nature=r.nature, period_start=period_start,
                    opening_balance=r.opening_balance, closing_balance=r.closing_balance,
                    gstin=r.gstin, pan=r.pan,
                ))
                created += 1
            else:
                cur.parent, cur.primary_group, cur.nature = r.parent, r.primary_group, r.nature
                cur.opening_balance, cur.closing_balance = r.opening_balance, r.closing_balance
                cur.gstin, cur.pan = r.gstin, r.pan
                cur.period_start = period_start
                cur.updated_at = datetime.utcnow()
                updated += 1
        db.commit()
        # The same export also carries retention, deposit and FDR ledgers:
        # keep the Retention & Deposits register in step with it.
        held_created = held_updated = 0
        try:
            from app.routers.tally import apply_held_balances
            from app.tally_import import parse_held_balances
            hc, hu, _, _ = apply_held_balances(db, company_id, src, parse_held_balances(text), False)
            held_created, held_updated = hc, hu
        except Exception:
            db.rollback()
        return {"kind": kind, "source": src, "ledgers": len(rows), "created": created, "updated": updated,
                "retention_created": held_created, "retention_updated": held_updated}

    vouchers = parse_book_vouchers(text)
    del text
    if not vouchers:
        raise HTTPException(status_code=422, detail="No vouchers found in that file. In Tally open Day Book, pick the period, and Export as XML.")
    created = replaced = 0
    for i in range(0, len(vouchers), 500):
        chunk = vouchers[i:i + 500]
        guids = [v.guid for v in chunk]
        old = db.query(TallyBookVoucher.id).filter(
            TallyBookVoucher.company_id == company_id, TallyBookVoucher.source == src,
            TallyBookVoucher.guid.in_(guids)).all()
        old_ids = [o[0] for o in old]
        if old_ids:
            db.query(TallyBookEntry).filter(TallyBookEntry.voucher_id.in_(old_ids)).delete(synchronize_session=False)
            db.query(TallyBookVoucher).filter(TallyBookVoucher.id.in_(old_ids)).delete(synchronize_session=False)
            replaced += len(old_ids)
        vrows, erows = [], []
        for v in chunk:
            vid = uuid.uuid4()
            vrows.append({
                "id": vid, "company_id": company_id, "source": src, "guid": v.guid,
                "voucher_date": datetime.strptime(v.date, "%Y%m%d").date(),
                "voucher_type": v.voucher_type or None, "voucher_number": v.voucher_number or None,
                "party": v.party or None, "narration": v.narration or None, "reference": v.reference or None,
                "amount": v.amount, "items": json.dumps(v.items) if v.items else None, "cancelled": v.cancelled,
            })
            for ledger, amt in v.entries:
                erows.append({"id": uuid.uuid4(), "voucher_id": vid, "company_id": company_id,
                              "source": src, "ledger": ledger, "amount": amt})
        db.bulk_insert_mappings(TallyBookVoucher, vrows)
        db.bulk_insert_mappings(TallyBookEntry, erows)
        db.commit()
        created += len(chunk)
    created -= replaced
    dates = [v.date for v in vouchers]
    return {"kind": kind, "source": src, "vouchers": len(vouchers), "created": created, "replaced": replaced,
            "from": min(dates), "to": max(dates)}


@router.get("/summary")
def books_summary(company_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    get_company_membership(db, current_user, company_id)
    require_module_view(db, current_user, company_id, "finance")
    out: dict = {}
    for src, n, upd in db.query(TallyBookLedger.source, func.count(TallyBookLedger.id), func.max(TallyBookLedger.updated_at)).filter(
            TallyBookLedger.company_id == company_id).group_by(TallyBookLedger.source).all():
        out.setdefault(src, {"source": src})
        out[src].update({"ledgers": n, "ledgers_updated": upd.isoformat() if upd else None})
    for src, n, lo, hi in db.query(TallyBookVoucher.source, func.count(TallyBookVoucher.id), func.min(TallyBookVoucher.voucher_date), func.max(TallyBookVoucher.voucher_date)).filter(
            TallyBookVoucher.company_id == company_id).group_by(TallyBookVoucher.source).all():
        out.setdefault(src, {"source": src})
        out[src].update({"vouchers": n, "first_date": lo.isoformat() if lo else None, "last_date": hi.isoformat() if hi else None})
    types: dict = {}
    for src, vt in db.query(TallyBookVoucher.source, TallyBookVoucher.voucher_type).filter(
            TallyBookVoucher.company_id == company_id).distinct().all():
        if vt:
            types.setdefault(src, []).append(vt)
    for src, row in out.items():
        row.setdefault("ledgers", 0)
        row.setdefault("vouchers", 0)
        row["voucher_types"] = sorted(types.get(src, []))
    return sorted(out.values(), key=lambda r: r["source"])


@router.get("/ledgers")
def books_ledgers(company_id: uuid.UUID, source: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Every ledger of one Tally company, for the trial balance."""
    get_company_membership(db, current_user, company_id)
    require_module_view(db, current_user, company_id, "finance")
    rows = db.query(TallyBookLedger).filter(TallyBookLedger.company_id == company_id, TallyBookLedger.source == source).all()
    return [{
        "name": r.name, "parent": r.parent, "primary_group": r.primary_group, "nature": r.nature,
        "period_start": r.period_start.isoformat() if r.period_start else None,
        "opening_balance": float(r.opening_balance or 0), "closing_balance": float(r.closing_balance or 0),
        "gstin": r.gstin, "pan": r.pan,
    } for r in rows]


def _entries_for(db: Session, voucher_ids):
    by: dict = {}
    if voucher_ids:
        for e in db.query(TallyBookEntry).filter(TallyBookEntry.voucher_id.in_(voucher_ids)).all():
            by.setdefault(e.voucher_id, []).append({"ledger": e.ledger, "amount": float(e.amount)})
    return by


def _vrow(v: TallyBookVoucher, entries) -> dict:
    return {
        "id": str(v.id), "date": v.voucher_date.isoformat(), "voucher_type": v.voucher_type,
        "voucher_number": v.voucher_number, "party": v.party, "narration": v.narration,
        "reference": v.reference, "amount": float(v.amount or 0), "cancelled": bool(v.cancelled),
        "items": json.loads(v.items) if v.items else [], "entries": entries.get(v.id, []),
    }


@router.get("/daybook")
def books_daybook(
    response: Response,
    company_id: uuid.UUID, source: str,
    date_from: Optional[date] = None, date_to: Optional[date] = None,
    voucher_type: Optional[str] = None, q: Optional[str] = Query(None, max_length=100),
    offset: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=500),
    sort: str = Query("date", pattern="^(date|type|number|party|amount)$"),
    direction: str = Query("desc", pattern="^(asc|desc)$"),
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    get_company_membership(db, current_user, company_id)
    require_module_view(db, current_user, company_id, "finance")
    qry = db.query(TallyBookVoucher).filter(TallyBookVoucher.company_id == company_id, TallyBookVoucher.source == source)
    if date_from:
        qry = qry.filter(TallyBookVoucher.voucher_date >= date_from)
    if date_to:
        qry = qry.filter(TallyBookVoucher.voucher_date <= date_to)
    if voucher_type:
        qry = qry.filter(TallyBookVoucher.voucher_type == voucher_type)
    if q and q.strip():
        like = f"%{q.strip()}%"
        qry = qry.filter(or_(TallyBookVoucher.party.ilike(like), TallyBookVoucher.narration.ilike(like),
                             TallyBookVoucher.voucher_number.ilike(like), TallyBookVoucher.reference.ilike(like)))
    total = qry.count()
    col = {"date": TallyBookVoucher.voucher_date, "type": TallyBookVoucher.voucher_type, "number": TallyBookVoucher.voucher_number,
           "party": TallyBookVoucher.party, "amount": TallyBookVoucher.amount}[sort]
    first = col.asc().nulls_last() if direction == "asc" else col.desc().nulls_last()
    rows = qry.order_by(first, TallyBookVoucher.voucher_date.desc(), TallyBookVoucher.voucher_number.desc(), TallyBookVoucher.id).offset(offset).limit(limit).all()
    ents = _entries_for(db, [v.id for v in rows])
    response.headers["X-Total-Count"] = str(total)
    return [_vrow(v, ents) for v in rows]


@router.get("/ledger")
def books_ledger(
    company_id: uuid.UUID, source: str, name: str,
    date_from: Optional[date] = None, date_to: Optional[date] = None,
    offset: int = Query(0, ge=0), limit: int = Query(200, ge=1, le=1000),
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    """One ledger's lines with a running balance (Tally sign: negative = debit)."""
    get_company_membership(db, current_user, company_id)
    require_module_view(db, current_user, company_id, "finance")
    led = db.query(TallyBookLedger).filter(TallyBookLedger.company_id == company_id, TallyBookLedger.source == source,
                                           TallyBookLedger.name == name).first()
    base = db.query(TallyBookEntry, TallyBookVoucher).join(TallyBookVoucher, TallyBookVoucher.id == TallyBookEntry.voucher_id).filter(
        TallyBookEntry.company_id == company_id, TallyBookEntry.source == source, TallyBookEntry.ledger == name,
        TallyBookVoucher.cancelled.is_(False))
    # Opening balance on date_from. Tally's opening is on period_start (1 Apr
    # of its current year). Balance-sheet ledgers carry forward across years,
    # so walk from period_start to date_from. Income/expense ledgers restart
    # at zero each financial year.
    def _sum(lo, hi):
        q = base
        if lo is not None:
            q = q.filter(TallyBookVoucher.voucher_date >= lo)
        if hi is not None:
            q = q.filter(TallyBookVoucher.voucher_date < hi)
        return float(q.with_entities(func.coalesce(func.sum(TallyBookEntry.amount), 0)).scalar() or 0)

    pstart = led.period_start if led and led.period_start else None
    tally_open = float(led.opening_balance or 0) if led else 0.0
    if date_from is None:
        date_from = pstart or base.with_entities(func.min(TallyBookVoucher.voucher_date)).scalar() or date.today()
    is_pl = bool(led and led.nature in ("Income", "Expenses"))
    if is_pl:
        fy = date(date_from.year if date_from.month >= 4 else date_from.year - 1, 4, 1)
        opening = _sum(fy, date_from)
    elif pstart is None:
        opening = tally_open + _sum(None, date_from)
    elif date_from >= pstart:
        opening = tally_open + _sum(pstart, date_from)
    else:
        opening = tally_open - _sum(date_from, pstart)
    base = base.filter(TallyBookVoucher.voucher_date >= date_from)
    if date_to:
        base = base.filter(TallyBookVoucher.voucher_date <= date_to)
    total = base.count()
    ordered = base.order_by(TallyBookVoucher.voucher_date, TallyBookVoucher.voucher_number, TallyBookVoucher.id)
    if offset:
        before = ordered.with_entities(TallyBookEntry.amount).limit(offset).all()
        opening_page = opening + sum(float(a[0]) for a in before)
    else:
        opening_page = opening
    rows = ordered.offset(offset).limit(limit).all()
    run = opening_page
    lines = []
    for e, v in rows:
        run += float(e.amount)
        lines.append({"date": v.voucher_date.isoformat(), "voucher_type": v.voucher_type, "voucher_number": v.voucher_number,
                      "party": v.party, "narration": v.narration, "amount": float(e.amount), "balance": round(run, 2),
                      "voucher_id": str(v.id)})
    return {
        "ledger": name, "parent": led.parent if led else None, "primary_group": led.primary_group if led else None,
        "nature": led.nature if led else None, "date_from": date_from.isoformat(),
        "opening_balance": round(opening, 2), "page_opening": round(opening_page, 2),
        "closing_balance": float(led.closing_balance or 0) if led else None,
        "total": total, "lines": lines,
    }
