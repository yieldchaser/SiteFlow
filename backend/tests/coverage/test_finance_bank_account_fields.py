"""The add-bank-account form keeps what the user typed.

Before: IBAN and branch address were dropped, the branch address was saved
as the UPI id, and the opening balance was never stored, so every bank card
said "Opening Balance: Rs 0".
"""


def test_bank_account_keeps_iban_address_and_opening_balance(client, make_tenant, auth_headers):
    comp, user, _t = make_tenant(company_name="Bank Fields Co", user_name="Owner")
    h = auth_headers(user, comp)
    r = client.post(f"/apis/v3/finance/accounts/{comp.id}", headers=h, json={
        "account_holder_name": "BANK FIELDS CO", "bank_name": "TEST BANK",
        "account_number": "000111", "ifsc_code": "TEST0000001",
        "upi_id": "co@upi", "iban": "GB00TEST", "bank_address": "Panaji branch",
        "balance": 250000,
    })
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["iban"] == "GB00TEST"
    assert body["bank_address"] == "Panaji branch"
    assert body["upi_id"] == "co@upi"
    assert body["opening_balance"] == 250000
    listed = client.get(f"/apis/v3/finance/accounts/{comp.id}", headers=h).json()
    assert listed[0]["opening_balance"] == 250000 and listed[0]["iban"] == "GB00TEST"
