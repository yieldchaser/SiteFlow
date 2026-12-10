# -*- coding: utf-8 -*-
"""
Phase 12 — Equipment & Machinery Tracking Router

How a contractor runs plant, which this router follows:
- A machine is either on one site or in the yard. Sending it to another site
  moves it: the stint at the old site closes at the hour meter reading taken
  when it leaves.
- The operator keeps a log book: one line a day with the hours worked (or the
  hour meter), and whether it worked, stood idle or broke down. The site's
  machine cost is those hours times the machine's rate (see equipment_cost).
- Diesel filled at site and services/repairs are logged against the machine.
- Tools and attachments (kelly bar, augers, buckets, casing) are kept with a
  machine and travel with it. A tool check marks the ones not there as
  missing at that site; one written off as lost is charged to that site.
"""

import uuid
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from typing import List, Optional
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy import func
from sqlalchemy.orm import Session
from pydantic import BaseModel, Field
from app.database import get_db
from app.auth import get_current_user, verify_company_access, verify_project_access, get_company_membership, require_permission, project_ids_for_user
from app.models import Company, Equipment, EquipmentDailyLog, EquipmentDeployment, EquipmentTool, EquipmentToolEvent, FuelLog, MaintenanceSchedule, Project, User
from app.workflow_controls import enforce_entry_creation_window
from app.routers.delete_logs import log_deletion
from app.office_projects import is_office_project
from app import supabase_storage
from app.equipment_cost import deployment_hours, logged_hours_by_deployment

router = APIRouter(prefix="/equipment", tags=["Equipment & Machinery Tracking"], dependencies=[Depends(get_current_user)])

# Site dates are Indian dates: a reading at 1 am IST belongs to that IST day.
IST = timezone(timedelta(hours=5, minutes=30))
WORK_STATUSES = ("worked", "idle", "breakdown")
MAX_PHOTO_BYTES = 5 * 1024 * 1024
_PHOTO_TYPES = {b"\x89PNG": ("png", "image/png"), b"\xff\xd8\xff": ("jpg", "image/jpeg"), b"RIFF": ("webp", "image/webp")}


def _as_aware(dt: datetime) -> datetime:
    """SQLite round-trips DateTime(timezone=True) columns naive; normalize to UTC."""
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _ist_date(dt: datetime) -> date:
    return _as_aware(dt).astimezone(IST).date()


def _today_ist() -> date:
    return datetime.now(IST).date()


def _num(v) -> Optional[float]:
    return None if v is None else float(v)


def _fmt_day(d: date) -> str:
    return d.strftime("%d %b %Y")


def _project_name(db: Session, project_id) -> str:
    p = db.query(Project).filter(Project.id == project_id).first()
    return (p.name if p else None) or "that site"


# ─── Schemas ─────────────────────────────────────────────────────────────────

class EquipmentCreate(BaseModel):
    company_id: uuid.UUID
    name: str
    code: str
    category: str
    ownership_type: str = Field(..., pattern="^(Owned|Hired)$")
    hourly_rate: float = Field(0.0, ge=0)
    serial_number: Optional[str] = Field(None, max_length=100)
    assigned_to: Optional[str] = Field(None, max_length=255)


class EquipmentUpdate(BaseModel):
    name: Optional[str] = None
    code: Optional[str] = None
    category: Optional[str] = None
    ownership_type: Optional[str] = Field(None, pattern="^(Owned|Hired)$")
    # "deployed" is set only by sending the machine to a site.
    status: Optional[str] = Field(None, pattern="^(available|maintenance|inactive)$")
    hourly_rate: Optional[float] = Field(None, ge=0)
    serial_number: Optional[str] = Field(None, max_length=100)
    assigned_to: Optional[str] = Field(None, max_length=255)


class EquipmentResponse(BaseModel):
    id: uuid.UUID
    company_id: uuid.UUID
    name: str
    code: str
    category: str
    ownership_type: str
    status: str
    hourly_rate: float
    serial_number: Optional[str] = None
    assigned_to: Optional[str] = None
    created_at: datetime
    # Where the machine is now and how it has been used (fleet list only).
    photo_url: Optional[str] = None
    current_deployment_id: Optional[uuid.UUID] = None
    current_project_id: Optional[uuid.UUID] = None
    current_project_name: Optional[str] = None
    deployed_since: Optional[datetime] = None
    last_meter: Optional[float] = None
    month_hours: Optional[float] = None
    last_log_date: Optional[date] = None
    last_log_status: Optional[str] = None
    # Tools kept with this machine, and how many of them are missing.
    tools_count: int = 0
    tools_missing: int = 0

    class Config:
        from_attributes = True


class DeploymentCreate(BaseModel):
    project_id: uuid.UUID
    start_date: datetime
    hours_used: Optional[float] = Field(None, ge=0)
    # Hour meter reading when the machine reaches the site. When the machine is
    # moving from another site, the same reading closes its stint there.
    start_meter: Optional[float] = Field(None, ge=0)
    remarks: Optional[str] = None


class DeploymentReturn(BaseModel):
    """Body for PATCH /deployments/{id}/return.

    This endpoint used to take no body at all, so the closing meter reading the
    UI collected was discarded and hours_used stayed 0 for every completed
    deployment. An asset with an hourly rate therefore never produced any cost.
    """
    end_date: Optional[datetime] = None
    end_meter: Optional[float] = Field(None, ge=0)
    hours_used: Optional[float] = Field(None, ge=0)
    remarks: Optional[str] = None


class DeploymentResponse(BaseModel):
    id: uuid.UUID
    equipment_id: uuid.UUID
    project_id: uuid.UUID
    start_date: datetime
    end_date: Optional[datetime]
    hours_used: Optional[float]
    start_meter: Optional[float] = None
    end_meter: Optional[float] = None
    remarks: Optional[str]
    # Hours this stint is charged to the site (log book, meter, else clock).
    charged_hours: Optional[float] = None

    class Config:
        from_attributes = True


class FuelLogCreate(BaseModel):
    project_id: uuid.UUID
    logged_date: datetime
    liters: float = Field(..., gt=0)
    cost_per_liter: float = Field(..., ge=0)
    odometer_hours: Optional[float] = Field(None, ge=0)
    remarks: Optional[str] = None


class FuelLogResponse(BaseModel):
    id: uuid.UUID
    equipment_id: uuid.UUID
    project_id: uuid.UUID
    logged_date: datetime
    liters: float
    cost_per_liter: float
    total_cost: float
    odometer_hours: Optional[float]
    remarks: Optional[str]

    class Config:
        from_attributes = True


class MaintenanceCreate(BaseModel):
    service_type: str
    scheduled_date: datetime
    cost: Optional[float] = Field(0.0, ge=0)
    status: str = Field("scheduled", pattern="^(scheduled|completed|overdue)$")
    remarks: Optional[str] = None


class MaintenanceResponse(BaseModel):
    id: uuid.UUID
    equipment_id: uuid.UUID
    service_type: str
    scheduled_date: datetime
    completed_date: Optional[datetime]
    cost: float
    status: str
    remarks: Optional[str]

    class Config:
        from_attributes = True


class DailyLogCreate(BaseModel):
    log_date: date
    # Either the hours worked, or the hour meter reading at the end of the day
    # (the hours are then the difference from the previous reading).
    hours_worked: Optional[float] = Field(None, ge=0, le=24)
    meter_reading: Optional[float] = Field(None, ge=0)
    work_status: str = Field("worked", pattern="^(worked|idle|breakdown)$")
    remarks: Optional[str] = Field(None, max_length=1000)
    # Diesel filled that day. Rate 0 means it came from the site's own diesel
    # stock, which is already counted where it was bought.
    diesel_litres: Optional[float] = Field(None, gt=0)
    diesel_rate: Optional[float] = Field(None, ge=0)


class DailyLogUpdate(BaseModel):
    hours_worked: Optional[float] = Field(None, ge=0, le=24)
    meter_reading: Optional[float] = Field(None, ge=0)
    work_status: Optional[str] = Field(None, pattern="^(worked|idle|breakdown)$")
    remarks: Optional[str] = Field(None, max_length=1000)


