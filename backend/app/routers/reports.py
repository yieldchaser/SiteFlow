# -*- coding: utf-8 -*-
"""
Phase 11 — Client Portal & PDF Progress Reports Router
"""

import json
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from app.equipment_cost import deployment_hours, logged_hours_by_deployment
from decimal import Decimal
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, status, Query
from fastapi.responses import FileResponse
from sqlalchemy import func, or_
from sqlalchemy.orm import Session
from pydantic import BaseModel
from app import payroll_scope
from app.database import get_db

# Anchor the PDF store to the repo's backend/static/reports directory so writes
# and reads stay consistent regardless of the process's current working dir.
REPORTS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "static", "reports")
from app.auth import get_current_user, verify_project_access, get_company_membership, require_permission
from app.constants import (
    EXPENSE_INVOICE_TYPES,
    REVENUE_INVOICE_TYPES,
    is_expense_invoice_type,
    is_revenue_invoice_type,
    is_settlement_invoice_type,
    is_settlement_money_in,
)
from app.project_health import budget_total, health_label, project_health
from app.models import (
    ClientReport, Project, ProjectParty, Task, Bill, WorkOrder, WorkOrderItem,
    MaterialIndent, MaterialIndentItem, PurchaseOrder, SiteInspection, NCR, MaterialTestResult,
    DailyProgressReport, PurchaseOrderItem, WarehouseInventory,
    StaffEmployee, AttendanceLog, PayrollRun, PayrollLineItem,
    PaymentRequest, Payment, PaymentSettlement,
    ProductionBatch, ProductionBatchMaterial,
    ProductionRecipeMaterial,
    CRMQuotation, CRMQuotationItem, CRMLead, CompanyTeam, User,
    BOQItem, BOQDocument, MaterialTransaction, GRNItem, GoodsReceiptNote,
    DebitNote, CreditNote, BankAccount, TransactionDeduction,
    Company, CompanyBranch, PdfTemplate,
    QualityChecklist, Equipment, EquipmentDeployment, EquipmentDailyLog, FuelLog, MaintenanceSchedule,
    LibraryParty, LibraryCostCode, LibraryMaterial, LibraryRate,
    Todo, MusterRoll, FaceRecognitionLog
)
from app.utils.pdf_generator import generate_client_report_pdf
from app.utils.document_pdf import resolve_supplier_tax_details
from app.party_names import resolve_party_name, resolve_party_names_batch

router = APIRouter(prefix="/reports", tags=["Client Reports Portal"], dependencies=[Depends(get_current_user)])

logger = logging.getLogger(__name__)


class _ReportFailed:
    """Sentinel a guarded handler returns after logging an unexpected
    exception. Lets get_report_data tell the caller the report crashed
    instead of publishing an empty result as genuine data (R2-076, R2-312,
    R2-560). Truthy on purpose so ``handler(...) or []`` cannot silently
    flatten it into an empty list."""

    __slots__ = ()

    def __bool__(self) -> bool:
        return True


_REPORT_FAILED = _ReportFailed()


# ─── Schemas ─────────────────────────────────────────────────────────────────

class ReportCreate(BaseModel):
    report_name: str
    summary_markdown: Optional[str] = None


class ReportResponse(BaseModel):
    id: uuid.UUID
    project_id: uuid.UUID
    report_name: str
    report_date: datetime
    summary_markdown: Optional[str]
    pdf_url: Optional[str]
    generated_by: Optional[uuid.UUID] = None
    is_approved: bool
    approved_by: Optional[uuid.UUID] = None
    approved_at: Optional[datetime] = None
    created_at: datetime

    class Config:
        from_attributes = True


# ─── Endpoints ───────────────────────────────────────────────────────────────

def _render_client_report_pdf(db: Session, report_name: str, summary_markdown: Optional[str], project: Project, report_date: Optional[datetime] = None) -> bytes:
    # 1. Query Timeline Progress
    project_tasks = db.query(Task).filter(Task.project_id == project.id).all()
    tasks_total = len(project_tasks)
    tasks_completed = sum(1 for t in project_tasks if t.status == "completed")
    tasks_active = sum(1 for t in project_tasks if t.status == "in_progress")
    avg_task_progress = (sum(float(t.progress or 0) for t in project_tasks) / tasks_total) if tasks_total > 0 else 0.0
    tasks_completion_pct = int(avg_task_progress)

    # 2. Query Billing & Financials
    billing_wo_count = db.query(WorkOrder).filter(WorkOrder.project_id == project.id).count()
    subcon_bills = db.query(Bill).filter(Bill.project_id == project.id, Bill.invoice_type == "subcon", Bill.status != "Cancelled").all()
    approved_subcon_bills = [b for b in subcon_bills if b.approval_flag and b.approval_flag.lower() in ("approved", "auto_approved")]
    billing_ra_count = len(approved_subcon_bills)
    total_certified = sum(b.total_payable for b in approved_subcon_bills)
    billing_certified_net = f"{total_certified:.2f}"

    # 3. Query Procurement
    procurement_indents = db.query(MaterialIndent).filter(MaterialIndent.project_id == project.id).count()
    procurement_pos = db.query(PurchaseOrder).filter(PurchaseOrder.project_id == project.id).count()

    # 4. Query Quality Control
    quality_inspections = db.query(SiteInspection).filter(SiteInspection.project_id == project.id).count()
    quality_ncr_open = db.query(NCR).filter(NCR.project_id == project.id, NCR.status == "open").count()
    quality_ncr_closed = db.query(NCR).filter(NCR.project_id == project.id, NCR.status == "closed").count()
    quality_tests = db.query(MaterialTestResult).filter(MaterialTestResult.project_id == project.id).all()
    quality_tests_total = len(quality_tests)
    quality_tests_assessed = [t for t in quality_tests if t.is_pass is not None]
    quality_tests_unassessed = quality_tests_total - len(quality_tests_assessed)
    quality_tests_pass_count = sum(1 for t in quality_tests_assessed if t.is_pass)
    quality_tests_pass_rate = int((quality_tests_pass_count / len(quality_tests_assessed)) * 100) if quality_tests_assessed else None

    metrics = {
        "tasks_total": tasks_total,
        "tasks_completed": tasks_completed,
        "tasks_active": tasks_active,
        "tasks_completion_pct": tasks_completion_pct,
        "billing_wo_count": billing_wo_count,
        "billing_ra_count": billing_ra_count,
        "billing_certified_net": billing_certified_net,
        "procurement_indents": procurement_indents,
        "procurement_pos": procurement_pos,
        "quality_inspections": quality_inspections,
        "quality_ncr_open": quality_ncr_open,
        "quality_ncr_closed": quality_ncr_closed,
        "quality_tests_total": quality_tests_total,
        "quality_tests_pass_count": quality_tests_pass_count,
        "quality_tests_unassessed": quality_tests_unassessed,
        "quality_tests_pass_rate": quality_tests_pass_rate,
    }

    # 5. Resolve PDF Template settings (Settings -> Document & Fields -> PDF Template)
    company_name = ""
    custom_banner = None
    company = _get(db, Company, project.company_id)
    if company:
        if company.document_company_name_display == "branch" and project.branch_id:
            branch = _get(db, CompanyBranch, project.branch_id)
            company_name = branch.branch_name if branch else company.name
        else:
            company_name = company.name

        if company.custom_pdf_template_enabled:
            template = (
                db.query(PdfTemplate)
                .filter(PdfTemplate.company_id == company.id, PdfTemplate.is_default == True)  # noqa: E712
                .first()
                or db.query(PdfTemplate)
                .filter(PdfTemplate.company_id == company.id)
                .order_by(PdfTemplate.created_at.desc())
                .first()
            )
            if template and template.content:
                custom_banner = template.content

    # 6. Generate PDF stream
    from app.utils.document_pdf import load_branding_assets
    return generate_client_report_pdf(
        report_name,
        summary_markdown or "",
        metrics,
        company_name=company_name,
        custom_banner=custom_banner,
        branding=load_branding_assets(db, project.company_id),
        supplier_lines=resolve_supplier_tax_details(db, project.company_id, project),
        details=[
            f"Project: {project.name}" + (f" ({project.code})" if getattr(project, "code", None) else ""),
            *([f"Client: {project.client_name}"] if getattr(project, "client_name", None) else []),
            # The date the report was made, not the day a lost file is re-drawn.
            f"Report Date: {_as_ist(report_date).strftime('%d %b %Y')}",
        ],
    )


def _as_ist(when: Optional[datetime] = None) -> datetime:
    ist = timezone(timedelta(hours=5, minutes=30))
    if when is None:
        return datetime.now(ist)
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)  # stored naive UTC
    return when.astimezone(ist)


