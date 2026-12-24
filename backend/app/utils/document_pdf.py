# -*- coding: utf-8 -*-
"""
Shared helpers for document-style PDF endpoints (Invoice / PO / BOQ).

Centralises the "Document Company Name Display" + custom PDF template banner
resolution that `routers/reports.py` already does for client progress reports,
so the three new line-item PDF endpoints render with the same branding.

Also loads the company's uploaded branding assets (logo / signature / stamp /
watermark, R2-404) so document generators can embed them, and resolves the
company's registered supplier identity (GSTIN / legal name / phone / address,
R2-403) so tax documents can print it.
"""
import json

from app.models import Company, CompanyBranch, CompanyFile, PdfTemplate
from app import supabase_storage


def parse_template_content(content):
    """PdfTemplate.content -> {"header_note", "footer_note"}.

    Stored as JSON by Settings; older plain-text rows are a header line only.
    """
    try:
        data = json.loads(content or "")
    except ValueError:
        data = None
    if not isinstance(data, dict):
        return {"header_note": content or "", "footer_note": ""}
    return {k: str(data.get(k) or "") for k in ("header_note", "footer_note")}


def find_pdf_template(db, company_id):
    """The company's own PDF template row: the default one, else the newest."""
    return (
        db.query(PdfTemplate)
        .filter(PdfTemplate.company_id == company_id)
        .order_by(PdfTemplate.is_default.desc(), PdfTemplate.created_at.desc())
        .first()
    )


def load_branding_assets(db, company_id):
    """Return {"logo"|"signature"|"stamp"|"watermark": {"data", "content_type"}}
    for every uploaded CompanyFile asset of the company.

    Storage-backed rows are downloaded when object storage is configured;
    legacy rows keep their bytes in the DB column. An asset that cannot be
    loaded is omitted rather than substituted.
    """
    assets = {}
    if not company_id:
        return assets
    rows = (
        db.query(CompanyFile)
        .filter(
            CompanyFile.company_id == company_id,
            CompanyFile.asset_type.in_(["logo", "signature", "stamp", "watermark", "letterhead"]),
        )
        .all()
    )
    # A company may hold several signatures; the one flagged is_default prints.
    # Fall back to the oldest signature when none is flagged (legacy single row).
    sig_rows = [r for r in rows if r.asset_type == "signature"]
    chosen_sig = None
    if sig_rows:
        chosen_sig = next((r for r in sig_rows if getattr(r, "is_default", False)), None)
        if chosen_sig is None:
            chosen_sig = sorted(sig_rows, key=lambda r: r.created_at or 0)[0]

    def _bytes(cf):
        data = cf.data
        if not data and cf.storage_path and supabase_storage.is_storage_configured():
            try:
                data = supabase_storage.download_bytes(
                    supabase_storage.BUCKET_COMPANY_FILES, cf.storage_path
                )
            except Exception:
                data = None
        return data

    company = db.query(Company).filter(Company.id == company_id).first()
    use_custom = bool(company and company.custom_pdf_template_enabled)
    if use_custom:
        template = find_pdf_template(db, company_id)
        if template:
            footer = parse_template_content(template.content)["footer_note"].strip()
            if footer:
                assets["footer_note"] = footer

    for cf in rows:
        if cf.asset_type == "signature":
            continue  # handled below so only the default one is embedded
        if cf.asset_type == "letterhead" and not use_custom:
            continue  # only prints while the Custom template is switched on
        data = _bytes(cf)
        if data:
            assets[cf.asset_type] = {
                "data": data,
                "content_type": cf.content_type or "application/octet-stream",
            }
    if chosen_sig is not None:
        data = _bytes(chosen_sig)
        if data:
            assets["signature"] = {
                "data": data,
                "content_type": chosen_sig.content_type or "application/octet-stream",
            }
        # The signatory name/designation prints in the name block even when the
        # image failed to load.
        if getattr(chosen_sig, "label", None):
            assets["signature_label"] = chosen_sig.label
    return assets


def resolve_pdf_branding(db, company_id, project=None):
    """Return (company_name, custom_banner) for a document PDF.

    company_name: the masthead name, honouring Company.document_company_name_display
        ("branch" prints the issuing branch's name when the project has one).
    custom_banner: the company's configured PdfTemplate content when
        custom_pdf_template_enabled is on, else None (default layout).
    """
    company_name = ""
    custom_banner = None
    company = db.query(Company).filter(Company.id == company_id).first() if company_id else None
    if company:
        if company.document_company_name_display == "branch" and project and project.branch_id:
            branch = db.query(CompanyBranch).filter(CompanyBranch.id == project.branch_id).first()
            company_name = branch.branch_name if branch else company.name
        else:
            company_name = company.name

        if company.custom_pdf_template_enabled:
            template = find_pdf_template(db, company.id)
            if template:
                custom_banner = parse_template_content(template.content)["header_note"].strip() or None
    return company_name, custom_banner


def resolve_supplier_tax_details(db, company_id, project=None):
    """Return print-ready registered-identity lines for a document (R2-403).

    Rule 46 requires the supplier's name, address and GSTIN on a tax invoice;
    the company has already supplied these in Settings, so surface them for
    the PDF masthead. Returns a list of non-empty lines like
    "GSTIN: 29ABCDE1234F1Z5" - empty when the company stores nothing.

    When the document masthead resolves to an issuing branch
    (document_company_name_display == "branch"), that branch's GSTIN and
    address take precedence over the company-level ones; the legal entity
    name and phone stay company-level.
    """
    lines = []
    if not company_id:
        return lines
    company = db.query(Company).filter(Company.id == company_id).first()
    if not company:
        return lines

    gstin = company.gstin
    address = company.billing_address

    # Masthead name (same rules as resolve_pdf_branding) so the legal-name
    # line is only added when it differs from what the header already prints.
    masthead = company.name
    if company.document_company_name_display == "branch" and project is not None and project.branch_id:
        branch = db.query(CompanyBranch).filter(CompanyBranch.id == project.branch_id).first()
        if branch:
            masthead = branch.branch_name
            # The issuing branch's registration is what belongs on the tax document.
            if branch.gstin:
                gstin = branch.gstin
            if branch.billing_address:
                address = branch.billing_address

    def _flat(value):
        return " ".join(str(value).split()) if value else ""

    legal = _flat(company.legal_business_name)
    if legal and legal != str(masthead).strip():
        lines.append(f"Legal Name: {legal}")
    if _flat(gstin):
        lines.append(f"GSTIN: {_flat(gstin)}")
    if company.phone and _flat(company.phone):
        lines.append(f"Phone: {_flat(company.phone)}")
    if _flat(address):
        lines.append(f"Address: {_flat(address)}")
    return lines


def pdf_filename(*parts) -> str:
    """A download name without slashes or quotes: "SIC/26-27/INV-007" saves
    as "SIC-26-27-INV-007.pdf" instead of being mangled by the browser."""
    import re as _re
    text = "-".join(str(p) for p in parts if p not in (None, ""))
    text = _re.sub(r"[^A-Za-z0-9._ -]+", "-", text)
    text = _re.sub(r"[ -]{2,}", "-", text).strip(" -.")
    return (text[:100] or "document") + ".pdf"
