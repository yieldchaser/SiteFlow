"""Apply money that was waiting for a bill to be approved.

A receipt or payment is set against open bills when it is recorded, but only
against approved ones. Money recorded before its bill was approved was left
unsettled, and approving the bill later did nothing with it: the client bill
said "not received" for ever although the money had come in.
"""
import uuid

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.constants import EXPENSE_INVOICE_TYPES, REVENUE_INVOICE_TYPES
from app.models import Bill, Payment, PaymentSettlement

MONEY_EPSILON = 0.01


def settle_waiting_payments(db: Session, bill: Bill) -> None:
    """Set unsettled payments of the same party and site against ``bill``.

    Uses the same scope a new payment uses: a payment naming a party only pays
    that party's bills, one naming a site only pays that site's bills. Oldest
    money first. The caller commits.
    """
    if (bill.status or "") in ("Paid", "Cancelled"):
        return
    if (bill.approval_flag or "").lower() not in ("approved", "auto_approved"):
        return
    if bill.invoice_type in REVENUE_INVOICE_TYPES:
        direction = "in"
    elif bill.invoice_type in EXPENSE_INVOICE_TYPES:
        direction = "out"
    else:
        return

    q = db.query(Payment).filter(
        Payment.company_id == bill.company_id,
        Payment.payment_type == direction,
        Payment.unsettled_amount > 0,
        or_(Payment.party_company_user_id.is_(None), Payment.party_company_user_id == bill.party_company_user_id),
        or_(Payment.project_id.is_(None), Payment.project_id == bill.project_id),
    )
    for payment in q.order_by(Payment.payment_date.asc(), Payment.created_at.asc()).all():
        remaining = float(bill.total_payable) - float(bill.paid_amount or 0)
        if remaining <= MONEY_EPSILON:
            break
        settled = min(float(payment.unsettled_amount), remaining)
        if settled <= 0:
            continue
        bill.paid_amount = float(bill.paid_amount or 0) + settled
        payment.unsettled_amount = float(payment.unsettled_amount) - settled
        db.add(PaymentSettlement(id=uuid.uuid4(), payment_id=payment.id, bill_id=bill.id, settled_amount=settled))
        db.add(payment)
    if float(bill.paid_amount or 0) >= float(bill.total_payable) - MONEY_EPSILON:
        bill.status = "Paid"
    elif float(bill.paid_amount or 0) > 0:
        bill.status = "Partially Paid"
    db.add(bill)
