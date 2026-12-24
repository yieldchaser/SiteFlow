"""Worker logins: a labourer signs in, marks their own attendance and leave, and
can reach nothing else in the company."""
import re
import uuid
from datetime import date, timedelta

import pytest
from fastapi.routing import APIRoute, iter_route_contexts

from app import models
from app.auth import _SELF_ONLY_ENDPOINTS
from app.main import app
from app.permissions import DEFAULT_ROLE_PRESETS

API = "/apis/v3"
HERE = {"lat": 18.5204, "lng": 73.8567}
OWN_PAGE = {(m, n) for m, names in _SELF_ONLY_ENDPOINTS.items() for n in names}


def _join(db, company, perms, user=None, name="Ramu", role_name=None):
    if user is None:
        user = models.User(id=uuid.uuid4(), name=name, mobile=f"+919{uuid.uuid4().int % 10**9:09d}")
        db.add(user)
        db.flush()
    role = models.CompanyRole(company_id=company.id, role_name=role_name or f"R-{uuid.uuid4().hex[:6]}", permissions=perms)
    db.add(role)
    db.flush()
    db.add(models.CompanyTeam(id=uuid.uuid4(), company_id=company.id, user_id=user.id,
                              priority_type="employee", role_id=role.id))
    db.commit()
    return user


@pytest.fixture()
def site(db, make_tenant, auth_headers):
    """A company with a site, a worker linked to Ravi, and a colleague Sita."""
    comp, owner, _ = make_tenant(company_name=f"W-{uuid.uuid4().hex[:6]}", user_name="Owner")
    project = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Nerul Tower", code=uuid.uuid4().hex[:6],
                             status="Ongoing", location="18.5204,73.8567")
    db.add(project)
    db.flush()
    worker = _join(db, comp, dict(DEFAULT_ROLE_PRESETS["Worker"]), role_name="Worker")
    ravi = models.StaffEmployee(id=uuid.uuid4(), company_id=comp.id, project_id=project.id, name="Ravi",
                                designation="Mason", basic_salary=21000, hra=4000, other_allowances=0, user_id=worker.id)
    sita = models.StaffEmployee(id=uuid.uuid4(), company_id=comp.id, project_id=project.id, name="Sita",
                                basic_salary=31000, hra=0, other_allowances=0)
    db.add_all([ravi, sita])
    db.commit()

    class S:
        pass
    s = S()
    s.comp, s.owner, s.project, s.worker, s.ravi, s.sita = comp, owner, project, worker, ravi, sita
    s.hdr = auth_headers(worker, comp)
    s.owner_hdr = auth_headers(owner, comp)
    s.url = f"{API}/self-service/{comp.id}"
    return s


def test_my_page_shows_only_me_and_no_pay(client, site):
    r = client.get(f"{site.url}/me", headers=site.hdr)
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["linked"], body["name"], body["designation"], body["site_name"]) == (True, "Ravi", "Mason", "Nerul Tower")
    assert body["can_punch"] == "in"
    assert "Sita" not in r.text and "salary" not in r.text and "21000" not in r.text


def test_punch_in_then_out(client, db, site):
    r = client.post(f"{site.url}/punch", headers=site.hdr, json={"punch_type": "in", **HERE})
    assert r.status_code == 201, r.text
    assert r.json()["at_site"] is True
    assert client.get(f"{site.url}/me", headers=site.hdr).json()["can_punch"] == "out"
    assert client.post(f"{site.url}/punch", headers=site.hdr, json={"punch_type": "in", **HERE}).status_code == 400

    assert client.post(f"{site.url}/punch", headers=site.hdr, json={"punch_type": "out", **HERE}).status_code == 201
    page = client.get(f"{site.url}/me", headers=site.hdr).json()
    assert page["can_punch"] is None and page["today"]["punch_out"]
    assert len(page["attendance"]) == 1
    assert client.post(f"{site.url}/punch", headers=site.hdr, json={"punch_type": "in", **HERE}).status_code == 400


def test_cannot_punch_or_backdate_for_someone_else(client, db, site):
    r = client.post(f"{site.url}/punch", headers=site.hdr, json={
        "punch_type": "in", **HERE, "employee_id": str(site.sita.id), "captured_at": "2026-01-01T03:00:00Z"})
    assert r.status_code == 201
    logs = db.query(models.AttendanceLog).filter(models.AttendanceLog.project_id == site.project.id).all()
    assert [log.employee_id for log in logs] == [site.ravi.id]
    assert (logs[0].attendance_date.year, logs[0].attendance_date.month, logs[0].attendance_date.day) != (2026, 1, 1)
    r = client.post(f"{API}/hr/attendance/punch", headers=site.hdr, json={
        "employee_id": str(site.sita.id), "project_id": str(site.project.id), "punch_type": "in", **HERE})
    assert r.status_code == 403