class DailyLogResponse(BaseModel):
    id: uuid.UUID
    equipment_id: uuid.UUID
    equipment_name: Optional[str] = None
    equipment_code: Optional[str] = None
    ownership_type: Optional[str] = None
    deployment_id: Optional[uuid.UUID] = None
    project_id: uuid.UUID
    project_name: Optional[str] = None
    log_date: date
    hours_worked: float
    meter_reading: Optional[float] = None
    work_status: str
    remarks: Optional[str] = None
    diesel_litres: float = 0.0
    diesel_cost: float = 0.0
    # Hours x rate for the company's own machines; hired machines are costed by
    # their hire bills, so this stays empty for them.
    machine_cost: Optional[float] = None
    created_by: Optional[str] = None


# ─── Shared rules ────────────────────────────────────────────────────────────

def _open_deployments(db: Session, equipment_id) -> List[EquipmentDeployment]:
    return db.query(EquipmentDeployment).filter(
        EquipmentDeployment.equipment_id == equipment_id,
        EquipmentDeployment.end_date == None,  # noqa: E711
    ).all()


def _has_daily_logs(db: Session, deployment_id) -> bool:
    return db.query(EquipmentDailyLog.id).filter(EquipmentDailyLog.deployment_id == deployment_id).first() is not None


def _highest_reading(db: Session, dep: EquipmentDeployment) -> Optional[float]:
    """Highest hour meter written for this stint: at arrival or in the log book."""
    top = db.query(func.max(EquipmentDailyLog.meter_reading)).filter(EquipmentDailyLog.deployment_id == dep.id).scalar()
    vals = [float(v) for v in (top, dep.start_meter) if v is not None]
    return max(vals) if vals else None


def _status_off_site(db: Session, eq: Equipment) -> str:
    """Status for a machine that is not on a site: in service if work is due."""
    now = datetime.now(timezone.utc)
    due = db.query(MaintenanceSchedule).filter(
        MaintenanceSchedule.equipment_id == eq.id,
        MaintenanceSchedule.status != "completed",
    ).all()
    if any(_as_aware(s.scheduled_date) <= now for s in due):
        return "maintenance"
    return "inactive" if eq.status == "inactive" else "available"


def _deployment_on(db: Session, equipment_id, day: date) -> Optional[EquipmentDeployment]:
    """The stint covering an IST day. On a move day, the site it ended the day at."""
    best = None
    for dep in db.query(EquipmentDeployment).filter(EquipmentDeployment.equipment_id == equipment_id).all():
        start = _ist_date(dep.start_date)
        end = _ist_date(dep.end_date) if dep.end_date else None
        if start <= day and (end is None or day <= end):
            if best is None or _as_aware(dep.start_date) > _as_aware(best.start_date):
                best = dep
    return best


def _neighbour_readings(db: Session, equipment_id, day: date, exclude_id=None):
    """The meter reading just before and just after a day, for this machine."""
    q = db.query(EquipmentDailyLog).filter(
        EquipmentDailyLog.equipment_id == equipment_id,
        EquipmentDailyLog.meter_reading.isnot(None),
    )
    if exclude_id is not None:
        q = q.filter(EquipmentDailyLog.id != exclude_id)
    before = q.filter(EquipmentDailyLog.log_date < day).order_by(EquipmentDailyLog.log_date.desc()).first()
    after = q.filter(EquipmentDailyLog.log_date > day).order_by(EquipmentDailyLog.log_date.asc()).first()
    return before, after


def _settle_hours(db: Session, eq: Equipment, dep: EquipmentDeployment, day: date,
                  hours: Optional[float], meter: Optional[float], work_status: str, exclude_id=None) -> float:
    before, after = _neighbour_readings(db, eq.id, day, exclude_id)
    if meter is not None:
        if before is not None and meter < float(before.meter_reading):
            raise HTTPException(status_code=400, detail=(
                f"Hour meter {meter:g} is lower than the {float(before.meter_reading):g} written on "
                f"{_fmt_day(before.log_date)}. Check the reading."))
        if after is not None and meter > float(after.meter_reading):
            raise HTTPException(status_code=400, detail=(
                f"Hour meter {meter:g} is higher than the {float(after.meter_reading):g} written on "
                f"{_fmt_day(after.log_date)}. Check the reading."))
    if hours is not None:
        return hours
    if meter is not None:
        prev = float(before.meter_reading) if before is not None else (
            float(dep.start_meter) if dep.start_meter is not None and _ist_date(dep.start_date) <= day else None)
        if prev is None:
            raise HTTPException(status_code=400, detail=(
                "This is the first meter reading for this machine, so the hours cannot be worked out. "
                "Enter the hours worked today as well."))
        diff = round(meter - prev, 2)
        if diff > 24:
            raise HTTPException(status_code=400, detail=(
                f"The meter moved {diff:g} hours since the last reading ({prev:g}). A day has 24 hours: "
                "enter today's hours worked, or fill in the days in between first."))
        return max(0.0, diff)
    if work_status == "worked":
        raise HTTPException(status_code=400, detail="Enter the hours worked, or the hour meter reading at the end of the day.")
    return 0.0


def _log_view(db: Session, log: EquipmentDailyLog, eq: Optional[Equipment] = None, project_name: Optional[str] = None) -> DailyLogResponse:
    eq = eq or db.query(Equipment).filter(Equipment.id == log.equipment_id).first()
    day_start = datetime.combine(log.log_date, time.min, tzinfo=IST)
    fuel = db.query(func.coalesce(func.sum(FuelLog.liters), 0), func.coalesce(func.sum(FuelLog.total_cost), 0)).filter(
        FuelLog.equipment_id == log.equipment_id,
        FuelLog.logged_date >= day_start,
        FuelLog.logged_date < day_start + timedelta(days=1),
    ).first()
    owned = eq is not None and (eq.ownership_type or "").strip().lower() != "hired"
    return DailyLogResponse(
        id=log.id,
        equipment_id=log.equipment_id,
        equipment_name=eq.name if eq else None,
        equipment_code=eq.code if eq else None,
        ownership_type=eq.ownership_type if eq else None,
        deployment_id=log.deployment_id,
        project_id=log.project_id,
        project_name=project_name or _project_name(db, log.project_id),
        log_date=log.log_date,
        hours_worked=float(log.hours_worked or 0),
        meter_reading=_num(log.meter_reading),
        work_status=log.work_status,
        remarks=log.remarks,
        diesel_litres=float(fuel[0] or 0),
        diesel_cost=round(float(fuel[1] or 0), 2),
        machine_cost=round(float(log.hours_worked or 0) * float(eq.hourly_rate or 0), 2) if owned else None,
        created_by=log.created_by,
    )


def _photo_url(eq: Equipment) -> Optional[str]:
    if not eq.photo_path or not supabase_storage.is_storage_configured():
        return None
    try:
        return supabase_storage.create_signed_url(supabase_storage.BUCKET_COMPANY_FILES, eq.photo_path, expires_in=6 * 3600)
    except Exception:
        return None


