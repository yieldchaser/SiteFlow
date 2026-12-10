"""Procurement and stock defects found in the read-only audit.

Cancelled receipts, head office guard, indent/PO cancellation order, splitting
one indent between suppliers, transfers between sites, unit mismatches, zero
quantity lines.
"""
import datetime
import uuid

from app import models

BASE = "/apis/v3/procurement"


def _now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def _setup(db, make_tenant, auth_headers, tag):
    sfx = uuid.uuid4().hex[:6]
    comp, user, team = make_tenant(
        company_name=f"PSF-{tag}-{sfx}", user_name=f"PSF-{tag}",
        mobile=f"+9166{sfx}{abs(hash(tag)) % 100:02d}", email=f"psf-{tag}-{sfx}@test.com",
    )
    return comp, user, auth_headers(user, comp)


def _project(db, comp, name="Site A", head_office=False):
    p = models.Project(
        id=uuid.uuid4(), company_id=comp.id, name=name, status="Ongoing",
        code=f"PSF-{uuid.uuid4().hex[:8]}", is_head_office=head_office,
    )
    db.add(p)
    db.commit()
    return p


def _po(client, hdr, comp, project, qty=100, unit="Bag", material="Cement", indent_id=None, approve=True):
    body = {
        "company_id": str(comp.id), "project_id": str(project.id), "po_date": _now(),
        "items": [{"material_name": material, "quantity": qty, "unit": unit, "rate": 400, "tax_pct": 18}],
    }
    if indent_id:
        body["indent_id"] = indent_id
    r = client.post(f"{BASE}/pos", headers=hdr, json=body)
    assert r.status_code == 201, r.text
    po = r.json()
    if approve:
        a = client.post(f"{BASE}/pos/{po['id']}/approve", headers=hdr)
        assert a.status_code == 200, a.text
        po = a.json()
    return po


def _grn(client, hdr, comp, project, po, qty):
    return client.post(f"{BASE}/grns", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(project.id), "po_id": po["id"],
        "received_date": _now(),
        "items": [{"po_item_id": po["items"][0]["id"], "received_qty": qty}],
    })


def _stock(client, hdr, project, name="Cement"):
    rows = client.get(f"{BASE}/stock?project_id={project.id}", headers=hdr).json()
    return next((r for r in rows if r["material_name"] == name), None)


def _indent(client, hdr, comp, project, qty=200, material="Cement", unit="Bag"):
    r = client.post(f"{BASE}/indents", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(project.id),
        "items": [{"material_name": material, "quantity": qty, "unit": unit}],
    })
    assert r.status_code == 201, r.text
    ind = r.json()
    assert client.post(f"{BASE}/indents/{ind['id']}/approve", headers=hdr).status_code == 200
    return ind


def _indent_status(db, ind):
    db.expire_all()
    return db.query(models.MaterialIndent).filter(models.MaterialIndent.id == uuid.UUID(ind["id"])).one().status


def _po_status(db, po):
    db.expire_all()
    return db.query(models.PurchaseOrder).filter(models.PurchaseOrder.id == uuid.UUID(po["id"])).one().status


# 1. stock report honours a cancelled receipt
def test_stock_report_drops_a_cancelled_receipt(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "stk")
    proj = _project(db, comp)
    po = _po(client, hdr, comp, proj)
    g = _grn(client, hdr, comp, proj, po, 50)
    assert g.status_code == 201, g.text
    assert _stock(client, hdr, proj)["received"] == 50
    assert client.post(f"{BASE}/grns/{g.json()['id']}/cancel", headers=hdr).status_code == 200
    row = _stock(client, hdr, proj)
    assert row["received"] == 0, row
    assert row["current_stock"] == 0, row


# 2 + 4. cancelled receipt does not count as received; PO status recomputed
def test_cancelled_receipt_can_be_received_again_and_po_goes_back_to_sent(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "re")
    proj = _project(db, comp)
    po = _po(client, hdr, comp, proj, qty=100)
    g1 = _grn(client, hdr, comp, proj, po, 100)
    assert g1.status_code == 201, g1.text
    assert _po_status(db, po) == "received"
    assert client.post(f"{BASE}/grns/{g1.json()['id']}/cancel", headers=hdr).status_code == 200
    assert _po_status(db, po) == "sent"
    g2 = _grn(client, hdr, comp, proj, po, 100)
    assert g2.status_code == 201, g2.text


