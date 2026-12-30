"""An employee's code can be added or changed after they are created."""
import uuid

from app import models

_S = uuid.uuid4().hex[:6]


def test_employee_code_can_be_edited(client, db, make_tenant, auth_headers):
    comp, user, _ = make_tenant(company_name=f"Code {_S}", user_name="C", email=f"code-{_S}@example.com")
    hdr = auth_headers(user, comp)
    ids = []
    for n in (1, 2):
        r = client.post("/apis/v3/hr/employees", headers=hdr, json={
            "company_id": str(comp.id), "name": f"P{n}", "mobile": f"981000000{n}", "employee_code": ""})
        assert r.status_code == 201, r.text
        assert r.json()["employee_code"] is None
        ids.append(r.json()["id"])

    def put(i, body):
        return client.put(f"/apis/v3/hr/employees/{ids[i]}", headers=hdr, json=body)

    assert put(0, {"employee_code": " VCPL-01 "}).json()["employee_code"] == "VCPL-01"
    # Other edits, and saving the same code again, leave it alone.
    assert put(0, {"designation": "Admin"}).json()["employee_code"] == "VCPL-01"
    assert put(0, {"employee_code": "VCPL-01"}).status_code == 200
    # Two active people cannot share a code, and staff without one never clash.
    assert put(1, {"employee_code": "vcpl-01"}).status_code == 409
    assert put(1, {"employee_code": "X" * 51}).status_code == 422
    assert put(0, {"employee_code": ""}).json()["employee_code"] is None
    assert put(1, {"employee_code": None}).status_code == 200