def test_day_marked_by_supervisor_is_not_overwritten(client, site):
    today = client.get(f"{site.url}/me", headers=site.hdr).json()
    assert today["today"] is None
    from datetime import datetime
    from app.routers.hr import _IST
    r = client.post(f"{API}/hr/attendance/manual", headers=site.owner_hdr, json={
        "employee_id": str(site.ravi.id), "project_id": str(site.project.id),
        "attendance_date": datetime.now(_IST).strftime("%Y-%m-%d"), "status": "Absent"})
    assert r.status_code == 200, r.text
    r = client.post(f"{site.url}/punch", headers=site.hdr, json={"punch_type": "in", **HERE})
    assert r.status_code == 400 and "Absent" in r.json()["detail"]


def test_leave_apply_withdraw_and_only_own(client, db, site):
    d = date.today() + timedelta(days=5)
    body = {"leave_type": "Casual", "start_date": str(d), "end_date": str(d + timedelta(days=1)),
            "reason": "Village", "employee_id": str(site.sita.id)}
    r = client.post(f"{site.url}/leaves", headers=site.hdr, json=body)
    assert r.status_code == 201, r.text
    assert (r.json()["status"], r.json()["days_count"]) == ("Pending", 2)
    row = db.get(models.LeaveRequest, uuid.UUID(r.json()["id"]))
    assert (row.employee_id, row.employee_name) == (site.ravi.id, "Ravi")
    assert client.post(f"{site.url}/leaves", headers=site.hdr, json=body).status_code == 409

    seen_by_hr = client.get(f"{API}/hr/leaves/{site.comp.id}", headers=site.owner_hdr).json()
    assert [x["employee_name"] for x in seen_by_hr] == ["Ravi"]
    w = client.post(f"{site.url}/leaves/{row.id}/withdraw", headers=site.hdr)
    assert w.status_code == 200 and w.json()["status"] == "Withdrawn"

    from datetime import datetime, timezone
    now = datetime.now(timezone.utc)
    hers = models.LeaveRequest(company_id=site.comp.id, employee_id=site.sita.id, employee_name="Sita",
                               leave_type="Sick", start_date=now, end_date=now, days_count=1)
    db.add(hers)
    db.commit()
    assert client.post(f"{site.url}/leaves/{hers.id}/withdraw", headers=site.hdr).status_code == 404
    assert client.post(f"{API}/hr/leaves/{hers.id}/withdraw", headers=site.hdr).status_code == 403


def test_leave_balance_appears_with_a_policy(client, db, site):
    assert client.get(f"{site.url}/me", headers=site.hdr).json()["leave_balances"] == []
    db.add(models.LeaveTemplate(company_id=site.comp.id, name="Std", leave_types=[{"type": "Casual", "days": 12}]))
    db.commit()
    rows = client.get(f"{site.url}/me", headers=site.hdr).json()["leave_balances"]
    assert {r["leave_type"]: r["left"] for r in rows}["Casual"] == 12


def test_hr_links_and_unlinks(client, db, site, auth_headers):
    newcomer = _join(db, site.comp, {"self:only": True}, name="Gopal")
    hdr = auth_headers(newcomer, site.comp)
    page = client.get(f"{site.url}/me", headers=hdr).json()
    assert page["linked"] is False and "Ask HR" in page["message"]
    assert client.post(f"{site.url}/punch", headers=hdr, json={"punch_type": "in", **HERE}).status_code == 409

    link = f"{site.url}/logins"
    assert client.get(link, headers=site.hdr).status_code == 403
    assert client.put(f"{link}/{site.sita.id}", headers=hdr, json={"user_id": str(newcomer.id)}).status_code == 403
    listed = {x["name"]: x["employee_name"] for x in client.get(link, headers=site.owner_hdr).json()}
    assert listed == {"Ramu": "Ravi", "Gopal": None}

    taken = client.put(f"{link}/{site.sita.id}", headers=site.owner_hdr, json={"user_id": str(site.worker.id)})
    assert taken.status_code == 409
    not_worker = client.put(f"{link}/{site.sita.id}", headers=site.owner_hdr, json={"user_id": str(site.owner.id)})
    assert not_worker.status_code == 400
    assert client.put(f"{link}/{site.sita.id}", headers=site.owner_hdr, json={"user_id": str(newcomer.id)}).status_code == 200
    assert client.get(f"{site.url}/me", headers=hdr).json()["name"] == "Sita"
    assert client.put(f"{link}/{site.sita.id}", headers=site.owner_hdr, json={"user_id": None}).status_code == 200
    assert client.get(f"{site.url}/me", headers=hdr).json()["linked"] is False

    viewer = _join(db, site.comp, {"attendance:view": True}, name="Viewer")
    assert client.get(link, headers=auth_headers(viewer, site.comp)).status_code == 403


def test_link_cannot_cross_companies(client, db, site, make_tenant, auth_headers):
    other, other_owner, _ = make_tenant(company_name="Other", user_name="O2")
    r = client.put(f"{API}/self-service/{other.id}/logins/{site.sita.id}",
                   headers=auth_headers(other_owner, other), json={"user_id": None})
    assert r.status_code == 404


