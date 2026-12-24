"""A worker's own page: their attendance and their leave, nothing else.

The employee is always the staff record linked to the signed-in login, never an
id sent by the phone, so nobody can punch or file leave for someone else. HR
makes that link with the two /logins endpoints at the bottom.
"""
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.auth import get_company_membership, get_current_user, is_self_only_member, require_permission
from app.database import get_db
from app.models import (
    AttendanceLog, Company, CompanyTeam, LeaveRequest, LeaveTemplate, Project, StaffEmployee, User,
)
from app.routers.hr import (
    LeaveRequestCreate, PunchRequest, _IST, _aware_utc, _ist_date, _ist_day_bounds,
    create_leave_request, leave_balances_for, record_punch,
)

router = APIRouter(prefix="/self-service", tags=["Worker self service"], dependencies=[Depends(get_current_user)])


class MyPunch(BaseModel):
    day: date
    status: str
    punch_in: Optional[datetime] = None
    punch_out: Optional[datetime] = None
    hours_worked: Optional[float] = None
    at_site: bool = False
    distance_from_site_m: Optional[float] = None
    marked_by_site_team: bool = False


class MyLeave(BaseModel):
    id: uuid.UUID
    leave_type: str
    start_date: date
    end_date: date
    days_count: float
    status: str
    reason: Optional[str] = None


class MyLeaveBalance(BaseModel):
    leave_type: str
    entitled: float
    used: float
    left: float


class MyPage(BaseModel):
    company_name: str
    linked: bool
    # Why the page cannot be used yet, in words for the worker.
    message: Optional[str] = None
    name: Optional[str] = None
    designation: Optional[str] = None
    site_name: Optional[str] = None
    can_punch: Optional[Literal["in", "out"]] = None
    today: Optional[MyPunch] = None
    month: str
    attendance: List[MyPunch] = []
    leaves: List[MyLeave] = []
    leave_balances: List[MyLeaveBalance] = []


class MyPunchRequest(BaseModel):
    punch_type: Literal["in", "out"]
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)


class MyLeaveRequest(BaseModel):
    leave_type: Literal["Casual", "Sick", "Earned", "Unpaid"]
    start_date: date
    end_date: date
    half_day: bool = False
    reason: Optional[str] = Field(None, max_length=1000)


def _my_record(db: Session, user: User, company_id: uuid.UUID) -> Optional[StaffEmployee]:
    get_company_membership(db, user, company_id, allow_self_only=True)
    return db.query(StaffEmployee).filter(
        StaffEmployee.company_id == company_id,
        StaffEmployee.user_id == user.id,
        StaffEmployee.status == "active",
    ).first()


def _require_my_record(db: Session, user: User, company_id: uuid.UUID) -> StaffEmployee:
    emp = _my_record(db, user, company_id)
    if emp is None:
        raise HTTPException(
            status_code=409,
            detail="Your login is not linked to your staff record yet. Ask HR to link it.",
        )
    return emp


def _punch_view(log: AttendanceLog) -> MyPunch:
    return MyPunch(
        day=_ist_date(log.attendance_date),
        status=log.status,
        punch_in=_aware_utc(log.punch_in) if log.punch_in else None,
        punch_out=_aware_utc(log.punch_out) if log.punch_out else None,
        hours_worked=log.hours_worked,
        at_site=bool(log.is_within_geofence),
        distance_from_site_m=log.distance_from_site_m,
        marked_by_site_team=bool(log.marked_manually),
    )


def _leave_view(leave: LeaveRequest) -> MyLeave:
    return MyLeave(
        id=leave.id, leave_type=leave.leave_type, start_date=leave.start_date.date(),
        end_date=leave.end_date.date(), days_count=leave.days_count, status=leave.status, reason=leave.reason,
    )


def _open_punch(db: Session, emp: StaffEmployee, now: datetime) -> Optional[AttendanceLog]:
    """The punch in still waiting for its punch out, night shifts included.
    Looked up across sites, so moving site mid-shift does not strand it."""
    return db.query(AttendanceLog).filter(
        AttendanceLog.employee_id == emp.id,
        AttendanceLog.punch_in.isnot(None),
        AttendanceLog.punch_out.is_(None),
        AttendanceLog.attendance_date >= now - timedelta(hours=24),
        AttendanceLog.attendance_date <= now,
    ).order_by(AttendanceLog.attendance_date.desc()).first()


def _logs_between(db: Session, emp: StaffEmployee, start: datetime, end: datetime) -> list:
    return db.query(AttendanceLog).filter(
        AttendanceLog.employee_id == emp.id,
        AttendanceLog.attendance_date >= start,
        AttendanceLog.attendance_date < end,
    ).order_by(AttendanceLog.attendance_date.desc()).all()


