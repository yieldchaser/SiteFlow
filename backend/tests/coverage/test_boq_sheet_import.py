"""A client's BOQ comes in exactly as issued: every line, in order, full wording,
and a total that agrees with the client's own sheet."""
import io
import uuid

from openpyxl import Workbook, load_workbook

from app import models

LONG = "\u2018B\u2019 class \u00bd inch " + "Providing and fixing in position stainless steel suspension bars " * 25  # ~1,600 characters


def _setup(db, make_tenant, auth_headers, n):
    comp, user, _ = make_tenant(company_name=f"BOQ {n}", user_name="Owner", mobile=f"90000661{n:02d}")
    proj = models.Project(id=uuid.uuid4(), company_id=comp.id, name=f"Bridge {n}")
    db.add(proj)
    db.commit()
    return auth_headers(user, comp), proj


def _sheet(rows, extra_sheet_first=False):
    wb = Workbook()
    ws = wb.active
    if extra_sheet_first:
        ws.append(["Cover page"])
        ws = wb.create_sheet("BOQ")
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _post(client, hdr, proj, content, name="Final BOQ R1.xlsx", **data):
    return client.post("/apis/v3/budgeting/boq/import", headers=hdr, files={"file": (name, content)},
                       data={"project_id": str(proj.id), **data})


OWNER_SHEET = [
    ["Item Name", "Unit", "Qty", "Rate"],
    ["Mobilisation   of  plant\nto site", "Per\nMeter", "2.00", 54562.49999999999],
    [LONG, "No.", 8, 546236.645625],
    ["Pin to Pin Length = 6.8m", "No.", "8.00", 679764.226625],
]


def _items(client, hdr, proj, doc=None):
    q = f"&boq_document_id={doc}" if doc else ""
    return client.get(f"/apis/v3/budgeting/boq?project_id={proj.id}{q}", headers=hdr).json()


def test_owner_sheet_comes_in_whole_and_in_order(client, db, make_tenant, auth_headers):
    hdr, proj = _setup(db, make_tenant, auth_headers, 1)
    r = _post(client, hdr, proj, _sheet(OWNER_SHEET))
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["imported_count"], body["skipped_count"]) == (3, 0)
    want = round(2 * 54562.5, 2) + round(8 * 546236.645625, 2) + round(8 * 679764.226625, 2)
    assert abs(body["total_estimated_cost"] - want) < 0.01

    rows = _items(client, hdr, proj)
    assert [x["line_no"] for x in rows] == [1, 2, 3]
    assert rows[0]["item_name"] == "Mobilisation of plant to site"
    assert rows[0]["unit"] == "Per Meter"
    assert rows[1]["item_name"] == LONG.strip()
    assert abs(rows[1]["rate"] - 546236.645625) < 1e-6

    # It lands in a BOQ document, so it can be printed and billed against.
    docs = client.get(f"/apis/v3/budgeting/boq-documents?project_id={proj.id}", headers=hdr).json()
    assert [(d["title"], d["item_count"]) for d in docs] == [("Final BOQ R1", 3)]
    assert docs[0]["id"] == body["boq_document_id"]
    assert abs(docs[0]["boq_value"] - want) < 0.01
    # Curly quotes and \u00bd print as themselves, not as question marks.
    pdf = client.get(f"/apis/v3/budgeting/boq-documents/{docs[0]['id']}/pdf", headers=hdr)
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    assert b"\x91B\x92 class \xbd inch" in pdf.content


def test_preview_saves_nothing(client, db, make_tenant, auth_headers):
    hdr, proj = _setup(db, make_tenant, auth_headers, 2)
    r = _post(client, hdr, proj, _sheet(OWNER_SHEET), preview="true")
    assert r.status_code == 201, r.text
    assert r.json()["imported_count"] == 3 and len(r.json()["sample"]) == 3
    assert _items(client, hdr, proj) == []
    assert client.get(f"/apis/v3/budgeting/boq-documents?project_id={proj.id}", headers=hdr).json() == []


def test_replace_or_add_and_never_replace_lines_in_use(client, db, make_tenant, auth_headers):
    hdr, proj = _setup(db, make_tenant, auth_headers, 3)
    doc = _post(client, hdr, proj, _sheet(OWNER_SHEET)).json()["boq_document_id"]
    again = _sheet([["Description of Work", "UOM", "Quantity", "Rate (Rs.)"], ["Revised line", "cum", "1,250.50", "₹ 1,000"]])

    assert _post(client, hdr, proj, again, boq_document_id=doc, preview="true").json()["existing_count"] == 3
    assert _post(client, hdr, proj, again, boq_document_id=doc).status_code == 201
    assert [x["line_no"] for x in _items(client, hdr, proj, doc)] == [1, 2, 3, 4]

    assert _post(client, hdr, proj, again, boq_document_id=doc, replace="true").status_code == 201
    rows = _items(client, hdr, proj, doc)
    assert [(x["item_name"], x["quantity"], x["amount"]) for x in rows] == [("Revised line", 1250.5, 1250500.0)]

    from datetime import datetime
    db.add(models.Task(id=uuid.uuid4(), project_id=proj.id, name="Piling", duration_days=5,
                       start_date=datetime(2026, 12, 1), end_date=datetime(2026, 12, 6), boq_item_id=uuid.UUID(rows[0]["id"])))
    db.commit()
    r = _post(client, hdr, proj, again, boq_document_id=doc, replace="true")
    assert r.status_code == 409 and "1 task" in r.json()["detail"]
    assert len(_items(client, hdr, proj, doc)) == 1