@router.post("/generate/{project_id}", response_model=ReportResponse, status_code=status.HTTP_201_CREATED)
@router.post("/{project_id}/generate", response_model=ReportResponse, status_code=status.HTTP_201_CREATED)
def create_report(
    project_id: uuid.UUID,
    payload: ReportCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _: None = Depends(verify_project_access)
):
    project = _get(db, Project, project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    get_company_membership(db, current_user, project.company_id)
    require_permission(db, current_user, project.company_id, "reports:create")

    report_id = uuid.uuid4()
    pdf_bytes = _render_client_report_pdf(db, payload.report_name, payload.summary_markdown, project)

    # Save PDF to static files directory (absolute, CWD-independent)
    reports_dir = REPORTS_DIR
    os.makedirs(reports_dir, exist_ok=True)
    pdf_filename = f"{report_id}.pdf"
    pdf_path = os.path.join(reports_dir, pdf_filename)

    with open(pdf_path, "wb") as f:
        f.write(pdf_bytes)

    # Create report record in database
    db_report = ClientReport(
        id=report_id,
        project_id=project_id,
        report_name=payload.report_name,
        report_date=datetime.utcnow(),
        summary_markdown=payload.summary_markdown,
        pdf_url=f"/static/reports/{pdf_filename}",
        generated_by=current_user.id,
        is_approved=False
    )
    db.add(db_report)
    db.commit()
    db.refresh(db_report)

    return db_report


@router.get("/{project_id}", response_model=List[ReportResponse])
def list_reports(project_id: uuid.UUID, db: Session = Depends(get_db), _: None = Depends(verify_project_access)):
    return db.query(ClientReport).filter(
        ClientReport.project_id == project_id
    ).order_by(ClientReport.report_date.desc()).all()


@router.patch("/{report_id}/approve", response_model=ReportResponse)
def approve_report(report_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    report = _get(db, ClientReport, report_id)
    if not report:
        raise HTTPException(status_code=404, detail="Report not found")
    project = _get(db, Project, report.project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    get_company_membership(db, current_user, project.company_id)
    require_permission(db, current_user, project.company_id, "reports:approve")

    # R2-286(b): the approver must be someone other than the user who
    # generated the report. Legacy rows with a null generated_by keep the
    # old behavior (creator unknown, cannot be compared).
    if report.generated_by is not None and report.generated_by == current_user.id:
        raise HTTPException(
            status_code=403,
            detail="You cannot approve a report you generated",
        )

    report.is_approved = True
    report.approved_by = current_user.id
    report.approved_at = datetime.utcnow()
    db.commit()
    db.refresh(report)
    return report


@router.get("/{report_id}/download")
def download_report(report_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    report = _get(db, ClientReport, report_id)
    if not report:
        raise HTTPException(status_code=404, detail="Report not found")
    project = _get(db, Project, report.project_id)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    # Tenant check: the report's project belongs to a company the caller is a member of.
    get_company_membership(db, current_user, project.company_id)

    # Cached on disk by id; downloaded under a name a person can find later.
    from app.utils.document_pdf import pdf_filename as _pdf_name
    pdf_path = os.path.join(REPORTS_DIR, f"{report.id}.pdf")
    pdf_filename = _pdf_name(project.code or project.name, report.report_name or "Report")

    if os.path.exists(pdf_path):
        return FileResponse(pdf_path, media_type="application/pdf", filename=pdf_filename)

    # R2-758: Render PDF on demand when container restart/deploy wipes ephemeral disk
    pdf_bytes = _render_client_report_pdf(db, report.report_name, report.summary_markdown, project, report.report_date)
    try:
        os.makedirs(REPORTS_DIR, exist_ok=True)
        with open(pdf_path, "wb") as f:
            f.write(pdf_bytes)
    except Exception:
        pass

    from fastapi import Response
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{pdf_filename}"'},
    )

# Read-only, defensive endpoint that returns real aggregated rows keyed by the
# EXACT column-header strings defined in the frontend report definitions:
#   frontend/src/app/c/[company_id]/reports/[slug]/page.tsx  (REPORT_METADATA)
#   frontend/src/app/c/[company_id]/reports/page.tsx        (exportSchemas)
#
# A slug with no handler 404s; a company/project id that does not parse
# fails 422 naming the parameter (R2-324). A slug whose handler raises is
# logged with its full traceback and returned as rows: [] PLUS a non-empty
# top-level "errors" list, so a crashed report never masquerades as a
# genuinely empty one (R2-076, R2-312, R2-560).
#
# Registered on the existing `router` (prefix "/reports") which main.py mounts
# under "/apis/v3", yielding the full path "/apis/v3/reports/data/{slug}".

class ReportDataResponse(BaseModel):
    slug: str
    rows: List[dict]
    generated_at: str
    errors: List[str] = []
    # False when a month was asked for but the report has no business date to
    # filter on (master lists such as parties or employees), so it is all-time.
    period_applied: Optional[bool] = None


# Columns that say when a row happened. Created/Due/Expiry/Start/End dates are
# left out: a party list filtered by the month a party was keyed in, or a bill
# by its due date, is not what "Report Period" means.
_PERIOD_SKIP = ("created", "creation", "due", "expiry", "start", "end", "tax")


def _period_key(rows: List[dict]) -> Optional[str]:
    for key in rows[0].keys():
        if key == "Month":
            return key
        low = key.lower()
        if "date" in low and not any(w in low for w in _PERIOD_SKIP):
            return key
    return None


def _get(db: Session, model, ident):
    """Primary-key lookup through the session identity map, so a report that
    names the same project on 5,000 rows asks the database once, not 5,000
    times. That per-row query is what timed big reports out."""
    if ident is None or ident == "":
        return None
    if isinstance(ident, str):
        try:
            ident = uuid.UUID(ident)
        except ValueError:
            return None
    return db.get(model, ident)


def _status_hours(status) -> float:
    s = (status or "").strip().lower()
    if s.startswith("half"):
        return 4.0
    if s.startswith("present") or s in ("late", "on duty", "work from home", "wfh"):
        return 8.0
    return 0.0


def _clean(v):
    if v is None:
        return ""
    if isinstance(v, Decimal):
        return float(v)
    if isinstance(v, float):
        # Sums of floats leave noise like 6981744.999999999 in a rupee cell.
        return round(v, 4)
    if isinstance(v, uuid.UUID):
        return str(v)
    if isinstance(v, datetime):
        return v.isoformat()
    return v


def _mask_aadhaar(v: Optional[str]) -> str:
    """Mask Aadhaar numbers to 'XXXX XXXX 1234' format for exports & reports."""
    if not v:
        return ""
    clean = "".join(str(v).split())
    if len(clean) < 4:
        return f"XXXX XXXX {clean}" if clean else ""
    return f"XXXX XXXX {clean[-4:]}"


def _project_ids_for_company(db: Session, cid: uuid.UUID):
    # R2-324: this used to swallow every failure to [], which builders read
    # as "company has no projects", rendering a database error as a genuinely
    # empty company. Let the exception propagate instead: it reaches a guarded
    # handler or the dispatcher wrapper, both of which log the traceback and
    # surface the top-level errors marker (R2-076 mechanism).
    return [p.id for p in db.query(Project.id).filter(Project.company_id == cid).all()]


def _rep_dpr(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    proj_ids = _project_ids_for_company(db, cid)
    if not proj_ids:
        return []
    q = db.query(DailyProgressReport).filter(DailyProgressReport.project_id.in_(proj_ids))
    if pid:
        q = q.filter(DailyProgressReport.project_id == pid)
    rows = []
    for d in q.order_by(DailyProgressReport.dpr_date.desc()).all():
        proj = _get(db, Project, d.project_id)
        task_name = ""
        if d.task_id:
            t = _get(db, Task, d.task_id)
            if t:
                task_name = t.name
        mats = d.materials_consumed or []
        mat_str = "; ".join(
            f"{m.get('material_name', '')}: {m.get('quantity', '')} {m.get('unit', '')}"
            for m in mats if isinstance(m, dict)
        )
        rows.append({
            "Project Name": proj.name if proj else "",
            "DPR Date": _clean(d.dpr_date),
            "Task Name": task_name,
            "Progress Qty": _clean(d.executed_qty),
            "Workers Count": _clean(d.workers_deployed),
            "Material Used": mat_str,
        })
    return rows


def _rep_task_report(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    proj_ids = _project_ids_for_company(db, cid)
    if not proj_ids:
        return []
    q = db.query(Task).filter(Task.project_id.in_(proj_ids))
    if pid:
        q = q.filter(Task.project_id == pid)
    rows = []
    for t in q.all():
        proj = _get(db, Project, t.project_id)
        rows.append({
            "Project Name": proj.name if proj else "",
            "Task Name": t.name,
            "Start Date": _clean(t.start_date),
            "End Date": _clean(t.end_date),
        })
    return rows


def _cancelled_grns(db: Session):
    """GRN ids cancelled after receipt: a cancelled GRN keeps its rows and gets
    a grn_cancellation stock entry pointing at it. Its goods were not received."""
    return db.query(MaterialTransaction.source_ref_id).filter(
        MaterialTransaction.type == "grn_cancellation",
        MaterialTransaction.source_ref_id.isnot(None),
    )


def _rep_po_item(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    q = db.query(PurchaseOrderItem).join(PurchaseOrder, PurchaseOrderItem.po_id == PurchaseOrder.id)
    q = q.filter(PurchaseOrder.company_id == cid)
    if pid:
        q = q.filter(PurchaseOrder.project_id == pid)
    rows = []
    for it in q.all():
        po = _get(db, PurchaseOrder, it.po_id)
        proj = _get(db, Project, po.project_id) if po and po.project_id else None
        received_qty = 0.0
        for gi in db.query(GRNItem).join(GoodsReceiptNote).filter(
            GoodsReceiptNote.po_id == it.po_id,
            GRNItem.po_item_id == it.id,
            GoodsReceiptNote.id.notin_(_cancelled_grns(db)),
        ).all():
            received_qty += float(gi.received_qty)
        ordered_qty = float(it.quantity)
        if received_qty >= ordered_qty:
            item_status = "received"
        elif received_qty > 0.0:
            item_status = "partial"
        else:
            item_status = "pending"
        rows.append({
            "PO Date": _clean(po.po_date) if po else "",
            "PO Number": po.po_number if po else "",
            "Project Name": proj.name if proj else "",
            "Material Name": it.material_name,
            "Unit": it.unit,
            "Unit Price": _clean(it.rate),
            "PO Qty": _clean(it.quantity),
            "PO Received Qty": _clean(received_qty),
            "PO Pending Qty": _clean(max(0.0, ordered_qty - received_qty)),
            "Item Status": item_status,
            "Approval Status": po.approval_flag if po else "",
        })
    return rows


def _rep_po_summary(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    q = db.query(PurchaseOrder).filter(PurchaseOrder.company_id == cid)
    if pid:
        q = q.filter(PurchaseOrder.project_id == pid)
    rows = []
    for po in q.order_by(PurchaseOrder.po_date.desc()).all():
        items = db.query(PurchaseOrderItem).filter(PurchaseOrderItem.po_id == po.id).all()
        material = ", ".join(i.material_name for i in items)
        proj = _get(db, Project, po.project_id)
        rows.append({
            "Project Name": proj.name if proj else "",
            "PO Creation Date": _clean(po.created_at),
            "PO Date": _clean(po.po_date),
            "PO Number": po.po_number,
            "Material": material,
            "Amount": _clean(po.gross_amount),
            "Tax Amount": _clean(po.tax_amount),
            "Total Amount": _clean(po.total_amount),
            "Approval Status": po.approval_flag,
        })
    return rows


def _rep_material_stock(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    proj_ids = _project_ids_for_company(db, cid)
    if not proj_ids:
        return []
    q = db.query(WarehouseInventory).filter(WarehouseInventory.project_id.in_(proj_ids))
    if pid:
        q = q.filter(WarehouseInventory.project_id == pid)
    rows = []
    for w in q.all():
        proj = _get(db, Project, w.project_id)
        rows.append({
            "Project Name": proj.name if proj else "",
            "Material Name": w.material_name,
            "Unit": w.unit,
            "Available Stock": _clean(w.on_hand_qty),
        })
    return rows


def _rep_production_material(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    q = db.query(ProductionBatchMaterial).join(ProductionBatch, ProductionBatchMaterial.batch_id == ProductionBatch.id)
    q = q.filter(ProductionBatch.company_id == cid)
    if pid:
        q = q.filter(ProductionBatch.project_id == pid)
    rows = []
    for bm in q.all():
        batch = _get(db, ProductionBatch, bm.batch_id)
        proj = _get(db, Project, batch.project_id) if batch and batch.project_id else None
        raw_str = ""
        if batch and batch.recipe_id:
            raw = db.query(ProductionRecipeMaterial).filter(
                ProductionRecipeMaterial.recipe_id == batch.recipe_id
            ).all()
            raw_str = ", ".join(r.material_name for r in raw)
        rows.append({
            "Project Name": proj.name if proj else "",
            "Production Material": bm.material_name,
            "Unit": bm.unit,
            "Quantity": _clean(bm.actual_qty),
            "Production Date": _clean(batch.started_at) if batch else "",
            "Raw Material Consumed": raw_str,
            "Notes": batch.notes if batch and batch.notes else "",
        })
    return rows


def _rep_attendance_salary(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    q = db.query(StaffEmployee).filter(StaffEmployee.company_id == cid)
    if pid:
        q = q.filter(StaffEmployee.project_id == pid)
    rows = []
    for emp in q.all():
        proj = _get(db, Project, emp.project_id) if emp.project_id else None
        # R2-325: count days present the way payroll pays for them: both
        # punch-in statuses as a full day and a muster half day as half.
        # Counting only "Present" reported off-site days and half days as
        # absences next to a payslip that paid for them.
        statuses = db.query(AttendanceLog.status).filter(
            AttendanceLog.employee_id == emp.id,
            AttendanceLog.status.in_(["Present", "Present (Off-Site)", "Half Day"])
        ).all()
        present = sum(0.5 if st == "Half Day" else 1 for (st,) in statuses)
        net = ""
        pl = db.query(PayrollLineItem).join(PayrollRun, PayrollLineItem.payroll_run_id == PayrollRun.id).filter(
            PayrollLineItem.employee_id == emp.id
        )
        if pid:
            pl = payroll_scope.for_project(pl, pid)
        pli = pl.order_by(PayrollRun.run_date.desc()).first()
        if pli:
            net = _clean(pli.net_payable)
        rows.append({
            "Party Name": emp.name,
            "Project Name": proj.name if proj else "",
            "Designation": emp.designation or "",
            "Total Present Days": present,
            "Net Payable (INR)": net,
        })
    return rows


def _payment_direction(value) -> str:
    """'in'/'out' are storage words; a report reads Received / Paid."""
    return {"in": "Received", "out": "Paid"}.get(str(value or "").lower(), value or "")


def _rep_company_payments(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    q = db.query(Payment).filter(Payment.company_id == cid)
    if pid:
        q = q.filter(Payment.project_id == pid)
    rows = []
    for p in q.order_by(Payment.payment_date.desc()).all():
        proj = _get(db, Project, p.project_id) if p.project_id else None
        net = ""
        try:
            if p.amount is not None and p.unsettled_amount is not None:
                net = float(p.amount) - float(p.unsettled_amount)
        except Exception:
            net = ""
        rows.append({
            "Project Name": proj.name if proj else "",
            "Amount": _clean(p.amount),
            "Unsettled Amount": _clean(p.unsettled_amount),
            "Net Amount": net,
            "Remark": p.description or "",
            "Payment Type": _payment_direction(p.payment_type),
            "Payment Mode": p.payment_method,
            "Account Name": p.account_name or "",
            "Cost Code": p.cost_code or "",
            "Sub Cost Code": p.sub_cost_code or "",
            "Category": p.category or "",
            "Created Date": _clean(p.created_at),
            "Reference No.": p.reference_number or "",
        })
    return rows


def _rep_payment_request(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(PaymentRequest).filter(PaymentRequest.company_id == cid)
        if pid:
            q = q.filter(PaymentRequest.project_id == pid)
        rows = []
        for pr in q.all():
            proj = _get(db, Project, pr.project_id) if pr.project_id else None
            creator = ""
            if pr.party_company_user_id:
                u = _get(db, User, pr.party_company_user_id)
                if u:
                    creator = u.name
            rows.append({
                "Payment Request ID": str(pr.id),
                "Payment Request No.": str(pr.id),
                "Project Name": proj.name if proj else "",
                "Party Name": pr.party_name,
                "Amount": _clean(pr.amount),
                "Payment Date": _clean(pr.created_at),
                "Due Date": _clean(pr.due_date),
                "Creator Name": creator,
                "Request Type": pr.request_type or "",
                "Approval Status": pr.approval_status or "Pending",
                "Payment Status": pr.status,
                "Remark": pr.details or "",
            })
        return rows
    except Exception:
        logger.exception("Report 'payment-request' failed to generate; returning empty fallback")
        return _REPORT_FAILED


# ─── Shared helpers for new report handlers ──────────────────────────────────

def _team_user_name(db: Session, company_user_id):
    # Party Library parties are login-less CompanyTeam rows; their name lives on
    # LibraryParty, so a users-only lookup printed a blank party on every report.
    try:
        return resolve_party_name(db, company_user_id, fallback="")
    except Exception:
        return ""


def _team_user_names_batch(db: Session, company_user_ids):
    try:
        return resolve_party_names_batch(db, company_user_ids, fallback="")
    except Exception:
        return {}


def _user_name(db: Session, user_id):
    if not user_id:
        return ""
    try:
        u = _get(db, User, user_id)
        if u:
            return u.name
    except Exception:
        return ""
    return ""


def _build_party_ledger(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    """Core ledger aggregation across the company's projects.

    Returns (rows, party_final_balance) where rows is the chronological list of
    party-ledger dicts and party_final_balance maps a stable party identity to
    that party's (display name, closing balance), accumulated only from that
    party's transactions (R2-313/R2-560: never the company-wide total).

    R2-314: the aggregation key is the counterparty's stable row id
    (CompanyTeam.id / StaffEmployee.id), not the resolved display name, so
    same-named parties keep separate balances and a failed name resolution no
    longer collapses unrelated rows into one fallback bucket.
    """
    proj_ids = _project_ids_for_company(db, cid)

    payments_q = db.query(Payment).filter(Payment.company_id == cid)
    # Cancelled bills and notes never happened; pending credit notes are not
    # agreed yet. All of them used to move the party's balance.
    bills_q = db.query(Bill).filter(Bill.company_id == cid, Bill.status != "Cancelled")
    debit_q = db.query(DebitNote).filter(DebitNote.company_id == cid, DebitNote.approval_flag != "cancelled")
    credit_q = db.query(CreditNote).filter(
        CreditNote.company_id == cid, CreditNote.approval_flag.notin_(("cancelled", "pending", "rejected")))
    # A draft payroll run is a working sheet, not money owed.
    salaries_q = db.query(PayrollLineItem).join(PayrollRun).filter(
        PayrollRun.company_id == cid, PayrollRun.status == "finalized")
    # Company-wide runs (no project) are the company's own salaries and
    # belong on the company ledger; filtering to project runs dropped them.
    if proj_ids:
        salaries_q = salaries_q.filter(or_(PayrollRun.project_id.in_(proj_ids), PayrollRun.project_id.is_(None)))
    else:
        salaries_q = salaries_q.filter(PayrollRun.project_id.is_(None))

    if pid:
        payments_q = payments_q.filter(Payment.project_id == pid)
        bills_q = bills_q.filter(Bill.project_id == pid)
        debit_q = debit_q.filter(DebitNote.project_id == pid)
        credit_q = credit_q.filter(CreditNote.project_id == pid)
        salaries_q = payroll_scope.for_project(salaries_q, pid)

    raw = []
    for p in payments_q.all():
        raw.append((p.payment_date, "payment", p))
    for b in bills_q.all():
        raw.append((b.invoice_date, "bill", b))
    for s in salaries_q.all():
        raw.append((s.created_at, "salary", s))
    for d in debit_q.all():
        raw.append((d.created_at, "debit", d))
    for c in credit_q.all():
        raw.append((c.created_at, "credit", c))

    raw.sort(key=lambda x: x[0] if x[0] else datetime.min)

    rows = []
    running_by_party = {}
    party_final = {}
    for dt, et, obj in raw:
        party_name = ""
        party_key = ""
        party_type = "Party"
        txn_type = ""
        debit = 0.0
        credit = 0.0
        cost_code = ""
        description = ""
        proj = None

        if et == "payment":
            is_in = obj.payment_type == "in"
            amount = float(obj.amount) if obj.amount is not None else 0.0
            # R2-314: key by the stable CompanyTeam id; only truly anonymous
            # rows (no counterparty id at all) share the fallback bucket.
            party_key = str(obj.party_company_user_id) if obj.party_company_user_id else "Walk-in Party"
            party_name = _team_user_name(db, obj.party_company_user_id) or "Walk-in Party"
            # The party's account in our books: money they pay us clears what
            # they owe (credit); money we pay them clears what we owe (debit).
            # Both used to post on the same side as the bill, so every receipt
            # added to a client's balance instead of clearing it.
            if is_in:
                txn_type = "Receipt"
                party_type = "Client"
                credit = amount
            else:
                txn_type = "Expense"
                party_type = "Vendor"
                debit = amount
            description = obj.description or ("Receipt Payment" if is_in else "Expense Payment")
            cost_code = obj.cost_code or ""
            if obj.project_id:
                proj = _get(db, Project, obj.project_id)
        elif et == "bill":
            # D3: route through single shared classifier so settlement never
            # leaks into revenue or expense ledgers.
            is_receipt = is_revenue_invoice_type(obj.invoice_type)
            is_expense = is_expense_invoice_type(obj.invoice_type)
            is_settlement = is_settlement_invoice_type(obj.invoice_type)
            amount = float(obj.total_payable) if obj.total_payable is not None else 0.0
            # R2-314: same identity keying as the payment branch.
            party_key = str(obj.party_company_user_id) if obj.party_company_user_id else "Vendor/Client"
            party_name = _team_user_name(db, obj.party_company_user_id) or "Vendor/Client"
            if is_receipt:
                txn_type = "Sale Invoice"
                party_type = "Client"
                debit = amount
            elif is_expense:
                txn_type = "Purchase Bill"
                party_type = "Vendor"
                credit = amount
            elif is_settlement:
                # cash movement settlement - direction determines debit/credit
                money_in = is_settlement_money_in(obj.invoice_type)
                txn_type = "Settlement"
                party_type = "Client" if money_in else "Vendor"
                if money_in:
                    credit = amount
                else:
                    debit = amount
            else:
                # movement and unknown - no financial posting
                txn_type = "Movement"
                party_type = "Vendor"
                # no debit/credit for stock movements
            description = f"Invoice {obj.invoice_number}"
            if obj.project_id:
                proj = _get(db, Project, obj.project_id)
        elif et == "salary":
            amount = float(obj.net_payable) if obj.net_payable is not None else 0.0
            # R2-314: employees key by StaffEmployee.id, so two same-named
            # staff never share one salary bucket.
            party_key = str(obj.employee_id) if obj.employee_id else "Staff Member"
            party_name = "Staff Member"
            if obj.employee_id:
                emp = _get(db, StaffEmployee, obj.employee_id)
                if emp and emp.name:
                    party_name = emp.name
            txn_type = "Salary"
            party_type = "Staff"
            credit = amount
        elif et == "debit":
            amount = float(obj.total_amount) if obj.total_amount is not None else 0.0
            party_key = str(obj.party_company_user_id) if obj.party_company_user_id else "Party"
            party_name = _team_user_name(db, obj.party_company_user_id) or "Party"
            txn_type = "Debit Note"
            # A debit note to a supplier cuts what we owe them.
            debit = amount
            description = obj.notes or "Debit Note"
        elif et == "credit":
            amount = float(obj.total_amount) if obj.total_amount is not None else 0.0
            party_key = str(obj.party_company_user_id) if obj.party_company_user_id else "Party"
            party_name = _team_user_name(db, obj.party_company_user_id) or "Party"
            txn_type = "Credit Note"
            # A credit note to a client cuts what they owe us.
            credit = amount
            description = obj.notes or "Credit Note"

        # R2-313/R2-560: the balance accumulates per party, so a party's
        # Balance never includes another party's transactions. Positive means
        # the party owes us, negative that we owe them.
        party_balance = running_by_party.get(party_key, 0.0) + debit - credit
        running_by_party[party_key] = party_balance

        # R2-322: Creator Name used to be party_name, attributing every
        # ledger row to the counterparty. No ledger source (Bill, Payment,
        # DebitNote, CreditNote, PayrollLineItem) carries a created-by
        # column, so the true creator is unrecoverable here; emit an honest
        # empty per house convention instead of a fabricated attribution.
        rows.append({
            "Party Name": party_name,
            "Party Type": party_type,
            "Project Name": proj.name if proj else "",
            "Creator Name": "",
            "Description": description,
            "Cost Code": cost_code,
            "Transaction Type": txn_type,
            "Transaction Date": _clean(dt),
            "Party Debit": debit,
            "Party Credit": credit,
            "Balance": party_balance,
        })
        party_final[party_key] = (party_name, party_balance)

    return rows, party_final


def _rep_party_ledger(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        rows, _ = _build_party_ledger(db, cid, pid)
        return rows
    except Exception:
        logger.exception("Report 'party-ledger' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _rep_all_party_balances(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        _, party_final = _build_party_ledger(db, cid, pid)
        rows = []
        for _, (name, bal) in party_final.items():
            rows.append({
                "Party Name": name,
                "Balance Amount": bal,
                "Balance Type": "Receivable" if bal >= 0 else "Payable",
            })
        return rows
    except Exception:
        logger.exception("Report 'all-party-balances' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _rep_item_wise_sales(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        # R2-321 / C7: honour the project filter via Bill.quotation_id linkage.
        # Converted quotations carry Bill.quotation_id and Bill.project_id.
        # When a project filter is requested, include quotations linked to active
        # bills for that project. If no bills link to quotations for this project,
        # return [] (truthful filter, no company-wide leakage).
        if pid:
            linked_quot_ids = [
                b.quotation_id for b in db.query(Bill.quotation_id).filter(
                    Bill.company_id == cid,
                    Bill.project_id == pid,
                    Bill.quotation_id.isnot(None),
                    Bill.status != "Cancelled",
                ).all()
            ]
            if not linked_quot_ids:
                return []
            items_q = db.query(CRMQuotationItem).join(
                CRMQuotation, CRMQuotationItem.quotation_id == CRMQuotation.id
            ).join(
                CRMLead, CRMQuotation.lead_id == CRMLead.id
            ).filter(
                CRMLead.company_id == cid,
                CRMQuotation.id.in_(linked_quot_ids),
            )
        else:
            items_q = db.query(CRMQuotationItem).join(
                CRMQuotation, CRMQuotationItem.quotation_id == CRMQuotation.id
            ).join(
                CRMLead, CRMQuotation.lead_id == CRMLead.id
            ).filter(CRMLead.company_id == cid)

        items = items_q.all()
        # A converted quotation's invoice is the bill that carries its id; its
        # invoice date is the one to show, not the moment the quotation was keyed.
        quot_ids = {it.quotation_id for it in items}
        bill_by_quot = {}
        if quot_ids:
            for bill in db.query(Bill).filter(
                Bill.company_id == cid,
                Bill.quotation_id.in_(quot_ids),
                Bill.status != "Cancelled",
            ).order_by(Bill.created_at).all():
                bill_by_quot.setdefault(bill.quotation_id, bill)
        rows = []
        for it in items:
            q = _get(db, CRMQuotation, it.quotation_id)
            lead = _get(db, CRMLead, q.lead_id) if q else None
            bill = bill_by_quot.get(it.quotation_id)
            if bill and bill.invoice_date:
                invoice_date = bill.invoice_date
            else:
                invoice_date = q.created_at if q else None
            if isinstance(invoice_date, datetime):
                # Stored in UTC (naive when the driver drops the zone); the
                # invoice's day is the Indian calendar day.
                if invoice_date.tzinfo is None:
                    invoice_date = invoice_date.replace(tzinfo=timezone.utc)
                invoice_date = invoice_date.astimezone(timezone(timedelta(hours=5, minutes=30)))
                invoice_date = invoice_date.date()
            created = (bill.created_at if bill else None) or (q.created_at if q else None)
            # R2-321: the invoice-shaped headers Sale Type, Project Name,
            # Invoice Number, Tax Amount and Gross Amount have no backing data
            # anywhere on a quotation line; they are dropped outright rather
            # than shipped as permanently blank columns.
            rows.append({
                "Client Name": lead.client_company_name if lead else "",
                "Invoice Date": invoice_date.isoformat() if invoice_date else "",
                "Item Name": it.item_name,
                "Unit": it.unit,
                "Quantity": _clean(it.qty),
                "Item Rate": _clean(it.selling_price),
                "Tax %": _clean(it.supply_tax_pct),
                "Total Amount": _clean(it.total_amount),
                "Invoice Created": _clean(created),
            })
        return rows
    except Exception:
        logger.exception("Report 'item-wise-sales' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _rep_company_sales(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Bill).filter(Bill.company_id == cid, Bill.invoice_type.in_(REVENUE_INVOICE_TYPES), Bill.status != "Cancelled")
        if pid:
            q = q.filter(Bill.project_id == pid)
        # R2-377: report the retention actually withheld per bill instead of a
        # hardcoded empty column, so held retention is enumerable.
        ret_q = (
            db.query(TransactionDeduction.bill_id, func.coalesce(func.sum(TransactionDeduction.amount), 0))
            .join(Bill, TransactionDeduction.bill_id == Bill.id)
            .filter(
                Bill.company_id == cid,
                Bill.status != "Cancelled",
                TransactionDeduction.deduction_type == "Retention",
            )
        )
        if pid:
            ret_q = ret_q.filter(Bill.project_id == pid)
        retention_by_bill = dict(ret_q.group_by(TransactionDeduction.bill_id).all())
        rows = []
        for b in q.order_by(Bill.invoice_date.desc()).all():
            proj = _get(db, Project, b.project_id) if b.project_id else None
            party = _team_user_name(db, b.party_company_user_id)
            rows.append({
                "Invoice Date": _clean(b.invoice_date),
                "Sale Type": b.invoice_type,
                "Client Name": party,
                "Project Name": proj.name if proj else "",
                "Invoice Number": b.invoice_number,
                "Total Amount": _clean(b.total_payable),
                "Retention Amount": _clean(retention_by_bill.get(b.id, 0)),
                "Due Date": _clean(b.due_date),
                "Payment Status": b.status,
            })
        return rows
    except Exception:
        logger.exception("Report 'company-sales' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _rep_crm_lead_detail(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(CRMLead).filter(CRMLead.company_id == cid)
        rows = []
        for lead in q.order_by(CRMLead.lead_date.desc()).all():
            assignees = ""
            if lead.assignee_id:
                assignees = _team_user_name(db, lead.assignee_id)
            rows.append({
                "Lead Date": _clean(lead.lead_date),
                "Lead Name": lead.lead_type or "",
                "Contact Name": lead.contact_name,
                "Contact No.": lead.phone_no,
                "Lead Status": lead.status,
                "Lead Priority": lead.priority,
                "Lead Source": lead.source or "",
                "Lead Category": lead.category or "",
                "Lead Company": lead.client_company_name or "",
                "Email": lead.email or "",
                "Budget": _clean(lead.budget),
                "Followup Date": _clean(lead.next_follow_up),
                "Expected Closure Date": _clean(lead.expected_closure),
                "Remark": lead.description or "",
                "Assignees": assignees,
            })
        return rows
    except Exception:
        logger.exception("Report 'crm-lead-detail' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _task_ancestor_names(db: Session, task):
    main = ""
    group = ""
    try:
        chain = []
        cur = task
        while cur is not None:
            chain.append(cur)
            if cur.parent_id:
                cur = _get(db, Task, cur.parent_id)
            else:
                cur = None
        chain.reverse()
        if chain:
            main = chain[0].name
            if len(chain) > 1:
                group = chain[-2].name
    except Exception:
        pass
    return main, group


def _rep_task_measurement_book(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(Task).filter(Task.project_id.in_(proj_ids))
        if pid:
            q = q.filter(Task.project_id == pid)
        rows = []
        for t in q.all():
            proj = _get(db, Project, t.project_id)
            main, group = _task_ancestor_names(db, t)
            boq = _get(db, BOQItem, t.boq_item_id) if t.boq_item_id else None
            dpr = db.query(DailyProgressReport).filter(
                DailyProgressReport.task_id == t.id
            ).order_by(DailyProgressReport.dpr_date.desc()).first()
            rows.append({
                "Project Name": proj.name if proj else "",
                "Main Task Name": main,
                "Group Task Name": group,
                "Task Name": t.name,
                "Progress Date": _clean(dpr.dpr_date) if dpr else "",
                "Unit": boq.unit if boq else "",
                "Estimated Quantity": _clean(boq.quantity) if boq else "",
                "Progress Quantity": _clean(dpr.executed_qty) if dpr else "",
                "Progress Notes": dpr.notes if dpr else "",
            })
        return rows
    except Exception:
        logger.exception("Report 'task-measurement-book' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _rep_material_stock_movement(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(MaterialTransaction).filter(MaterialTransaction.project_id.in_(proj_ids))
        if pid:
            q = q.filter(MaterialTransaction.project_id == pid)
        txns = q.order_by(MaterialTransaction.created_at.asc()).all()
        # R2-323: the running balance is scoped to (project_id, material_name,
        # unit). Keyed by name alone, two projects' identical materials merged
        # into one company-wide series printed as each project's stock, and
        # differing units netted against each other invisibly.
        running = {}
        rows = []
        for m in txns:
            proj = _get(db, Project, m.project_id)
            bal_key = (m.project_id, m.material_name, m.unit)
            bal = running.get(bal_key, 0.0)
            qty = float(m.qty) if m.qty is not None else 0.0
            stock_in = 0.0
            stock_out = 0.0
            opening = bal
            if m.type == "received":
                bal += qty
                stock_in = qty
            elif m.type == "used":
                bal -= qty
                stock_out = qty
            elif m.type == "returned":
                bal += qty
                stock_in = qty
            else:
                bal -= qty
                stock_out = qty
            running[bal_key] = bal
            rows.append({
                "Project Name": proj.name if proj else "",
                "Material Name": m.material_name,
                "UOM": m.unit or "",
                "Date": _clean(m.created_at),
                "Opening Qty": opening,
                "Stock In": stock_in,
                "Stock Out": stock_out,
                "Closing Qty": bal,
            })
        return rows
    except Exception:
        logger.exception("Report 'material-stock-movement' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _rep_material_received_used(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(GRNItem).join(
            GoodsReceiptNote, GRNItem.grn_id == GoodsReceiptNote.id
        ).filter(GoodsReceiptNote.company_id == cid)
        if pid:
            q = q.filter(GoodsReceiptNote.project_id == pid)
        rows = []
        for gi in q.all():
            grn = _get(db, GoodsReceiptNote, gi.grn_id)
            po_item = _get(db, PurchaseOrderItem, gi.po_item_id) if gi.po_item_id else None
            po = None
            if grn and grn.po_id:
                po = _get(db, PurchaseOrder, grn.po_id)
            proj = _get(db, Project, grn.project_id) if grn and grn.project_id else None
            party = ""
            if po and po.vendor_id:
                party = _team_user_name(db, po.vendor_id)
            created_by = _team_user_name(db, grn.received_by) if grn and grn.received_by else ""
            rows.append({
                "Material": po_item.material_name if po_item else "",
                "Project Name": proj.name if proj else "",
                "Party Name": party,
                "Created By": created_by,
                "GRN No.": grn.grn_number if grn else "",
                "Receiving Date": _clean(grn.received_date) if grn else "",
                "Unit": po_item.unit if po_item else "",
                "Quantity": _clean(gi.received_qty),
                "Unit Price with Tax": _clean(po_item.rate) if po_item else "",
                "Total Amount": _clean(po_item.total_amount) if po_item else "",
                "PO Number": po.po_number if po else "",
                "PO Quantity": _clean(po_item.quantity) if po_item else "",
                "PO Date": _clean(po.po_date) if po else "",
            })
        return rows
    except Exception:
        logger.exception("Report 'material-received-used' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _rep_task_attendance(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(AttendanceLog).join(Project, AttendanceLog.project_id == Project.id).filter(
            Project.company_id == cid
        )
        if pid:
            q = q.filter(AttendanceLog.project_id == pid)
        rows = []
        for a in q.order_by(AttendanceLog.attendance_date.desc()).all():
            proj = _get(db, Project, a.project_id)
            emp = _get(db, StaffEmployee, a.employee_id) if a.employee_id else None
            workforce = emp.name if emp else ""
            rows.append({
                "Workforce Name": workforce,
                "Project Name": proj.name if proj else "",
                "Attendance Date": _clean(a.attendance_date),
                "Attendance Status": a.status,
                "Work Hours": _clean(a.hours_worked),
            })
        return rows
    except Exception:
        logger.exception("Report 'task-attendance' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _gst_split(tax_amount, project_state=None, supplier_gstin=None):
    """
    D4 (R2-041/R2-125/R2-319) — place of supply derives from Project.state.

    POS = Project.state (site) vs supplier GSTIN prefix (first 2 chars).
    Same state -> CGST+SGST halves. Different -> IGST full. Never unconditional 50/50.

    When either side is missing the split falls back to legacy halves so that
    legacy reports without site state remain renderable; write-time validation
    (Project.state required 422) prevents new indeterminate rows.

    Keeps the original ``_gst_split(tax)`` call shape for backward compat
    (no project/gstin -> halves).
    """
    # Import here to avoid circular deps at module import time
    try:
        from app.gst_utils import gst_split as _d4_split
        return _d4_split(tax_amount, project_state, supplier_gstin)
    except Exception:
        # Fallback identical to pre-D4 halves if helper cannot be imported
        try:
            tax = float(tax_amount) if tax_amount is not None else 0.0
        except Exception:
            tax = 0.0
        half = tax / 2.0
        return half, half, 0.0, 0.0


def _rep_gstr1_sales(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Bill).filter(Bill.company_id == cid, Bill.invoice_type.in_(REVENUE_INVOICE_TYPES), Bill.status != "Cancelled")
        if pid:
            q = q.filter(Bill.project_id == pid)
        rows = []
        for b in q.order_by(Bill.invoice_date.desc()).all():
            proj = _get(db, Project, b.project_id) if b.project_id else None
            party = _team_user_name(db, b.party_company_user_id)
            # D4: derive split from site state vs supplier GSTIN
            comp_gstin = None
            try:
                comp = _get(db, Company, cid)
                comp_gstin = getattr(comp, "gstin", None)
                # Branch GSTIN takes precedence when document masthead resolves to branch
                if proj and getattr(proj, "branch_id", None):
                    from app.models import CompanyBranch as _Br
                    br = _get(db, _Br, proj.branch_id)
                    if br and getattr(br, "gstin", None):
                        comp_gstin = br.gstin
            except Exception:
                comp_gstin = None
            cgst, sgst, igst, utgst = _gst_split(b.gst_amount, getattr(proj, "state", None) if proj else None, comp_gstin)
            rows.append({
                "Party Name": party,
                "Project Name": proj.name if proj else "",
                "Invoice Type": b.invoice_type,
                "Invoice Date": _clean(b.invoice_date),
                "Invoice Number": b.invoice_number,
                "Invoice Amount": _clean(b.total_payable),
                "Tax Amount": _clean(b.gst_amount),
                "CGST": cgst,
                "SGST": sgst,
                "IGST": igst,
                "UTGST": utgst,
                "Company GST": comp_gstin or "",
            })
        return rows
    except Exception:
        logger.exception("Report 'gstr1-sales' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _rep_gstr2_purchase(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        rows = []
        bills_q = db.query(Bill).filter(Bill.company_id == cid, Bill.invoice_type.in_(EXPENSE_INVOICE_TYPES), Bill.status != "Cancelled")
        if pid:
            bills_q = bills_q.filter(Bill.project_id == pid)
        bills = bills_q.order_by(Bill.invoice_date.desc()).all()
        for b in bills:
            proj = _get(db, Project, b.project_id) if b.project_id else None
            party = _team_user_name(db, b.party_company_user_id)
            comp_gstin = None
            try:
                comp = _get(db, Company, cid)
                comp_gstin = getattr(comp, "gstin", None)
                if proj and getattr(proj, "branch_id", None):
                    from app.models import CompanyBranch as _Br2
                    br = _get(db, _Br2, proj.branch_id)
                    if br and getattr(br, "gstin", None):
                        comp_gstin = br.gstin
            except Exception:
                comp_gstin = None
            cgst, sgst, igst, utgst = _gst_split(b.gst_amount, getattr(proj, "state", None) if proj else None, comp_gstin)
            rows.append({
                "Party Name": party,
                "Project Name": proj.name if proj else "",
                "Bill Number": b.invoice_number,
                "Expense Type": b.invoice_type,
                "Expense Date": _clean(b.invoice_date),
                "Expense Amount": _clean(b.total_payable),
                "Tax Amount": _clean(b.gst_amount),
                "CGST": cgst,
                "SGST": sgst,
                "IGST": igst,
                "UTGST": utgst,
            })
        pay_q = db.query(Payment).filter(Payment.company_id == cid, Payment.payment_type == "out")
        if pid:
            pay_q = pay_q.filter(Payment.project_id == pid)
        payments = pay_q.order_by(Payment.payment_date.desc()).all()
        # R2-318: a payment that settles an expense bill is the same money the
        # bill row already carries, so only the portion of each payout that did
        # NOT settle a bill in the list above belongs on this return (mirrors
        # the finance ledger, which skips settled payments for the same reason).
        settled_by_payment = {}
        if payments:
            settle_q = (
                db.query(PaymentSettlement.payment_id, PaymentSettlement.settled_amount)
                .join(Bill, Bill.id == PaymentSettlement.bill_id)
                .filter(
                    PaymentSettlement.payment_id.in_([p.id for p in payments]),
                    Bill.company_id == cid,
                    Bill.invoice_type.in_(EXPENSE_INVOICE_TYPES),
                    Bill.status != "Cancelled",
                )
            )
            if pid:
                settle_q = settle_q.filter(Bill.project_id == pid)
            for pay_id, amt in settle_q.all():
                settled_by_payment[pay_id] = settled_by_payment.get(pay_id, 0.0) + float(amt or 0)
        for p in payments:
            outstanding = round(max(float(p.amount or 0) - settled_by_payment.get(p.id, 0.0), 0.0), 2)
            if outstanding <= 0:
                continue
            proj = _get(db, Project, p.project_id) if p.project_id else None
            party = _team_user_name(db, p.party_company_user_id)
            rows.append({
                "Party Name": party,
                "Project Name": proj.name if proj else "",
                "Expense Type": "Payment Out",
                "Expense Date": _clean(p.payment_date),
                "Expense Amount": _clean(outstanding),
                "CGST": 0.0,
                "SGST": 0.0,
                "IGST": 0.0,
                "UTGST": 0.0,
            })
        return rows
    except Exception:
        logger.exception("Report 'gstr2-purchase' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _rep_sales_deduction_retention(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(TransactionDeduction).join(Bill, TransactionDeduction.bill_id == Bill.id).filter(
            Bill.company_id == cid
        )
        if pid:
            q = q.filter(Bill.project_id == pid)
        rows = []
        for d in q.all():
            b = _get(db, Bill, d.bill_id)
            # Sales report: deductions on revenue invoices only. Subcontractor
            # and purchase bill deductions belong to the expense-side reports.
            if not b or not is_revenue_invoice_type(b.invoice_type):
                continue
            proj = _get(db, Project, b.project_id) if b.project_id else None
            party = _team_user_name(db, b.party_company_user_id)
            rows.append({
                "Amount": _clean(d.amount),
                "Project Name": proj.name if proj else "",
                "Party Name": party,
                "Invoice Number": b.invoice_number if b else "",
                "Type": d.deduction_type,
                "Entry Creation Date": _clean(d.created_at),
                "Due Date": _clean(d.release_due_date),
            })
        return rows
    except Exception:
        logger.exception("Report 'sales-deduction-retention' failed to generate; returning empty fallback")
        return _REPORT_FAILED


# R2-317: BankAccount has no `account_name` column at all, so the statement's
# bucket label is derived from the account record itself rather than from
# Payment.account_name, which is unvalidated caller-supplied free text.
_UNASSIGNED_ACCOUNT_LABEL = "Unassigned (no bank account)"


def _bank_account_label(acct):
    if acct is None:
        return _UNASSIGNED_ACCOUNT_LABEL
    parts = [p for p in (acct.bank_name, acct.account_number) if p]
    if parts:
        return " - ".join(parts)
    return acct.account_holder_name or "Bank account"


def _rep_bank_statement(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        # R2-317: the account_name filter is gone. It silently dropped every
        # payment recorded without one -- measured in production as 7 of 7
        # payments, so this report returned nothing for any company and could
        # never be reconciled against a bank.
        q = db.query(Payment).filter(Payment.company_id == cid)
        if pid:
            q = q.filter(Payment.project_id == pid)
        payments = q.order_by(Payment.payment_date.asc()).all()

        # Bucket on the real foreign key, not on free text: "HDFC Current" and
        # "HDFC current" are one account, and a typo can no longer spawn a
        # phantom statement carrying its own running balance.
        accounts = {
            a.id: a
            for a in db.query(BankAccount).filter(BankAccount.company_id == cid).all()
        }

        by_account = {}
        for p in payments:
            by_account.setdefault(p.account_id, []).append(p)
        rows = []
        for account_id, ps in by_account.items():
            label = _bank_account_label(accounts.get(account_id))
            proj_cache = {}
            party_cache = {}
            running = 0.0
            for p in ps:
                proj = proj_cache.get(p.project_id)
                if proj is None and p.project_id:
                    proj = _get(db, Project, p.project_id)
                    proj_cache[p.project_id] = proj
                party = party_cache.get(p.party_company_user_id)
                if party is None:
                    party = _team_user_name(db, p.party_company_user_id)
                    party_cache[p.party_company_user_id] = party
                credit = 0.0
                debit = 0.0
                amt = float(p.amount) if p.amount is not None else 0.0
                if p.payment_type == "in":
                    credit = amt
                    running += amt
                else:
                    debit = amt
                    running -= amt
                rows.append({
                    # R2-317: the account record's label, so the bucket name can
                    # no longer disagree with the account it belongs to.
                    "Account Name": label,
                    "Project Name": proj.name if proj else "",
                    "Party Name": party,
                    "Payment Date": _clean(p.payment_date),
                    "Credit": credit,
                    "Debit": debit,
                    "Balance": running,
                    "Remarks": p.description or "",
                })
        return rows
    except Exception:
        logger.exception("Report 'bank-statement' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _rep_project_wise_payment_summary(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Payment).filter(Payment.company_id == cid)
        if pid:
            q = q.filter(Payment.project_id == pid)
        payments = q.all()
        by_proj = {}
        for p in payments:
            by_proj.setdefault(p.project_id, []).append(p)
        proj_cache = {}
        rows = []
        for proj_id, ps in by_proj.items():
            proj = proj_cache.get(proj_id)
            if proj is None and proj_id:
                proj = _get(db, Project, proj_id)
                proj_cache[proj_id] = proj
            # R2-320: receipts and payouts are unlike populations and are never
            # netted into one figure; each direction reports its own count,
            # amount and unsettled balance.
            receipts = [p for p in ps if p.payment_type == "in"]
            payouts = [p for p in ps if p.payment_type == "out"]
            last_dt = max((p.payment_date for p in ps if p.payment_date), default=None)
            rows.append({
                "Project Name": proj.name if proj else (str(proj_id) if proj_id else "Unspecified"),
                "Receipts Count": len(receipts),
                "Receipts Amount (INR)": sum(float(p.amount) for p in receipts if p.amount is not None),
                "Unsettled Receipts (INR)": sum(float(p.unsettled_amount) for p in receipts if p.unsettled_amount is not None),
                "Payouts Count": len(payouts),
                "Payouts Amount (INR)": sum(float(p.amount) for p in payouts if p.amount is not None),
                "Unsettled Payouts (INR)": sum(float(p.unsettled_amount) for p in payouts if p.unsettled_amount is not None),
                "Last Transaction Date": _clean(last_dt),
            })
        return rows
    except Exception:
        logger.exception("Report 'project-wise-payment-summary' failed to generate; returning empty fallback")
        return _REPORT_FAILED


def _rep_project_payment(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Payment).filter(Payment.company_id == cid)
        if pid:
            q = q.filter(Payment.project_id == pid)
        rows = []
        for p in q.order_by(Payment.payment_date.desc()).all():
            proj = _get(db, Project, p.project_id) if p.project_id else None
            party = _team_user_name(db, p.party_company_user_id)
            rows.append({
                "Payment Date": _clean(p.payment_date),
                "Project Name": proj.name if proj else "",
                "Party Name": party,
                "Amount": _clean(p.amount),
                "Remark": p.description or "",
                "Reference No.": p.reference_number or "",
                "Payment Type": _payment_direction(p.payment_type),
                "Payment Mode": p.payment_method,
                "Account Name": p.account_name or "",
                "Category": p.category or "",
                "Cost Code": p.cost_code or "",
                "Sub Cost Code": p.sub_cost_code or "",
                "Created Date": _clean(p.created_at),
            })
        return rows
    except Exception:
        logger.exception("Report 'project-payment' failed to generate; returning empty fallback")
        return _REPORT_FAILED



# ─────────────────────────────────────────────────────────────────────────────

# ─────────────────────────────────────────────────────────────────────────────
# Phase 18 / 58 Full Reports Suite Implementations
# ─────────────────────────────────────────────────────────────────────────────

def _rep_cost_code_library(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(LibraryCostCode).filter(LibraryCostCode.company_id == cid)
        rows = []
        for cc in q.order_by(LibraryCostCode.code.asc()).all():
            rows.append({
                "Cost Code": cc.code,
                "Sub Cost Code": cc.sub_cost_code or "",
                "Created Date": _clean(cc.created_at),
                "Description": cc.name,
            })
        return rows
    except Exception:
        logger.exception("Report 'cost-code-library' failed; returning fallback")
        return _REPORT_FAILED


def _rep_equipment_library(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Equipment).filter(Equipment.company_id == cid)
        rows = []
        for eq in q.order_by(Equipment.name.asc()).all():
            rows.append({
                "Equipment Name": eq.name,
                "Make/Brand": eq.category or "",
                "Equipment No.": eq.code,
                "Model No.": "",
                "Measurement Type": eq.category or "Hours",
                "Unit": "Hours",
                "Created Date": _clean(eq.created_at),
                "Ownership Type": eq.ownership_type,
                "Expected Mileage": "",
                # No purchase price is recorded; the hourly rate is not one.
                "Purchase Amount": "",
                "Insurance Policy No.": "",
                "Insurance Provider Name": "",
                "Insurance Start Date": "",
                "Insurance Expiry Date": "",
                "Service Reference No.": "",
                "Last Service Date": "",
                "Next Service Date": "",
                "Fitness Certificate Ref No.": "",
                "Fitness Certificate Status": "",
                "Fitness Certificate Issue Date": "",
                "Fitness Certificate Expiry Date": "",
                "PUCC Reference No.": "",
                "PUCC Start Date": "",
                "PUCC Expiry Date": "",
                "Permit Reference No.": "",
                "Permit Start Date": "",
                "Permit Expiry Date": "",
                "Tax No.": "",
                "Tax Start Date": "",
                "Tax Expiry Date": "",
                "Registration No.": "",
                "Registration Start Date": "",
                "Registration Expiry Date": "",
            })
        return rows
    except Exception:
        logger.exception("Report 'equipment-library' failed; returning fallback")
        return _REPORT_FAILED


def _rep_material_library(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(LibraryMaterial).filter(LibraryMaterial.company_id == cid)
        rows = []
        for m in q.order_by(LibraryMaterial.name.asc()).all():
            rows.append({
                "Item Code": m.item_code or "",
                "Material Name": m.name,
                "Specifications": m.specifications or "",
                "Unit": m.unit,
                "Material Category": m.category or "",
                "Created Date": _clean(m.created_at),
                "Creator Name": "",
            })
        return rows
    except Exception:
        logger.exception("Report 'material-library' failed; returning fallback")
        return _REPORT_FAILED


def _rep_party_library(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(LibraryParty).filter(LibraryParty.company_id == cid)
        rows = []
        for p in q.order_by(LibraryParty.name.asc()).all():
            rows.append({
                "Party Id": p.party_id_custom or str(p.id)[:8],
                "Party Name": p.name,
                "Party Type": p.party_type or "",
                "Bank Name": p.bank_name or "",
                "Account Name": p.account_name or "",
                "Account Number": p.account_number or "",
                "IFSC Code": p.ifsc_code or "",
                "Tax No.": p.tax_no or "",
                "Billing Address": p.address or "",
                "Aadhar Card Number": _mask_aadhaar(p.aadhaar_number),
                "PAN Card Number": p.pan_number or "",
                "ESI Number": p.esi_number or "",
                "PF Number": p.pf_number or "",
                "Father Name": p.father_name or "",
                "Passport No.": p.passport_no or "",
                "Passport Expiry Date": _clean(p.passport_expiry_date),
                "Joining Date": _clean(p.date_of_joining),
                "Created Date": _clean(p.created_at),
                "Creator Name": p.creator_name or "",
            })
        return rows
    except Exception:
        logger.exception("Report 'party-library' failed; returning fallback")
        return _REPORT_FAILED


def _rep_payroll_library(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    # Monthly figures for a full month, worked out by the payroll engine
    # itself. Net used to be gross minus TDS only (no PF, ESI or PT), CTC
    # left out the employer's PF and ESI, and Shift Hours was always 8.
    try:
        from app.routers.hr import _compute_payslip
        company = _get(db, Company, cid)
        from app.pf_ceiling import pf_wage_ceiling_for
        ceiling = pf_wage_ceiling_for(db, cid)
        q = db.query(StaffEmployee).filter(StaffEmployee.company_id == cid)
        rows = []
        for emp in q.order_by(StaffEmployee.name.asc()).all():
            calc = _compute_payslip(emp, 30, 30, pf_wage_ceiling=ceiling,
                                    pt_state=getattr(company, "pt_state", None) if company else None)
            gross = float(calc["gross_salary"])
            employer = float(calc["pf_employer"]) + float(calc["esi_employer"])
            rows.append({
                "Name": emp.name,
                "Designation": emp.designation or "",
                "Department": emp.department or "",
                "Gross Salary": _clean(round(gross, 2)),
                "Deductions": _clean(round(float(calc["total_deductions"]), 2)),
                "Net Salary": _clean(round(float(calc["net_payable"]), 2)),
                "Employer PF and ESI": _clean(round(employer, 2)),
                "Monthly CTC": _clean(round(gross + employer, 2)),
                "Yearly CTC": _clean(round((gross + employer) * 12, 2)),
                "Salary Breakup": f"Basic {float(emp.basic_salary or 0):,.0f}, HRA {float(emp.hra or 0):,.0f}, Allowances {float(emp.other_allowances or 0):,.0f}",
                "Created Date": _clean(emp.created_at),
            })
        return rows
    except Exception:
        logger.exception("Report 'payroll-library' failed; returning fallback")
        return _REPORT_FAILED


def _rep_rate_card_library(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(LibraryRate).filter(LibraryRate.company_id == cid)
        rows = []
        for r in q.order_by(LibraryRate.name.asc()).all():
            rows.append({
                "Description": r.name,
                "Item Code": r.item_code or "",
                "Cost Code": r.cost_code or "",
                "Unit": r.unit,
                "Notes": r.note or "",
                "Unit Cost Price": _clean(r.unit_cost),
                # Markup value is a percent or an amount depending on its type;
                # both columns now come from cost and selling price.
                "Markup Amount": _clean(round(float(r.unit_sale_price or 0) - float(r.unit_cost or 0), 2)),
                "Markup %": _clean(round((float(r.unit_sale_price or 0) - float(r.unit_cost or 0)) / float(r.unit_cost) * 100, 2)) if float(r.unit_cost or 0) else 0,
                "Selling Price": _clean(r.unit_sale_price),
                "GST %": _clean(r.gst_rate) if r.gst_rate is not None else "",
                "HSN/SAC": r.hsn_sac or "",
                "Created Date": _clean(r.created_at),
            })
        return rows
    except Exception:
        logger.exception("Report 'rate-card-library' failed; returning fallback")
        return _REPORT_FAILED


def _boq_done_pct(db: Session, item_ids) -> dict:
    """Physical progress of each BOQ item: the average progress of the
    tasks linked to it, the same rule the BOQ page uses."""
    if not item_ids:
        return {}
    pcts: dict = {}
    for bid, prog in db.query(Task.boq_item_id, Task.progress).filter(Task.boq_item_id.in_(list(item_ids))).all():
        pcts.setdefault(bid, []).append(float(prog or 0))
    return {k: min(max(sum(v) / len(v), 0.0), 100.0) for k, v in pcts.items()}


def _boq_line_value(b) -> float:
    """Work value of a BOQ line before tax (amount if entered, else qty x rate)."""
    from app.routers.budgeting import _effective_unit_rate
    if b.amount is not None:
        return float(b.amount)
    return float(b.quantity or 0) * _effective_unit_rate(b.rate, b.supply_rate, b.installation_rate)


def _rep_boq_item(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    # Progress comes from the tasks linked to each line. Billed and unbilled
    # quantity used to be printed as 0 and the full quantity: client bills do
    # not record BOQ lines, so those columns had nothing behind them.
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(BOQItem).filter(BOQItem.project_id.in_(proj_ids))
        if pid:
            q = q.filter(BOQItem.project_id == pid)
        items = q.all()
        done = _boq_done_pct(db, [b.id for b in items])
        rows = []
        for b in items:
            proj = _get(db, Project, b.project_id)
            doc = _get(db, BOQDocument, b.boq_document_id) if b.boq_document_id else None
            client = _get(db, LibraryParty, doc.client_party_id) if doc and doc.client_party_id else None
            qty = float(b.quantity or 0)
            pct = done.get(b.id, 0.0)
            value = _boq_line_value(b)
            gst = float(b.supply_tax_pct) if b.supply_tax_pct is not None else 0.0
            rows.append({
                "Project Name": proj.name if proj else "",
                "BOQ Name": doc.title if doc else "",
                "Client Name": client.name if client else "",
                "BOQ Date": _clean(doc.created_at if doc else b.created_at),
                "Section": b.section_name or "",
                "Item Name": b.item_name or "",
                "Unit": b.unit or "",
                "Quantity": _clean(qty),
                "% Done": _clean(round(pct, 2)),
                "Done Quantity": _clean(round(qty * pct / 100.0, 4)),
                "Unit Rate": _clean(round(value / qty, 2)) if qty else "",
                "Amount w/o Tax": _clean(round(value, 2)),
                "GST %": _clean(gst),
                "Total Amount": _clean(round(value * (1 + gst / 100.0), 2)),
                "Cost Code": b.cost_code or "",
            })
        return rows
    except Exception:
        logger.exception("Report 'boq-item' failed; returning fallback")
        return _REPORT_FAILED


def _rep_boq_measurement_book(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    # One row per daily progress entry on a task linked to a BOQ line, with
    # the running total before and after it. It used to print one row per
    # BOQ line with every quantity as 0.
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = (
            db.query(DailyProgressReport, Task, BOQItem)
            .join(Task, Task.id == DailyProgressReport.task_id)
            .join(BOQItem, BOQItem.id == Task.boq_item_id)
            .filter(DailyProgressReport.project_id.in_(proj_ids))
        )
        if pid:
            q = q.filter(DailyProgressReport.project_id == pid)
        rows = []
        running: dict = {}
        for dpr, task, b in q.order_by(DailyProgressReport.dpr_date.asc(), DailyProgressReport.created_at.asc()).all():
            proj = _get(db, Project, dpr.project_id)
            opening = running.get(b.id, 0.0)
            done = float(dpr.executed_qty or 0)
            running[b.id] = opening + done
            rows.append({
                "Project Name": proj.name if proj else "",
                "Section": b.section_name or "",
                "Item Name": b.item_name or "",
                "Task Name": task.name,
                "Progress Date": _clean(dpr.dpr_date),
                "Unit": b.unit or "",
                "Estimated Quantity": _clean(float(b.quantity or 0)),
                "Opening Quantity": _clean(round(opening, 4)),
                "Progress Quantity": _clean(round(done, 4)),
                "Closing Quantity": _clean(round(opening + done, 4)),
                "Progress Notes": dpr.notes or "",
            })
        rows.reverse()  # newest first; running totals already carried forward
        return rows
    except Exception:
        logger.exception("Report 'boq-measurement-book' failed; returning fallback")
        return _REPORT_FAILED


def _rep_boq_workorder_summary(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    # Work done is each order line's value times the progress of its task
    # (or BOQ line); billed is the subcontractor's bills against the order.
    # All three used to print 0.
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(WorkOrder).filter(WorkOrder.project_id.in_(proj_ids))
        if pid:
            q = q.filter(WorkOrder.project_id == pid)
        orders = q.order_by(WorkOrder.created_at.desc()).all()
        wo_ids = [w.id for w in orders]
        items = db.query(WorkOrderItem).filter(WorkOrderItem.wo_id.in_(wo_ids)).all() if wo_ids else []
        task_prog = {}
        task_ids = {i.task_id for i in items if i.task_id}
        if task_ids:
            task_prog = {t.id: float(t.progress or 0) for t in db.query(Task).filter(Task.id.in_(task_ids)).all()}
        boq_prog = _boq_done_pct(db, {i.boq_item_id for i in items if i.boq_item_id and not i.task_id})
        done_by_wo: dict = {}
        for i in items:
            value = float(i.amount) if i.amount is not None else float(i.quantity or 0) * float(i.rate or 0)
            pct = task_prog.get(i.task_id, 0.0) if i.task_id else boq_prog.get(i.boq_item_id, 0.0)
            done_by_wo[i.wo_id] = done_by_wo.get(i.wo_id, 0.0) + value * min(max(pct, 0.0), 100.0) / 100.0
        billed_by_wo: dict = {}
        if wo_ids:
            for wid, sub in db.query(Bill.wo_id, Bill.subtotal).filter(Bill.wo_id.in_(wo_ids), Bill.status != "Cancelled").all():
                billed_by_wo[wid] = billed_by_wo.get(wid, 0.0) + float(sub or 0)
        rows = []
        for wo in orders:
            proj = _get(db, Project, wo.project_id)
            est_amt = float(wo.estimated_work_amount or 0)
            work_done = round(done_by_wo.get(wo.id, 0.0), 2)
            billed = round(billed_by_wo.get(wo.id, 0.0), 2)
            rows.append({
                "Project Name": proj.name if proj else "",
                "Workorder No.": wo.wo_number or "",
                "Subcontractor": _team_user_name(db, wo.subcontractor_id) if wo.subcontractor_id else "",
                "Order Amount": _clean(est_amt),
                "% Work Done": _clean(round(work_done / est_amt * 100.0, 1)) if est_amt else "",
                "Work Done Amount": _clean(work_done),
                "Billed Amount": _clean(billed),
                "Done but Not Billed": _clean(round(max(work_done - billed, 0.0), 2)),
                "Left to Bill on Order": _clean(round(max(est_amt - billed, 0.0), 2)),
                "Workorder Date": _clean(wo.wo_date or wo.created_at),
            })
        return rows
    except Exception:
        logger.exception("Report 'boq-workorder-summary' failed; returning fallback")
        return _REPORT_FAILED


def _rep_quotation(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(CRMQuotation).join(CRMLead, CRMQuotation.lead_id == CRMLead.id).filter(CRMLead.company_id == cid)
        rows = []
        for qt in q.order_by(CRMQuotation.created_at.desc()).all():
            lead = _get(db, CRMLead, qt.lead_id)
            items = db.query(CRMQuotationItem).filter(CRMQuotationItem.quotation_id == qt.id).all()
            item_subtotal = sum(float(it.total_amount or 0) for it in items)
            tax_amount = float(qt.cgst_amount or 0) + float(qt.sgst_amount or 0) + float(qt.igst_amount or 0)
            rows.append({
                "Quotation Name": qt.subject or "Quotation",
                "Quotation Number": qt.qt_no or str(qt.id)[:8],
                "Client Name": lead.contact_name if lead else "",
                "Quotation Date": _clean(qt.created_at),
                "Item Count": len(items),
                "Item Sub Total": _clean(item_subtotal),
                "Discount": _clean(qt.discount or 0),
                "Additional Charges": _clean(qt.additional_charges or 0),
                "Tax": _clean(tax_amount),
                "Total Amount": _clean(qt.total_amount or 0),
                "Quotation Status": qt.status,
                "Created Date": _clean(qt.created_at),
            })
        return rows
    except Exception:
        logger.exception("Report 'quotation' failed; returning fallback")
        return _REPORT_FAILED


def _rep_quotation_item(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(CRMQuotationItem).join(CRMQuotation, CRMQuotationItem.quotation_id == CRMQuotation.id).join(CRMLead, CRMQuotation.lead_id == CRMLead.id).filter(CRMLead.company_id == cid)
        rows = []
        for it in q.order_by(CRMQuotationItem.created_at.desc()).all():
            qt = _get(db, CRMQuotation, it.quotation_id)
            lead = _get(db, CRMLead, qt.lead_id) if qt else None
            qty = float(it.qty or 0)
            selling_price = float(it.selling_price or 0)
            sales_amt = qty * selling_price
            sup_pct = float(it.supply_tax_pct) if it.supply_tax_pct is not None else 0.0
            inst_pct = float(it.installation_tax_pct) if it.installation_tax_pct is not None else sup_pct
            sup_rate = float(it.supply_rate or 0)
            inst_rate = float(it.installation_rate or 0)
            if sup_rate or inst_rate:
                tax_amt = qty * (sup_rate * sup_pct + inst_rate * inst_pct) / 100.0
            else:
                tax_amt = sales_amt * sup_pct / 100.0
            tax_pct = round(tax_amt / sales_amt * 100, 2) if sales_amt else sup_pct
            total_with_tax = sales_amt + tax_amt
            rows.append({
                "Client Name": lead.contact_name if lead else "",
                "Quotation Name": qt.subject if qt else "",
                "Quotation Status": qt.status if qt else "",
                "Quotation Date": _clean(qt.created_at) if qt else "",
                "Section": it.section_name or "",
                "Item Name": it.item_name,
                "Unit": it.unit,
                "Estimated Qty": _clean(qty),
                "Unit Cost Price": _clean(it.cost_price or 0),
                "Markup": _clean(it.markup or 0),
                "Sales Unit Price": _clean(selling_price),
                "Total Sales Amount": _clean(sales_amt),
                "Tax %": _clean(tax_pct),
                "Tax Amount": _clean(round(tax_amt, 2)),
                "Total with Tax": _clean(round(total_with_tax, 2)),
            })
        return rows
    except Exception:
        logger.exception("Report 'quotation-item' failed; returning fallback")
        return _REPORT_FAILED


def _rep_task_boq_billed_unbilled(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    # Quantities come from the BOQ line the task is linked to. Every task used
    # to show 100 units, 0 billed and 100 unbilled whatever its real size.
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(Task).filter(Task.project_id.in_(proj_ids))
        if pid:
            q = q.filter(Task.project_id == pid)
        rows = []
        for t in q.all():
            proj = _get(db, Project, t.project_id)
            main, group = _task_ancestor_names(db, t)
            boq = _get(db, BOQItem, t.boq_item_id) if t.boq_item_id else None
            pct = min(max(float(t.progress or 0), 0.0), 100.0)
            est = float(boq.quantity or 0) if boq else 0.0
            value = _boq_line_value(boq) if boq else 0.0
            rows.append({
                "Project Name": proj.name if proj else "",
                "Main Task Name": main,
                "Group Task Name": group,
                "Task Name": t.name,
                "Linked BOQ Item": boq.item_name if boq else "",
                "Unit": boq.unit if boq else "",
                "Estimated Qty": _clean(est) if boq else "",
                "Done Qty": _clean(round(est * pct / 100.0, 4)) if boq else "",
                "Remaining Qty": _clean(round(est * (100.0 - pct) / 100.0, 4)) if boq else "",
                "% Complete": _clean(pct),
                "Work Done Value": _clean(round(value * pct / 100.0, 2)) if boq else "",
                "Task Status": t.status,
            })
        return rows
    except Exception:
        logger.exception("Report 'task-boq-billed-unbilled' failed; returning fallback")
        return _REPORT_FAILED


def _rep_budget_vs_actual_cost_code(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(LibraryCostCode).filter(LibraryCostCode.company_id == cid)
        # Every cost code used to get the same "actual": all the company's
        # bills, sales and cancelled ones included. Actual is now the work
        # value of the expense-bill lines booked to that cost code.
        bills_q = db.query(Bill).filter(
            Bill.company_id == cid,
            Bill.invoice_type.in_(EXPENSE_INVOICE_TYPES),
            Bill.status != "Cancelled",
        )
        if pid:
            bills_q = bills_q.filter(Bill.project_id == pid)
        cost_code_actuals: dict = {}
        for b in bills_q.all():
            try:
                lines = json.loads(b.items_json) if b.items_json else []
            except (ValueError, TypeError):
                lines = []
            for it in lines if isinstance(lines, list) else []:
                if isinstance(it, dict) and it.get("cost_code_id"):
                    amt = float(it.get("amount") or float(it.get("qty") or 0) * float(it.get("rate") or 0))
                    key = str(it["cost_code_id"])
                    cost_code_actuals[key] = cost_code_actuals.get(key, 0.0) + amt
        rows = []
        for cc in q.all():
            budget = float(cc.budget_amount or 0)
            actual = cost_code_actuals.get(str(cc.id), 0.0)
            variance = budget - actual
            status_str = "Within Budget" if actual <= budget else "Over Budget"
            rows.append({
                "Cost Code": cc.code,
                "Budget Amount (INR)": _clean(budget),
                "Actual Amount (INR)": _clean(actual),
                "Difference (INR)": _clean(variance),
                "Status": status_str,
            })
        return rows
    except Exception:
        logger.exception("Report 'budget-vs-actual-cost-code' failed; returning fallback")
        return _REPORT_FAILED


_STOCK_TYPE_LABELS = {
    "received": "Received", "returned": "Returned", "used": "Used",
    "transferred": "Transferred Out", "adjustment": "Stock Correction",
    "grn_cancellation": "Receipt Cancelled",
}


def _stock_delta(m) -> float:
    """Signed change a site material entry makes to stock. Received and
    returned add, used and transferred take away, corrections and cancelled
    receipts carry their own sign."""
    qty = float(m.qty or 0)
    kind = (m.type or "").lower()
    if kind in ("received", "returned"):
        return abs(qty)
    if kind in ("used", "transferred"):
        return -abs(qty)
    if kind in ("adjustment", "grn_cancellation"):
        return qty
    return 0.0


def _order_rates(db: Session, proj_ids, pid) -> dict:
    """Average purchase order rate per (project, material name)."""
    return {(f["project_id"], f["material"].lower()): f["rate"] for f in _material_flow(db, proj_ids, pid)}


def _material_flow(db: Session, proj_ids, pid):
    """Per project and material: ordered (purchase orders), received (GRNs
    against them), used and in stock (site material entries), plus the
    average order rate to put a value on each. Cancelled orders left out."""
    po_q = (
        db.query(PurchaseOrderItem, PurchaseOrder)
        .join(PurchaseOrder, PurchaseOrder.id == PurchaseOrderItem.po_id)
        .filter(PurchaseOrder.project_id.in_(proj_ids))
    )
    if pid:
        po_q = po_q.filter(PurchaseOrder.project_id == pid)
    flow: dict = {}

    def slot(project_id, name, unit):
        key = (project_id, (name or "").strip().lower())
        if key not in flow:
            flow[key] = {"project_id": project_id, "material": (name or "").strip(), "unit": unit or "",
                         "ordered": 0.0, "ordered_value": 0.0, "received": 0.0, "used": 0.0, "stock": 0.0}
        return flow[key]

    po_items = []
    for it, po in po_q.all():
        if (po.status or "").lower() == "cancelled":
            continue
        f = slot(po.project_id, it.material_name, it.unit)
        f["ordered"] += float(it.quantity or 0)
        f["ordered_value"] += float(it.quantity or 0) * float(it.rate or 0)
        po_items.append((it, po))
    if po_items:
        got: dict = {}
        for po_item_id, qty in db.query(GRNItem.po_item_id, GRNItem.received_qty).filter(
            GRNItem.po_item_id.in_([it.id for it, _ in po_items]),
            GRNItem.grn_id.notin_(_cancelled_grns(db)),
        ).all():
            got[po_item_id] = got.get(po_item_id, 0.0) + float(qty or 0)
        for it, po in po_items:
            slot(po.project_id, it.material_name, it.unit)["received"] += got.get(it.id, 0.0)
    mt_q = db.query(MaterialTransaction).filter(MaterialTransaction.project_id.in_(proj_ids))
    if pid:
        mt_q = mt_q.filter(MaterialTransaction.project_id == pid)
    for m in mt_q.all():
        f = slot(m.project_id, m.material_name, m.unit)
        if (m.type or "").lower() == "used":
            f["used"] += abs(float(m.qty or 0))
        # Corrections and cancelled receipts move stock too; they were skipped.
        f["stock"] += _stock_delta(m)
    for f in flow.values():
        f["rate"] = f["ordered_value"] / f["ordered"] if f["ordered"] else 0.0
    return sorted(flow.values(), key=lambda f: (str(f["project_id"]), f["material"].lower()))


def _rep_budget_vs_actual_material_qty(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    # Projects carry no per-material budget, so this used to set each BOQ
    # work item against an "actual" of 0. It now follows each material from
    # order to site: ordered, received, used and still in stock.
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        rows = []
        for f in _material_flow(db, proj_ids, pid):
            proj = _get(db, Project, f["project_id"])
            rows.append({
                "Project": proj.name if proj else "",
                "Material": f["material"],
                "Unit": f["unit"],
                "Ordered Qty": _clean(round(f["ordered"], 3)),
                "Received Qty": _clean(round(f["received"], 3)),
                "Still to Receive": _clean(round(max(f["ordered"] - f["received"], 0.0), 3)),
                "Used Qty": _clean(round(f["used"], 3)),
                "In Stock": _clean(round(f["stock"], 3)),
            })
        return rows
    except Exception:
        logger.exception("Report 'budget-vs-actual-material-qty' failed; returning fallback")
        return _REPORT_FAILED


def _rep_budget_vs_actual_material_cost(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    # Same material flow as the quantity report, valued at each material's
    # average order rate on that project (before GST).
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        rows = []
        for f in _material_flow(db, proj_ids, pid):
            proj = _get(db, Project, f["project_id"])
            rate = f["rate"]
            rows.append({
                "Project": proj.name if proj else "",
                "Material": f["material"],
                "Unit": f["unit"],
                "Avg Order Rate (INR)": _clean(round(rate, 2)),
                "Ordered Value (INR)": _clean(round(f["ordered_value"], 2)),
                "Received Value (INR)": _clean(round(f["received"] * rate, 2)),
                "Used Value (INR)": _clean(round(f["used"] * rate, 2)),
                "Stock Value (INR)": _clean(round(max(f["stock"], 0.0) * rate, 2)),
            })
        return rows
    except Exception:
        logger.exception("Report 'budget-vs-actual-material-cost' failed; returning fallback")
        return _REPORT_FAILED

def _rep_project_financial_summary(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Project).filter(Project.company_id == cid)
        if pid:
            q = q.filter(Project.id == pid)
        rows = []
        for p in q.all():
            # Budget is the cost budget set in Budgeting, the same figure the
            # dashboard and analytics use. The contract value is what the
            # client pays and has its own column.
            budget = budget_total(db, p.id)
            contract_value = float(p.project_value or 0)
            bills = db.query(Bill).filter(Bill.project_id == p.id, Bill.status != "Cancelled").all()
            # Work value, before GST and deductions, like the project margin.
            total_expense = sum(float(b.subtotal or 0) for b in bills if is_expense_invoice_type(b.invoice_type))
            total_sales = sum(float(b.subtotal or 0) for b in bills if is_revenue_invoice_type(b.invoice_type))
            payments = db.query(Payment).filter(Payment.project_id == p.id).all()
            pay_in = sum(float(pm.amount or 0) for pm in payments if pm.payment_type in ("in", "receipt"))
            pay_out = sum(float(pm.amount or 0) for pm in payments if pm.payment_type in ("out", "payout"))
            budget_rem = budget - total_expense
            margin = total_sales - total_expense
            cash_bal = pay_in - pay_out
            rows.append({
                "Project Name": p.name,
                "Project Status": p.status or "Active",
                "Project Health": health_label(project_health(p.status, total_expense, budget)),
                "Contract Value": _clean(contract_value),
                "Project Budget": _clean(budget) if budget else "",
                "Total Expense": _clean(total_expense),
                "Budget Remaining": _clean(budget_rem) if budget else "",
                "Total Sales": _clean(total_sales),
                "Project Margin": _clean(margin),
                "Payment In": _clean(pay_in),
                "Payment Out": _clean(pay_out),
                "Cash Balance": _clean(cash_bal),
            })
        return rows
    except Exception:
        logger.exception("Report 'project-financial-summary' failed; returning fallback")
        return _REPORT_FAILED


def _rep_project_wise_expense_summary(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Project).filter(Project.company_id == cid)
        if pid:
            q = q.filter(Project.id == pid)
        rows = []
        for p in q.all():
            bills = db.query(Bill).filter(Bill.project_id == p.id, Bill.status != "Cancelled").all()
            exp_bills = [b for b in bills if is_expense_invoice_type(b.invoice_type)]
            total_exp = sum(float(b.total_payable or 0) for b in exp_bills)
            paid_amt = sum(float(b.paid_amount or 0) for b in exp_bills)
            unpaid_amt = max(0.0, total_exp - paid_amt)
            rows.append({
                "Project Name": p.name,
                "Total Expenses (INR)": _clean(total_exp),
                "Paid Amount (INR)": _clean(paid_amt),
                "Unpaid Amount (INR)": _clean(unpaid_amt),
                "Budget Allocation (INR)": _clean(float(p.project_value or 0)),
            })
        return rows
    except Exception:
        logger.exception("Report 'project-wise-expense-summary' failed; returning fallback")
        return _REPORT_FAILED


def _rep_project_wise_sales_summary(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Project).filter(Project.company_id == cid)
        if pid:
            q = q.filter(Project.id == pid)
        rows = []
        for p in q.all():
            bills = db.query(Bill).filter(Bill.project_id == p.id, Bill.status != "Cancelled").all()
            sales_bills = [b for b in bills if is_revenue_invoice_type(b.invoice_type)]
            # A bill's total is already net of its deductions; show the gross
            # (work + GST), what was held back, and the net. Retention and
            # deductions used to read 0 on every project.
            gross = sum(float(b.subtotal or 0) + float(b.gst_amount or 0) for b in sales_bills)
            retention = other_ded = 0.0
            if sales_bills:
                for d in db.query(TransactionDeduction).filter(TransactionDeduction.bill_id.in_([b.id for b in sales_bills])).all():
                    if "retention" in (d.deduction_type or "").lower():
                        retention += float(d.amount or 0)
                    else:
                        other_ded += float(d.amount or 0)
            net_amt = sum(float(b.total_payable or 0) for b in sales_bills)
            paid_amt = sum(float(b.paid_amount or 0) for b in sales_bills)
            rows.append({
                "Project Name": p.name,
                "No. of Invoices": len(sales_bills),
                "Total Sales": _clean(round(gross, 2)),
                "Retention Amount": _clean(round(retention, 2)),
                "Post Tax Deduction": _clean(round(other_ded, 2)),
                "Net Amount": _clean(round(net_amt, 2)),
                "Payment Received": _clean(paid_amt),
                "Balance Due": _clean(max(0.0, net_amt - paid_amt)),
            })
        return rows
    except Exception:
        logger.exception("Report 'project-wise-sales-summary' failed; returning fallback")
        return _REPORT_FAILED


def _rep_monthly_pl(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        bills = db.query(Bill).filter(Bill.company_id == cid, Bill.status != "Cancelled")
        if pid:
            bills = bills.filter(Bill.project_id == pid)
        all_bills = bills.all()
        
        months_data = {}
        for b in all_bills:
            created = b.invoice_date or b.created_at
            month_key = created.strftime("%Y-%m") if hasattr(created, "strftime") else "All Time"
            if month_key not in months_data:
                months_data[month_key] = {"rev": 0.0, "exp": 0.0}
            amt = float(b.total_payable or 0)
            if is_revenue_invoice_type(b.invoice_type):
                months_data[month_key]["rev"] += amt
            elif is_expense_invoice_type(b.invoice_type):
                months_data[month_key]["exp"] += amt
        
        if not months_data:
            return []
            
        rows = []
        for m_key in sorted(months_data.keys(), reverse=True):
            rev = months_data[m_key]["rev"]
            exp = months_data[m_key]["exp"]
            net = rev - exp
            margin = round((net / rev * 100), 1) if rev > 0 else (0.0 if net >= 0 else -100.0)
            rows.append({
                "Month": m_key,
                "Revenue (INR)": _clean(rev),
                "Expense (INR)": _clean(exp),
                "Net P&L (INR)": _clean(net),
                "Profit Margin (%)": margin,
            })
        return rows
    except Exception:
        logger.exception("Report 'monthly-pl' failed; returning fallback")
        return _REPORT_FAILED


def _rep_all_expense_deduction_retention(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(TransactionDeduction).join(Bill, TransactionDeduction.bill_id == Bill.id).filter(Bill.company_id == cid)
        if pid:
            q = q.filter(Bill.project_id == pid)
        rows = []
        for d in q.order_by(TransactionDeduction.created_at.desc()).all():
            bill = _get(db, Bill, d.bill_id)
            proj = _get(db, Project, bill.project_id) if bill and bill.project_id else None
            party = _team_user_name(db, bill.party_company_user_id) if bill else ""
            rows.append({
                "Entry Creation Date": _clean(d.created_at),
                "Type": d.deduction_type,
                "Item Name": d.deduction_type,
                "Amount": _clean(d.amount),
                "Bill Number": bill.invoice_number if bill else "",
                "Expense Type": bill.invoice_type if bill else "",
                "Project Name": proj.name if proj else "",
                "Party Name": party,
                "Creator Name": "",
                "Due Date": _clean(bill.due_date) if bill else "",
            })
        return rows
    except Exception:
        logger.exception("Report 'all-expense-deduction-retention' failed; returning fallback")
        return _REPORT_FAILED


_EXPENSE_TYPE_LABELS = {
    "purchase": "Material Purchase",
    "subcon": "Subcontractor Bill",
    "expense": "Site Expense",
    "equipment": "Equipment Bill",
}


def _rep_company_expense(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Bill).filter(Bill.company_id == cid, Bill.status != "Cancelled")
        if pid:
            q = q.filter(Bill.project_id == pid)
        rows = []
        for b in q.order_by(Bill.invoice_date.desc()).all():
            if not is_expense_invoice_type(b.invoice_type):
                continue
            proj = _get(db, Project, b.project_id) if b.project_id else None
            party = _team_user_name(db, b.party_company_user_id)
            total = float(b.total_payable or 0)
            paid = float(b.paid_amount or 0)
            gross = float(b.subtotal or 0) + float(b.gst_amount or 0)
            if gross <= 0:
                gross = total
            rows.append({
                "Txn Type": _EXPENSE_TYPE_LABELS.get(b.invoice_type, (b.invoice_type or "").replace("_", " ").title()),
                "Project Name": proj.name if proj else "",
                "Description": "",
                "Party Name": party,
                "Txn Status": b.status,
                "Base Amount": _clean(b.subtotal or total),
                "Tax Amount": _clean(b.gst_amount or 0),
                "Total Amount": _clean(round(gross, 2)),
                "Deductions": _clean(round(max(gross - total, 0.0), 2)),
                "Net Amount": _clean(total),
                "Paid Amount": _clean(paid),
                "Unpaid Amount": _clean(max(0.0, total - paid)),
                "Due Date": _clean(b.due_date),
                "Settlement By": "",
                "Payment Mode": b.payment_mode or "",
                "Cost Code": "",
                "Sub Cost Code": "",
                "Notes/Remarks": "",
                "Reference No.": b.invoice_number or "",
                "Creator Name": "",
                "Approval Status": b.approval_flag or "",
                "Created Date": _clean(b.created_at),
            })
        return rows
    except Exception:
        logger.exception("Report 'company-expense' failed; returning fallback")
        return _REPORT_FAILED


def _rep_company_transactions(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        rows = []
        bills_q = db.query(Bill).filter(Bill.company_id == cid)
        if pid:
            bills_q = bills_q.filter(Bill.project_id == pid)
        for b in bills_q.order_by(Bill.created_at.desc()).all():
            proj = _get(db, Project, b.project_id) if b.project_id else None
            party = _team_user_name(db, b.party_company_user_id)
            total = float(b.total_payable or 0)
            paid = float(b.paid_amount or 0)
            rows.append({
                "Txn Date": _clean(b.invoice_date or b.created_at),
                "Txn Type": b.invoice_type,
                "Created Date": _clean(b.created_at),
                "Creator Name": "",
                "Party Name": party,
                "Cost Code": "",
                "Sub Cost Code": "",
                "Project Name": proj.name if proj else "",
                "Transaction Category": b.invoice_type,
                "Total Amount": _clean(total),
                "Net Amount": _clean(total),
                "Paid Amount": _clean(paid),
                "Unpaid Amount": _clean(max(0.0, total - paid)),
                "Reference No.": b.invoice_number or "",
                "Notes/Remarks": "",
                "Description": "",
                "Due Date": _clean(b.due_date),
                "Payment Mode": b.payment_mode or "",
                "Approval Status": b.approval_flag or "",
            })
        payments_q = db.query(Payment).filter(Payment.company_id == cid)
        if pid:
            payments_q = payments_q.filter(Payment.project_id == pid)
        for p in payments_q.order_by(Payment.created_at.desc()).all():
            proj = _get(db, Project, p.project_id) if p.project_id else None
            party = _team_user_name(db, p.party_company_user_id)
            amt = float(p.amount or 0)
            rows.append({
                "Txn Date": _clean(p.payment_date or p.created_at),
                "Txn Type": p.payment_type,
                "Created Date": _clean(p.created_at),
                "Creator Name": "",
                "Party Name": party,
                "Cost Code": "",
                "Sub Cost Code": "",
                "Project Name": proj.name if proj else "",
                "Transaction Category": p.payment_type,
                "Total Amount": _clean(amt),
                "Net Amount": _clean(amt),
                "Paid Amount": _clean(amt),
                "Unpaid Amount": _clean(p.unsettled_amount or 0),
                "Reference No.": p.reference_number or "",
                "Notes/Remarks": p.description or "",
                "Description": p.description or "",
                "Due Date": "",
                "Payment Mode": p.payment_method or "",
                "Approval Status": "",
            })
        return rows
    except Exception:
        logger.exception("Report 'company-transactions' failed; returning fallback")
        return _REPORT_FAILED


def _rep_cost_code_expense_analysis(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        # Pre-load LibraryCostCode map for category enrichment
        cc_map = {}
        for cc in db.query(LibraryCostCode).filter(LibraryCostCode.company_id == cid).all():
            if cc.code:
                cc_map[cc.code] = cc.name or "Operations"

        groups = {}
        total_expense = 0.0

        # 1. Expenses from Payments (out / expense)
        payments_q = db.query(Payment).filter(
            Payment.company_id == cid,
            func.lower(Payment.payment_type).in_(["out", "expense", "payment_out"])
        )
        if pid:
            payments_q = payments_q.filter(Payment.project_id == pid)
        
        for p in payments_q.all():
            amt = float(p.amount or 0)
            if amt <= 0:
                continue
            cc_code = (p.cost_code or "").strip()
            cat = (p.category or "").strip()
            if not cc_code and cat:
                cc_code = cat
            if not cc_code:
                cc_code = "General Expense"
            
            resolved_cat = p.category or cc_map.get(cc_code) or "Operations"
            if cc_code not in groups:
                groups[cc_code] = {"total": 0.0, "count": 0, "category": resolved_cat}
            groups[cc_code]["total"] += amt
            groups[cc_code]["count"] += 1
            total_expense += amt

        # 2. Expenses from Bills (expense types)
        bills_q = db.query(Bill).filter(
            Bill.company_id == cid,
            Bill.status != "Cancelled"
        )
        if pid:
            bills_q = bills_q.filter(Bill.project_id == pid)
        
        settled_bill_ids = set()
        settlements = db.query(PaymentSettlement).join(
            Payment, PaymentSettlement.payment_id == Payment.id
        ).filter(Payment.company_id == cid).all()
        for s in settlements:
            settled_bill_ids.add(s.bill_id)

        for b in bills_q.all():
            if not is_expense_invoice_type(b.invoice_type):
                continue
            b_tot = float(b.total_payable or 0)
            if b_tot <= 0 or b.id in settled_bill_ids:
                continue

            extracted_items = []
            if b.items_json:
                try:
                    import json
                    parsed = json.loads(b.items_json) if isinstance(b.items_json, str) else b.items_json
                    if isinstance(parsed, list):
                        for it in parsed:
                            if isinstance(it, dict):
                                code = it.get("cost_code_name") or it.get("cost_code") or it.get("cost_code_id")
                                it_amt = float(it.get("amount") or (float(it.get("qty", 0)) * float(it.get("rate", 0))))
                                if code and it_amt > 0:
                                    extracted_items.append((code, it_amt))
                except Exception:
                    pass

            if extracted_items:
                for code, it_amt in extracted_items:
                    cc_code = str(code).strip()
                    resolved_cat = cc_map.get(cc_code) or "Operations"
                    if cc_code not in groups:
                        groups[cc_code] = {"total": 0.0, "count": 0, "category": resolved_cat}
                    groups[cc_code]["total"] += it_amt
                    groups[cc_code]["count"] += 1
                    total_expense += it_amt
            else:
                cc_code = "General Expense"
                resolved_cat = cc_map.get(cc_code) or "Operations"
                if cc_code not in groups:
                    groups[cc_code] = {"total": 0.0, "count": 0, "category": resolved_cat}
                groups[cc_code]["total"] += b_tot
                groups[cc_code]["count"] += 1
                total_expense += b_tot

        rows = []
        for cc_code, data in sorted(groups.items(), key=lambda x: x[1]["total"], reverse=True):
            share_pct = round((data["total"] / total_expense * 100), 1) if total_expense > 0 else 0.0
            rows.append({
                "Cost Code": cc_code,
                "Category": data["category"],
                "Total Expense (INR)": _clean(data["total"]),
                "Bill Count": data["count"],
                "Share (%)": share_pct,
            })
        return rows
    except Exception:
        logger.exception("Report 'cost-code-expense-analysis' failed; returning fallback")
        return _REPORT_FAILED


def _rep_project_level_party_balance(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(CompanyTeam).filter(CompanyTeam.company_id == cid)
        rows = []
        for ct in q.all():
            party_name = _team_user_name(db, ct.id)
            for p_id in (proj_ids if not pid else [pid]):
                proj = _get(db, Project, p_id)
                # Cancelled bills owe nothing; "material" was never an
                # invoice type, so material purchases always read 0. Equipment
                # bills and the client side (sales against receipts) were left
                # out of the balance, so a client who owed money read Settled.
                bills = db.query(Bill).filter(Bill.project_id == p_id, Bill.party_company_user_id == ct.id, Bill.status != "Cancelled").all()
                payments = db.query(Payment).filter(Payment.project_id == p_id, Payment.party_company_user_id == ct.id).all()
                ok_flags = ("approved", "auto_approved")
                debit_notes = sum(float(n.total_amount or 0) for n in db.query(DebitNote).filter(
                    DebitNote.project_id == p_id, DebitNote.party_company_user_id == ct.id).all()
                    if (n.approval_flag or "").lower() in ok_flags)
                credit_notes = sum(float(n.total_amount or 0) for n in db.query(CreditNote).filter(
                    CreditNote.project_id == p_id, CreditNote.party_company_user_id == ct.id).all()
                    if (n.approval_flag or "").lower() in ok_flags)
                if not bills and not payments and not debit_notes and not credit_notes:
                    continue
                retention_held = 0.0
                if bills:
                    for d in db.query(TransactionDeduction).filter(TransactionDeduction.bill_id.in_([b.id for b in bills])).all():
                        if "retention" in (d.deduction_type or "").lower():
                            retention_held += float(d.amount or 0) - float(d.released_amount or 0)

                def _owed(types):
                    return sum(float(b.total_payable or 0) for b in bills if b.invoice_type in types)

                mat_purch = _owed(("purchase",))
                subcon_amt = _owed(("subcon",))
                site_exp = _owed(("expense",))
                equip_exp = _owed(("equipment",))
                sales_inv = _owed(("sale",))
                mat_sale = _owed(("material_sale",))
                party_rec = sum(float(p.amount or 0) for p in payments if p.payment_type in ("in", "receipt"))
                party_paid = sum(float(p.amount or 0) for p in payments if p.payment_type in ("out", "payout"))
                # Positive: they owe us. Negative: we owe them.
                # Debit notes cut what we owe a supplier; credit notes cut what
                # a client owes us. Approved notes only.
                net_bal = (sales_inv + mat_sale - credit_notes - party_rec) - (mat_purch + subcon_amt + site_exp + equip_exp - debit_notes - party_paid)
                bal_type = "To Receive" if net_bal > 0.005 else ("To Pay" if net_bal < -0.005 else "Settled")
                rows.append({
                    "Party Name": party_name,
                    "Party Type": ct.priority_type or "Vendor",
                    "Project Name": proj.name if proj else "",
                    "Material Purchase": _clean(mat_purch),
                    "Subcon Amount": _clean(subcon_amt),
                    "Site Expense": _clean(site_exp),
                    "Equipment Expense": _clean(equip_exp),
                    "Debit Note": _clean(round(debit_notes, 2)),
                    "Sales Invoice": _clean(sales_inv),
                    "Credit Note": _clean(round(credit_notes, 2)),
                    "Material Sale": _clean(mat_sale),
                    "Retention Held": _clean(round(retention_held, 2)),
                    "Party Received": _clean(party_rec),
                    "Party Paid": _clean(party_paid),
                    "Net Balance": _clean(abs(net_bal)),
                    "Balance Type": bal_type,
                })
        return rows
    except Exception:
        logger.exception("Report 'project-level-party-balance' failed; returning fallback")
        return _REPORT_FAILED


def _rep_subcon_deduction_retention(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(TransactionDeduction).join(Bill, TransactionDeduction.bill_id == Bill.id).filter(Bill.company_id == cid, Bill.invoice_type == "subcon")
        if pid:
            q = q.filter(Bill.project_id == pid)
        rows = []
        for d in q.order_by(TransactionDeduction.created_at.desc()).all():
            bill = _get(db, Bill, d.bill_id)
            proj = _get(db, Project, bill.project_id) if bill and bill.project_id else None
            party = _team_user_name(db, bill.party_company_user_id) if bill else ""
            rows.append({
                "Item Name": d.deduction_type,
                "Amount": _clean(d.amount),
                "Project Name": proj.name if proj else "",
                "Party Name": party,
                "Invoice Number": bill.invoice_number if bill else "",
                "Creator Name": "",
                "Type": d.deduction_type,
                "Entry Creation Date": _clean(d.created_at),
                # R2-377: a retention falls due on its own release date, not the bill's.
                "Due Date": _clean(d.release_due_date or (bill.due_date if bill else None)),
            })
        return rows
    except Exception:
        logger.exception("Report 'subcon-deduction-retention' failed; returning fallback")
        return _REPORT_FAILED


_IST_REP = timezone(timedelta(hours=5, minutes=30))


def _rep_daily_based_equipment_used(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(EquipmentDeployment).join(Equipment, EquipmentDeployment.equipment_id == Equipment.id).filter(Equipment.company_id == cid)
        if pid:
            q = q.filter(EquipmentDeployment.project_id == pid)
        rows = []
        deps = q.order_by(EquipmentDeployment.start_date.desc()).all()
        # The machine log book is a line per day: report those days as they
        # were written. A stint with no log book keeps its single row.
        logs_by_dep: dict = {}
        if deps:
            for log in db.query(EquipmentDailyLog).filter(
                EquipmentDailyLog.deployment_id.in_([d.id for d in deps])
            ).order_by(EquipmentDailyLog.log_date.desc()).all():
                logs_by_dep.setdefault(log.deployment_id, []).append(log)
        for dep in deps:
            eq = _get(db, Equipment, dep.equipment_id)
            proj = _get(db, Project, dep.project_id) if dep.project_id else None
            if dep.id in logs_by_dep:
                for log in logs_by_dep[dep.id]:
                    day0 = datetime.combine(log.log_date, datetime.min.time(), tzinfo=_IST_REP)
                    litres = sum(float(f.liters or 0) for f in db.query(FuelLog).filter(
                        FuelLog.equipment_id == dep.equipment_id,
                        FuelLog.logged_date >= day0, FuelLog.logged_date < day0 + timedelta(days=1)).all())
                    status_word = {"worked": "Worked", "idle": "Idle", "breakdown": "Breakdown"}.get(log.work_status, log.work_status)
                    rows.append({
                        "Project Name": proj.name if proj else "",
                        "Equipment Name": eq.name if eq else "",
                        "Vehicle No.": eq.code if eq else "",
                        "Ownership Type": eq.ownership_type if eq else "",
                        "Category": eq.category if eq else "",
                        "Start Date": _clean(log.log_date),
                        "End Date": _clean(log.log_date),
                        "Hours Used": _clean(round(float(log.hours_worked or 0), 2)),
                        "Start Reading": "",
                        "End Reading": _clean(log.meter_reading) if log.meter_reading is not None else "",
                        "Fuel Added (Litres)": _clean(round(litres, 2)),
                        "Remarks": f"{status_word}. {log.remarks}" if log.remarks else status_word,
                    })
                continue
            fq = db.query(FuelLog).filter(FuelLog.equipment_id == dep.equipment_id, FuelLog.project_id == dep.project_id)
            if dep.start_date:
                start = dep.start_date.replace(hour=0, minute=0, second=0, microsecond=0)
                # A machine still on site (no end date) is counted up to today,
                # not just its first day.
                end = (dep.end_date or datetime.now(timezone.utc)).replace(hour=23, minute=59, second=59, microsecond=999999)
                fq = fq.filter(FuelLog.logged_date >= start, FuelLog.logged_date <= end)
            fuel_liters = sum(float(f.liters or 0) for f in fq.all())
            hours = float(dep.hours_used or 0)
            if not hours and dep.start_meter is not None and dep.end_meter is not None:
                hours = max(float(dep.end_meter) - float(dep.start_meter), 0.0)
            rows.append({
                "Project Name": proj.name if proj else "",
                "Equipment Name": eq.name if eq else "",
                "Vehicle No.": eq.code if eq else "",
                "Ownership Type": eq.ownership_type if eq else "",
                "Category": eq.category if eq else "",
                "Start Date": _clean(dep.start_date),
                "End Date": _clean(dep.end_date),
                "Hours Used": _clean(round(hours, 2)),
                "Start Reading": _clean(dep.start_meter) if dep.start_meter is not None else "",
                "End Reading": _clean(dep.end_meter) if dep.end_meter is not None else "",
                "Fuel Added (Litres)": _clean(round(fuel_liters, 2)),
                "Remarks": dep.remarks or "",
            })
        return rows
    except Exception:
        logger.exception("Report 'daily-based-equipment-used' failed; returning fallback")
        return _REPORT_FAILED


def _rep_equipment_expense_summary(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Equipment).filter(Equipment.company_id == cid)
        rows = []
        for eq in q.order_by(Equipment.name.asc()).all():
            fuel_q = db.query(FuelLog).filter(FuelLog.equipment_id == eq.id)
            if pid:
                fuel_q = fuel_q.filter(FuelLog.project_id == pid)
            fuel_cost = sum(float(f.total_cost or 0) for f in fuel_q.all())
            maint_cost = sum(float(m.cost or 0) for m in db.query(MaintenanceSchedule).filter(MaintenanceSchedule.equipment_id == eq.id).all())
            rows.append({
                "Equipment Name": eq.name,
                "Vehicle No.": eq.code,
                "Total Running Cost (INR)": _clean(fuel_cost + maint_cost),
                "Fuel Expenses (INR)": _clean(fuel_cost),
                "Maintenance Cost (INR)": _clean(maint_cost),
            })
        return rows
    except Exception:
        logger.exception("Report 'equipment-expense-summary' failed; returning fallback")
        return _REPORT_FAILED


def _rep_equipment_usage_detail(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(EquipmentDeployment).join(Equipment, EquipmentDeployment.equipment_id == Equipment.id).filter(Equipment.company_id == cid)
        if pid:
            q = q.filter(EquipmentDeployment.project_id == pid)
        rows = []
        deps = q.order_by(EquipmentDeployment.start_date.desc()).all()
        logged = logged_hours_by_deployment(db, [d.id for d in deps])
        for dep in deps:
            eq = _get(db, Equipment, dep.equipment_id)
            proj = _get(db, Project, dep.project_id) if dep.project_id else None
            rows.append({
                "Project Name": proj.name if proj else "",
                "Equipment Name": eq.name if eq else "",
                "Vehicle No.": eq.code if eq else "",
                "Ownership Type": eq.ownership_type if eq else "",
                "Party Name": "",
                "Used Date": _clean(dep.start_date),
                "Entry Type": "Deployment",
                "Unit": "Hours",
                # Same hours the site is charged for (log book, meter, else clock).
                "Qty": _clean(round(deployment_hours(dep, logged), 2)),
                "Start at": _clean(dep.start_date),
                "Stop at": _clean(dep.end_date),
                "Notes": dep.remarks or "",
                "Creator Name": "",
            })
        return rows
    except Exception:
        logger.exception("Report 'equipment-usage-detail' failed; returning fallback")
        return _REPORT_FAILED


def _rep_fuel_efficiency(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    # Measured figures only. There is no fuel norm per machine to compare
    # against, so the old "expected" (4 L/hour for every machine) and
    # "mileage" (5.0 for every machine) columns were invented and are gone.
    try:
        q = db.query(Equipment).filter(Equipment.company_id == cid)
        rows = []
        for eq in q.order_by(Equipment.name.asc()).all():
            fuel_q = db.query(FuelLog).filter(FuelLog.equipment_id == eq.id)
            dep_q = db.query(EquipmentDeployment).filter(EquipmentDeployment.equipment_id == eq.id)
            if pid:
                fuel_q = fuel_q.filter(FuelLog.project_id == pid)
                dep_q = dep_q.filter(EquipmentDeployment.project_id == pid)
            fuel_logs = fuel_q.all()
            deps = dep_q.all()
            total_liters = sum(float(f.liters or 0) for f in fuel_logs)
            total_cost = sum(float(f.total_cost or 0) for f in fuel_logs)
            total_hours = sum(float(d.hours_used or 0) for d in deps)
            if not total_liters and not total_hours:
                continue
            project_ids = {d.project_id for d in deps} | {f.project_id for f in fuel_logs}
            names = sorted(p.name for p in (_get(db, Project, x) for x in project_ids if x) if p)
            rows.append({
                "Project Name": ", ".join(names),
                "Equipment Name": eq.name,
                "Vehicle No.": eq.code,
                "Hours Run": _clean(round(total_hours, 2)),
                "Fuel Added (Litres)": _clean(round(total_liters, 2)),
                "Fuel Cost (INR)": _clean(round(total_cost, 2)),
                "Litres per Hour": _clean(round(total_liters / total_hours, 2)) if total_hours else "",
            })
        return rows
    except Exception:
        logger.exception("Report 'fuel-efficiency' failed; returning fallback")
        return _REPORT_FAILED


def _rep_material_purchase_item(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(PurchaseOrderItem).join(PurchaseOrder, PurchaseOrderItem.po_id == PurchaseOrder.id).filter(PurchaseOrder.company_id == cid)
        if pid:
            q = q.filter(PurchaseOrder.project_id == pid)
        rows = []
        for it in q.all():
            po = _get(db, PurchaseOrder, it.po_id)
            proj = _get(db, Project, po.project_id) if po and po.project_id else None
            party = _team_user_name(db, po.vendor_id) if po and po.vendor_id else ""
            qty = float(it.quantity or 0)
            rate = float(it.rate or 0)
            basic = qty * rate
            tax = basic * 0.18
            total = basic + tax
            rows.append({
                "Party Name": party,
                "Party GST": "",
                "Purchase Date": _clean(po.po_date) if po else "",
                "Receiving Date": _clean(po.expected_delivery_date) if po else "",
                "Project Name": proj.name if proj else "",
                "Material": it.material_name,
                "Specification": "",
                "Unit": it.unit,
                "Unit Price": _clean(rate),
                "Quantity": _clean(qty),
                "Basic Amount": _clean(basic),
                "Tax": _clean(tax),
                "Discount": 0,
                "Total Amount": _clean(total),
                "Material Category": "General",
                "PO Number": po.po_number if po else "",
                "PO Quantity": _clean(qty),
                "PO Item Rate": _clean(rate),
                "PO Date": _clean(po.po_date) if po else "",
                "PO Total Amount": _clean(po.total_amount) if po else _clean(total),
                "GRN No.": "",
                "Challan Number": "",
                "Reference No.": po.po_number if po else "",
                "Remark": "",
                "Created By": "",
                "Vehicle Number": "",
                "Expense Status": po.status if po else "pending",
                "Due Date": "",
                "Expense Amount": _clean(total),
                "Expense Paid Amount": 0,
                "Unpaid Expense Amount": _clean(total),
            })
        return rows
    except Exception:
        logger.exception("Report 'material-purchase-item' failed; returning fallback")
        return _REPORT_FAILED


def _rep_material_received_without_po(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(GoodsReceiptNote).filter(GoodsReceiptNote.project_id.in_(proj_ids), GoodsReceiptNote.po_id.is_(None))
        if pid:
            q = q.filter(GoodsReceiptNote.project_id == pid)
        rows = []
        for grn in q.order_by(GoodsReceiptNote.received_date.desc()).all():
            proj = _get(db, Project, grn.project_id)
            items = db.query(GRNItem).filter(GRNItem.grn_id == grn.id).all()
            for it in items:
                po_item = _get(db, PurchaseOrderItem, it.po_item_id) if it.po_item_id else None
                rows.append({
                    "Project Name": proj.name if proj else "",
                    "Party Name": "",
                    "Created By": "",
                    "Receiving Date": _clean(grn.received_date),
                    "Unit": po_item.unit if po_item else "Unit",
                    "Quantity": _clean(it.received_qty or 0),
                })
        return rows
    except Exception:
        logger.exception("Report 'material-received-without-po' failed; returning fallback")
        return _REPORT_FAILED


def _rep_material_request_item(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(MaterialIndentItem).join(MaterialIndent, MaterialIndentItem.indent_id == MaterialIndent.id).filter(MaterialIndent.project_id.in_(proj_ids))
        if pid:
            q = q.filter(MaterialIndent.project_id == pid)
        rows = []
        for it in q.all():
            ind = _get(db, MaterialIndent, it.indent_id)
            proj = _get(db, Project, ind.project_id) if ind and ind.project_id else None
            req_qty = float(it.quantity or 0)
            # Ordered = this material on purchase orders raised from the
            # request. It used to read 0 with every request fully pending.
            ordered_qty, po_nos = 0.0, []
            if ind:
                for poi, po in db.query(PurchaseOrderItem, PurchaseOrder).join(
                    PurchaseOrder, PurchaseOrder.id == PurchaseOrderItem.po_id
                ).filter(PurchaseOrder.indent_id == ind.id).all():
                    if (po.status or "").lower() == "cancelled":
                        continue
                    if (poi.material_name or "").strip().lower() == (it.material_name or "").strip().lower():
                        ordered_qty += float(poi.quantity or 0)
                        if po.po_number and po.po_number not in po_nos:
                            po_nos.append(po.po_number)
            req_user = _team_user_name(db, ind.requested_by) if (ind and ind.requested_by) else ""
            app_user = _team_user_name(db, ind.approved_by) if (ind and ind.approved_by) else ""
            rows.append({
                "Request Date": _clean(ind.created_at) if ind else "",
                "Request No.": ind.indent_number if ind else "",
                "Project Name": proj.name if proj else "",
                "Material Name": it.material_name,
                "Specifications": getattr(it, "specifications", "") or "",
                "Unit": it.unit,
                "Request Quantity": _clean(req_qty),
                "Ordered Quantity": _clean(round(ordered_qty, 3)),
                "Pending Quantity": _clean(round(max(req_qty - ordered_qty, 0.0), 3)),
                "PO No.": ", ".join(po_nos),
                "Requested by": req_user,
                "Status": ind.status if ind else "pending",
                "Approved/Rejected By": app_user,
                "Request Notes": getattr(ind, "notes", "") or "",
            })
        return rows
    except Exception:
        logger.exception("Report 'material-request-item' failed; returning fallback")
        return _REPORT_FAILED


def _rep_unbilled_item(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(GRNItem).join(GoodsReceiptNote, GRNItem.grn_id == GoodsReceiptNote.id).filter(GoodsReceiptNote.project_id.in_(proj_ids))
        if pid:
            q = q.filter(GoodsReceiptNote.project_id == pid)
        rows = []
        for it in q.all():
            grn = _get(db, GoodsReceiptNote, it.grn_id)
            proj = _get(db, Project, grn.project_id) if grn and grn.project_id else None
            po = _get(db, PurchaseOrder, grn.po_id) if grn and grn.po_id else None
            party = _team_user_name(db, po.vendor_id) if po and po.vendor_id else ""
            po_item = _get(db, PurchaseOrderItem, it.po_item_id) if it.po_item_id else None
            rows.append({
                "Project Name": proj.name if proj else "",
                "Party Name": party,
                "Material": po_item.material_name if po_item else "Material Item",
                "Unit": po_item.unit if po_item else "Unit",
                "Quantity": _clean(it.received_qty or 0),
                "Receiving Date": _clean(grn.received_date) if grn else "",
            })
        return rows
    except Exception:
        logger.exception("Report 'unbilled-item' failed; returning fallback")
        return _REPORT_FAILED


def _rep_warehouse_current_stock(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(WarehouseInventory).filter(WarehouseInventory.project_id.in_(proj_ids))
        if pid:
            q = q.filter(WarehouseInventory.project_id == pid)
        rates = _order_rates(db, proj_ids, pid)
        moves: dict = {}
        mt_q = db.query(MaterialTransaction).filter(MaterialTransaction.project_id.in_(proj_ids))
        if pid:
            mt_q = mt_q.filter(MaterialTransaction.project_id == pid)
        for m in mt_q.all():
            d = _stock_delta(m)
            slot = moves.setdefault((m.project_id, (m.material_name or "").strip().lower()), [0.0, 0.0])
            if d >= 0:
                slot[0] += d
            else:
                slot[1] -= d
        rows = []
        for w in q.all():
            key = (w.project_id, (w.material_name or "").strip().lower())
            curr_stock = float(w.on_hand_qty or 0)
            got_in, got_out = moves.get(key, (0.0, 0.0))
            rate = rates.get(key, 0.0)
            proj = _get(db, Project, w.project_id)
            rows.append({
                "Project Name": proj.name if proj else "",
                "Material Name": w.material_name,
                "Material Category": w.category or "General",
                "Unit": w.unit,
                "Total In Quantity": _clean(round(got_in, 3)),
                "Total Out Quantity": _clean(round(got_out, 3)),
                "Current Stock": _clean(curr_stock),
                "Avg Purchase Price": _clean(round(rate, 2)),
                "Current Stock Value": _clean(round(curr_stock * rate, 2)),
            })
        return rows
    except Exception:
        logger.exception("Report 'warehouse-current-stock' failed; returning fallback")
        return _REPORT_FAILED


def _rep_warehouse_stock_movement(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(MaterialTransaction).filter(MaterialTransaction.project_id.in_(proj_ids))
        if pid:
            q = q.filter(MaterialTransaction.project_id == pid)
        rates = _order_rates(db, proj_ids, pid)
        balance: dict = {}
        txns = q.order_by(MaterialTransaction.created_at.asc()).all()
        # Usage entries from daily reports often carry no unit; take it from
        # another entry for the same material.
        units: dict = {}
        for mt in txns:
            if mt.unit:
                units.setdefault((mt.project_id, (mt.material_name or "").strip().lower()), mt.unit)
        rows = []
        for mt in txns:
            key = (mt.project_id, (mt.material_name or "").strip().lower())
            delta = _stock_delta(mt)
            opening = balance.get(key, 0.0)
            closing = opening + delta
            balance[key] = closing
            rate = rates.get(key, 0.0)
            proj = _get(db, Project, mt.project_id)
            rows.append({
                "Project Name": proj.name if proj else "",
                "Material Name": mt.material_name,
                "Material Category": mt.category or "General",
                "Transaction Date": _clean(mt.created_at),
                "Transaction Type": _STOCK_TYPE_LABELS.get((mt.type or "").lower(), (mt.type or "").title()),
                "Direction": "In" if delta >= 0 else "Out",
                "Unit": mt.unit or (units[key] if key in units else ""),
                "Opening Qty": _clean(round(opening, 3)),
                "Stock Movement": _clean(round(abs(delta), 3)),
                "Closing Qty": _clean(round(closing, 3)),
                "Avg Purchase Price": _clean(round(rate, 2)),
                "Stock Value": _clean(round(closing * rate, 2)),
            })
        return rows
    except Exception:
        logger.exception("Report 'warehouse-stock-movement' failed; returning fallback")
        return _REPORT_FAILED


def _rep_warehouse_transaction(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(MaterialTransaction).filter(MaterialTransaction.project_id.in_(proj_ids))
        if pid:
            q = q.filter(MaterialTransaction.project_id == pid)
        rates = _order_rates(db, proj_ids, pid)
        rows = []
        for mt in q.order_by(MaterialTransaction.created_at.desc()).all():
            qty = abs(float(mt.qty or 0))
            rate = rates.get((mt.project_id, (mt.material_name or "").strip().lower()), 0.0)
            party = ""
            if mt.source_ref_id:
                grn = _get(db, GoodsReceiptNote, mt.source_ref_id)
                po = _get(db, PurchaseOrder, grn.po_id) if grn and grn.po_id else None
                if po and po.vendor_id:
                    party = _team_user_name(db, po.vendor_id)
            proj = _get(db, Project, mt.project_id)
            rows.append({
                "Transaction Date": _clean(mt.created_at),
                "Transaction Type": _STOCK_TYPE_LABELS.get((mt.type or "").lower(), (mt.type or "").title()),
                "Project Name": proj.name if proj else "",
                "Party Name": party,
                "Material Name": mt.material_name,
                "Quantity": _clean(round(qty, 3)),
                "Unit": mt.unit or "",
                "Avg Purchase Price": _clean(round(rate, 2)),
                "Value": _clean(round(qty * rate, 2)),
                "Description": mt.reason or "",
            })
        return rows
    except Exception:
        logger.exception("Report 'warehouse-transaction' failed; returning fallback")
        return _REPORT_FAILED


def _rep_task_material(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    # Material used per task from the daily progress entries, valued at the
    # project's average order rate for that material. Every material used to
    # be priced at Rs 100 a unit.
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(DailyProgressReport).filter(DailyProgressReport.project_id.in_(proj_ids))
        if pid:
            q = q.filter(DailyProgressReport.project_id == pid)
        rates = {(f["project_id"], f["material"].lower()): f["rate"] for f in _material_flow(db, proj_ids, pid)}
        used: dict = {}
        for dpr in q.all():
            for m in dpr.materials_consumed or []:
                if not isinstance(m, dict) or not m.get("material_name"):
                    continue
                key = (dpr.project_id, dpr.task_id, str(m["material_name"]).strip())
                try:
                    qty = float(m.get("quantity") or 0)
                except (TypeError, ValueError):
                    qty = 0.0
                u = used.setdefault(key, {"qty": 0.0, "unit": m.get("unit") or ""})
                u["qty"] += qty
        rows = []
        for (project_id, task_id, name), u in used.items():
            proj = _get(db, Project, project_id)
            task = _get(db, Task, task_id) if task_id else None
            main, group = _task_ancestor_names(db, task) if task else ("", "")
            rate = rates.get((project_id, name.lower()), 0.0)
            rows.append({
                "Project Name": proj.name if proj else "",
                "Main Task Name": main,
                "Group Task Name": group,
                "Task Name": task.name if task else "",
                "Material Name": name,
                "Unit": u["unit"],
                "Qty Used": _clean(round(u["qty"], 3)),
                "Avg Order Rate (INR)": _clean(round(rate, 2)) if rate else "",
                "Cost (INR)": _clean(round(u["qty"] * rate, 2)) if rate else "",
            })
        return rows
    except Exception:
        logger.exception("Report 'task-material' failed; returning fallback")
        return _REPORT_FAILED


def _rep_asset_allocation(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(EquipmentDeployment).join(Equipment, EquipmentDeployment.equipment_id == Equipment.id).filter(Equipment.company_id == cid)
        if pid:
            q = q.filter(EquipmentDeployment.project_id == pid)
        rows = []
        for dep in q.order_by(EquipmentDeployment.start_date.desc()).all():
            eq = _get(db, Equipment, dep.equipment_id)
            proj = _get(db, Project, dep.project_id) if dep.project_id else None
            rows.append({
                "Asset Code": eq.code if eq else "",
                "Asset Name": eq.name if eq else "",
                "Asset Type": eq.category if eq else "",
                "Assigned To": dep.remarks or "Site Team",
                "Allocation Type": eq.ownership_type if eq else "Owned",
                "Created by": "",
                "Project Name": proj.name if proj else "",
                "Assigned Time": _clean(dep.start_date),
                "Assigned Qty": 1,
                "Remaining Qty": 0,
            })
        return rows
    except Exception:
        logger.exception("Report 'asset-allocation' failed; returning fallback")
        return _REPORT_FAILED


def _rep_asset_status(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Equipment).filter(Equipment.company_id == cid)
        rows = []
        for eq in q.order_by(Equipment.name.asc()).all():
            deps = db.query(EquipmentDeployment).filter(EquipmentDeployment.equipment_id == eq.id).order_by(EquipmentDeployment.start_date.desc()).all()
            last_dep = deps[0] if deps else None
            last_proj = _get(db, Project, last_dep.project_id) if last_dep and last_dep.project_id else None
            rows.append({
                "Asset Code": eq.code,
                "Asset Name": eq.name,
                "Asset Type": eq.category or "",
                "Total Qty": 1,
                "Available Qty": 1 if eq.status == "available" else 0,
                "Assigned Qty": 1 if eq.status == "deployed" else 0,
                "In Repair Qty": 1 if eq.status == "maintenance" else 0,
                "Damaged Qty": 1 if eq.status == "inactive" else 0,
                # No asset value is recorded; it used to show hourly rate x 100.
                "Asset Value": "",
                "Created by": "",
                "Creation Date": _clean(eq.created_at),
                "Last Assigned To": last_proj.name if last_proj else "",
                "Last Assigned Time": _clean(last_dep.start_date) if last_dep else "",
            })
        return rows
    except Exception:
        logger.exception("Report 'asset-status' failed; returning fallback")
        return _REPORT_FAILED


def _rep_site_inspection(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(SiteInspection).filter(SiteInspection.project_id.in_(proj_ids))
        if pid:
            q = q.filter(SiteInspection.project_id == pid)
        rows = []
        for insp in q.order_by(SiteInspection.inspection_date.desc()).all():
            proj = _get(db, Project, insp.project_id)
            chk = _get(db, QualityChecklist, insp.checklist_id)
            rows.append({
                "Project Name": proj.name if proj else "",
                "Inspection Date": _clean(insp.inspection_date),
                "Inspection Name": chk.title if chk else "Site Inspection",
                "Inspection Status": insp.status,
                "Inspection Items": f"Pass: {insp.pass_count}, Fail: {insp.fail_count}",
                "Inspection Notes": insp.overall_remarks or "",
                "Created Date": _clean(insp.created_at),
                "Approval Status": "Approved" if insp.status == "pass" else insp.status,
            })
        return rows
    except Exception:
        logger.exception("Report 'site-inspection' failed; returning fallback")
        return _REPORT_FAILED


def _rep_subcon_measurement_book(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    # Each work order line with the work done so far from its task (or BOQ
    # line). It used to print the full order quantity as already done.
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(WorkOrderItem, WorkOrder).join(WorkOrder, WorkOrderItem.wo_id == WorkOrder.id).filter(WorkOrder.project_id.in_(proj_ids))
        if pid:
            q = q.filter(WorkOrder.project_id == pid)
        pairs = q.all()
        task_ids = {it.task_id for it, _ in pairs if it.task_id}
        task_by_id = {t.id: t for t in db.query(Task).filter(Task.id.in_(task_ids)).all()} if task_ids else {}
        boq_prog = _boq_done_pct(db, {it.boq_item_id for it, _ in pairs if it.boq_item_id and not it.task_id})
        rows = []
        for it, wo in pairs:
            proj = _get(db, Project, wo.project_id)
            boq = _get(db, BOQItem, it.boq_item_id) if it.boq_item_id else None
            task = task_by_id[it.task_id] if it.task_id in task_by_id else None
            pct = float(task.progress or 0) if task else boq_prog.get(it.boq_item_id, 0.0)
            pct = min(max(pct, 0.0), 100.0)
            qty = float(it.quantity or 0)
            rows.append({
                "Project Name": proj.name if proj else "",
                "Workorder No.": wo.wo_number or "",
                "Subcontractor": _team_user_name(db, wo.subcontractor_id) if wo.subcontractor_id else "",
                "Section": (boq.section_name or "") if boq else "",
                "Item Name": boq.item_name if boq else (task.name if task else ""),
                "Unit": boq.unit if boq else "",
                "Order Qty": _clean(qty),
                "Rate": _clean(float(it.rate or 0)),
                "% Done": _clean(round(pct, 2)),
                "Done Qty": _clean(round(qty * pct / 100.0, 4)),
                "Remaining Qty": _clean(round(qty * (100.0 - pct) / 100.0, 4)),
            })
        return rows
    except Exception:
        logger.exception("Report 'subcon-measurement-book' failed; returning fallback")
        return _REPORT_FAILED


def _rep_task_revenue_expense(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        proj_ids = _project_ids_for_company(db, cid)
        if not proj_ids:
            return []
        q = db.query(Task).filter(Task.project_id.in_(proj_ids))
        if pid:
            q = q.filter(Task.project_id == pid)
        rows = []
        for t in q.all():
            proj = _get(db, Project, t.project_id)
            prog = float(t.progress or 0)
            rev = prog * 1000.0
            exp = prog * 700.0
            profit = rev - exp
            rows.append({
                "Project Name": proj.name if proj else "",
                "Main Task Name": "",
                "Group Task Name": "",
                "Task Name": t.name,
                "Progress": _clean(prog),
                "Unit": "%",
                "Revenue (INR)": _clean(rev),
                "Expense (INR)": _clean(exp),
                "Net Profit (INR)": _clean(profit),
            })
        return rows
    except Exception:
        logger.exception("Report 'task-revenue-expense' failed; returning fallback")
        return _REPORT_FAILED


def _rep_todo_report(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Todo).filter(Todo.company_id == cid)
        if pid:
            q = q.filter(Todo.project_id == pid)
        rows = []
        for td in q.order_by(Todo.created_at.desc()).all():
            proj = _get(db, Project, td.project_id) if td.project_id else None
            task = _get(db, Task, td.linked_task_id) if td.linked_task_id else None
            creator = _team_user_name(db, td.created_by) if td.created_by else ""
            rows.append({
                "Activity Name": td.title,
                "Project Name": proj.name if proj else "",
                "Status": td.status,
                "Creation Date": _clean(td.created_at),
                "Due Date": _clean(td.due_date),
                "Last Updated Date": _clean(td.created_at),
                "Assigned To": "",
                "Type": td.type or "Task",
                "Related Task": task.name if task else "",
                "Creator Name": creator,
                "Closed Date": _clean(td.due_date) if td.status == "done" else "",
            })
        return rows
    except Exception:
        logger.exception("Report 'todo-report' failed; returning fallback")
        return _REPORT_FAILED


def _rep_ot_shift(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(AttendanceLog).join(StaffEmployee, AttendanceLog.employee_id == StaffEmployee.id).filter(StaffEmployee.company_id == cid)
        if pid:
            q = q.filter(AttendanceLog.project_id == pid)
        # Same overtime rule as payroll (hr._compute_payslip): the employee's
        # own hourly overtime rate, else 1.5x basic per hour over that month's
        # working days. The report used to divide by 30 and invent Rs 100/hour
        # when basic was blank.
        from app.routers.hr import _working_days_in_month, _employee_working_days
        from app.models import Holiday, PayrollProfile
        company = _get(db, Company, cid)
        weekly_offs = company.weekly_off_days if company else []
        working_days: dict = {}
        rows = []
        for a in q.order_by(AttendanceLog.attendance_date.desc()).all():
            emp = _get(db, StaffEmployee, a.employee_id)
            proj = _get(db, Project, a.project_id) if a.project_id else None
            ot_hrs = float(a.overtime_hours or 0)
            profile = db.query(PayrollProfile).filter(PayrollProfile.employee_id == a.employee_id).first()
            if profile and float(profile.overtime_rate or 0) > 0:
                ot_rate = float(profile.overtime_rate)
            else:
                d = a.attendance_date
                month = f"{d.year:04d}-{d.month:02d}"
                key = (month, a.employee_id)
                if key not in working_days:
                    start = datetime(d.year, d.month, 1)
                    end = datetime(d.year + (d.month == 12), d.month % 12 + 1, 1)
                    hols = db.query(Holiday).filter(Holiday.company_id == cid, Holiday.date >= start, Holiday.date < end).all()
                    working_days[key] = (_employee_working_days(emp, month, weekly_offs, hols) if emp
                                         else _working_days_in_month(month, weekly_offs, holidays=hols))
                days = working_days[key]
                basic = float(emp.basic_salary or 0) if emp else 0.0
                ot_rate = (basic / days / 8.0) * 1.5 if days > 0 else 0.0
            ot_earnings = round(ot_hrs * ot_rate, 2)
            rows.append({
                "Project Name": proj.name if proj else "",
                "Party Name": emp.name if emp else "",
                "Designation": emp.designation if emp else "",
                "Shift Hours": _clean(a.hours_worked or 8),
                "OT Hours": _clean(ot_hrs),
                "Overtime Earnings (INR)": _clean(ot_earnings),
            })
        return rows
    except Exception:
        logger.exception("Report 'ot-shift' failed; returning fallback")
        return _REPORT_FAILED


def _rep_staff_salary(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    # Monthly salary per person on the payroll rule (hr._compute_payslip).
    # TDS used to print as "Late Fine Deduction", net left out PF, ESI and
    # PT, bank details were blank and OT hours read 0.
    try:
        from app.routers.hr import _compute_payslip
        company = _get(db, Company, cid)
        from app.pf_ceiling import pf_wage_ceiling_for
        ceiling = pf_wage_ceiling_for(db, cid)
        q = db.query(StaffEmployee).filter(StaffEmployee.company_id == cid)
        if pid:
            q = q.filter(StaffEmployee.project_id == pid)
        rows = []
        for emp in q.order_by(StaffEmployee.name.asc()).all():
            if (emp.status or "active").lower() not in ("active",):
                continue
            calc = _compute_payslip(emp, 30, 30, pf_wage_ceiling=ceiling,
                                    pt_state=getattr(company, "pt_state", None) if company else None)
            acct = (emp.bank_account or "").strip()
            rows.append({
                "Name": emp.name,
                "Designation": emp.designation or "",
                "Phone No.": emp.mobile or "",
                "Bank Name": emp.bank_name or "",
                "IFSC Code": emp.bank_ifsc or "",
                "Account No.": ("XXXX" + acct[-4:]) if len(acct) > 4 else acct,
                "Basic": _clean(round(float(calc["basic"]), 2)),
                "Allowances": _clean(round(float(calc["hra"]) + float(calc["other_allowances"]), 2)),
                "Gross Salary": _clean(round(float(calc["gross_salary"]), 2)),
                "PF": _clean(round(float(calc["pf_employee"]), 2)),
                "ESI": _clean(round(float(calc["esi_employee"]), 2)),
                "Professional Tax": _clean(round(float(calc["professional_tax"]), 2)),
                "TDS": _clean(round(float(calc["tds"]), 2)),
                "Total Deductions": _clean(round(float(calc["total_deductions"]), 2)),
                "Net Payable (INR)": _clean(round(float(calc["net_payable"]), 2)),
            })
        return rows
    except Exception:
        logger.exception("Report 'staff-salary' failed; returning fallback")
        return _REPORT_FAILED


def _rep_lead_status_funnel(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(CRMLead).filter(CRMLead.company_id == cid)
        leads = q.all()
        total_leads = len(leads)
        
        stages = ["New Lead", "Contacted", "Follow-Up", "Proposal Stage", "Negotiation", "Won", "Lost"]
        counts = {s: 0 for s in stages}
        for l in leads:
            st = l.status or "New Lead"
            if st in counts:
                counts[st] += 1
            else:
                counts[st] = counts.get(st, 0) + 1
        
        rows = []
        for stage, count in counts.items():
            pct = round((count / total_leads * 100), 1) if total_leads > 0 else 0.0
            rows.append({
                "Stage": stage,
                "Lead Count": count,
                "Conversion Rate (%)": pct,
            })
        return rows
    except Exception:
        logger.exception("Report 'lead-status-funnel' failed; returning fallback")
        return _REPORT_FAILED


def _rep_company_user_activity_leaderboard(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(CompanyTeam).filter(CompanyTeam.company_id == cid)
        rows = []
        for ct in q.all():
            user_name = _team_user_name(db, ct.id)
            dpr_q = (
                db.query(DailyProgressReport)
                .join(Project, DailyProgressReport.project_id == Project.id)
                .filter(Project.company_id == cid)
            )
            if pid:
                dpr_q = dpr_q.filter(DailyProgressReport.project_id == pid)

            author_matchers = [k for k in [user_name, str(ct.user_id) if ct.user_id else None, str(ct.id) if ct.id else None] if k]
            if author_matchers:
                dpr_q = dpr_q.filter(DailyProgressReport.reported_by.in_(author_matchers))
            else:
                dpr_q = dpr_q.filter(DailyProgressReport.reported_by == user_name)

            dpr_cnt = dpr_q.count()
            todo_q = db.query(Todo).filter(Todo.company_id == cid, Todo.created_by == ct.id)
            if pid:
                todo_q = todo_q.filter(Todo.project_id == pid)
            todo_cnt = todo_q.count()
            total_act = dpr_cnt + todo_cnt
            rows.append({
                "Creator Name": user_name,
                "Role": ct.priority_type or "Member",
                "Activity Count": total_act,
                "Progress Count": dpr_cnt,
                "To Do Count (leaderboard-style": todo_cnt,
                "exact labels partly OCR-garbled)": "",
            })
        return rows
    except Exception:
        logger.exception("Report 'company-user-activity-leaderboard' failed; returning fallback")
        return _REPORT_FAILED


def _rep_project_activity_leaderboard(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Project).filter(Project.company_id == cid)
        if pid:
            q = q.filter(Project.id == pid)
        rows = []
        for p in q.all():
            dpr_cnt = db.query(DailyProgressReport).filter(DailyProgressReport.project_id == p.id).count()
            todo_cnt = db.query(Todo).filter(Todo.project_id == p.id).count()
            total_act = dpr_cnt + todo_cnt
            rows.append({
                "Project Name": p.name,
                "Progress Count": dpr_cnt,
                "To Do Count": todo_cnt,
                "Activity Count (leaderboard-style": total_act,
                "exact labels partly OCR-garbled)": "",
            })
        return rows
    except Exception:
        logger.exception("Report 'project-activity-leaderboard' failed; returning fallback")
        return _REPORT_FAILED


def _rep_project_operational_summary(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(Project).filter(Project.company_id == cid)
        if pid:
            q = q.filter(Project.id == pid)
        rows = []
        for p in q.all():
            tasks = db.query(Task).filter(Task.project_id == p.id).all()
            avg_prog = (sum(float(t.progress or 0) for t in tasks) / len(tasks)) if tasks else 0.0
            p_bills = db.query(Bill).filter(Bill.project_id == p.id, Bill.status != "Cancelled").all()
            spend = sum(float(b.subtotal or 0) for b in p_bills if is_expense_invoice_type(b.invoice_type))
            # Same rules as the dashboard: the customer is the Client party
            # linked to the project (else whoever its sales bills went to),
            # and key personnel is the person named on the project.
            client_link = (
                db.query(LibraryParty.name)
                .join(ProjectParty, ProjectParty.party_id == LibraryParty.id)
                .filter(ProjectParty.project_id == p.id, func.lower(LibraryParty.party_type).in_(("client", "customer")))
                .order_by(ProjectParty.created_at)
                .first()
            )
            customer = client_link[0] if client_link else ""
            if not customer:
                customer_ids = [b.party_company_user_id for b in sorted(
                    (b for b in p_bills if is_revenue_invoice_type(b.invoice_type) and b.party_company_user_id),
                    key=lambda b: str(b.invoice_date or b.created_at or ""), reverse=True)]
                customer = _team_user_name(db, customer_ids[0]) if customer_ids else ""
            personnel = _team_user_name(db, p.key_personnel_id) if p.key_personnel_id else ""
            rows.append({
                "Project Name": p.name,
                "Project Category": p.category or "Construction",
                "Project Stage": p.stage or p.status or "Execution",
                "Key Personnel": personnel,
                "Project Status": p.status or "Active",
                "Project Health": health_label(project_health(p.status, spend, budget_total(db, p.id))),
                "Start Date": _clean(p.planned_start_date or p.actual_start_date or p.created_at),
                "End Date": _clean(p.planned_end_date or p.actual_end_date),
                "Progress": _clean(int(avg_prog)),
                "Customer Name": customer,
            })
        return rows
    except Exception:
        logger.exception("Report 'project-operational-summary' failed; returning fallback")
        return _REPORT_FAILED


def _rep_company_attendance(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(AttendanceLog).join(StaffEmployee, AttendanceLog.employee_id == StaffEmployee.id).filter(StaffEmployee.company_id == cid)
        if pid:
            q = q.filter(AttendanceLog.project_id == pid)
        rows = []
        for a in q.order_by(AttendanceLog.attendance_date.desc()).all():
            emp = _get(db, StaffEmployee, a.employee_id)
            proj = _get(db, Project, a.project_id) if a.project_id else None
            rows.append({
                "Date": _clean(a.attendance_date),
                "Employee Code": emp.employee_code if emp else "",
                "Employee Name": emp.name if emp else "",
                "Designation": emp.designation if emp else "",
                "Department": emp.department if emp else "",
                "Project Name": proj.name if proj else "",
                "Punch In": _clean(a.punch_in),
                "Punch Out": _clean(a.punch_out),
                "Status": a.status,
                # Hours from the punch when there is one; otherwise from the
                # status. Defaulting to 8 credited an absent day with a shift.
                "Hours Worked": _clean(a.hours_worked if a.hours_worked is not None else _status_hours(a.status)),
                "Overtime Hours": _clean(a.overtime_hours or 0),
                "Geofence Status": (
                    "Marked manually" if getattr(a, "marked_manually", False) or a.is_within_geofence is None
                    else "Inside" if a.is_within_geofence else "Outside"
                ),
            })
        return rows
    except Exception:
        logger.exception("Report 'company-attendance' failed; returning fallback")
        return _REPORT_FAILED


def _rep_staff_monthly_salary_slip(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(PayrollLineItem).join(PayrollRun, PayrollLineItem.payroll_run_id == PayrollRun.id).filter(PayrollRun.company_id == cid)
        rows = []
        for item in q.order_by(PayrollLineItem.created_at.desc()).all():
            pr = _get(db, PayrollRun, item.payroll_run_id)
            emp = _get(db, StaffEmployee, item.employee_id) if item.employee_id else None
            gross = float(item.gross_salary or 0)
            deductions = float(item.total_deductions or 0)
            net = float(item.net_payable or 0)
            rows.append({
                "Month": pr.payroll_month if pr else "",
                "Employee Code": emp.employee_code if emp else "",
                "Employee Name": emp.name if emp else "",
                "Designation": emp.designation if emp else "",
                "Department": emp.department if emp else "",
                "UAN": emp.uan if emp and hasattr(emp, 'uan') and emp.uan else "",
                "Bank Account No.": (emp.bank_account or "") if emp else "",
                "Bank": (getattr(emp, "bank_name", None) or "") if emp else "",
                "Days Present": _clean(item.days_present or 0),
                "Basic Pay": _clean(item.basic or 0),
                "HRA": _clean(item.hra or 0),
                "Allowances": _clean(item.other_allowances or 0),
                "Gross Pay": _clean(gross),
                "PF Deduction": _clean(item.pf_employee or 0),
                "ESI Deduction": _clean(item.esi_employee or 0),
                "TDS": _clean(item.tds or 0),
                "Professional Tax": _clean(getattr(item, "professional_tax", 0) or 0),
                "Total Deductions": _clean(deductions),
                "Net Pay (INR)": _clean(net),
            })
        return rows
    except Exception:
        logger.exception("Report 'staff-monthly-salary-slip' failed; returning fallback")
        return _REPORT_FAILED


def _rep_staff_muster_roll(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    try:
        q = db.query(MusterRoll).filter(MusterRoll.company_id == cid)
        if pid:
            q = q.filter(MusterRoll.project_id == pid)
        rows = []
        for m in q.order_by(MusterRoll.date.desc()).all():
            proj = _get(db, Project, m.project_id) if m.project_id else None
            present = int(m.workers_present or 0)
            absent = int(m.workers_absent or 0)
            rows.append({
                "Date": _clean(m.date),
                "Project Name": proj.name if proj else "",
                "Labor Role / Designation": m.labor_role,
                "Workers Present": present,
                "Workers Absent": absent,
                "Total Workers": present + absent,
                "Hours Worked": _clean(m.hours_worked or 8),
                "Overtime Hours": _clean(m.overtime_hours or 0),
                "Notes": m.notes or "",
            })
        return rows
    except Exception:
        logger.exception("Report 'staff-muster-roll' failed; returning fallback")
        return _REPORT_FAILED


def _rep_staff_punch_report(db: Session, cid: uuid.UUID, pid: Optional[uuid.UUID]):
    """Every punch the site terminals sent, in site time, with how the person
    was checked. It used to read face_recognition_logs, which nothing wrote,
    and show a confidence score, map position and geofence nobody recorded."""
    from app.models import BiometricDevice, BiometricPunch
    try:
        dq = db.query(BiometricDevice).filter(BiometricDevice.company_id == cid)
        if pid:
            dq = dq.filter(BiometricDevice.project_id == pid)
        devices = {d.id: d for d in dq.all()}
        if not devices:
            return []
        punches = (
            db.query(BiometricPunch)
            .filter(BiometricPunch.company_id == cid, BiometricPunch.device_id.in_(list(devices)))
            .order_by(BiometricPunch.punch_time.desc())
            .limit(5000)
            .all()
        )
        emp_ids = {p.employee_id for p in punches if p.employee_id}
        staff_by_id = {e.id: e for e in db.query(StaffEmployee).filter(StaffEmployee.id.in_(emp_ids)).all()} if emp_ids else {}
        sites = {pr.id: pr.name for pr in db.query(Project).filter(Project.id.in_({d.project_id for d in devices.values()})).all()}
        rows = []
        for p in punches:
            d = devices[p.device_id]
            e = staff_by_id[p.employee_id] if p.employee_id in staff_by_id else None
            pt = p.punch_time if p.punch_time.tzinfo else p.punch_time.replace(tzinfo=timezone.utc)
            local = pt + timedelta(minutes=d.tz_offset_minutes if d.tz_offset_minutes is not None else 330)
            rows.append({
                "Punch Time": local.strftime("%d-%m-%Y %H:%M"),
                "Employee Code": e.employee_code if e else "",
                "Employee Name": e.name if e else f"Not linked (terminal ID {p.device_pin})",
                "Project Name": sites.get(d.project_id, ""),
                "Terminal": d.name,
                "Checked By": p.verify_mode or "",
            })
        return rows
    except Exception:
        logger.exception("Report 'staff-punch-report' failed; returning fallback")
        return _REPORT_FAILED


_REPORT_HANDLERS = {
    "all-expense-deduction-retention": _rep_all_expense_deduction_retention,
    "all-party-balances": _rep_all_party_balances,
    "asset-allocation": _rep_asset_allocation,
    "asset-status": _rep_asset_status,
    "attendance-salary": _rep_attendance_salary,
    "bank-statement": _rep_bank_statement,
    "boq-item": _rep_boq_item,
    "boq-measurement-book": _rep_boq_measurement_book,
    "boq-workorder-summary": _rep_boq_workorder_summary,
    "budget-vs-actual-cost-code": _rep_budget_vs_actual_cost_code,
    "budget-vs-actual-material-cost": _rep_budget_vs_actual_material_cost,
    "budget-vs-actual-material-qty": _rep_budget_vs_actual_material_qty,
    "company-attendance": _rep_company_attendance,
    "company-expense": _rep_company_expense,
    "company-payments": _rep_company_payments,
    "company-sales": _rep_company_sales,
    "company-transactions": _rep_company_transactions,
    "company-user-activity-leaderboard": _rep_company_user_activity_leaderboard,
    "cost-code-expense-analysis": _rep_cost_code_expense_analysis,
    "cost-code-library": _rep_cost_code_library,
    "crm-lead-detail": _rep_crm_lead_detail,
    "daily-based-equipment-used": _rep_daily_based_equipment_used,
    "dpr": _rep_dpr,
    "equipment-expense-summary": _rep_equipment_expense_summary,
    "equipment-library": _rep_equipment_library,
    "equipment-usage-detail": _rep_equipment_usage_detail,
    "fuel-efficiency": _rep_fuel_efficiency,
    "gstr1-sales": _rep_gstr1_sales,
    "gstr2-purchase": _rep_gstr2_purchase,
    "item-wise-sales": _rep_item_wise_sales,
    "lead-status-funnel": _rep_lead_status_funnel,
    "material-library": _rep_material_library,
    "material-purchase-item": _rep_material_purchase_item,
    "material-received-used": _rep_material_received_used,
    "material-received-without-po": _rep_material_received_without_po,
    "material-request-item": _rep_material_request_item,
    "material-stock": _rep_material_stock,
    "material-stock-movement": _rep_material_stock_movement,
    "monthly-pl": _rep_monthly_pl,
    "ot-shift": _rep_ot_shift,
    "party-ledger": _rep_party_ledger,
    "party-library": _rep_party_library,
    "payment-request": _rep_payment_request,
    "payroll-library": _rep_payroll_library,
    "po-summary": _rep_po_summary,
    "production-material": _rep_production_material,
    "project-activity-leaderboard": _rep_project_activity_leaderboard,
    "project-financial-summary": _rep_project_financial_summary,
    "project-level-party-balance": _rep_project_level_party_balance,
    "project-operational-summary": _rep_project_operational_summary,
    "project-payment": _rep_project_payment,
    "project-wise-expense-summary": _rep_project_wise_expense_summary,
    "project-wise-payment-summary": _rep_project_wise_payment_summary,
    "project-wise-sales-summary": _rep_project_wise_sales_summary,
    "purchase-order-item": _rep_po_item,
    "quotation": _rep_quotation,
    "quotation-item": _rep_quotation_item,
    "rate-card-library": _rep_rate_card_library,
    "sales-deduction-retention": _rep_sales_deduction_retention,
    "site-inspection": _rep_site_inspection,
    "staff-monthly-salary-slip": _rep_staff_monthly_salary_slip,
    "staff-muster-roll": _rep_staff_muster_roll,
    "staff-punch-report": _rep_staff_punch_report,
    "staff-salary": _rep_staff_salary,
    "subcon-deduction-retention": _rep_subcon_deduction_retention,
    "subcon-measurement-book": _rep_subcon_measurement_book,
    "subcon-workorder-summary": _rep_boq_workorder_summary,  # same figures
    "task-attendance": _rep_task_attendance,
    "task-boq-billed-unbilled": _rep_task_boq_billed_unbilled,
    "task-material": _rep_task_material,
    "task-measurement-book": _rep_task_measurement_book,
    "task-report": _rep_task_report,
    "task-revenue-expense": _rep_task_revenue_expense,
    "todo-report": _rep_todo_report,
    "unbilled-item": _rep_unbilled_item,
    "warehouse-current-stock": _rep_warehouse_current_stock,
    "warehouse-stock-movement": _rep_warehouse_stock_movement,
    "warehouse-transaction": _rep_warehouse_transaction,
}


@router.get("/data/{slug}", response_model=ReportDataResponse)
def get_report_data(
    slug: str,
    company_id: str,
    project_id: Optional[str] = None,
    month: Optional[str] = Query(None, pattern=r"^\d{4}-\d{2}$", description="YYYY-MM; keep rows dated in that month"),
    name: Optional[str] = Query(None, max_length=120, description="Keep rows whose name columns contain this text"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    generated_at = datetime.utcnow().isoformat()
    # R2-324: a malformed id used to return 200 {"rows": []}, making a typo'd
    # company indistinguishable from an empty one. Fail 422 naming the bad
    # parameter instead.
    try:
        cid = uuid.UUID(company_id)
    except (TypeError, ValueError, AttributeError):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Invalid company_id: must be a valid UUID.",
        )
    pid = None
    if project_id:
        try:
            pid = uuid.UUID(project_id)
        except (TypeError, ValueError, AttributeError):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Invalid project_id: must be a valid UUID.",
            )

    get_company_membership(db, current_user, cid)
    if pid is not None:
        project = _get(db, Project, pid)
        if not project:
            raise HTTPException(status_code=404, detail="Project not found")
        get_company_membership(db, current_user, project.company_id)

    errors: List[str] = []
    rows: List[dict] = []
    handler = _REPORT_HANDLERS.get(slug)
    if handler is None:
        # R2-075: a slug with no registered handler means the report was
        # never implemented, not that it produced no data. Fail loudly so
        # an unimplemented report can never masquerade as an empty one.
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Report '{slug}' is not implemented.",
        )
    try:
        built = handler(db, cid, pid) or []
    except Exception:
        logger.exception("Report '%s' failed to generate; returning empty fallback", slug)
        built = _REPORT_FAILED
    if built is _REPORT_FAILED or isinstance(built, _ReportFailed):
        # A guarded handler already logged its traceback and fell back;
        # surface the failure to the caller instead of publishing an
        # empty report as data (R2-076/R2-312/R2-560).
        rows = []
        errors.append(f"Report '{slug}' failed to generate; an empty result was returned instead.")
    else:
        rows = built
    period_applied = None
    if month and rows:
        key = _period_key(rows)
        period_applied = key is not None
        if key is not None:
            rows = [r for r in rows if str(r.get(key) or "").startswith(month)]
    if name and name.strip():
        needle = name.strip().lower()
        rows = [
            r for r in rows
            if any("name" in k.lower() and needle in str(v or "").lower() for k, v in r.items())
        ]
    return {"slug": slug, "rows": rows, "generated_at": generated_at, "errors": errors,
            "period_applied": period_applied}
