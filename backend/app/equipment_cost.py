"""Cost of the company's own machines on a project.

One rule for the P&L, the Budget page and the BI feed, which used to disagree:
Budget and BI always counted wall-clock hours (24 a day) and ignored the
machine hours recorded on the deployment.

- Hired machines are costed by their hire invoices (equipment bills). Adding
  hours x rate for them as well counted the same crane twice.
- The machine log book (one line per machine per day) is the truth when the
  site keeps one: the stint costs the hours written there, or the hour meter
  span on that site if that is more (days nobody wrote up). Otherwise the hours
  recorded on the deployment (hour meter at start and return, R2-357) count;
  wall-clock time is only the fallback when nothing was recorded at all.
- A machine with no hourly rate contributes nothing; there is no rate to
  invent (R2-358a), and the omission is logged.
- A completed service or repair with a cost is charged to the site the machine
  was working on that day. A machine sitting in the yard charges no site.
- A tool or attachment written off as lost is charged, at its value, to the
  site where it went missing. One lost in the yard charges no site.
"""
import logging
from datetime import datetime, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import Equipment, EquipmentDailyLog, EquipmentDeployment, EquipmentTool, MaintenanceSchedule

logger = logging.getLogger(__name__)


def _aware(dt):
    if dt is None:
        return None
    if not isinstance(dt, datetime):
        dt = datetime(dt.year, dt.month, dt.day, tzinfo=timezone.utc)
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def logged_hours_by_deployment(db: Session, deployment_ids) -> dict:
    """For each deployment with a log book: (hours written, highest meter written)."""
    ids = list(deployment_ids)
    if not ids:
        return {}
    rows = (
        db.query(
            EquipmentDailyLog.deployment_id,
            func.sum(EquipmentDailyLog.hours_worked),
            func.count(EquipmentDailyLog.id),
            func.max(EquipmentDailyLog.meter_reading),
        )
        .filter(EquipmentDailyLog.deployment_id.in_(ids))
        .group_by(EquipmentDailyLog.deployment_id)
        .all()
    )
    return {
        dep_id: (float(total or 0.0), float(top) if top is not None else None)
        for dep_id, total, n, top in rows if n
    }


def deployment_hours(dep: EquipmentDeployment, logged: dict) -> float:
    """Machine hours for one stint on a site, by the rule above.

    With a log book, the stint costs the hours written there, but never less
    than the hour meter moved on that site: a day nobody wrote up still ran
    the meter (arrival reading to the leaving reading, or to the highest
    reading written so far while it is still there).
    """
    if dep.id in logged:
        hours, top = logged[dep.id]
        if dep.start_meter is not None:
            last = dep.end_meter if dep.end_meter is not None else top
            if last is not None:
                hours = max(hours, float(last) - float(dep.start_meter))
        return hours
    if dep.hours_used is not None:
        return float(dep.hours_used)
    if dep.end_date is None and dep.start_meter is not None:
        # On site with an arrival meter reading: the hours come from the
        # readings (log book or the leaving reading), not 24 a day.
        return 0.0
    # R2-727: timezone-aware on Postgres, naive on SQLite.
    start = _aware(dep.start_date)
    end = _aware(dep.end_date) if dep.end_date else datetime.now(timezone.utc)
    return max(0.0, (end - start).total_seconds() / 3600.0)


def owned_deployment_cost(db: Session, project_id) -> float:
    deps = db.query(EquipmentDeployment).filter(EquipmentDeployment.project_id == project_id).all()
    logged = logged_hours_by_deployment(db, [d.id for d in deps])
    total = 0.0
    for dep in deps:
        eq = db.query(Equipment).filter(Equipment.id == dep.equipment_id).first()
        if not eq or (eq.ownership_type or "").strip().lower() == "hired":
            continue
        rate = float(eq.hourly_rate or 0.0)
        if rate <= 0.0:
            logger.warning(
                "Equipment %s (%s) is deployed on project %s but has no hourly_rate configured, "
                "so its deployment costs 0.00.", eq.id, eq.code, project_id,
            )
            continue
        total += round(max(0.0, deployment_hours(dep, logged) * rate), 2)
    return round(total + repair_cost_on_site(db, project_id) + tool_loss_on_site(db, project_id), 2)


def tool_loss_on_site(db: Session, project_id) -> float:
    """Tools written off as lost after going missing at this site."""
    total = db.query(func.coalesce(func.sum(EquipmentTool.value), 0)).filter(
        EquipmentTool.missing_at_project_id == project_id,
        EquipmentTool.status == "lost",
    ).scalar()
    return round(float(total or 0), 2)


def site_on(db: Session, equipment_id, when) -> object:
    """The project a machine was deployed on at a moment, or None (in the yard)."""
    when = _aware(when)
    for dep in db.query(EquipmentDeployment).filter(EquipmentDeployment.equipment_id == equipment_id).all():
        start = _aware(dep.start_date)
        end = _aware(dep.end_date) if dep.end_date else None
        if start <= when and (end is None or when <= end):
            return dep.project_id
    return None


def repair_cost_on_site(db: Session, project_id) -> float:
    """Completed services and repairs done while the machine was on this site."""
    machine_ids = [
        r[0] for r in db.query(EquipmentDeployment.equipment_id)
        .filter(EquipmentDeployment.project_id == project_id).distinct().all()
    ]
    if not machine_ids:
        return 0.0
    total = 0.0
    for m in db.query(MaintenanceSchedule).filter(
        MaintenanceSchedule.equipment_id.in_(machine_ids),
        MaintenanceSchedule.status == "completed",
        MaintenanceSchedule.cost > 0,
    ).all():
        # The service date the user gave, not the moment it was saved.
        when = m.scheduled_date or m.completed_date
        if site_on(db, m.equipment_id, when) == project_id:
            total += float(m.cost or 0.0)
    return round(total, 2)
