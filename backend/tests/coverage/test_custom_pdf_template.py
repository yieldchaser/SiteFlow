"""Settings > PDF Template > Custom really changes the printed documents, and
terms can be read out of an uploaded Word / PDF / text file."""
import io
import zipfile

from tests.coverage.test_r2_404_branding_in_pdfs import _png, _validate_pdf

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def _docx(*paras):
    body = "".join(f"<w:p><w:r><w:t>{p}</w:t></w:r></w:p>" for p in paras)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("word/document.xml", f'<w:document xmlns:w="{W}"><w:body>{body}</w:body></w:document>')
    return buf.getvalue()


def test_custom_template_prints_only_when_switched_on(client, make_tenant, auth_headers):
    comp, user, _team = make_tenant(company_name="Custom PDF Co", user_name="Owner")
    h = auth_headers(user, comp)
    base = "/apis/v3/settings"
    r = client.post(f"{base}/company-file/{comp.id}?asset_type=letterhead", headers=h,
                    files={"file": ("lh.png", _png(500, 100), "image/png")})
    assert r.status_code in (200, 201), r.text
    r = client.put(f"{base}/pdf-template/{comp.id}", headers=h,
                   json={"header_note": "ISO certified", "footer_note": "www.example.com"})
    assert r.status_code == 200, r.text
    assert client.get(f"{base}/pdf-template/{comp.id}", headers=h).json()["footer_note"] == "www.example.com"

    def sample():
        r = client.get(f"{base}/pdf-template/{comp.id}/preview", headers=h)
        assert r.status_code == 200, r.text
        _validate_pdf(r.content)
        return r.content

    def switch(on):
        r = client.put(f"{base}/company/{comp.id}", headers=h, json={"custom_pdf_template_enabled": on})
        assert r.status_code == 200, r.text
        assert r.json()["letterhead_url"]

    switch(True)
    pdf = sample()
    assert b"/LETTERHEAD Do" in pdf and b"ISO certified" in pdf and b"www.example.com" in pdf
    switch(False)
    pdf = sample()
    assert b"/LETTERHEAD Do" not in pdf and b"ISO certified" not in pdf and b"www.example.com" not in pdf


def test_terms_file_text(client, make_tenant, auth_headers):
    from app.utils.pdf_generator import generate_document_pdf
    comp, user, _team = make_tenant(company_name="Custom PDF Co", user_name="Owner")
    h = auth_headers(user, comp)

    def send(name, data):
        return client.post(f"/apis/v3/settings/terms-text/{comp.id}", headers=h, files={"file": (name, data)})

    assert send("t.docx", _docx("1. Pay in 30 days", "2. No delay")).json()["text"] == "1. Pay in 30 days\n2. No delay"
    assert send("t.txt", b"Line one\r\n\r\nLine two").json()["text"] == "Line one\nLine two"
    assert "Payment in 45 days" in send("t.pdf", generate_document_pdf(title="Terms", terms="Payment in 45 days")).json()["text"]
    assert send("t.exe", b"MZ").status_code == 422
    assert send("t.docx", b"not a zip").status_code == 422


def test_images_are_reachable_from_the_page():
    """A PDF reader resolves images through the page's /Resources."""
    from pypdf import PdfReader
    from app.utils.pdf_generator import generate_document_pdf
    names = ("logo", "signature", "stamp", "watermark")
    pdf = generate_document_pdf(title="T", company_name="C", branding={n: {"data": _png()} for n in names})
    xobjects = PdfReader(io.BytesIO(pdf)).pages[0]["/Resources"]["/XObject"]
    assert {n.upper() for n in names} == {k.strip("/") for k in xobjects}