def test_cancelling_one_of_two_receipts_leaves_the_po_partial(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "part")
    proj = _project(db, comp)
    po = _po(client, hdr, comp, proj, qty=100)
    g1 = _grn(client, hdr, comp, proj, po, 40)
    g2 = _grn(client, hdr, comp, proj, po, 30)
    assert g1.status_code == 201 and g2.status_code == 201
    assert client.post(f"{BASE}/grns/{g2.json()['id']}/cancel", headers=hdr).status_code == 200
    assert _po_status(db, po) == "partial"


# 5. head office is not a site
def test_head_office_refuses_indent_po_grn_and_stock_movements(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "ho")
    office = _project(db, comp, name="Head Office", head_office=True)

    r = client.post(f"{BASE}/indents", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(office.id),
        "items": [{"material_name": "Cement", "quantity": 5, "unit": "Bag"}]})
    assert r.status_code == 400 and "head office" in r.json()["detail"], r.text

    r = client.post(f"{BASE}/pos", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(office.id), "po_date": _now(),
        "items": [{"material_name": "Cement", "quantity": 5, "unit": "Bag", "rate": 10}]})
    assert r.status_code == 400 and "head office" in r.json()["detail"], r.text

    po = models.PurchaseOrder(
        id=uuid.uuid4(), company_id=comp.id, project_id=office.id, po_number="PO-HO-1",
        po_date=datetime.datetime.now(datetime.timezone.utc), status="sent", approval_flag="approved",
        gross_amount=100, tax_amount=0, total_amount=100)
    db.add(po)
    db.flush()
    item = models.PurchaseOrderItem(id=uuid.uuid4(), po_id=po.id, material_name="Cement", unit="Bag",
                                    quantity=10, rate=10, tax_pct=0, total_amount=100)
    db.add(item)
    db.commit()
    r = client.post(f"{BASE}/grns", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(office.id), "po_id": str(po.id), "received_date": _now(),
        "items": [{"po_item_id": str(item.id), "received_qty": 5}]})
    assert r.status_code == 400 and "head office" in r.json()["detail"], r.text

    for kind in ("received", "used"):
        r = client.post(f"{BASE}/transactions", headers=hdr, json={
            "project_id": str(office.id), "material_name": "Cement", "type": kind, "qty": 1, "unit": "Bag"})
        assert r.status_code == 400 and "head office" in r.json()["detail"], r.text


# 6. cancel indent while its PO is live
def test_indent_cannot_be_cancelled_while_its_po_is_live(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "ci")
    proj = _project(db, comp)
    ind = _indent(client, hdr, comp, proj)
    po = _po(client, hdr, comp, proj, qty=200, indent_id=ind["id"])
    r = client.post(f"{BASE}/indents/{ind['id']}/cancel", headers=hdr)
    assert r.status_code == 400 and "purchase order" in r.json()["detail"], r.text
    assert _indent_status(db, ind) == "ordered"
    assert client.post(f"{BASE}/pos/{po['id']}/cancel", headers=hdr).status_code == 200
    assert client.post(f"{BASE}/indents/{ind['id']}/cancel", headers=hdr).status_code == 200


# 7. one indent split between suppliers
def test_one_indent_can_be_split_between_two_purchase_orders(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "split")
    proj = _project(db, comp)
    ind = _indent(client, hdr, comp, proj, qty=200)
    po1 = _po(client, hdr, comp, proj, qty=120, indent_id=ind["id"], approve=False)
    assert _indent_status(db, ind) == "approved"  # 80 still to order
    r = client.post(f"{BASE}/pos", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(proj.id), "po_date": _now(), "indent_id": ind["id"],
        "items": [{"material_name": "Cement", "quantity": 100, "unit": "Bag", "rate": 10}]})
    assert r.status_code == 422 and "already on other purchase orders" in r.json()["detail"], r.text
    po2 = _po(client, hdr, comp, proj, qty=80, indent_id=ind["id"], approve=False)
    assert _indent_status(db, ind) == "ordered"
    over = client.post(f"{BASE}/pos", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(proj.id), "po_date": _now(), "indent_id": ind["id"],
        "items": [{"material_name": "Cement", "quantity": 1, "unit": "Bag", "rate": 10}]})
    assert over.status_code == 422, over.text
    # Cancelling one of the two opens the indent for what is left.
    assert client.post(f"{BASE}/pos/{po2['id']}/cancel", headers=hdr).status_code == 200
    assert _indent_status(db, ind) == "approved"
    assert po1["id"]


