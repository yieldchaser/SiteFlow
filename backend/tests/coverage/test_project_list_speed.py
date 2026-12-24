"""The project list must cost the same number of database round trips however many
sites a company has, and must show the same figures as each project's own page."""
import uuid
from datetime import datetime

from sqlalchemy import event

from app import models


def _bill(db, comp, proj, team, kind, subtotal, gst, status="Pending"):
    db.add(models.Bill(
        id=uuid.uuid4(), company_id=comp.id, project_id=proj.id, party_company_user_id=team.id,
        invoice_number=f"T-{uuid.uuid4().hex[:8]}", invoice_date=datetime(2026, 12, 1),
        invoice_type=kind, subtotal=subtotal, gst_amount=gst, total_payable=subtotal, status=status,
    ))


def _queries(db, call):
    seen = []
    engine = db.get_bind()

    def note(conn, cursor, statement, *_):
        seen.append(statement)

    event.listen(engine, "before_cursor_execute", note)
    try:
        res = call()
    finally:
        event.remove(engine, "before_cursor_execute", note)
    assert res.status_code == 200, res.text
    return len(seen), res.json()


def test_project_list_matches_each_project_and_does_not_slow_down(client, db, make_tenant, auth_headers):
    comp, user, team = make_tenant(company_name="List speed", user_name="Owner", mobile="9000077001")
    headers = auth_headers(user, comp)
    url = f"/apis/v3/projects/company/{comp.id}"

    def add_project(name, n):
        p = models.Project(id=uuid.uuid4(), company_id=comp.id, name=name)
        db.add(p)
        db.flush()
        _bill(db, comp, p, team, "sale", 1000 * n, 180 * n)
        _bill(db, comp, p, team, "sale", 5000, 900, status="Cancelled")
        _bill(db, comp, p, team, "purchase", 300 * n, 54 * n)
        db.add(models.Task(id=uuid.uuid4(), project_id=p.id, name="Piling", duration_days=10, progress=25 * n,
                           start_date=datetime(2026, 12, 1), end_date=datetime(2026, 12, 11)))
        db.commit()
        return p

    first = add_project("One", 1)
    few, _ = _queries(db, lambda: client.get(url, headers=headers))
    for n in (2, 3):
        add_project(f"Site {n}", n)
    many, rows = _queries(db, lambda: client.get(url, headers=headers))
    assert many <= few

    row = next(r for r in rows if r["id"] == str(first.id))
    assert (row["cash_in"], row["cash_out"], row["progress"]) == (1180.0, 354.0, 25.0)
    for r in rows:
        own = client.get(f"/apis/v3/projects/{r['id']}", headers=headers).json()
        for key in ("cash_in", "cash_out", "progress", "todo_pending"):
            assert r[key] == own[key], (r["name"], key)


def test_signed_out_token_is_refused(client, db, make_tenant, auth_headers):
    comp, user, _ = make_tenant(company_name="Sign out", user_name="Owner", mobile="9000077002")
    headers = auth_headers(user, comp)
    assert client.get("/apis/v3/auth/me", headers=headers).status_code == 200
    assert client.post("/apis/v3/auth/logout", headers=headers).status_code in (200, 204)
    assert client.get("/apis/v3/auth/me", headers=headers).status_code == 401


def test_app_wide_guards_never_block_the_server():
    """An async guard that queries the database freezes every user while it waits.
    That took the live site down for two minutes on 24 Dec 2026."""
    import inspect

    from app.auth import enforce_project_scope, enforce_self_only

    assert not inspect.iscoroutinefunction(enforce_self_only)
    assert not inspect.iscoroutinefunction(enforce_project_scope)
