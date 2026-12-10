"""A party made from a site's Party tab lands on that site.

Before: it was linked to the site only when an opening balance was typed. A
new client with no balance went into the company library alone, so the site's
Party tab stayed empty, the client was missing from the site's bill and payment
forms, and a second try was refused as "already in the library".
"""
import uuid

from app import models


def test_new_party_without_balance_is_on_the_site_and_billable(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="Site Party Co", user_name="Owner")
    h = auth_headers(user, comp)
    proj = models.Project(id=uuid.uuid4(), company_id=comp.id, name="Pile Site")
    db.add(proj)
    db.commit()

    r = client.post("/apis/v3/library/parties", headers=h, json={
        "company_id": str(comp.id), "name": "Metro Client Ltd", "party_type": "Client",
        "project_id": str(proj.id), "opening_balance_direction": None, "opening_balance_amount": 0,
    })
    assert r.status_code == 200, r.text

    parties = client.get(f"/apis/v3/projects/{proj.id}/parties", headers=h)
    assert parties.status_code == 200, parties.text
    assert any(p.get("party_id") == r.json()["id"] for p in parties.json()), parties.json()

    members = client.get(f"/apis/v3/projects/{proj.id}/members", headers=h).json()
    assert [m["name"] for m in members] == ["Metro Client Ltd"], members


def test_new_party_for_another_companys_site_is_refused(client, db, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="Own Co", user_name="Owner")
    other, _u, _t2 = make_tenant(company_name="Other Co", user_name="Other")
    proj = models.Project(id=uuid.uuid4(), company_id=other.id, name="Not Mine")
    db.add(proj)
    db.commit()
    r = client.post("/apis/v3/library/parties", headers=auth_headers(user, comp), json={
        "company_id": str(comp.id), "name": "Sneaky Ltd", "party_type": "Client",
        "project_id": str(proj.id),
    })
    assert r.status_code == 404, r.text
