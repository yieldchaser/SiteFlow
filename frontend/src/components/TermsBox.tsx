"use client";
// Terms & Conditions box for a single document (bill, invoice, PO...).
// Starts from the company's saved default for this document type; the user
// can swap in one of the saved templates and edit the wording for this
// document only. The company default in Settings is not changed.
import React, { useEffect, useState } from "react";
import { getApiHost } from "@/lib/api";
import { authHeaders } from "@/lib/siteflow";

type DocType = "invoice" | "quotation" | "subcon" | "boq" | "purchase_order";
const DEFAULT_KEY: Record<DocType, string> = {
  invoice: "invoice_terms", quotation: "quotation_terms", subcon: "subcon_terms", boq: "boq_terms", purchase_order: "purchase_order_terms",
};

export default function TermsBox({ companyId, docType, value, onChange, rows = 4 }: {
  companyId: string; docType: DocType; value: string; onChange: (v: string) => void; rows?: number;
}) {
  const [templates, setTemplates] = useState<{ id: string; name: string; body: string }[]>([]);
  const [companyDefault, setCompanyDefault] = useState("");

  useEffect(() => {
    if (!companyId) return;
    let alive = true;
    fetch(`${getApiHost()}/apis/v3/settings/company-terms/${companyId}`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !d) return;
        const def = d[DEFAULT_KEY[docType]] || "";
        setCompanyDefault(def);
        if (def) onChange(value || def);
      })
      .catch(() => {});
    fetch(`${getApiHost()}/apis/v3/settings/terms-templates?doc_type=${docType}`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive && d && Array.isArray(d.templates)) setTemplates(d.templates); })
      .catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, docType]);

  const options = [
    ...(companyDefault ? [{ id: "__default", name: "Company default", body: companyDefault }] : []),
    ...templates,
  ];

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <label className="text-[11px] font-semibold uppercase tracking-wide text-muted">Terms &amp; Conditions</label>
        <div className="flex items-center gap-2">
          {options.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                const tpl = options.find((x) => x.id === e.target.value);
                if (!tpl) return;
                if (value.trim() && value.trim() !== tpl.body.trim() && !window.confirm(`Replace the current terms with "${tpl.name}"? You can edit it after.`)) return;
                onChange(tpl.body);
              }}
              className="text-[11px] bg-input border border-border-custom rounded px-2 py-1 text-foreground"
            >
              <option value="">Use a template...</option>
              {options.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
          <a href={`/c/${companyId}/settings?tab=docfields&doc=terms`} target="_blank" rel="noopener noreferrer" className="text-[11px] text-primary hover:underline whitespace-nowrap">Manage templates</a>
        </div>
      </div>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={rows}
        placeholder="Terms printed on this document"
        className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-xs text-foreground"
      />
      <p className="text-[10px] text-muted">Changes here apply to this document only.</p>
    </div>
  );
}