@router.get("/{company_id}/me", response_model=MyPage)
def my_page(
    company_id: uuid.UUID,
    month: Optional[str] = Query(None, pattern=r"^20\d{2}-(0[1-9]|1[0-2])$"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    emp = _my_record(db, current_user, company_id)
    company = db.get(Company, company_id)
    now = datetime.now(timezone.utc)
    today = now.astimezone(_IST).date()
    month = month or today.strftime("%Y-%m")
    page = MyPage(company_name=company.name, linked=emp is not None, month=month)
    if emp is None:
        page.message = "Your login is not linked to your staff record yet. Ask HR to link it."
        return page

    page.name = emp.name
    page.designation = emp.designation
    site = db.get(Project, emp.project_id) if emp.project_id else None
    page.site_name = site.name if site else None

    todays = _logs_between(db, emp, *_ist_day_bounds(today))
    open_punch = _open_punch(db, emp, now)
    current = open_punch or (todays[0] if todays else None)
    page.today = _punch_view(current) if current else None
    if open_punch:
        page.can_punch = "out"
    elif site is None:
        page.message = "Your staff record has no site yet, so you cannot punch in. Ask HR to add your site."
    elif not todays:
        page.can_punch = "in"

    year, mon = (int(p) for p in month.split("-"))
    start = _ist_day_bounds(date(year, mon, 1))[0]
    end = _ist_day_bounds(date(year + mon // 12, mon % 12 + 1, 1))[0]
    page.attendance = [_punch_view(log) for log in _logs_between(db, emp, start, end)]

    page.leaves = [_leave_view(lr) for lr in db.query(LeaveRequest).filter(
        LeaveRequest.company_id == company_id, LeaveRequest.employee_id == emp.id,
    ).order_by(LeaveRequest.start_date.desc()).limit(50).all()]

    if db.query(LeaveTemplate.id).filter(LeaveTemplate.company_id == company_id).first():
        mine = leave_balances_for(db, company_id, [emp]).employees[0]
        page.leave_balances = [
            MyLeaveBalance(leave_type=label, entitled=b.entitled, used=b.used, left=b.balance)
            for label, b in (("Casual", mine.casual), ("Sick", mine.sick), ("Earned", mine.earned))
        ]
    return page


@router.post("/{company_id}/punch", response_model=MyPunch, status_code=201)
def punch_myself(
    company_id: uuid.UUID,
    payload: MyPunchRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Punch in or out for the signed-in person, at the server's time."""
    emp = _require_my_record(db, current_user, company_id)
    now = datetime.now(timezone.utc)
    open_punch = _open_punch(db, emp, now)
    if payload.punch_type == "out":
        if open_punch is None:
            raise HTTPException(status_code=400, detail="You have not punched in yet.")
        project_id = open_punch.project_id
    else:
        if open_punch is not None:
            raise HTTPException(status_code=400, detail="You are already punched in. Punch out first.")
        todays = _logs_between(db, emp, *_ist_day_bounds(now.astimezone(_IST).date()))
        if todays:
            raise HTTPException(
                status_code=400,
                detail=f"Your attendance for today is already recorded as {todays[0].status}. "
                       "If that is wrong, tell your supervisor.",
            )
        if emp.project_id is None:
            raise HTTPException(status_code=400, detail="Your staff record has no site yet. Ask HR to add your site.")
        project_id = emp.project_id

    project = db.query(Project).filter(Project.id == project_id, Project.company_id == company_id).first()
    if project is None:
        raise HTTPException(status_code=400, detail="Your site was not found. Ask HR to check your staff record.")
    log = record_punch(db, project, PunchRequest(
        employee_id=emp.id, project_id=project.id, lat=payload.lat, lng=payload.lng,
        punch_type=payload.punch_type,
        # On the way out, keep whatever shift value the site team may have set.
        shift_multiplier=1.0 if payload.punch_type == "in" else None,
    ))
    return _punch_view(log)


@router.post("/{company_id}/leaves", response_model=MyLeave, status_code=201)
def apply_for_leave(
    company_id: uuid.UUID,
    payload: MyLeaveRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    emp = _require_my_record(db, current_user, company_id)
    if payload.end_date < payload.start_date:
        raise HTTPException(status_code=400, detail="The leave ends before it starts. Check the dates.")
    if payload.half_day and payload.end_date != payload.start_date:
        raise HTTPException(status_code=400, detail="Half day leave is for one date only.")
    for other in db.query(LeaveRequest).filter(
        LeaveRequest.company_id == company_id,
        LeaveRequest.employee_id == emp.id,
        LeaveRequest.status.in_(["Pending", "Approved"]),
    ).all():
        if other.start_date.date() <= payload.end_date and other.end_date.date() >= payload.start_date:
            raise HTTPException(status_code=409, detail="You already have a leave request for these dates.")

    days = (payload.end_date - payload.start_date).days + 1
    leave = create_leave_request(company_id, LeaveRequestCreate(
        project_id=emp.project_id, employee_id=emp.id, employee_name=emp.name,
        leave_type=payload.leave_type,
        start_date=datetime(payload.start_date.year, payload.start_date.month, payload.start_date.day, tzinfo=timezone.utc),
        end_date=datetime(payload.end_date.year, payload.end_date.month, payload.end_date.day, tzinfo=timezone.utc),
        days_count=0.5 if payload.half_day else days,
        reason=(payload.reason or "").strip() or None,
    ), db=db, _=None, current_user=current_user)
    return _leave_view(leave)


@router.post("/{company_id}/leaves/{leave_id}/withdraw", response_model=MyLeave)
def withdraw_my_leave(
    company_id: uuid.UUID,
    leave_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    emp = _require_my_record(db, current_user, company_id)
    leave = db.query(LeaveRequest).filter(
        LeaveRequest.id == leave_id, LeaveRequest.company_id == company_id, LeaveRequest.employee_id == emp.id,
    ).first()
    if leave is None:
        raise HTTPException(status_code=404, detail="Leave request not found")
    if leave.status != "Pending":
        raise HTTPException(status_code=400, detail=f"This request is already {leave.status.lower()}.")
    leave.status = "Withdrawn"
    db.commit()
    return _leave_view(leave)


# ─── HR: which login belongs to which staff record ───────────────────────────

class WorkerLogin(BaseModel):
    user_id: uuid.UUID
    name: str
    email: Optional[str] = None
    phone: Optional[str] = None
    employee_id: Optional[uuid.UUID] = None
    employee_name: Optional[str] = None


class LinkLoginRequest(BaseModel):
    # None removes the link.
    user_id: Optional[uuid.UUID] = None


@router.get("/{company_id}/logins", response_model=List[WorkerLogin])
def list_worker_logins(
    company_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Team members with a worker login, plus any other login already linked."""
    require_permission(db, current_user, company_id, "payroll:edit")
    linked = {
        e.user_id: e for e in db.query(StaffEmployee).filter(
            StaffEmployee.company_id == company_id, StaffEmployee.user_id.isnot(None)
        ).all()
    }
    rows = (
        db.query(CompanyTeam, User)
        .join(User, User.id == CompanyTeam.user_id)
        .filter(CompanyTeam.company_id == company_id)
        .order_by(func.lower(User.name))
        .all()
    )
    return [
        WorkerLogin(
            user_id=user.id, name=user.name or user.email or user.mobile or "Unnamed", email=user.email, phone=user.mobile,
            employee_id=linked[user.id].id if user.id in linked else None,
            employee_name=linked[user.id].name if user.id in linked else None,
        )
        for member, user in rows
        if user.id in linked or is_self_only_member(db, member)
    ]


@router.put("/{company_id}/logins/{employee_id}")
def link_worker_login(
    company_id: uuid.UUID,
    employee_id: uuid.UUID,
    payload: LinkLoginRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    require_permission(db, current_user, company_id, "payroll:edit")
    emp = db.query(StaffEmployee).filter(
        StaffEmployee.id == employee_id, StaffEmployee.company_id == company_id
    ).first()
    if emp is None:
        raise HTTPException(status_code=404, detail="Employee not found")
    if payload.user_id is not None:
        member = db.query(CompanyTeam).filter(
            CompanyTeam.company_id == company_id, CompanyTeam.user_id == payload.user_id
        ).first()
        if member is None or not is_self_only_member(db, member):
            raise HTTPException(
                status_code=400,
                detail="Pick someone from your team who has the Worker role. Invite them first in Settings, Team.",
            )
        other = db.query(StaffEmployee).filter(
            StaffEmployee.company_id == company_id,
            StaffEmployee.user_id == payload.user_id,
            StaffEmployee.id != emp.id,
        ).first()
        if other is not None:
            raise HTTPException(status_code=409, detail=f"This login is already linked to {other.name}.")
    emp.user_id = payload.user_id
    db.commit()
    return {"employee_id": str(emp.id), "user_id": str(emp.user_id) if emp.user_id else None}