# ── The lock ──────────────────────────────────────────────────────────────────

def _fill(path, site):
    known = {"company_id": site.comp.id, "project_id": site.project.id, "employee_id": site.sita.id}
    return re.sub(r"\{(\w+)(?::\w+)?\}", lambda m: str(known.get(m.group(1), uuid.uuid4())), path)


def _routes(method):
    out = []
    for context in iter_route_contexts(app.routes):
        route = getattr(context, "original_route", None)
        if not isinstance(route, APIRoute) or method not in (context.methods or ()):
            continue
        if (route.endpoint.__module__, route.endpoint.__name__) not in OWN_PAGE:
            out.append(context.path)
    return sorted(set(out))


@pytest.mark.parametrize("method", ["GET", "POST", "PUT", "PATCH", "DELETE"])
def test_worker_is_refused_everywhere_else(client, site, method):
    paths = _routes(method)
    # Compared with the app's own list, so a sweep that finds too little fails.
    documented = {p for p, ops in app.openapi()["paths"].items() if method.lower() in ops}
    own = {context.path for context in iter_route_contexts(app.routes)
           if isinstance(getattr(context, "original_route", None), APIRoute)
           and (context.original_route.endpoint.__module__, context.original_route.endpoint.__name__) in OWN_PAGE}
    assert documented - own <= set(paths)
    leaks = []
    for path in paths:
        query = {"company_id": str(site.comp.id), "project_id": str(site.project.id)}
        kw = {"json": query} if method in ("POST", "PUT", "PATCH") else {}
        r = client.request(method, _fill(path, site), headers=site.hdr, params=query, follow_redirects=False, **kw)
        if r.status_code != 403:
            leaks.append((path, r.status_code))
    assert leaks == []


def test_worker_and_owner_of_another_company(client, db, site, make_tenant, auth_headers):
    mine, boss, _ = make_tenant(company_name="Mine", user_name="Boss")
    _join(db, site.comp, {"self:only": True}, user=boss)
    for token_company in (mine, site.comp):
        hdr = auth_headers(boss, token_company)
        assert client.get(f"{API}/settings/company/{mine.id}", headers=hdr).status_code == 200
        for path in (f"settings/company/{site.comp.id}", f"projects/{site.project.id}",
                     f"hr/leaves/{site.comp.id}", f"hr/employees/{site.project.id}", f"library/parties/{site.comp.id}"):
            assert client.get(f"{API}/{path}", headers=hdr).status_code == 403, path
        me = client.get(f"{API}/auth/me", headers=hdr, params={"company_id": str(site.comp.id)}).json()
        assert me["permissions"] == {"self:only": True}
        assert client.get(f"{API}/auth/me", headers=hdr, params={"company_id": str(mine.id)}).json()["permissions"] == {"all": True}


def test_other_ticks_do_not_open_the_lock_but_full_access_does(client, db, site, auth_headers):
    ticked = _join(db, site.comp, {"self:only": True, "finance:view": True, "settings:manage": True}, name="T")
    assert client.get(f"{API}/settings/company/{site.comp.id}", headers=auth_headers(ticked, site.comp)).status_code == 403
    admin = _join(db, site.comp, {"self:only": True, "all": True}, name="A")
    assert client.get(f"{API}/settings/company/{site.comp.id}", headers=auth_headers(admin, site.comp)).status_code == 200


def test_existing_roles_keep_working(client, db, site, auth_headers):
    for name in ("Supervisor", "Site Engineer", "Viewer"):
        hdr = auth_headers(_join(db, site.comp, dict(DEFAULT_ROLE_PRESETS[name]), name=name), site.comp)
        assert client.get(f"{API}/settings/company/{site.comp.id}", headers=hdr).status_code == 200
        assert client.get(f"{API}/hr/employees/{site.project.id}", headers=hdr).status_code == 200


def test_worker_role_is_seeded_and_cannot_be_opened_up(client, db, make_tenant, auth_headers):
    comp, owner, _ = make_tenant(company_name="Seed", user_name="S")
    hdr = auth_headers(owner, comp)
    roles = {r["role_name"]: r for r in client.post(f"{API}/settings/roles/seed/{comp.id}", headers=hdr).json()}
    assert roles["Worker"]["permissions"] == {"self:only": True}
    url = f"{API}/settings/roles/{roles['Worker']['id']}/permissions"
    assert client.put(url, headers=hdr, json={"permissions": {"self:only": False}}).status_code == 400
    assert client.put(url, headers=hdr, json={"permissions": {"self:only": True, "crm:view": False}}).status_code == 200


def test_worker_can_switch_and_log_out(client, site):
    r = client.post(f"{API}/auth/switch-company/{site.comp.id}", headers=site.hdr)
    assert r.status_code == 200 and r.json()["company"]["id"] == str(site.comp.id)
    assert client.get(f"{API}/auth/my-companies", headers=site.hdr).status_code == 200
    assert client.post(f"{API}/auth/logout", headers=site.hdr).status_code == 200
