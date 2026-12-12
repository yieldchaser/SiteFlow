# -*- coding: utf-8 -*-
"""Built-in Terms & Conditions template library.

A curated catalogue of ready-to-use T&C clause sets for the five document
types SiteFlow prints (Purchase Order, Sales Invoice, Quotation, Subcontract
Work Order, BOQ). The user picks a template in the UI, it drops into the
editable terms box, and they tweak the wording before saving. Nothing here is
per-company; it is a static starting point, so no migration is involved.

Clauses are plain construction-industry boilerplate in neutral language. They
are a drafting aid, not legal advice: the founder/accountant edits to fit the
actual contract before issuing a document.
"""

from typing import Dict, List, TypedDict


class TermsTemplate(TypedDict):
    id: str
    name: str
    body: str


# Each doc_type maps to a list of templates. Keep bodies as newline-joined
# numbered clauses so they render cleanly in the terms box and the PDF.
TERMS_TEMPLATES: Dict[str, List[TermsTemplate]] = {
    "purchase_order": [
        {
            "id": "po_standard_material",
            "name": "Standard material supply",
            "body": (
                "1. Rates are inclusive of loading, transport and unloading at the site unless stated otherwise.\n"
                "2. Material must match the approved make, grade and specification; rejected material is to be lifted by the supplier at their cost within 7 days.\n"
                "3. Delivery challan and tax invoice must quote this PO number; goods received without them may be held.\n"
                "4. Quantities are provisional; payment is against actual quantity received and recorded in the GRN.\n"
                "5. Payment within 30 days of a correct invoice, subject to GRN verification and GST compliance.\n"
                "6. Any shortfall, damage or variation found on inspection will be adjusted against the invoice.\n"
                "7. Delivery schedule is binding; delay beyond the agreed date may attract a penalty or cancellation.\n"
                "8. Disputes are subject to jurisdiction of the courts at the company's registered office."
            ),
        },
        {
            "id": "po_rmc_concrete",
            "name": "Ready-mix concrete (RMC)",
            "body": (
                "1. Concrete to be supplied to the approved mix design and grade; each load to carry a batch slip stating grade, slump and batching time.\n"
                "2. Slump at site to be within the approved range; loads outside tolerance may be rejected at the gate.\n"
                "3. Supplier to hold valid cube-test records; 28-day results to be shared within 3 days of testing.\n"
                "4. Pumping, if in scope, to be continuous; standing/waiting charges apply only if agreed in writing beforehand.\n"
                "5. Quantity billed is the volume placed as per batch slips; rounding and wastage are to the supplier's account.\n"
                "6. Payment within 30 days against invoice and matched batch slips.\n"
                "7. Supplier is liable for failed cubes traceable to batching; replacement/remedial cost to their account."
            ),
        },
        {
            "id": "po_steel_rebar",
            "name": "Steel / reinforcement",
            "body": (
                "1. TMT/steel to be of the approved make and grade with original mill test certificate for each lot.\n"
                "2. Sections, diameter and weight tolerance as per the relevant IS code; under-weight bundles will be back-charged.\n"
                "3. Billing on actual delivered weight against weighbridge slip, not theoretical weight.\n"
                "4. Material to be free of excess rust, bends and pitting; rejected bundles lifted by supplier within 7 days.\n"
                "5. Delivery in full loads as scheduled; part loads only with prior approval.\n"
                "6. Payment within 30 days against invoice, GRN and weighbridge slip."
            ),
        },
        {
            "id": "po_equipment_hire",
            "name": "Plant & equipment hire",
            "body": (
                "1. Hire rate is per the agreed unit (hour/day/month) and covers the machine in sound working order with a trained operator unless stated.\n"
                "2. Fuel, as agreed, and running maintenance are to the supplier's account unless noted otherwise.\n"
                "3. Idle time due to breakdown, servicing or operator absence is not billable; a standby machine to be provided for prolonged breakdown.\n"
                "4. Log sheets signed by the site in-charge are the basis of billing.\n"
                "5. Mobilisation/demobilisation charges only if agreed in writing beforehand.\n"
                "6. Supplier holds valid insurance, fitness and statutory permits for the machine and operator.\n"
                "7. Payment within 30 days against invoice and signed log sheets."
            ),
        },
        {
            "id": "po_minimal",
            "name": "Short form",
            "body": (
                "1. Supply strictly as per this PO; quote the PO number on all documents.\n"
                "2. Payment within 30 days of a correct GST invoice and verified GRN.\n"
                "3. Rejected or short material to the supplier's account.\n"
                "4. Subject to jurisdiction of the company's registered office."
            ),
        },
    ],
    "invoice": [
        {
            "id": "inv_works_contract",
            "name": "Works contract (RA bill)",
            "body": (
                "1. This is a running-account bill for work executed and measured up to the stated date.\n"
                "2. Quantities are as per joint measurement; final quantities are subject to final measurement and reconciliation.\n"
                "3. Retention is deducted as per contract and released on completion/defect-liability as agreed.\n"
                "4. GST is charged as applicable; place of supply is the project site.\n"
                "5. Payment due within the agreed credit period from the date of a certified bill.\n"
                "6. Interest may apply on amounts outstanding beyond the due date.\n"
                "7. Disputes subject to jurisdiction of the courts at the company's registered office."
            ),
        },
        {
            "id": "inv_material_sale",
            "name": "Material sale",
            "body": (
                "1. Goods once sold will not be taken back unless defective and reported within 3 days.\n"
                "2. Risk passes to the buyer on delivery; title passes on full payment.\n"
                "3. GST charged as applicable; e-way bill raised where required.\n"
                "4. Payment due within the agreed credit period; interest applies on delay.\n"
                "5. Subject to jurisdiction of the company's registered office."
            ),
        },
        {
            "id": "inv_standard",
            "name": "Standard",
            "body": (
                "1. Payment due within the agreed credit period from the invoice date.\n"
                "2. GST is extra as applicable and charged at the stated rate.\n"
                "3. Interest at the agreed rate applies on payments beyond the due date.\n"
                "4. Please quote the invoice number on payment.\n"
                "5. Subject to jurisdiction of the company's registered office."
            ),
        },
        {
            "id": "inv_proforma",
            "name": "Proforma / advance",
            "body": (
                "1. This is a proforma invoice for advance payment and is not a tax invoice.\n"
                "2. A GST tax invoice will be issued on receipt of payment / on supply.\n"
                "3. Prices are valid for the stated period and subject to revision thereafter.\n"
                "4. Supply/commencement is subject to realisation of the advance."
            ),
        },
    ],
    "quotation": [
        {
            "id": "quo_standard",
            "name": "Standard quotation",
            "body": (
                "1. This quotation is valid for 15 days from the date of issue unless extended in writing.\n"
                "2. Prices are exclusive of GST, which is charged extra as applicable.\n"
                "3. Rates are firm for the quoted scope and quantities; variation in scope will be priced separately.\n"
                "4. Delivery/commencement timeline is from the date of a confirmed order and advance, if applicable.\n"
                "5. Payment terms: as mutually agreed in the work order / purchase order.\n"
                "6. Any statutory levy introduced after this date will be to the client's account.\n"
                "7. This quotation does not constitute a contract until a formal order is placed."
            ),
        },
        {
            "id": "quo_civil_works",
            "name": "Civil / piling works",
            "body": (
                "1. Rates are based on the drawings, soil data and scope available at the time of quoting; changes will be re-priced.\n"
                "2. Dewatering, obstruction removal, rock excavation and the like are excluded unless specifically quoted.\n"
                "3. Water, power and a clear, level working area to be provided by the client at site free of cost.\n"
                "4. Idle time due to client-side delay, drawings or approvals will be charged at the agreed standby rate.\n"
                "5. Quantities are provisional and will be billed on actual joint measurement.\n"
                "6. GST extra as applicable; quotation valid for 15 days."
            ),
        },
        {
            "id": "quo_supply_only",
            "name": "Supply only",
            "body": (
                "1. Prices are ex-works / FOR site as stated and exclusive of GST.\n"
                "2. Quotation valid for 15 days; subject to stock and prevailing market rate thereafter.\n"
                "3. Delivery within the stated lead time from a confirmed order.\n"
                "4. Payment terms as agreed in the purchase order."
            ),
        },
    ],
    "subcon": [
        {
            "id": "sub_labour",
            "name": "Labour / piece-rate work order",
            "body": (
                "1. The subcontractor will execute the work to the drawings, specification and quality approved by the site in-charge.\n"
                "2. Rates are for completed, measured work; billing on joint measurement only.\n"
                "3. The subcontractor is solely responsible for their workers' wages, PF/ESIC, insurance and statutory compliance.\n"
                "4. Safety gear and site rules are mandatory; unsafe practice may lead to stoppage without liability to the company.\n"
                "5. Retention is deducted as agreed and released after satisfactory completion and defect-liability.\n"
                "6. Rework of defective work is to the subcontractor's account.\n"
                "7. The company may deduct the cost of material wastage or damage caused by the subcontractor.\n"
                "8. Payment within the agreed period against a certified bill."
            ),
        },
        {
            "id": "sub_with_material",
            "name": "With material (composite)",
            "body": (
                "1. The scope is on a composite basis including labour, material, tools and consumables as specified.\n"
                "2. Material must meet the approved make and grade; rejected work/material is to the subcontractor's account.\n"
                "3. Billing on joint measurement of completed work; GST charged as applicable.\n"
                "4. The subcontractor is responsible for statutory compliance for their workforce.\n"
                "5. Retention and defect-liability as agreed; rework at the subcontractor's cost.\n"
                "6. Payment within the agreed period against a certified bill."
            ),
        },
        {
            "id": "sub_standard",
            "name": "Standard work order",
            "body": (
                "1. Work to be completed within the agreed schedule to the approved quality.\n"
                "2. Billing on joint measurement; retention as agreed.\n"
                "3. Statutory compliance for the workforce is the subcontractor's responsibility.\n"
                "4. Rework of defects at the subcontractor's cost.\n"
                "5. Subject to jurisdiction of the company's registered office."
            ),
        },
    ],
    "boq": [
        {
            "id": "boq_standard",
            "name": "Standard BOQ",
            "body": (
                "1. Quantities are estimated and provisional; billing is on actual executed and measured quantities.\n"
                "2. Rates are for the described item and include all incidental work unless separately itemised.\n"
                "3. Items not listed are deemed excluded and will be priced as extra on approval.\n"
                "4. GST is extra as applicable.\n"
                "5. Measurement follows the standard mode of measurement for the relevant trade."
            ),
        },
        {
            "id": "boq_lumpsum",
            "name": "Lump-sum / item rate",
            "body": (
                "1. The lump-sum covers the full described scope; no variation unless the scope changes in writing.\n"
                "2. Item rates, where given, apply to variations and additional work.\n"
                "3. GST extra as applicable.\n"
                "4. Provisional sums are indicative and adjusted on actuals."
            ),
        },
    ],
}


def list_templates(doc_type: str) -> List[TermsTemplate]:
    """Return the templates for a doc_type, or an empty list if unknown."""
    return TERMS_TEMPLATES.get(doc_type, [])


def all_templates() -> Dict[str, List[TermsTemplate]]:
    return TERMS_TEMPLATES