def test_title_rows_headings_totals_and_second_sheet(client, db, make_tenant, auth_headers):
    hdr, proj = _setup(db, make_tenant, auth_headers, 4)
    r = _post(client, hdr, proj, _sheet([
        ["BILL OF QUANTITIES"], [], ["Sr. No.", "Particulars", "Units", "Qty.", "Unit Rate", "Amount"],
        [None, "Earthwork"], [1, "Excavation", "cum", 10, 50, 500], [None, "Concrete"],
        [2, "PCC M15", "cum", 2, 7000, 14000], [3, "Rate only item", "cum", None, 90, None],
        [None, "Grand Total", None, None, None, 14500],
    ], extra_sheet_first=True))
    assert r.status_code == 201, r.text
    assert r.json()["notes"] == ["Row 8: no quantity in the sheet, brought in as 0"]
    assert [(x["section_name"], x["item_name"], x["amount"]) for x in _items(client, hdr, proj)] == [
        ("Earthwork", "Excavation", 500.0), ("Concrete", "PCC M15", 14000.0), ("Concrete", "Rate only item", 0.0)]


def test_excel_goes_out_and_comes_back_the_same(client, db, make_tenant, auth_headers):
    hdr, proj = _setup(db, make_tenant, auth_headers, 5)
    rows = OWNER_SHEET + [["-1:2:4 concrete", "cum", 1, 2]]
    doc = _post(client, hdr, proj, _sheet(rows)).json()["boq_document_id"]
    out = client.get(f"/apis/v3/budgeting/boq-documents/{doc}/excel", headers=hdr)
    assert out.status_code == 200
    before = [(x["item_name"], x["unit"], x["quantity"], x["rate"], x["amount"]) for x in _items(client, hdr, proj, doc)]
    assert _post(client, hdr, proj, out.content, boq_document_id=doc, replace="true").status_code == 201
    assert [(x["item_name"], x["unit"], x["quantity"], x["rate"], x["amount"]) for x in _items(client, hdr, proj, doc)] == before

    sample = client.get("/apis/v3/budgeting/boq-sample", headers=hdr)
    assert load_workbook(io.BytesIO(sample.content)).active.max_row == 4
    assert _post(client, hdr, proj, sample.content, preview="true").json()["imported_count"] == 3


def test_cannot_import_into_another_projects_boq(client, db, make_tenant, auth_headers):
    hdr, proj = _setup(db, make_tenant, auth_headers, 6)
    hdr2, proj2 = _setup(db, make_tenant, auth_headers, 7)
    doc = _post(client, hdr, proj, _sheet(OWNER_SHEET)).json()["boq_document_id"]
    assert _post(client, hdr2, proj2, _sheet(OWNER_SHEET), boq_document_id=doc).status_code == 404
    assert client.get(f"/apis/v3/budgeting/boq-documents/{doc}/excel", headers=hdr2).status_code == 403


def test_task_links_to_a_boq_line_of_its_own_project_only(client, db, make_tenant, auth_headers):
    hdr, proj = _setup(db, make_tenant, auth_headers, 8)
    other = models.Project(id=uuid.uuid4(), company_id=proj.company_id, name="Other site")
    db.add(other)
    db.commit()
    _post(client, hdr, proj, _sheet(OWNER_SHEET))
    _post(client, hdr, other, _sheet(OWNER_SHEET))
    mine, theirs = _items(client, hdr, proj)[0]["id"], _items(client, hdr, other)[0]["id"]
    task = client.post("/apis/v3/planning/tasks", headers=hdr, json={
        "project_id": str(proj.id), "name": "Piling", "duration_days": 5, "start_date": "2026-12-26T00:00:00"}).json()
    url = f"/apis/v3/planning/tasks/{task['id']}"
    assert client.put(url, headers=hdr, json={"boq_item_id": mine}).json()["boq_item_id"] == mine
    assert client.put(url, headers=hdr, json={"boq_item_id": theirs}).status_code == 400
    assert client.put(url, headers=hdr, json={"priority": "high"}).json()["boq_item_id"] == mine
    assert client.put(url, headers=hdr, json={"boq_item_id": None}).json()["boq_item_id"] is None