# 8. transfer between sites
def test_transfer_moves_stock_to_the_other_site_without_booking_a_cost(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "tr")
    a = _project(db, comp, "Site A")
    b = _project(db, comp, "Site B")
    office = _project(db, comp, "Head Office", head_office=True)
    po = _po(client, hdr, comp, a, qty=100)
    assert _grn(client, hdr, comp, a, po, 100).status_code == 201

    def send(qty, dest):
        return client.post(f"{BASE}/transactions", headers=hdr, json={
            "project_id": str(a.id), "material_name": "Cement", "type": "transferred", "qty": qty,
            "unit": "bag", "to_project_id": str(dest.id) if hasattr(dest, "id") else str(dest)})

    assert send(500, b).status_code == 422                 # more than on hand
    assert send(5, office).status_code == 400              # head office cannot receive
    assert send(5, a).status_code == 422                   # same site
    assert send(5, uuid.uuid4()).status_code == 404        # unknown site
    r = send(30, b)
    assert r.status_code == 201, r.text

    src = _stock(client, hdr, a)
    assert src["current_stock"] == 70, src
    # Sent away is not used here: it is shown apart from consumption.
    assert src["consumed"] == 0 and src["sent_out"] == 30, src
    dst = _stock(client, hdr, b)
    assert dst["received"] == 30 and dst["current_stock"] == 30, dst
    inv_b = db.query(models.WarehouseInventory).filter_by(project_id=b.id, material_name="Cement").one()
    assert float(inv_b.on_hand_qty) == 30 and inv_b.unit == "Bag"
    moves_b = db.query(models.MaterialTransaction).filter_by(project_id=b.id).all()
    assert len(moves_b) == 1 and moves_b[0].type == "received" and "Site A" in moves_b[0].reason
    # nothing is booked as consumption cost
    assert db.query(models.MaterialTransaction).filter(
        models.MaterialTransaction.project_id.in_([a.id, b.id]), models.MaterialTransaction.type == "used").count() == 0

    other = models.Company(id=uuid.uuid4(), name=f"Other-{uuid.uuid4().hex[:6]}", currency_decimal_places=2)
    db.add(other)
    db.commit()
    foreign = _project(db, other, "Foreign")
    assert send(5, foreign).status_code == 404


# 9. units
def test_manual_receipt_in_another_unit_is_refused_but_spelling_is_not(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "unit")
    proj = _project(db, comp)

    def move(unit, qty=10):
        return client.post(f"{BASE}/transactions", headers=hdr, json={
            "project_id": str(proj.id), "material_name": "Cement", "type": "received", "qty": qty, "unit": unit})

    assert move("Bag").status_code == 201
    assert move(" bags ").status_code == 201
    r = move("kg")
    assert r.status_code == 422, r.text
    assert "Bag" in r.json()["detail"] and "kg" in r.json()["detail"]
    inv = db.query(models.WarehouseInventory).filter_by(project_id=proj.id, material_name="Cement").one()
    db.refresh(inv)
    assert inv.unit == "Bag" and float(inv.on_hand_qty) == 20


def test_grn_in_a_different_unit_from_the_stock_is_refused(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "gunit")
    proj = _project(db, comp)
    assert client.post(f"{BASE}/transactions", headers=hdr, json={
        "project_id": str(proj.id), "material_name": "Cement", "type": "received", "qty": 5, "unit": "MT"}).status_code == 201
    po = _po(client, hdr, comp, proj, qty=10, unit="kg")
    r = _grn(client, hdr, comp, proj, po, 10)
    assert r.status_code == 422, r.text
    assert "kg" in r.json()["detail"] and "MT" in r.json()["detail"]


# 10. cancel GRN after the goods were used
def test_cancelling_a_receipt_whose_goods_were_used_is_refused(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "used")
    proj = _project(db, comp)
    po = _po(client, hdr, comp, proj, qty=50)
    g = _grn(client, hdr, comp, proj, po, 50)
    assert g.status_code == 201
    assert client.post(f"{BASE}/transactions", headers=hdr, json={
        "project_id": str(proj.id), "material_name": "Cement", "type": "used", "qty": 30, "unit": "Bag"}).status_code == 201
    r = client.post(f"{BASE}/grns/{g.json()['id']}/cancel", headers=hdr)
    assert r.status_code == 400, r.text
    assert "30" in r.json()["detail"] and "used" in r.json()["detail"]
    inv = db.query(models.WarehouseInventory).filter_by(project_id=proj.id, material_name="Cement").one()
    db.refresh(inv)
    assert float(inv.on_hand_qty) == 20


