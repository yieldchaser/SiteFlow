"use client";
import { readErrorDetail } from "@/lib/api";
import UnitInput from "@/components/UnitInput";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { getApi, authHeaders, downloadWithAuth, fmtINR } from "@/lib/siteflow";
import { useCompanySettings } from "@/context/CompanySettingsContext";
import PageShell from "@/components/layout/PageShell";
import PageHeader from "@/components/PageHeader";
import { TableSkeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import Icon from "@/components/marketing/Icon";
import { usePermissions } from "@/context/PermissionsContext";
import FieldHint from "@/components/ui/FieldHint";
import SortTh, { sortRows, type SortState } from "@/components/ui/SortTh";
import BoqImportDialog from "@/components/boq/BoqImportDialog";
import BoqText, { shortBoqName } from "@/components/boq/BoqText";

// ─── Types ────────────────────────────────────────────────────────────────────
type BOQDocument = {
  id: string;
  project_id: string;
  client_party_id: string | null;
  client_name: string | null;
  title: string;
  milestone_done: number;
  milestone_total: number;
  boq_value: number;
  billed_value: number;
  physical_progress: number; // 0-100
  item_count: number;
};

type BOQItemLine = {
  id: string;
  section_name: string | null;
  item_name: string;
  unit: string;
  quantity: number;
  rate: number;
  supply_rate: number;
  installation_rate: number;
  amount: number;
};

type Party = { id: string; name: string; party_type: string | null };

const UNCAT = "Uncategorized";

export default function BoqTab() {
  const { currencyDecimalPlaces } = useCompanySettings();
  const params = useParams();
  const companyId = params.company_id as string;
  const projectId = params.project_id as string;

  const [docs, setDocs] = useState<BOQDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Add BOQ modal
  const [showAdd, setShowAdd] = useState(false);
  const [title, setTitle] = useState("");
  const [clientId, setClientId] = useState<string | null>(null);
  const [clientSearch, setClientSearch] = useState("");
  const [milestoneDone, setMilestoneDone] = useState(0);
  const [milestoneTotal, setMilestoneTotal] = useState(0);
  const [terms, setTerms] = useState("");
  const [boqDefaultTerms, setBoqDefaultTerms] = useState("");
  const [savingDoc, setSavingDoc] = useState(false);

  // Inline add party
  const [showParty, setShowParty] = useState(false);
  const [partyName, setPartyName] = useState("");
  const [savingParty, setSavingParty] = useState(false);

  // Clients master
  const [clients, setClients] = useState<Party[]>([]);

  // Expanded doc items
  const [docItems, setDocItems] = useState<BOQItemLine[]>([]);
  const [docItemsLoading, setDocItemsLoading] = useState(false);
  // null: closed. "": into a new BOQ. Otherwise the BOQ to bring lines into.
  const [importInto, setImportInto] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);

  // Inline manual entry — D5 (R2-030): POST /boq-documents/{doc_id}/items reuses import's BOQItemCreate + R2-334 cost-code gate
  const [showInlineRow, setShowInlineRow] = useState(false);
  const [inlineDraft, setInlineDraft] = useState({ item_name: "", unit: "Nos", quantity: "", rate: "", supply_rate: "", installation_rate: "", section_name: "", cost_code: "" });
  const [inlineSaving, setInlineSaving] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const loadDocs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(getApi(`/budgeting/boq-documents?project_id=${projectId}`), {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error("Failed to load BOQ documents");
      setDocs(await res.json());
    } catch (e) {
      setError("Failed to load BOQ documents.");
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  const loadClients = useCallback(async () => {
    try {
      const res = await fetch(getApi(`/library/parties/${companyId}`), { headers: authHeaders() });
      if (res.ok) {
        const all: Party[] = await res.json();
        setClients(all.filter((p) => (p.party_type || "").toLowerCase() === "client"));
      }
    } catch (e) {
      console.error(e);
    }
  }, [companyId]);

  useEffect(() => {
    loadDocs();
    loadClients();
  }, [loadDocs, loadClients]);

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch(getApi(`/settings/company-terms/${companyId}`), { headers: authHeaders() || {} });
        if (r.ok) {
          const d = await r.json();
          setBoqDefaultTerms(d.boq_terms || "");
        }
      } catch {
        /* ignore: terms are optional */
      }
    })();
  }, [companyId]);

  useEffect(() => {
    if (showAdd && !terms) setTerms(boqDefaultTerms);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAdd]);

  const filteredDocs = useMemo(() => {
    if (!search.trim()) return docs;
    const q = search.toLowerCase();
    return docs.filter(
      (d) =>
        (d.client_name || "").toLowerCase().includes(q) ||
        d.title.toLowerCase().includes(q)
    );
  }, [docs, search]);

  // Mirrors the server's _effective_unit_rate: composite rate wins; the
  // supply + installation split only fills in when no composite rate exists.
  const effectiveUnitRate = (i: BOQItemLine) => {
    const r = Number(i.rate) || 0;
    return r || (Number(i.supply_rate) || 0) + (Number(i.installation_rate) || 0);
  };

  const amountOf = (i: BOQItemLine) => i.amount != null ? Number(i.amount) : Number(i.quantity) * effectiveUnitRate(i);

  // Edit or delete one line
  const { can } = usePermissions();
  const canEditBoq = can("budgeting:edit");
  const [lineEditId, setLineEditId] = useState<string | null>(null);
  const [lineDraft, setLineDraft] = useState({ item_name: "", unit: "", quantity: "", rate: "" });
  const [lineBusy, setLineBusy] = useState(false);
  const [lineError, setLineError] = useState<string | null>(null);

  const startLineEdit = (i: BOQItemLine) => {
    setLineEditId(i.id);
    setLineError(null);
    setLineDraft({ item_name: i.item_name, unit: i.unit, quantity: String(i.quantity), rate: String(i.rate) });
  };

  const saveLine = async (docId: string, itemId: string) => {
    if (!lineDraft.item_name.trim()) { setLineError("Give the line a name."); return; }
    const qty = Number(lineDraft.quantity);
    const rate = Number(lineDraft.rate);
    if (lineDraft.quantity.trim() === "" || lineDraft.rate.trim() === "" || !Number.isFinite(qty) || qty < 0 || !Number.isFinite(rate) || rate < 0) {
      setLineError("Quantity and rate must be numbers, zero or more.");
      return;
    }
    setLineBusy(true);
    try {
      const res = await fetch(getApi(`/budgeting/boq/${itemId}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({ item_name: lineDraft.item_name.trim(), unit: lineDraft.unit.trim() || undefined, quantity: qty, rate }),
      });
      if (!res.ok) { setLineError((await readErrorDetail(res)) || "Could not save the line"); return; }
      setLineEditId(null);
      await loadDocItems(docId);
      await loadDocs();
    } finally {
      setLineBusy(false);
    }
  };

  const deleteLine = async (docId: string, i: BOQItemLine) => {
    if (!window.confirm(`Delete "${shortBoqName(i.item_name)}" from this BOQ? This cannot be undone.`)) return;
    setLineBusy(true);
    setLineError(null);
    try {
      const res = await fetch(getApi(`/budgeting/boq/${i.id}`), { method: "DELETE", headers: authHeaders() });
      if (!res.ok) { setLineError((await readErrorDetail(res)) || "Could not delete the line"); return; }
      await loadDocItems(docId);
      await loadDocs();
    } finally {
      setLineBusy(false);
    }
  };

  const loadDocItems = useCallback(
    async (docId: string) => {
      setDocItemsLoading(true);
      try {
        const res = await fetch(
          getApi(`/budgeting/boq?project_id=${projectId}&boq_document_id=${docId}`),
          { headers: authHeaders() }
        );
        if (res.ok) setDocItems(await res.json());
      } catch (e) {
        console.error(e);
      } finally {
        setDocItemsLoading(false);
      }
    },
    [projectId]
  );

  const toggleExpand = (docId: string) => {
    if (expandedId === docId) {
      setExpandedId(null);
      setDocItems([]);
      setImportNotice(null);
      setShowInlineRow(false);
      setInlineError(null);
    } else {
      setExpandedId(docId);
      setImportNotice(null);
      setShowInlineRow(false);
      setInlineError(null);
      loadDocItems(docId);
    }
  };

  // Inline row validation mirrors BOQItemCreate (item_name min 1, quantity/rate ge 0) — same gate as import path (budgeting.py:405)
  const validateInlineDraft = (): string | null => {
    if (!inlineDraft.item_name.trim()) return "Item name is required";
    if (inlineDraft.quantity === "" || isNaN(Number(inlineDraft.quantity))) return "Quantity must be numeric";
    if (Number(inlineDraft.quantity) < 0) return "Quantity cannot be negative";
    if (inlineDraft.rate !== "" && (isNaN(Number(inlineDraft.rate)) || Number(inlineDraft.rate) < 0)) return "Rate cannot be negative";
    if (inlineDraft.supply_rate !== "" && (isNaN(Number(inlineDraft.supply_rate)) || Number(inlineDraft.supply_rate) < 0)) return "Supply rate cannot be negative";
    if (inlineDraft.installation_rate !== "" && (isNaN(Number(inlineDraft.installation_rate)) || Number(inlineDraft.installation_rate) < 0)) return "Installation rate cannot be negative";
    return null;
  };

  const resetInlineDraft = () => setInlineDraft({ item_name: "", unit: "Nos", quantity: "", rate: "", supply_rate: "", installation_rate: "", section_name: "", cost_code: "" });

  const addInlineItem = async (docId: string) => {
    const validationError = validateInlineDraft();
    if (validationError) { setInlineError(validationError); return; }
    setInlineSaving(true);
    setInlineError(null);
    try {
      const payload = {
        item_name: inlineDraft.item_name.trim(),
        unit: inlineDraft.unit.trim() || "Nos",
        quantity: inlineDraft.quantity === "" ? 0 : Number(inlineDraft.quantity),
        rate: inlineDraft.rate === "" ? 0 : Number(inlineDraft.rate),
        supply_rate: inlineDraft.supply_rate === "" ? 0 : Number(inlineDraft.supply_rate),
        installation_rate: inlineDraft.installation_rate === "" ? 0 : Number(inlineDraft.installation_rate),
        section_name: inlineDraft.section_name.trim() || null,
        cost_code: inlineDraft.cost_code.trim() || null,
      };
      const res = await fetch(getApi(`/budgeting/boq-documents/${docId}/items`), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify(payload),
      });
      let data: any = null;
      try { data = await res.json(); } catch { /* ignore */ }
      if (!res.ok) {
        const detail = data && typeof data.detail === "string" ? data.detail : Array.isArray(data?.detail) ? data.detail.map((d: any) => d.msg || JSON.stringify(d)).join("; ") : `Request failed (${res.status})`;
        setInlineError(detail);
        return;
      }
      resetInlineDraft();
      setShowInlineRow(false);
      await loadDocItems(docId);
      await loadDocs();
    } catch (e) {
      setInlineError(e instanceof Error ? e.message : "Backend not reachable. The BOQ was not modified.");
    } finally {
      setInlineSaving(false);
    }
  };

  const createParty = async () => {
    if (!partyName.trim()) return;
    setSavingParty(true);
    try {
      const res = await fetch(getApi("/library/parties"), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          company_id: companyId,
          name: partyName.trim(),
          party_type: "Client",
          project_id: projectId,
        }),
      });
      if (res.ok) {
        const p: Party = await res.json();
        await loadClients();
        setClientId(p.id);
        setPartyName("");
        setShowParty(false);
      } else {
        const err = await readErrorDetail(res);
        setError(err || 'Action failed');
      }
    } finally {
      setSavingParty(false);
    }
  };

  const createDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSavingDoc(true);
    try {
      const res = await fetch(getApi("/budgeting/boq-documents"), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          project_id: projectId,
          title: title.trim(),
          client_party_id: clientId,
          milestone_done: milestoneDone,
          milestone_total: milestoneTotal,
          terms: terms || null,
        }),
      });
      if (res.ok) {
        setTitle("");
        setClientId(null);
        setClientSearch("");
        setMilestoneDone(0);
        setMilestoneTotal(0);
        setTerms("");
        setShowAdd(false);
        await loadDocs();
      } else {
        const err = await readErrorDetail(res);
        setError(err || 'Action failed');
      }
    } finally {
      setSavingDoc(false);
    }
  };

  const updateMilestone = async (doc: BOQDocument, done: number, total: number) => {
    try {
      const res = await fetch(getApi(`/budgeting/boq-documents/${doc.id}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({ milestone_done: done, milestone_total: total }),
      });
      if (res.ok) {
        await loadDocs();
      } else {
        const err = await readErrorDetail(res);
        setError(err || "Failed to update milestone");
      }
    } catch (e) {
      console.error(e);
      setError("Network error updating milestone");
    }
  };

  const afterImport = async (docId: string, message: string) => {
    setImportInto(null);
    setSearch("");
    setExpandedId(docId);
    setLineSort({ key: "no", dir: "asc" });
    setImportNotice(message);
    await Promise.all([loadDocItems(docId), loadDocs()]);
  };

  const download = async (path: string) => {
    try {
      await downloadWithAuth(path);
    } catch (e) {
      alert(`Download failed (${e instanceof Error ? e.message : "unknown error"}).`);
    }
  };

  // Most BOQs quote one rate. The supply and install columns only earn their
  // space when a line uses them.
  const [lineSort, setLineSort] = useState<SortState>({ key: "no", dir: "asc" });
  // Each line keeps its number from the client's sheet however it is sorted.
  const sortedItems = useMemo(
    () => sortRows(docItems.map((item, i) => ({ item, no: i + 1 })), lineSort, ({ item, no }, key) =>
      key === "item" ? item.item_name : key === "unit" ? item.unit : key === "qty" ? Number(item.quantity)
        : key === "rate" ? effectiveUnitRate(item) : key === "amount" ? amountOf(item) : no),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [docItems, lineSort]
  );
  const hasSplit = docItems.some((i) => Number(i.supply_rate) || Number(i.installation_rate));

  const filteredClients = useMemo(() => {
    if (!clientSearch.trim()) return clients;
    const q = clientSearch.toLowerCase();
    return clients.filter((c) => c.name.toLowerCase().includes(q));
  }, [clients, clientSearch]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Header */}
      <PageHeader
        title="BOQ Documents"
        subtitle={
          <span>
            {docs.length} BOQ document(s) · Total BOQ Value{" "}
            <span className="text-primary font-semibold">
              {fmtINR(docs.reduce((s, d) => s + d.boq_value, 0), currencyDecimalPlaces)}
            </span>
          </span>
        }
      >
        {canEditBoq && (
          <button
            onClick={() => setImportInto(expandedId || (docs.length === 1 ? docs[0].id : ""))}
            disabled={loading}
            className="px-3.5 py-1.5 bg-elevated border border-border-custom text-foreground text-xs font-bold rounded-lg hover:opacity-90 transition-all cursor-pointer disabled:opacity-40"
          >
            Import Excel
          </button>
        )}
        <button
          onClick={() => {
            setShowAdd(true);
            loadClients();
          }}
          className="px-3.5 py-1.5 bg-primary text-white text-xs font-bold rounded-lg hover:opacity-90 transition-all cursor-pointer"
        >
          + BOQ
        </button>
      </PageHeader>

      {/* Search */}
      <div className="px-5 py-3 border-b border-border-custom shrink-0">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search client or BOQ title..."
          className="flex-1 bg-input border border-border-custom rounded-lg px-3 py-1.5 text-xs text-foreground placeholder-muted w-full"
        />
      </div>

      {/* Body */}
      <div className="flex-1 overflow-auto">
        <PageShell width="wide">
          {loading ? (
            <TableSkeleton rows={5} cols={8} />
          ) : error ? (
            <div className="p-10 text-center text-danger text-xs">{error}</div>
          ) : filteredDocs.length === 0 ? (
            <EmptyState
              title="No BOQ documents yet"
              description="Bring in the client's BOQ from Excel, or press + BOQ to make one and type the lines."
              action={canEditBoq ? { label: "Import Excel", onClick: () => setImportInto("") } : undefined}
            />
          ) : (
          <table className="w-full text-xs text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-background">
              <tr className="border-b border-border-custom text-muted font-bold uppercase tracking-wider text-[9px]">
                <th className="py-3 pl-5 pr-2">S.No</th>
                <th className="py-3 px-2">Client Name</th>
                <th className="py-3 px-2">BOQ Title</th>
                <th className="py-3 px-2 text-center">Milestone</th>
                <th className="py-3 px-2 text-right">Physical Progress</th>
                <th className="py-3 px-2 text-right">BOQ Value</th>
                <th className="py-3 px-2 text-right">Billed Value</th>
                <th className="py-3 pr-5"></th>
              </tr>
            </thead>
            <tbody>
              {filteredDocs.map((d, idx) => {
                const open = expandedId === d.id;
                const pct = Math.max(0, Math.min(100, d.physical_progress));
                const milestonePct =
                  d.milestone_total > 0 ? (d.milestone_done / d.milestone_total) * 100 : 0;
                return (
                  <React.Fragment key={d.id}>
                    <tr
                      className="border-b border-border-custom hover:bg-elevated transition-colors cursor-pointer"
                      onClick={() => toggleExpand(d.id)}
                    >
                      <td className="py-3 pl-5 pr-2 font-sans text-muted">{idx + 1}</td>
                      <td className="py-3 px-2 text-foreground font-medium">
                        {d.client_name || <span className="text-muted">—</span>}
                      </td>
                      <td className="py-3 px-2 text-muted">{d.title}</td>
                      <td className="py-3 px-2 text-center">
                        <span className="font-sans text-muted">
                          {d.milestone_done}/{d.milestone_total}
                        </span>
                        <div className="mt-1 h-1 w-16 bg-elevated rounded-full overflow-hidden mx-auto">
                          <div
                            className="h-full bg-warning rounded-full"
                            style={{ width: `${milestonePct}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-2 text-right">
                        <span className="font-sans text-muted font-semibold">
                          {pct.toFixed(1)}%
                        </span>
                        <div className="mt-1 h-1 w-20 bg-elevated rounded-full overflow-hidden ml-auto">
                          <div
                            className={`h-full rounded-full ${
                              pct >= 100 ? "bg-success" : pct > 0 ? "bg-info" : "bg-elevated"
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-2 text-right font-sans text-muted">
                        {fmtINR(d.boq_value, currencyDecimalPlaces)}
                      </td>
                      <td className="py-3 px-2 text-right font-sans font-semibold text-success">
                        {fmtINR(d.billed_value, currencyDecimalPlaces)}
                      </td>
                      <td className="py-3 pr-5 text-center text-muted">
                        {open ? "▾" : "▸"}
                      </td>
                    </tr>

                    {open && (
                      <tr className="border-b border-border-custom bg-elevated">
                        <td colSpan={8} className="px-5 py-4">
                          {/* Milestone on the left, actions on the right above the figures */}
                          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                          <div className="flex items-center gap-3 text-[10px] text-muted">
                            <span>Milestone:</span>
                            <input
                              type="number"
                              min={0}
                              value={d.milestone_done}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) =>
                                updateMilestone(d, Math.max(0, Number(e.target.value) || 0), d.milestone_total)
                              }
                              className="w-14 bg-input border border-border-custom rounded px-2 py-1 text-foreground"
                            />
                            <span>/</span>
                            <input
                              type="number"
                              min={0}
                              value={d.milestone_total}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) =>
                                updateMilestone(d, d.milestone_done, Math.max(0, Number(e.target.value) || 0))
                              }
                              className="w-14 bg-input border border-border-custom rounded px-2 py-1 text-foreground"
                            />
                            <span>· {d.item_count} line item(s)</span>
                          </div>

                          {/* Inline manual entry — D5 (R2-030): typed row POSTs to /boq-documents/{doc_id}/items reusing import validation */}
                          <div className="flex flex-wrap items-center gap-2 sm:ml-auto" onClick={(e) => e.stopPropagation()}>
                            {canEditBoq && (
                              <button type="button" onClick={() => setImportInto(d.id)} className="px-3 py-1.5 bg-primary text-white text-xs font-bold rounded-lg hover:opacity-90">
                                Import Excel
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => { setShowInlineRow((v) => !v); setInlineError(null); }}
                              className="px-3 py-1.5 bg-primary/10 border border-primary/20 text-primary text-xs font-bold rounded-lg hover:bg-primary/20"
                            >
                              {showInlineRow ? "Cancel" : "+ Add Item"}
                            </button>
                            <button type="button" onClick={() => download(`/budgeting/boq-documents/${d.id}/pdf`)} className="px-3 py-1.5 bg-elevated border border-border-custom text-muted text-xs rounded-lg hover:text-foreground">
                              Download PDF
                            </button>
                            <button type="button" onClick={() => download(`/budgeting/boq-documents/${d.id}/excel`)} className="px-3 py-1.5 bg-elevated border border-border-custom text-muted text-xs rounded-lg hover:text-foreground">
                              Export Excel
                            </button>
                          </div>
                          </div>

                          {importNotice && (
                            <div className="mb-3 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success">{importNotice}</div>
                          )}

                          {showInlineRow && (
                            <div className="mb-4 p-3 bg-card border border-border-custom rounded-lg space-y-2" onClick={(e) => e.stopPropagation()}>
                              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2">
                                <input value={inlineDraft.section_name} onChange={(e) => setInlineDraft({ ...inlineDraft, section_name: e.target.value })} placeholder="Section" className="bg-input border border-border-custom rounded-lg px-2 py-1.5 text-xs text-foreground placeholder-muted" />
                                <input value={inlineDraft.item_name} onChange={(e) => setInlineDraft({ ...inlineDraft, item_name: e.target.value })} placeholder="Item name *" className="bg-input border border-border-custom rounded-lg px-2 py-1.5 text-xs text-foreground placeholder-muted" />
                                <input value={inlineDraft.cost_code} onChange={(e) => setInlineDraft({ ...inlineDraft, cost_code: e.target.value })} placeholder="Cost code" className="bg-input border border-border-custom rounded-lg px-2 py-1.5 text-xs text-foreground placeholder-muted" />
                                <UnitInput autoComplete="off" value={inlineDraft.unit} onChange={(e) => setInlineDraft({ ...inlineDraft, unit: e.target.value })} placeholder="Unit (Nos)" className="bg-input border border-border-custom rounded-lg px-2 py-1.5 text-xs text-foreground placeholder-muted" />
                                <input type="number" min="0" step="any" value={inlineDraft.quantity} onChange={(e) => setInlineDraft({ ...inlineDraft, quantity: e.target.value })} placeholder="Qty *" className="bg-input border border-border-custom rounded-lg px-2 py-1.5 text-xs text-foreground placeholder-muted" />
                                <input type="number" min="0" step="any" value={inlineDraft.rate} onChange={(e) => setInlineDraft({ ...inlineDraft, rate: e.target.value })} placeholder="Rate" className="bg-input border border-border-custom rounded-lg px-2 py-1.5 text-xs text-foreground placeholder-muted" />
                                <input type="number" min="0" step="any" value={inlineDraft.supply_rate} onChange={(e) => setInlineDraft({ ...inlineDraft, supply_rate: e.target.value })} placeholder="Supply rate" className="bg-input border border-border-custom rounded-lg px-2 py-1.5 text-xs text-foreground placeholder-muted" />
                                <input type="number" min="0" step="any" value={inlineDraft.installation_rate} onChange={(e) => setInlineDraft({ ...inlineDraft, installation_rate: e.target.value })} placeholder="Install rate" className="bg-input border border-border-custom rounded-lg px-2 py-1.5 text-xs text-foreground placeholder-muted" />
                              </div>
                              <div className="flex items-center gap-2">
                                <button type="button" onClick={() => addInlineItem(d.id)} disabled={inlineSaving} className="px-3 py-1.5 bg-primary text-white text-xs font-bold rounded-lg disabled:opacity-40">
                                  {inlineSaving ? "Saving..." : "Save"}
                                </button>
                                <button type="button" onClick={() => { setShowInlineRow(false); setInlineError(null); resetInlineDraft(); }} className="px-3 py-1.5 bg-elevated border border-border-custom text-muted text-xs rounded-lg">
                                  Cancel
                                </button>
                                {inlineError ? <span className="text-[10px] text-danger">{inlineError}</span> : <span className="text-[10px] text-muted">Many lines? Use Import Excel instead.</span>}
                              </div>
                            </div>
                          )}

                          {/* Line items */}
                          {docItemsLoading ? (
                            <div className="text-[10px] text-muted">Loading items…</div>
                          ) : docItems.length === 0 ? (
                            <div className="text-[10px] text-muted">
                              No items yet. Press Import Excel to bring in the whole sheet, or + Add Item to type them.
                            </div>
                          ) : (
                            <table className="w-full text-[11px] text-left border-collapse">
                              <thead>
                                <tr className="text-muted uppercase tracking-wider text-[9px] border-b border-border-custom">
                                  <SortTh label="No." k="no" sort={lineSort} onSort={setLineSort} className="py-2 pl-1 pr-2 w-12" />
                                  <SortTh label="Item" k="item" sort={lineSort} onSort={setLineSort} className="py-2 px-2" />
                                  <SortTh label="Unit" k="unit" center sort={lineSort} onSort={setLineSort} className="py-2 px-2" />
                                  <SortTh label="Qty" k="qty" right sort={lineSort} onSort={setLineSort} className="py-2 px-2" />
                                  <SortTh label="Rate" k="rate" right sort={lineSort} onSort={setLineSort} className="py-2 px-2" />
                                  {hasSplit && <th className="py-2 px-2 text-right">Supply</th>}
                                  {hasSplit && <th className="py-2 px-2 text-right">Install</th>}
                                  <SortTh label="Amount" k="amount" right sort={lineSort} onSort={setLineSort} className="py-2 px-2" />
                                  {canEditBoq && <th className="py-2 px-2 w-16" />}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-white/[0.03]">
                                {sortedItems.map(({ item: i, no }) => lineEditId === i.id ? (
                                  <tr key={i.id} className="bg-elevated/50">
                                    <td className="py-1.5 pl-1 pr-2 text-muted align-top">{no}</td>
                                    <td className="py-1.5 px-2">
                                      <textarea rows={lineDraft.item_name.length > 120 ? 6 : 2} value={lineDraft.item_name} onChange={(e) => setLineDraft({ ...lineDraft, item_name: e.target.value })}
                                        className="w-full bg-input border border-border-custom rounded px-2 py-1 text-foreground" />
                                    </td>
                                    <td className="py-1.5 px-2">
                                      <input value={lineDraft.unit} onChange={(e) => setLineDraft({ ...lineDraft, unit: e.target.value })}
                                        className="w-16 bg-input border border-border-custom rounded px-2 py-1 text-center text-foreground" />
                                    </td>
                                    <td className="py-1.5 px-2">
                                      <input inputMode="decimal" value={lineDraft.quantity} onChange={(e) => setLineDraft({ ...lineDraft, quantity: e.target.value })}
                                        className="w-24 bg-input border border-border-custom rounded px-2 py-1 text-right text-foreground" />
                                    </td>
                                    <td className="py-1.5 px-2">
                                      <input inputMode="decimal" value={lineDraft.rate} onChange={(e) => setLineDraft({ ...lineDraft, rate: e.target.value })}
                                        className="w-24 bg-input border border-border-custom rounded px-2 py-1 text-right text-foreground" />
                                    </td>
                                    <td colSpan={hasSplit ? 3 : 1} className="py-1.5 px-2 text-right whitespace-nowrap">
                                      <button type="button" disabled={lineBusy} onClick={() => saveLine(d.id, i.id)}
                                        className="px-2.5 py-1 bg-primary text-white rounded text-[10px] font-bold disabled:opacity-50">{lineBusy ? "Saving..." : "Save"}</button>
                                      <button type="button" onClick={() => { setLineEditId(null); setLineError(null); }}
                                        className="ml-1 px-2.5 py-1 bg-elevated border border-border-custom text-muted rounded text-[10px]">Cancel</button>
                                    </td>
                                    <td />
                                  </tr>
                                ) : (
                                  <tr key={i.id} className="align-top">
                                    <td className="py-1.5 pl-1 pr-2 text-muted">{no}</td>
                                    <td className="py-1.5 px-2 text-foreground">
                                      <BoqText text={i.item_name} />
                                      {i.section_name && (
                                        <span className="text-muted ml-1">· {i.section_name}</span>
                                      )}
                                    </td>
                                    <td className="py-1.5 px-2 text-center text-muted">{i.unit}</td>
                                    <td className="py-1.5 px-2 text-right font-sans text-muted">
                                      {Number(i.quantity).toLocaleString("en-IN", { maximumFractionDigits: 4 })}
                                    </td>
                                    <td className="py-1.5 px-2 text-right font-sans text-muted">
                                      {fmtINR(i.rate, currencyDecimalPlaces)}
                                    </td>
                                    {hasSplit && <td className="py-1.5 px-2 text-right font-sans text-muted">
                                      {fmtINR(i.supply_rate, currencyDecimalPlaces)}
                                    </td>}
                                    {hasSplit && <td className="py-1.5 px-2 text-right font-sans text-muted">
                                      {fmtINR(i.installation_rate, currencyDecimalPlaces)}
                                    </td>}
                                    <td className="py-1.5 px-2 text-right font-sans font-semibold text-muted">
                                      {fmtINR(amountOf(i), currencyDecimalPlaces)}
                                    </td>
                                    {canEditBoq && (
                                      <td className="py-1.5 px-2 text-right whitespace-nowrap">
                                        <button type="button" title="Edit line" onClick={() => startLineEdit(i)} className="text-muted hover:text-primary p-0.5">
                                          <Icon name="edit" className="w-3.5 h-3.5" />
                                        </button>
                                        <button type="button" title="Delete line" disabled={lineBusy} onClick={() => deleteLine(d.id, i)} className="text-muted hover:text-danger p-0.5 ml-1 disabled:opacity-40">
                                          <Icon name="trash" className="w-3.5 h-3.5" />
                                        </button>
                                      </td>
                                    )}
                                  </tr>
                                ))}
                              </tbody>
                              <tfoot>
                                <tr className="border-t border-border-custom">
                                  <td colSpan={hasSplit ? 7 : 5} className="py-2 pl-1 font-bold text-foreground">
                                    {lineError && <span className="mr-3 font-normal text-danger">{lineError}</span>}
                                    Total
                                  </td>
                                  <td className="py-2 px-2 text-right font-bold text-foreground font-sans">
                                    {fmtINR(docItems.reduce((s, i) => s + amountOf(i), 0), currencyDecimalPlaces)}
                                  </td>
                                </tr>
                              </tfoot>
                            </table>
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
          )}
        </PageShell>
      </div>

      {importInto !== null && (
        <BoqImportDialog projectId={projectId} docs={docs} initialDocId={importInto} onClose={() => setImportInto(null)} onImported={afterImport} />
      )}

      {/* Add BOQ modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto w-full max-w-md rounded-lg border border-border-custom bg-card p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-foreground">New BOQ Document</h3>
              <button onClick={() => setShowAdd(false)} className="text-muted hover:text-foreground cursor-pointer">
                <Icon name="close" className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={createDoc} className="space-y-4">
              <div>
                <label className="text-xs font-medium text-muted">BOQ Subject (Title)</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. BOQ for Tower A - Finishes"
                  className="mt-1 w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-sm text-foreground placeholder-muted"
                  required
                />
              </div>

              <div>
                <label className="text-xs font-medium text-muted">Client Name</label>
                {!showParty ? (
                  <div className="mt-1 space-y-2">
                    <input
                      value={clientSearch}
                      onChange={(e) => setClientSearch(e.target.value)}
                      placeholder="Search clients..."
                      className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-sm text-foreground placeholder-muted"
                    />
                    <select
                      value={clientId || ""}
                      onChange={(e) => setClientId(e.target.value || null)}
                      className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-sm text-foreground"
                    >
                      <option value="">Select client</option>
                      {filteredClients.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    {filteredClients.length === 0 && (
                      <FieldHint text="No clients registered yet." onAction={() => setShowParty(true)} actionLabel="Add a party" />
                    )}
                    <button
                      type="button"
                      onClick={() => setShowParty(true)}
                      className="text-[11px] text-primary hover:underline"
                    >
                      + Add Party
                    </button>
                  </div>
                ) : (
                  <div className="mt-1 flex gap-2">
                    <input
                      value={partyName}
                      onChange={(e) => setPartyName(e.target.value)}
                      placeholder="New client name"
                      className="flex-1 bg-input border border-border-custom rounded-lg px-3 py-2 text-sm text-foreground placeholder-muted"
                    />
                    <button
                      type="button"
                      onClick={createParty}
                      disabled={savingParty || !partyName.trim()}
                      className="px-3 py-2 bg-primary text-white text-xs font-bold rounded-lg disabled:opacity-40"
                    >
                      {savingParty ? "..." : "Add"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowParty(false)}
                      className="px-3 py-2 bg-elevated text-muted text-xs rounded-lg"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>

              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="text-xs font-medium text-muted">Milestone Done</label>
                  <input
                    type="number"
                    min={0}
                    value={milestoneDone}
                    onChange={(e) => setMilestoneDone(Math.max(0, Number(e.target.value) || 0))}
                    className="mt-1 w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-sm text-foreground"
                  />
                </div>
                <div className="flex-1">
                  <label className="text-xs font-medium text-muted">Milestone Total</label>
                  <input
                    type="number"
                    min={0}
                    value={milestoneTotal}
                    onChange={(e) => setMilestoneTotal(Math.max(0, Number(e.target.value) || 0))}
                    className="mt-1 w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-sm text-foreground"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-medium text-muted">Terms &amp; Conditions</label>
                <textarea
                  value={terms}
                  onChange={(e) => setTerms(e.target.value)}
                  placeholder="Pre-filled from company BOQ Terms; edit as needed"
                  rows={3}
                  className="mt-1 w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-sm text-foreground placeholder-muted"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="px-4 py-2 bg-elevated text-muted text-sm rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingDoc || !title.trim()}
                  className="px-4 py-2 bg-primary text-white text-sm font-bold rounded-lg disabled:opacity-40"
                >
                  {savingDoc ? "Creating..." : "Create BOQ"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}