def _fleet_view(db: Session, eqs: List[Equipment]) -> List[EquipmentResponse]:
    ids = [e.id for e in eqs]
    if not ids:
        return []
    open_deps = {
        d.equipment_id: d for d in db.query(EquipmentDeployment).filter(
            EquipmentDeployment.equipment_id.in_(ids), EquipmentDeployment.end_date == None,  # noqa: E711
        ).all()
    }
    names = {
        p.id: p.name for p in db.query(Project).filter(Project.id.in_({d.project_id for d in open_deps.values()})).all()
    } if open_deps else {}
    month_start = _today_ist().replace(day=1)
    month_hours = dict(
        db.query(EquipmentDailyLog.equipment_id, func.sum(EquipmentDailyLog.hours_worked))
        .filter(EquipmentDailyLog.equipment_id.in_(ids), EquipmentDailyLog.log_date >= month_start)
        .group_by(EquipmentDailyLog.equipment_id).all()
    )
    last_logs = {}
    for log in db.query(EquipmentDailyLog).filter(EquipmentDailyLog.equipment_id.in_(ids)).order_by(EquipmentDailyLog.log_date.desc()).all():
        last_logs.setdefault(log.equipment_id, log)
    last_meter_log = {}
    for log in db.query(EquipmentDailyLog).filter(
        EquipmentDailyLog.equipment_id.in_(ids), EquipmentDailyLog.meter_reading.isnot(None),
    ).order_by(EquipmentDailyLog.log_date.desc()).all():
        last_meter_log.setdefault(log.equipment_id, float(log.meter_reading))
    dep_top = {}
    for eq_id, start_top, end_top in db.query(
        EquipmentDeployment.equipment_id, func.max(EquipmentDeployment.start_meter), func.max(EquipmentDeployment.end_meter),
    ).filter(EquipmentDeployment.equipment_id.in_(ids)).group_by(EquipmentDeployment.equipment_id).all():
        vals = [float(v) for v in (start_top, end_top) if v is not None]
        if vals:
            dep_top[eq_id] = max(vals)
    tool_counts: dict = {}
    for eq_id, st in db.query(EquipmentTool.equipment_id, EquipmentTool.status).filter(
        EquipmentTool.equipment_id.in_(ids), EquipmentTool.status.in_(("ok", "missing")),
    ).all():
        n, miss = tool_counts.get(eq_id, (0, 0))
        tool_counts[eq_id] = (n + 1, miss + (1 if st == "missing" else 0))
    out = []
    for e in eqs:
        dep = open_deps.get(e.id)
        # An hour meter only goes up: the last reading is the highest one
        # written anywhere (log book, arrival, leaving).
        readings = [last_meter_log.get(e.id), dep_top.get(e.id)]
        readings = [r for r in readings if r is not None]
        meter = max(readings) if readings else None
        last = last_logs.get(e.id)
        view = EquipmentResponse.model_validate(e)
        view.photo_url = _photo_url(e)
        view.current_deployment_id = dep.id if dep else None
        view.current_project_id = dep.project_id if dep else None
        view.current_project_name = names.get(dep.project_id) if dep else None
        view.deployed_since = dep.start_date if dep else None
        view.last_meter = meter
        view.month_hours = round(float(month_hours.get(e.id) or 0), 2)
        view.last_log_date = last.log_date if last else None
        view.last_log_status = last.work_status if last else None
        view.tools_count, view.tools_missing = tool_counts.get(e.id, (0, 0))
        out.append(view)
    return out


# ─── Fleet Endpoints ─────────────────────────────────────────────────────────