# 11. cancel PO with goods received
def test_po_with_a_live_receipt_cannot_be_cancelled(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "cpo")
    proj = _project(db, comp)
    po = _po(client, hdr, comp, proj, qty=50)
    g = _grn(client, hdr, comp, proj, po, 10)
    assert g.status_code == 201
    r = client.post(f"{BASE}/pos/{po['id']}/cancel", headers=hdr)
    assert r.status_code == 400 and "goods received" in r.json()["detail"], r.text
    assert client.post(f"{BASE}/grns/{g.json()['id']}/cancel", headers=hdr).status_code == 200
    assert client.post(f"{BASE}/pos/{po['id']}/cancel", headers=hdr).status_code == 200


# 16. empty indent
def test_indent_needs_one_item_with_a_quantity(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "ei")
    proj = _project(db, comp)
    for items in ([], [{"material_name": "Cement", "quantity": 0, "unit": "Bag"}]):
        r = client.post(f"{BASE}/indents", headers=hdr, json={
            "company_id": str(comp.id), "project_id": str(proj.id), "items": items})
        assert r.status_code == 422, r.text
    assert db.query(models.MaterialIndent).filter_by(project_id=proj.id).count() == 0


# 17. zero quantity GRN lines
def test_zero_quantity_receipt_lines_are_dropped(client, db, make_tenant, auth_headers):
    comp, _u, hdr = _setup(db, make_tenant, auth_headers, "zl")
    proj = _project(db, comp)
    r = client.post(f"{BASE}/pos", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(proj.id), "po_date": _now(),
        "items": [{"material_name": "Cement", "quantity": 10, "unit": "Bag", "rate": 10},
                  {"material_name": "Sand", "quantity": 10, "unit": "cft", "rate": 10}]})
    assert r.status_code == 201, r.text
    po = r.json()
    assert client.post(f"{BASE}/pos/{po['id']}/approve", headers=hdr).status_code == 200
    ids = [i["id"] for i in po["items"]]
    body = {"company_id": str(comp.id), "project_id": str(proj.id), "po_id": po["id"], "received_date": _now()}
    bad = client.post(f"{BASE}/grns", headers=hdr, json={**body, "items": [
        {"po_item_id": ids[0], "received_qty": 0}, {"po_item_id": ids[1], "received_qty": 0}]})
    assert bad.status_code == 422, bad.text
    ok = client.post(f"{BASE}/grns", headers=hdr, json={**body, "items": [
        {"po_item_id": ids[0], "received_qty": 0}, {"po_item_id": ids[1], "received_qty": 4}]})
    assert ok.status_code == 201, ok.text
    assert len(ok.json()["items"]) == 1 and ok.json()["items"][0]["po_item_id"] == ids[1]


# 2. three-way match: a cancelled receipt does not use up the order's quantity
def test_three_way_value_ignores_an_earlier_cancelled_receipt(client, db, make_tenant, auth_headers):
    comp, user, hdr = _setup(db, make_tenant, auth_headers, "3w")
    proj = _project(db, comp)
    po = _po(client, hdr, comp, proj, qty=100)
    g1 = _grn(client, hdr, comp, proj, po, 100)
    assert g1.status_code == 201
    assert client.post(f"{BASE}/grns/{g1.json()['id']}/cancel", headers=hdr).status_code == 200
    g2 = _grn(client, hdr, comp, proj, po, 100)
    assert g2.status_code == 201, g2.text
    team = db.query(models.CompanyTeam).filter_by(company_id=comp.id).first()
    bill = models.Bill(
        id=uuid.uuid4(), company_id=comp.id, project_id=proj.id, party_company_user_id=team.id,
        invoice_number=f"3W-{uuid.uuid4().hex[:6]}", invoice_date=datetime.datetime.now(datetime.timezone.utc),
        invoice_type="purchase", status="Unpaid", subtotal=40000, gst_amount=7200, total_payable=47200)
    db.add(bill)
    db.commit()
    r = client.post("/apis/v3/three-way", headers=hdr, json={
        "company_id": str(comp.id), "project_id": str(proj.id),
        "po_id": po["id"], "grn_id": g2.json()["id"], "invoice_id": str(bill.id)})
    assert r.status_code == 201, r.text
    assert r.json()["po_amount"] == 47200.0 and r.json()["match_status"] == "matched", r.json()
