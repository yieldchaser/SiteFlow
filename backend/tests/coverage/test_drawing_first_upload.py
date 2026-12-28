"""A project's first drawing uploads in one step.

The screen created the drawing (which stores the file as its first revision)
and then posted the same file again as a revision. The server refused that
every time, so the person saw an error, the drawing was saved without their
notes, and every retry left another copy behind.
"""
import uuid

from app import models

_S = uuid.uuid4().hex[:8]
DWG = b"AC1032" + b"\x00" * 64


def _setup(db, make_tenant, auth_headers, tag):
    comp, user, team = make_tenant(
        company_name=f"DFU{tag}", user_name=f"UDFU{tag}",
        mobile=f"+9177{_S}{tag:02d}", email=f"dfu-{tag}-{_S}@test.com",
    )
    project = models.Project(id=uuid.uuid4(), company_id=comp.id, name="P", code=f"DFU-{tag}", status="Ongoing")
    db.add(project)
    db.commit()
    return auth_headers(user, comp), str(project.id), str(team.id)


def _upload(client, hdr, pid, name="PLAN SUPERIMPOSED.dwg"):
    r = client.post("/apis/v3/files/upload", data={"project_id": pid}, files={"file": (name, DWG)}, headers=hdr)
    assert r.status_code == 201, r.text
    return f"/apis/v3/files/file/{r.json()['id']}"


def test_first_upload_keeps_code_notes_file_and_author(client, db, make_tenant, auth_headers):
    hdr, pid, team_id = _setup(db, make_tenant, auth_headers, 1)
    r = client.post("/apis/v3/drawings", headers=hdr, json={
        "project_id": pid, "name": "Birla New Drawing", "category": "3D Layout",
        "file_url": _upload(client, hdr, pid), "version_code": " r0 ", "comments": "Extended File",
    })
    assert r.status_code == 200, r.text

    listed = client.get(f"/apis/v3/drawings?project_id={pid}", headers=hdr).json()
    assert len(listed) == 1
    assert listed[0]["created_by"] == team_id
    revs = listed[0]["revisions"]
    assert len(revs) == 1
    for rev in (revs[0], r.json()["revisions"][0]):
        assert rev["version_code"] == "R0"
        assert rev["comments"] == "Extended File"
        assert rev["file_name"] == "PLAN SUPERIMPOSED.dwg"
        assert rev["file_type"] == "application/dwg"

    # The next sheet is a normal revision, and its code is checked ignoring case.
    url = f"/apis/v3/drawings/{listed[0]['id']}/revisions"
    dup = client.post(url, headers=hdr, json={"version_code": "r0", "file_url": _upload(client, hdr, pid)})
    assert dup.status_code == 400
    ok = client.post(url, headers=hdr, json={"version_code": "R1", "file_url": _upload(client, hdr, pid, "b.dwg")})
    assert ok.status_code == 200, ok.text
    assert ok.json()["file_name"] == "b.dwg"


def test_version_code_defaults_and_is_checked(client, db, make_tenant, auth_headers):
    hdr, pid, _ = _setup(db, make_tenant, auth_headers, 2)
    body = {"project_id": pid, "name": "D", "category": "2D Layout", "file_url": "/x.pdf"}
    r = client.post("/apis/v3/drawings", headers=hdr, json=body)
    assert r.json()["revisions"][0]["version_code"] == "V1"
    for bad in ("  ", "X" * 21):
        assert client.post("/apis/v3/drawings", headers=hdr, json={**body, "version_code": bad}).status_code == 422


def test_file_details_do_not_leak_from_another_project(client, db, make_tenant, auth_headers):
    hdr_a, pid_a, _ = _setup(db, make_tenant, auth_headers, 3)
    hdr_b, pid_b, _ = _setup(db, make_tenant, auth_headers, 4)
    r = client.post("/apis/v3/drawings", headers=hdr_b, json={
        "project_id": pid_b, "name": "D", "category": "2D Layout",
        "file_url": _upload(client, hdr_a, pid_a, "secret.dwg"),
    })
    assert r.json()["revisions"][0]["file_name"] is None