@router.post("", response_model=EquipmentResponse, status_code=status.HTTP_201_CREATED)
def add_equipment(payload: EquipmentCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    # R2-556: resolve the referenced company before use and 404 naming it,
    # instead of letting an unknown id surface as a misleading membership 403.
    if not db.query(Company).filter(Company.id == payload.company_id).first():
        raise HTTPException(status_code=404, detail="Company not found")
    get_company_membership(db, current_user, payload.company_id)
    require_permission(db, current_user, payload.company_id, "equipment:edit")
    # R2-049: the code check is company-scoped, matching the (company_id, code)
    # unique constraint. Unscoped, it rejected a code held by a different
    # tenant and told the caller that code was taken -- simultaneously a
    # cross-tenant denial of service and a disclosure about another company's
    # fleet numbering.
    existing = db.query(Equipment).filter(
        Equipment.code == payload.code,
        Equipment.company_id == payload.company_id,
    ).first()
    if existing:
        raise HTTPException(status_code=400, detail="Equipment code already exists")

    data = payload.model_dump()
    data["hourly_rate"] = Decimal(str(data["hourly_rate"]))
    eq = Equipment(**data)
    db.add(eq)
    db.commit()
    db.refresh(eq)
    return eq


@router.put("/{equipment_id}", response_model=EquipmentResponse)
def update_equipment(equipment_id: uuid.UUID, payload: EquipmentUpdate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    eq = db.query(Equipment).filter(Equipment.id == equipment_id).first()
    if not eq:
        raise HTTPException(status_code=404, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")

    if payload.code and payload.code != eq.code:
        existing = db.query(Equipment).filter(
            Equipment.code == payload.code,
            Equipment.company_id == eq.company_id,
            Equipment.id != equipment_id,
        ).first()
        if existing:
            raise HTTPException(status_code=400, detail="Equipment code already exists")

    update_data = payload.model_dump(exclude_unset=True)
    if update_data.get("status") in ("available", "inactive"):
        open_dep = _open_deployments(db, eq.id)
        if open_dep:
            raise HTTPException(status_code=400, detail=(
                f"{eq.name} is at {_project_name(db, open_dep[0].project_id)}. "
                "Bring it back to the yard first."))
    if "hourly_rate" in update_data and update_data["hourly_rate"] is not None:
        update_data["hourly_rate"] = Decimal(str(update_data["hourly_rate"]))

    for k, v in update_data.items():
        setattr(eq, k, v)

    db.commit()
    db.refresh(eq)
    return eq


@router.get("/{company_id}", response_model=List[EquipmentResponse])
def list_fleet(
    company_id: uuid.UUID,
    ownership_type: Optional[str] = None,
    db: Session = Depends(get_db),
    _: None = Depends(verify_company_access)
):
    query = db.query(Equipment).filter(Equipment.company_id == company_id)
    if ownership_type:
        ot = ownership_type.strip()
        # Competitor parity alias: Rented maps to Hired in the fleet schema
        if ot.lower() == "rented":
            ot = "Hired"
        query = query.filter(func.lower(Equipment.ownership_type) == ot.lower())
    return _fleet_view(db, query.order_by(Equipment.created_at.desc()).all())


@router.post("/{equipment_id}/photo", response_model=EquipmentResponse)
async def upload_equipment_photo(
    equipment_id: uuid.UUID,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    eq = db.query(Equipment).filter(Equipment.id == equipment_id).first()
    if not eq:
        raise HTTPException(status_code=404, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")
    contents = await file.read()
    if not contents:
        raise HTTPException(status_code=400, detail="The photo is empty.")
    if len(contents) > MAX_PHOTO_BYTES:
        raise HTTPException(status_code=422, detail="The photo is larger than 5 MB. Take it again at a lower size.")
    kind = next((v for sig, v in _PHOTO_TYPES.items() if contents.startswith(sig)), None)
    if kind is None or (kind[0] == "webp" and contents[8:12] != b"WEBP"):
        raise HTTPException(status_code=422, detail="The photo must be a JPG, PNG or WEBP picture.")
    if not supabase_storage.is_storage_configured():
        raise HTTPException(status_code=503, detail="Photo storage is not set up on this server.")
    path = f"{eq.company_id}/equipment/{eq.id}-{uuid.uuid4().hex[:8]}.{kind[0]}"
    supabase_storage.upload_bytes(supabase_storage.BUCKET_COMPANY_FILES, path, contents, kind[1])
    old = eq.photo_path
    eq.photo_path = path
    db.commit()
    if old:
        try:
            supabase_storage.delete_object(supabase_storage.BUCKET_COMPANY_FILES, old)
        except Exception:
            pass
    return _fleet_view(db, [eq])[0]


@router.delete("/{equipment_id}/photo", response_model=EquipmentResponse)
def delete_equipment_photo(equipment_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    eq = db.query(Equipment).filter(Equipment.id == equipment_id).first()
    if not eq:
        raise HTTPException(status_code=404, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")
    if eq.photo_path and supabase_storage.is_storage_configured():
        try:
            supabase_storage.delete_object(supabase_storage.BUCKET_COMPANY_FILES, eq.photo_path)
        except Exception:
            pass
    eq.photo_path = None
    db.commit()
    return _fleet_view(db, [eq])[0]


# ─── Deployment Endpoints ────────────────────────────────────────────────────

@router.post("/{equipment_id}/deploy", response_model=DeploymentResponse, status_code=status.HTTP_201_CREATED)
def deploy_equipment(
    equipment_id: uuid.UUID,
    payload: DeploymentCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    eq = db.query(Equipment).filter(Equipment.id == equipment_id).first()
    if not eq:
        raise HTTPException(status_code=404, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")

    proj = db.query(Project).filter(Project.id == payload.project_id).first()
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    if proj.company_id != eq.company_id:
        raise HTTPException(status_code=403, detail="Equipment does not belong to the project's company")
    # The head office is a cost centre. A machine not on a site is in the yard.
    if is_office_project(proj):
        raise HTTPException(status_code=400, detail=(
            f"{proj.name} is your head office, not a site. Send the machine to a site, "
            "or use Back to yard when it is not working anywhere."))
    if eq.status == "inactive":
        raise HTTPException(status_code=400, detail=f"{eq.name} is marked Not in use. Change that in Edit first.")

    # Workflow Controls: Entry Controls (creation date window)
    enforce_entry_creation_window(db, eq.company_id, payload.start_date)

    # Moving from another site: close that stint at the reading taken now.
    for dep in _open_deployments(db, equipment_id):
        here = _project_name(db, dep.project_id)
        if dep.project_id == payload.project_id:
            raise HTTPException(status_code=400, detail=(
                f"{eq.name} is already at {here} since {_fmt_day(_ist_date(dep.start_date))}."))
        if _as_aware(payload.start_date) < _as_aware(dep.start_date):
            raise HTTPException(status_code=400, detail=(
                f"{eq.name} reached {here} on {_fmt_day(_ist_date(dep.start_date))}. "
                "The move date cannot be earlier than that."))
        logged = _has_daily_logs(db, dep.id)
        top = _highest_reading(db, dep)
        if payload.start_meter is not None and top is not None:
            if payload.start_meter < top:
                raise HTTPException(status_code=400, detail=(
                    f"Hour meter {payload.start_meter:g} is below {top:g}, the last reading written "
                    f"for {eq.name} at {here}. Check the reading."))
        elif not logged and dep.start_meter is not None and payload.start_meter is None:
            raise HTTPException(status_code=400, detail=(
                f"Enter the hour meter reading now, so the hours {eq.name} worked at {here} can be closed."))
        dep.end_date = payload.start_date
        if payload.start_meter is not None:
            dep.end_meter = Decimal(str(payload.start_meter))
            if not logged and dep.start_meter is not None and dep.hours_used in (None, 0):
                dep.hours_used = dep.end_meter - dep.start_meter

    new_dep = EquipmentDeployment(
        equipment_id=equipment_id,
        project_id=payload.project_id,
        start_date=payload.start_date,
        hours_used=Decimal(str(payload.hours_used)) if payload.hours_used is not None else None,
        start_meter=Decimal(str(payload.start_meter)) if payload.start_meter is not None else None,
        remarks=payload.remarks
    )
    eq.status = "deployed"
    db.add(new_dep)
    db.commit()
    db.refresh(new_dep)
    return new_dep


@router.get("/deployments/{project_id}", response_model=List[DeploymentResponse])
def list_deployments(project_id: uuid.UUID, db: Session = Depends(get_db), _: None = Depends(verify_project_access)):
    deps = db.query(EquipmentDeployment).filter(
        EquipmentDeployment.project_id == project_id
    ).order_by(EquipmentDeployment.start_date.desc()).all()
    logged = logged_hours_by_deployment(db, [d.id for d in deps])
    out = []
    for d in deps:
        view = DeploymentResponse.model_validate(d)
        view.charged_hours = round(deployment_hours(d, logged), 2)
        out.append(view)
    return out


def _checked_return_date(db: Session, eq: Equipment, dep: EquipmentDeployment, end_date: Optional[datetime]) -> datetime:
    if dep.end_date is not None:
        raise HTTPException(status_code=400, detail=(
            f"{eq.name} already left {_project_name(db, dep.project_id)} on {_fmt_day(_ist_date(dep.end_date))}."))
    end_date = end_date or datetime.now(timezone.utc)
    if _as_aware(end_date) < _as_aware(dep.start_date):
        raise HTTPException(status_code=400, detail=(
            f"{eq.name} reached the site on {_fmt_day(_ist_date(dep.start_date))}. "
            "It cannot come back before that."))
    if _as_aware(end_date) > datetime.now(timezone.utc) + timedelta(minutes=10):
        raise HTTPException(status_code=400, detail="The return date cannot be in the future.")
    return end_date


@router.patch("/deployments/{deployment_id}/return", response_model=DeploymentResponse)
def return_deployment(
    deployment_id: uuid.UUID,
    payload: Optional[DeploymentReturn] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    dep = db.query(EquipmentDeployment).filter(EquipmentDeployment.id == deployment_id).first()
    if not dep:
        raise HTTPException(status_code=404, detail="Deployment not found")
    eq = db.query(Equipment).filter(Equipment.id == dep.equipment_id).first()
    if not eq:
        raise HTTPException(status_code=404, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")
    payload = payload or DeploymentReturn()
    dep.end_date = _checked_return_date(db, eq, dep, payload.end_date)

    if payload.end_meter is not None:
        top = _highest_reading(db, dep)
        if top is not None and payload.end_meter < top:
            raise HTTPException(status_code=400, detail=(
                f"Hour meter {payload.end_meter:g} is below {top:g}, the last reading written for {eq.name}. "
                "Check the reading."))
        dep.end_meter = Decimal(str(payload.end_meter))
    if payload.remarks:
        # Append rather than overwrite: the start remarks are the only record of
        # how the deployment opened.
        dep.remarks = f"{dep.remarks}. {payload.remarks}" if dep.remarks else payload.remarks

    # hours_used drives every cost calculation against Equipment.hourly_rate. An
    # explicit reading wins; otherwise fall back to wall-clock elapsed time so a
    # completed deployment is never silently free.
    # Next best is the hour meter: wall-clock time bills a crane parked overnight.
    # (When the site kept a daily log book, the log book hours are costed instead.)
    if payload.hours_used is not None:
        dep.hours_used = Decimal(str(payload.hours_used))
    elif dep.start_meter is not None and dep.end_meter is not None:
        dep.hours_used = dep.end_meter - dep.start_meter
    elif dep.hours_used in (None, 0) and dep.start_date and dep.end_date:
        start = dep.start_date
        end = dep.end_date
        if start.tzinfo is None:
            start = start.replace(tzinfo=timezone.utc)
        if end.tzinfo is None:
            end = end.replace(tzinfo=timezone.utc)
        elapsed_hours = max(0.0, (end - start).total_seconds() / 3600.0)
        dep.hours_used = Decimal(str(round(elapsed_hours, 2)))

    eq.status = _status_off_site(db, eq)
    db.commit()
    db.refresh(dep)
    return dep


# ─── Machine log book ────────────────────────────────────────────────────────

@router.post("/{equipment_id}/daily-logs", response_model=DailyLogResponse, status_code=status.HTTP_201_CREATED)
def add_daily_log(
    equipment_id: uuid.UUID,
    payload: DailyLogCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    eq = db.query(Equipment).filter(Equipment.id == equipment_id).first()
    if not eq:
        raise HTTPException(status_code=404, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")
    if payload.log_date > _today_ist():
        raise HTTPException(status_code=400, detail="The log date cannot be in the future.")
    enforce_entry_creation_window(db, eq.company_id, datetime.combine(payload.log_date, time(12), tzinfo=IST))
    dep = _deployment_on(db, eq.id, payload.log_date)
    if dep is None:
        raise HTTPException(status_code=400, detail=(
            f"{eq.name} was not on any site on {_fmt_day(payload.log_date)}. "
            "Send it to a site first, or pick a day it was working there."))
    existing = db.query(EquipmentDailyLog).filter(
        EquipmentDailyLog.equipment_id == eq.id, EquipmentDailyLog.log_date == payload.log_date,
    ).first()
    if existing:
        raise HTTPException(status_code=409, detail=(
            f"{eq.name} already has a log for {_fmt_day(payload.log_date)}. Edit that line instead."))
    if payload.diesel_litres and payload.diesel_rate is None:
        raise HTTPException(status_code=400, detail=(
            "Enter the diesel rate per litre, or 0 if the diesel came from the site's own stock."))
    hours = _settle_hours(db, eq, dep, payload.log_date, payload.hours_worked, payload.meter_reading, payload.work_status)
    log = EquipmentDailyLog(
        company_id=eq.company_id,
        equipment_id=eq.id,
        deployment_id=dep.id,
        project_id=dep.project_id,
        log_date=payload.log_date,
        hours_worked=Decimal(str(round(hours, 2))),
        meter_reading=Decimal(str(payload.meter_reading)) if payload.meter_reading is not None else None,
        work_status=payload.work_status,
        remarks=(payload.remarks or "").strip() or None,
        created_by=current_user.name or current_user.email,
    )
    db.add(log)
    if payload.diesel_litres:
        rate = float(payload.diesel_rate or 0)
        db.add(FuelLog(
            equipment_id=eq.id,
            project_id=dep.project_id,
            # Noon IST: the fuel belongs to that day whatever the timezone.
            logged_date=datetime.combine(payload.log_date, time(12), tzinfo=IST),
            liters=Decimal(str(payload.diesel_litres)),
            cost_per_liter=Decimal(str(rate)),
            total_cost=Decimal(str(round(payload.diesel_litres * rate, 2))),
            odometer_hours=Decimal(str(payload.meter_reading)) if payload.meter_reading is not None else None,
            remarks="From site diesel stock" if rate == 0 else "Filled at site",
        ))
    db.commit()
    db.refresh(log)
    return _log_view(db, log, eq)


@router.put("/daily-logs/{log_id}", response_model=DailyLogResponse)
def update_daily_log(log_id: uuid.UUID, payload: DailyLogUpdate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    log = db.query(EquipmentDailyLog).filter(EquipmentDailyLog.id == log_id).first()
    if not log:
        raise HTTPException(status_code=404, detail="Log not found")
    eq = db.query(Equipment).filter(Equipment.id == log.equipment_id).first()
    get_company_membership(db, current_user, log.company_id)
    require_permission(db, current_user, log.company_id, "equipment:edit")
    enforce_entry_creation_window(db, log.company_id, datetime.combine(log.log_date, time(12), tzinfo=IST))
    changes = payload.model_dump(exclude_unset=True)
    meter = changes["meter_reading"] if "meter_reading" in changes else _num(log.meter_reading)
    work_status = changes.get("work_status") or log.work_status
    hours = changes.get("hours_worked")
    if hours is None and "meter_reading" not in changes:
        hours = float(log.hours_worked or 0)
    dep = db.query(EquipmentDeployment).filter(EquipmentDeployment.id == log.deployment_id).first() or _deployment_on(db, eq.id, log.log_date)
    if dep is None:
        raise HTTPException(status_code=400, detail="This machine is no longer recorded on a site for that day.")
    hours = _settle_hours(db, eq, dep, log.log_date, hours, meter, work_status, exclude_id=log.id)
    log.hours_worked = Decimal(str(round(hours, 2)))
    log.meter_reading = Decimal(str(meter)) if meter is not None else None
    log.work_status = work_status
    if "remarks" in changes:
        log.remarks = (changes["remarks"] or "").strip() or None
    db.commit()
    db.refresh(log)
    return _log_view(db, log, eq)


@router.delete("/daily-logs/{log_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_daily_log(log_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    log = db.query(EquipmentDailyLog).filter(EquipmentDailyLog.id == log_id).first()
    if not log:
        raise HTTPException(status_code=404, detail="Log not found")
    get_company_membership(db, current_user, log.company_id)
    require_permission(db, current_user, log.company_id, "equipment:edit")
    eq = db.query(Equipment).filter(Equipment.id == log.equipment_id).first()
    log_deletion(
        db,
        company_id=log.company_id,
        entity_type="equipment_daily_log",
        entity_id=log.id,
        summary=f"Log book {log.log_date} for {eq.name if eq else 'machine'}: {float(log.hours_worked or 0):g} h",
        deleted_by=current_user.name or current_user.email or "Unknown",
    )
    db.delete(log)
    db.commit()


@router.get("/{company_id}/daily-logs", response_model=List[DailyLogResponse])
def list_daily_logs(
    company_id: uuid.UUID,
    project_id: Optional[uuid.UUID] = None,
    equipment_id: Optional[uuid.UUID] = None,
    date_from: Optional[date] = None,
    date_to: Optional[date] = None,
    limit: int = Query(500, ge=1, le=2000),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _: None = Depends(verify_company_access),
):
    q = db.query(EquipmentDailyLog).filter(EquipmentDailyLog.company_id == company_id)
    allowed = project_ids_for_user(db, current_user, company_id)
    if allowed is not None:
        q = q.filter(EquipmentDailyLog.project_id.in_(allowed or [uuid.uuid4()]))
    if project_id:
        q = q.filter(EquipmentDailyLog.project_id == project_id)
    if equipment_id:
        q = q.filter(EquipmentDailyLog.equipment_id == equipment_id)
    if date_from:
        q = q.filter(EquipmentDailyLog.log_date >= date_from)
    if date_to:
        q = q.filter(EquipmentDailyLog.log_date <= date_to)
    logs = q.order_by(EquipmentDailyLog.log_date.desc(), EquipmentDailyLog.created_at.desc()).limit(limit).all()
    eqs = {e.id: e for e in db.query(Equipment).filter(Equipment.id.in_({l.equipment_id for l in logs})).all()} if logs else {}
    names = {p.id: p.name for p in db.query(Project).filter(Project.id.in_({l.project_id for l in logs})).all()} if logs else {}
    return [_log_view(db, l, eqs.get(l.equipment_id), names.get(l.project_id)) for l in logs]


# ─── Fuel Logging Endpoints ──────────────────────────────────────────────────

@router.post("/{equipment_id}/fuel", response_model=FuelLogResponse, status_code=status.HTTP_201_CREATED)
def log_fuel(
    equipment_id: uuid.UUID,
    payload: FuelLogCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    eq = db.query(Equipment).filter(Equipment.id == equipment_id).first()
    if not eq:
        raise HTTPException(status_code=404, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")

    proj = db.query(Project).filter(Project.id == payload.project_id).first()
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found")
    if proj.company_id != eq.company_id:
        raise HTTPException(status_code=403, detail="Equipment does not belong to the project's company")

    # R2-570: temporal, relational and odometer guards before anything is written.
    logged_at = _as_aware(payload.logged_date)
    if logged_at > datetime.now(timezone.utc):
        raise HTTPException(status_code=400, detail="The fuel date cannot be in the future.")
    # Workflow Controls: Entry Controls (creation date window)
    enforce_entry_creation_window(db, eq.company_id, payload.logged_date)
    deployments = db.query(EquipmentDeployment).filter(
        EquipmentDeployment.equipment_id == equipment_id,
        EquipmentDeployment.project_id == payload.project_id,
    ).all()
    covered = any(
        _as_aware(d.start_date) <= logged_at
        and (d.end_date is None or logged_at <= _as_aware(d.end_date))
        for d in deployments
    )
    if not covered:
        raise HTTPException(
            status_code=400,
            detail="Fuel can only be logged for the time this machine is deployed on this project. Deploy it first, or pick a date within its deployment.",
        )
    if payload.odometer_hours is not None:
        prev = db.query(FuelLog).filter(
            FuelLog.equipment_id == equipment_id,
            FuelLog.odometer_hours.isnot(None),
        ).order_by(FuelLog.logged_date.desc()).first()
        if prev is not None and float(payload.odometer_hours) < float(prev.odometer_hours):
            raise HTTPException(
                status_code=400,
                detail=f"The meter reading cannot be lower than the machine's previous reading ({float(prev.odometer_hours):g}).",
            )

    data = payload.model_dump()
    total_cost = data["liters"] * data["cost_per_liter"]

    # Convert floats to Decimal for database
    db_data = {
        "equipment_id": equipment_id,
        "project_id": data["project_id"],
        "logged_date": data["logged_date"],
        "liters": Decimal(str(data["liters"])),
        "cost_per_liter": Decimal(str(data["cost_per_liter"])),
        "total_cost": Decimal(str(round(total_cost, 2))),
        "odometer_hours": Decimal(str(data["odometer_hours"])) if data["odometer_hours"] is not None else None,
        "remarks": data["remarks"]
    }

    log = FuelLog(**db_data)
    db.add(log)
    db.commit()
    db.refresh(log)
    return log


@router.get("/fuel-logs/{project_id}", response_model=List[FuelLogResponse])
def list_fuel_logs(project_id: uuid.UUID, db: Session = Depends(get_db), _: None = Depends(verify_project_access)):
    return db.query(FuelLog).filter(
        FuelLog.project_id == project_id
    ).order_by(FuelLog.logged_date.desc()).all()


@router.get("/{company_id}/fuel-logs", response_model=List[FuelLogResponse])
def list_company_fuel_logs(
    company_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _: None = Depends(verify_company_access),
):
    """Diesel for every machine of the company, for the all-sites view."""
    q = db.query(FuelLog).join(Equipment, Equipment.id == FuelLog.equipment_id).filter(Equipment.company_id == company_id)
    allowed = project_ids_for_user(db, current_user, company_id)
    if allowed is not None:
        q = q.filter(FuelLog.project_id.in_(allowed or [uuid.uuid4()]))
    return q.order_by(FuelLog.logged_date.desc()).limit(1000).all()


@router.get("/{company_id}/maintenance", response_model=List[MaintenanceResponse])
def list_company_maintenance(company_id: uuid.UUID, db: Session = Depends(get_db), _: None = Depends(verify_company_access)):
    """Every service and repair for the company's machines, in one call."""
    return db.query(MaintenanceSchedule).join(Equipment, Equipment.id == MaintenanceSchedule.equipment_id).filter(
        Equipment.company_id == company_id
    ).order_by(MaintenanceSchedule.scheduled_date.desc()).all()


# ─── Maintenance Endpoints ───────────────────────────────────────────────────

@router.post("/{equipment_id}/maintenance", response_model=MaintenanceResponse, status_code=status.HTTP_201_CREATED)
def schedule_maintenance(
    equipment_id: uuid.UUID,
    payload: MaintenanceCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    eq = db.query(Equipment).filter(Equipment.id == equipment_id).first()
    if not eq:
        raise HTTPException(status_code=404, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")

    # Workflow Controls: Entry Controls (creation date window)
    enforce_entry_creation_window(db, eq.company_id, payload.scheduled_date)

    data = payload.model_dump()
    db_data = {
        "equipment_id": equipment_id,
        "service_type": data["service_type"],
        "scheduled_date": data["scheduled_date"],
        "cost": Decimal(str(data["cost"] or 0.0)),
        "status": data["status"],
        "remarks": data["remarks"]
    }

    # R2-531: completed_date must be timezone-aware (datetime.utcnow() is not).
    now = datetime.now(timezone.utc)
    done_key = None
    if data["status"] == "completed":
        db_data["completed_date"] = now
        done_key = (data["service_type"].strip().lower(), _as_aware(data["scheduled_date"]).date())

    # Recording a planned service as done closes that booking rather than
    # adding a second row beside it, so the overdue flag and row clear.
    sched = None
    if done_key is not None:
        sched = next((
            s for s in db.query(MaintenanceSchedule).filter(
                MaintenanceSchedule.equipment_id == equipment_id,
                MaintenanceSchedule.status != "completed",
            ).all()
            if (s.service_type.strip().lower(), _as_aware(s.scheduled_date).date()) == done_key
        ), None)
    if sched is not None:
        sched.status = "completed"
        sched.completed_date = now
        if data["cost"]:
            sched.cost = db_data["cost"]
        if data["remarks"]:
            sched.remarks = data["remarks"]
    else:
        sched = MaintenanceSchedule(**db_data)
        db.add(sched)
    db.flush()

    # R2-531: derive Equipment.status from the open schedules' dates and today,
    # never from whichever record was written last - a future-dated booking
    # must not take the machine off the road, and completing one job must not
    # clear the flag while other due work is still open. The completed record
    # closes the matching (service_type, scheduled day) bookings.
    due_open = any(
        _as_aware(s.scheduled_date) <= now
        and (done_key is None or (s.service_type.strip().lower(), _as_aware(s.scheduled_date).date()) != done_key)
        for s in db.query(MaintenanceSchedule)
        .filter(
            MaintenanceSchedule.equipment_id == equipment_id,
            MaintenanceSchedule.status != "completed",
        )
        .all()
    )
    if due_open:
        eq.status = "maintenance"
    elif data["status"] == "completed" and eq.status == "maintenance":
        # Back on its site if it is deployed, else back in the yard.
        eq.status = "deployed" if _open_deployments(db, eq.id) else "available"

    db.commit()
    db.refresh(sched)
    return sched


@router.get("/maintenance-schedules/{equipment_id}", response_model=List[MaintenanceResponse])
def list_maintenance_schedules(equipment_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    eq = db.query(Equipment).filter(Equipment.id == equipment_id).first()
    if not eq:
        raise HTTPException(status_code=404, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    return db.query(MaintenanceSchedule).filter(
        MaintenanceSchedule.equipment_id == equipment_id
    ).order_by(MaintenanceSchedule.scheduled_date.desc()).all()


@router.delete("/{equipment_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_equipment(equipment_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """R2-760: Delete / void an equipment record with audit log."""
    eq = db.query(Equipment).filter(Equipment.id == equipment_id).first()
    if not eq:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")

    # Check for active deployments
    active_dep = db.query(EquipmentDeployment).filter(
        EquipmentDeployment.equipment_id == eq.id,
        EquipmentDeployment.end_date == None,
    ).first()
    if active_dep:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Cannot delete equipment with active deployment")
    # Its log book and diesel make up site costs; deleting the machine would
    # delete them with it and change past site P&Ls.
    days = db.query(func.count(EquipmentDailyLog.id)).filter(EquipmentDailyLog.equipment_id == eq.id).scalar() or 0
    fills = db.query(func.count(FuelLog.id)).filter(FuelLog.equipment_id == eq.id).scalar() or 0
    stints = db.query(func.count(EquipmentDeployment.id)).filter(EquipmentDeployment.equipment_id == eq.id).scalar() or 0
    if days or fills or stints:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=(
            f"{eq.name} has site history ({stints} site stints, {days} log book days, {fills} diesel entries) "
            "that makes up site costs. Mark it Not in use in Edit instead of deleting it."))

    log_deletion(
        db,
        company_id=eq.company_id,
        entity_type="equipment",
        entity_id=eq.id,
        summary=f"Equipment [{eq.code}]: {eq.name}",
        deleted_by=current_user.name or current_user.email or "Unknown",
    )
    if eq.photo_path and supabase_storage.is_storage_configured():
        try:
            supabase_storage.delete_object(supabase_storage.BUCKET_COMPANY_FILES, eq.photo_path)
        except Exception:
            pass
    db.delete(eq)
    db.commit()


@router.delete("/deployments/{deployment_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_deployment(deployment_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """R2-760: Delete / void an equipment deployment with audit log."""
    dep = db.query(EquipmentDeployment).filter(EquipmentDeployment.id == deployment_id).first()
    if not dep:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Deployment not found")
    eq = db.query(Equipment).filter(Equipment.id == dep.equipment_id).first()
    if not eq:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")
    was_open = dep.end_date is None
    log_deletion(
        db,
        company_id=eq.company_id,
        entity_type="equipment_deployment",
        entity_id=dep.id,
        summary=f"Deployment for equipment {eq.name}",
        deleted_by=current_user.name or current_user.email or "Unknown",
    )
    # A stint entered by mistake takes its log book days with it, so they do
    # not keep charging the site.
    db.query(EquipmentDailyLog).filter(EquipmentDailyLog.deployment_id == dep.id).delete(synchronize_session=False)
    db.delete(dep)
    db.flush()
    if was_open and not _open_deployments(db, eq.id):
        eq.status = _status_off_site(db, eq)
    db.commit()


@router.delete("/fuel-logs/{log_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_fuel_log(log_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """R2-760: Delete / void an equipment fuel log with audit log."""
    fl = db.query(FuelLog).filter(FuelLog.id == log_id).first()
    if not fl:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Fuel log not found")
    eq = db.query(Equipment).filter(Equipment.id == fl.equipment_id).first()
    if not eq:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Equipment not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")
    log_deletion(
        db,
        company_id=eq.company_id,
        entity_type="fuel_log",
        entity_id=fl.id,
        summary=f"Fuel log {fl.liters}L for equipment {eq.name}",
        deleted_by=current_user.name or current_user.email or "Unknown",
    )
    db.delete(fl)
    db.commit()


@router.get("/expenses/{bill_id}/pdf")
def get_equipment_expense_pdf(
    bill_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Download equipment expense bill as PDF (Competitor Parity 14.9.4 #3)."""
    from app.models import Bill
    from app.routers.billing import get_bill_pdf
    bill = db.query(Bill).filter(Bill.id == bill_id).first()
    if not bill:
        raise HTTPException(status_code=404, detail="Equipment expense bill not found")
    if bill.invoice_type != "equipment":
        raise HTTPException(status_code=400, detail="Bill is not an equipment expense")
    return get_bill_pdf(bill_id=bill_id, db=db, current_user=current_user)


# ─── Tools and attachments ───────────────────────────────────────────────────
# A tool is with a machine (and so wherever the machine is) or in the yard.
# Status: ok, missing (not found at a check), lost (written off, charged to
# the site where it went missing), scrapped (worn out, no charge).

class ToolCreate(BaseModel):
    company_id: uuid.UUID
    equipment_id: Optional[uuid.UUID] = None
    name: str = Field(..., min_length=1, max_length=255)
    tool_type: Optional[str] = Field(None, max_length=100)
    size: Optional[str] = Field(None, max_length=50)
    tag_number: Optional[str] = Field(None, max_length=100)
    value: float = Field(0.0, ge=0, le=1e9)
    notes: Optional[str] = Field(None, max_length=1000)


class ToolUpdate(BaseModel):
    # Present and null means "keep it in the yard".
    equipment_id: Optional[uuid.UUID] = None
    name: Optional[str] = Field(None, min_length=1, max_length=255)
    tool_type: Optional[str] = Field(None, max_length=100)
    size: Optional[str] = Field(None, max_length=50)
    tag_number: Optional[str] = Field(None, max_length=100)
    value: Optional[float] = Field(None, ge=0, le=1e9)
    notes: Optional[str] = Field(None, max_length=1000)


class ToolResponse(BaseModel):
    id: uuid.UUID
    equipment_id: Optional[uuid.UUID] = None
    equipment_name: Optional[str] = None
    equipment_code: Optional[str] = None
    # Where the tool is now: its machine's site, or the yard.
    where_project_id: Optional[uuid.UUID] = None
    where: str
    name: str
    tool_type: Optional[str] = None
    size: Optional[str] = None
    tag_number: Optional[str] = None
    value: float
    status: str
    missing_since: Optional[date] = None
    missing_at_project_id: Optional[uuid.UUID] = None
    missing_at: Optional[str] = None
    lost_on: Optional[date] = None
    last_checked_on: Optional[date] = None
    notes: Optional[str] = None


class ToolCheck(BaseModel):
    check_date: date
    # Tools found with the machine. Its tools not in this list are missing
    # (or, with the machine in the yard, left in the yard). A yard tool in the
    # list goes with the machine from now on.
    present_ids: List[uuid.UUID] = []


class ToolFound(BaseModel):
    found_on: date
    # The machine it is back with; empty means it is back in the yard.
    equipment_id: Optional[uuid.UUID] = None


class ToolWriteOff(BaseModel):
    lost_on: date
    note: Optional[str] = Field(None, max_length=1000)


class ToolEventResponse(BaseModel):
    id: uuid.UUID
    tool_id: uuid.UUID
    tool_name: str
    tool_value: float
    event: str
    event_date: date
    equipment_id: Optional[uuid.UUID] = None
    equipment_name: Optional[str] = None
    project_id: Optional[uuid.UUID] = None
    project_name: Optional[str] = None
    note: Optional[str] = None
    created_by: Optional[str] = None


def _tool_label(t: EquipmentTool) -> str:
    return f"{t.name}{f' ({t.tag_number})' if t.tag_number else ''}"


def _tool_views(db: Session, tools: List[EquipmentTool]) -> List[ToolResponse]:
    eq_ids = {t.equipment_id for t in tools if t.equipment_id}
    eqs = {e.id: e for e in db.query(Equipment).filter(Equipment.id.in_(eq_ids)).all()} if eq_ids else {}
    open_deps = {
        d.equipment_id: d.project_id for d in db.query(EquipmentDeployment).filter(
            EquipmentDeployment.equipment_id.in_(eq_ids), EquipmentDeployment.end_date == None,  # noqa: E711
        ).all()
    } if eq_ids else {}
    pids = set(open_deps.values()) | {t.missing_at_project_id for t in tools if t.missing_at_project_id}
    names = {p.id: p.name for p in db.query(Project).filter(Project.id.in_(pids)).all()} if pids else {}
    out = []
    for t in tools:
        eq = eqs.get(t.equipment_id)
        site = open_deps.get(t.equipment_id) if eq else None
        if t.status == "lost":
            where = "Written off"
        elif t.status == "scrapped":
            where = "Scrapped"
        elif t.status == "missing":
            where = f"Missing at {names.get(t.missing_at_project_id, 'the yard')}" if t.missing_at_project_id else "Missing in the yard"
        elif eq and site:
            where = names.get(site, "A site")
        else:
            where = "Yard"
        out.append(ToolResponse(
            id=t.id, equipment_id=t.equipment_id,
            equipment_name=eq.name if eq else None, equipment_code=eq.code if eq else None,
            where_project_id=site if t.status in ("ok", "missing") else None, where=where,
            name=t.name, tool_type=t.tool_type, size=t.size, tag_number=t.tag_number,
            value=float(t.value or 0), status=t.status,
            missing_since=t.missing_since, missing_at_project_id=t.missing_at_project_id,
            missing_at=names.get(t.missing_at_project_id) if t.missing_at_project_id else None,
            lost_on=t.lost_on, last_checked_on=t.last_checked_on, notes=t.notes,
        ))
    return out


def _tool_event(db: Session, t: EquipmentTool, event: str, day: date, user: User,
                project_id=None, equipment_id=None, note: Optional[str] = None) -> None:
    db.add(EquipmentToolEvent(
        company_id=t.company_id, tool_id=t.id, event=event, event_date=day,
        equipment_id=equipment_id if equipment_id is not None else t.equipment_id,
        project_id=project_id, note=note,
        created_by=user.name or user.email or None,
    ))


def _not_future(day: date, what: str) -> None:
    if day > _today_ist():
        raise HTTPException(status_code=400, detail=f"The {what} date cannot be in the future.")


def _machine_for_tool(db: Session, company_id, equipment_id) -> Optional[Equipment]:
    if equipment_id is None:
        return None
    eq = db.query(Equipment).filter(Equipment.id == equipment_id).first()
    if not eq or eq.company_id != company_id:
        raise HTTPException(status_code=404, detail="Machine not found")
    return eq


def _editable_tool(db: Session, tool_id, user: User) -> EquipmentTool:
    t = db.query(EquipmentTool).filter(EquipmentTool.id == tool_id).first()
    if not t:
        raise HTTPException(status_code=404, detail="Tool not found")
    get_company_membership(db, user, t.company_id)
    require_permission(db, user, t.company_id, "equipment:edit")
    return t


@router.get("/{company_id}/tools", response_model=List[ToolResponse])
def list_tools(company_id: uuid.UUID, db: Session = Depends(get_db), _: None = Depends(verify_company_access)):
    tools = db.query(EquipmentTool).filter(EquipmentTool.company_id == company_id).order_by(EquipmentTool.name).all()
    return _tool_views(db, tools)


@router.post("/tools", response_model=ToolResponse, status_code=status.HTTP_201_CREATED)
def add_tool(payload: ToolCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    get_company_membership(db, current_user, payload.company_id)
    require_permission(db, current_user, payload.company_id, "equipment:edit")
    eq = _machine_for_tool(db, payload.company_id, payload.equipment_id)
    t = EquipmentTool(
        company_id=payload.company_id, equipment_id=eq.id if eq else None,
        name=payload.name.strip(), tool_type=(payload.tool_type or "").strip() or None,
        size=(payload.size or "").strip() or None, tag_number=(payload.tag_number or "").strip() or None,
        value=Decimal(str(payload.value)), notes=(payload.notes or "").strip() or None,
        status="ok", last_checked_on=_today_ist(),
    )
    db.add(t)
    db.flush()
    _tool_event(db, t, "added", _today_ist(), current_user)
    db.commit()
    db.refresh(t)
    return _tool_views(db, [t])[0]


@router.put("/tools/{tool_id}", response_model=ToolResponse)
def update_tool(tool_id: uuid.UUID, payload: ToolUpdate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    t = _editable_tool(db, tool_id, current_user)
    fields = payload.model_fields_set
    for f in ("name", "tool_type", "size", "tag_number", "notes"):
        if f in fields:
            v = getattr(payload, f)
            v = v.strip() if isinstance(v, str) else v
            if f == "name" and not v:
                raise HTTPException(status_code=400, detail="Give the tool a name.")
            setattr(t, f, v or None if f != "name" else v)
    if "value" in fields and payload.value is not None:
        t.value = Decimal(str(payload.value))
    if "equipment_id" in fields and payload.equipment_id != t.equipment_id:
        if t.status != "ok":
            raise HTTPException(status_code=400, detail=(
                f"{_tool_label(t)} is {'missing' if t.status == 'missing' else 'not in use'}. "
                "Mark it found first, with the machine it is back with."))
        eq = _machine_for_tool(db, t.company_id, payload.equipment_id)
        t.equipment_id = eq.id if eq else None
        _tool_event(db, t, "moved", _today_ist(), current_user,
                    note=f"Now with {eq.name} ({eq.code})" if eq else "Now in the yard")
    db.commit()
    db.refresh(t)
    return _tool_views(db, [t])[0]


@router.post("/{equipment_id}/tool-check")
def check_tools(equipment_id: uuid.UUID, payload: ToolCheck, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Tick the tools that are with the machine today. The rest of its tools
    are missing at the site it is on (or, in the yard, stay in the yard)."""
    eq = db.query(Equipment).filter(Equipment.id == equipment_id).first()
    if not eq:
        raise HTTPException(status_code=404, detail="Machine not found")
    get_company_membership(db, current_user, eq.company_id)
    require_permission(db, current_user, eq.company_id, "equipment:edit")
    day = payload.check_date
    _not_future(day, "check")
    dep = _deployment_on(db, eq.id, day)
    site = dep.project_id if dep else None
    present = set(payload.present_ids)
    result = {"checked": 0, "missing": [], "found": [], "left_in_yard": [], "taken_from_yard": []}

    for t in db.query(EquipmentTool).filter(
        EquipmentTool.equipment_id == eq.id, EquipmentTool.status.in_(("ok", "missing")),
    ).all():
        if t.id in present:
            if t.status == "missing":
                t.status, t.missing_since, t.missing_at_project_id = "ok", None, None
                _tool_event(db, t, "found", day, current_user, project_id=site)
                result["found"].append(_tool_label(t))
            t.last_checked_on = day
            result["checked"] += 1
        elif t.status == "ok":
            if site is None:
                t.equipment_id = None
                _tool_event(db, t, "moved", day, current_user, equipment_id=eq.id, note="Left in the yard")
                result["left_in_yard"].append(_tool_label(t))
            else:
                t.status, t.missing_since, t.missing_at_project_id = "missing", day, site
                _tool_event(db, t, "missing", day, current_user, project_id=site)
                result["missing"].append(_tool_label(t))

    # Tools from the yard that are going with the machine.
    mine = {r[0] for r in db.query(EquipmentTool.id).filter(EquipmentTool.equipment_id == eq.id).all()}
    for tid in present - mine:
        t = db.query(EquipmentTool).filter(EquipmentTool.id == tid).first()
        if not t or t.company_id != eq.company_id or t.status != "ok" or t.equipment_id is not None:
            continue
        t.equipment_id, t.last_checked_on = eq.id, day
        _tool_event(db, t, "moved", day, current_user, note=f"Now with {eq.name} ({eq.code})")
        result["taken_from_yard"].append(_tool_label(t))
        result["checked"] += 1
    db.commit()
    return result


@router.post("/tools/{tool_id}/found", response_model=ToolResponse)
def tool_found(tool_id: uuid.UUID, payload: ToolFound, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    t = _editable_tool(db, tool_id, current_user)
    _not_future(payload.found_on, "found")
    if t.status not in ("missing", "lost"):
        raise HTTPException(status_code=400, detail=f"{_tool_label(t)} is not missing.")
    eq = _machine_for_tool(db, t.company_id, payload.equipment_id)
    where = t.missing_at_project_id
    # Found after a write-off: the loss charged to the site goes away with it.
    t.status, t.missing_since, t.missing_at_project_id, t.lost_on = "ok", None, None, None
    t.equipment_id = eq.id if eq else None
    t.last_checked_on = payload.found_on
    _tool_event(db, t, "found", payload.found_on, current_user, project_id=where,
                note=f"Back with {eq.name} ({eq.code})" if eq else "Back in the yard")
    db.commit()
    db.refresh(t)
    return _tool_views(db, [t])[0]


@router.post("/tools/{tool_id}/write-off", response_model=ToolResponse)
def tool_write_off(tool_id: uuid.UUID, payload: ToolWriteOff, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Written off as lost: its value is charged to the site where it went missing."""
    t = _editable_tool(db, tool_id, current_user)
    _not_future(payload.lost_on, "write-off")
    if t.status == "lost":
        raise HTTPException(status_code=400, detail=f"{_tool_label(t)} is already written off.")
    if t.status == "scrapped":
        raise HTTPException(status_code=400, detail=f"{_tool_label(t)} is scrapped.")
    if t.status == "ok":
        # Lost without a check first: it went missing where its machine is.
        dep = _deployment_on(db, t.equipment_id, payload.lost_on) if t.equipment_id else None
        t.missing_at_project_id = dep.project_id if dep else None
        t.missing_since = payload.lost_on
    if t.missing_since and payload.lost_on < t.missing_since:
        raise HTTPException(status_code=400, detail=(
            f"{_tool_label(t)} went missing on {_fmt_day(t.missing_since)}. It cannot be written off before that."))
    t.status, t.lost_on = "lost", payload.lost_on
    lost_with = t.equipment_id
    t.equipment_id = None
    _tool_event(db, t, "lost", payload.lost_on, current_user, project_id=t.missing_at_project_id,
                equipment_id=lost_with, note=payload.note)
    db.commit()
    db.refresh(t)
    return _tool_views(db, [t])[0]


@router.post("/tools/{tool_id}/scrap", response_model=ToolResponse)
def tool_scrap(tool_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Worn out and thrown away: no longer counted, and no site is charged."""
    t = _editable_tool(db, tool_id, current_user)
    if t.status not in ("ok",):
        raise HTTPException(status_code=400, detail=(
            f"{_tool_label(t)} is {t.status}. Only a tool that is in hand can be scrapped."))
    was_with = t.equipment_id
    t.status, t.equipment_id = "scrapped", None
    _tool_event(db, t, "scrapped", _today_ist(), current_user, equipment_id=was_with)
    db.commit()
    db.refresh(t)
    return _tool_views(db, [t])[0]


@router.delete("/tools/{tool_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_tool(tool_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    t = _editable_tool(db, tool_id, current_user)
    if t.status in ("lost", "missing"):
        raise HTTPException(status_code=409, detail=(
            f"{_tool_label(t)} is {'written off' if t.status == 'lost' else 'missing'}, "
            "and that is part of the site's record. Mark it found instead, or leave it."))
    log_deletion(
        db, company_id=t.company_id, entity_type="equipment_tool", entity_id=t.id,
        summary=f"Tool: {_tool_label(t)}",
        deleted_by=current_user.name or current_user.email or "Unknown",
    )
    db.delete(t)
    db.commit()


@router.get("/{company_id}/tool-events", response_model=List[ToolEventResponse])
def list_tool_events(
    company_id: uuid.UUID,
    project_id: Optional[uuid.UUID] = None,
    tool_id: Optional[uuid.UUID] = None,
    date_from: Optional[date] = None,
    date_to: Optional[date] = None,
    limit: int = Query(500, ge=1, le=2000),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _: None = Depends(verify_company_access),
):
    q = db.query(EquipmentToolEvent).filter(EquipmentToolEvent.company_id == company_id)
    allowed = project_ids_for_user(db, current_user, company_id)
    if allowed is not None:
        q = q.filter(EquipmentToolEvent.project_id.in_(allowed or [uuid.uuid4()]))
    if project_id:
        q = q.filter(EquipmentToolEvent.project_id == project_id)
    if tool_id:
        q = q.filter(EquipmentToolEvent.tool_id == tool_id)
    if date_from:
        q = q.filter(EquipmentToolEvent.event_date >= date_from)
    if date_to:
        q = q.filter(EquipmentToolEvent.event_date <= date_to)
    events = q.order_by(EquipmentToolEvent.event_date.desc(), EquipmentToolEvent.created_at.desc()).limit(limit).all()
    if not events:
        return []
    tools = {t.id: t for t in db.query(EquipmentTool).filter(EquipmentTool.id.in_({e.tool_id for e in events})).all()}
    eqs = {e.id: e for e in db.query(Equipment).filter(Equipment.id.in_({e.equipment_id for e in events if e.equipment_id})).all()}
    names = {p.id: p.name for p in db.query(Project).filter(Project.id.in_({e.project_id for e in events if e.project_id})).all()}
    out = []
    for e in events:
        t = tools.get(e.tool_id)
        eq = eqs.get(e.equipment_id)
        out.append(ToolEventResponse(
            id=e.id, tool_id=e.tool_id, tool_name=_tool_label(t) if t else "Tool",
            tool_value=float(t.value or 0) if t else 0.0, event=e.event, event_date=e.event_date,
            equipment_id=e.equipment_id, equipment_name=f"{eq.name} ({eq.code})" if eq else None,
            project_id=e.project_id, project_name=names.get(e.project_id), note=e.note, created_by=e.created_by,
        ))
    return out
