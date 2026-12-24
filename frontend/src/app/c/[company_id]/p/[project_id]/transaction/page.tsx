"use client";
import Badge, { type BadgeTone } from "@/components/ui/Badge";
import UnitInput from "@/components/UnitInput";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import TermsBox from "@/components/TermsBox";
import { getApi, authHeaders, fmtINR, formatLabel, todayLocalISO, formatDate } from "@/lib/siteflow";
import { readErrorDetail } from "@/lib/api";
import { useCompanySettings } from "@/context/CompanySettingsContext";
import ZatcaInvoicePanel from "@/components/ZatcaInvoicePanel";
import { CustomFieldsSection, useCustomFields } from "@/components/CustomFieldsSection";
import PageShell from "@/components/layout/PageShell";
import PageHeader from "@/components/PageHeader";
import { TableSkeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import Icon from "@/components/marketing/Icon";
import FieldHint from "@/components/ui/FieldHint";
import {
  Bill,
  CANONICAL_TYPE,
  Card,
  CostCode,
  EXPENSE_TYPES,
  Endpoint,
  FinanceTxnRow,
  INVOICE_TYPES_IN,
  Lbl,
  LedgerRow,
  Member,
  Modal,
  Note,
  PRequest,
  REVENUE_TYPES,
  SETTLEMENT_TYPES,
  TAXONOMY,
  TYPE_LABEL,
  TxnType,
  approvalLabel,
  canonicalType,
  isInType,
  typeLabel,
  NewTransactionModal,
} from "@/components/finance/NewTransactionModal";

export default function TransactionPage() {
  const { currencyDecimalPlaces } = useCompanySettings();
  const params = useParams();
  const companyId = params.company_id as string;
  const projectId = params.project_id as string;

  const [bills, setBills] = useState<Bill[]>([]);
  const [debits, setDebits] = useState<Note[]>([]);
  const [credits, setCredits] = useState<Note[]>([]);
  const [requests, setRequests] = useState<PRequest[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [costCodes, setCostCodes] = useState<CostCode[]>([]);
  const [paymentTotals, setPaymentTotals] = useState<{ received: number; paid: number } | null>(null);
  const [feedRows, setFeedRows] = useState<FinanceTxnRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [typeFilter, setTypeFilter] = useState("All");
  const [search, setSearch] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  // Finance's "+ New" menu links here as ?new=<type> to open the form on that type.
  const [startType, setStartType] = useState<string | undefined>(undefined);
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("new");
    if (wanted && TAXONOMY.some((t) => t.key === wanted)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStartType(wanted);
      setAddOpen(true);
    }
  }, []);
  const [zatcaBillId, setZatcaBillId] = useState<string | null>(null);
  const [zatcaEnabled, setZatcaEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const cid = companyId;
      const [bRes, dRes, cRes, rRes, mRes, ccRes, sRes, tRes] = await Promise.all([
        fetch(getApi(`/billing/bills?project_id=${projectId}`), { headers: authHeaders() }),
        fetch(getApi(`/billing/debit-notes?project_id=${projectId}`), { headers: authHeaders() }),
        fetch(getApi(`/billing/credit-notes?project_id=${projectId}`), { headers: authHeaders() }),
        fetch(getApi(`/finance/payment-requests/${cid}`), { headers: authHeaders() }),
        fetch(getApi(`/projects/${projectId}/members`), { headers: authHeaders() }),
        fetch(getApi(`/library/cost-codes/${cid}`), { headers: authHeaders() }),
        fetch(getApi(`/settings/company/${cid}`), { headers: authHeaders() }),
        fetch(getApi(`/finance/transactions/${cid}`), { headers: authHeaders() }),
      ]);
      if (bRes.ok) setBills(await bRes.json());
      if (dRes.ok) setDebits(await dRes.json());
      if (cRes.ok) setCredits(await cRes.json());
      // The payment-request feed is company-wide; keep this project's only.
      if (rRes.ok) setRequests(((await rRes.json()) as PRequest[]).filter((r) => r.project_id === projectId));
      if (mRes.ok) setMembers(await mRes.json());
      if (ccRes.ok) setCostCodes(await ccRes.json());
      if (sRes.ok) {
        // ZATCA is Saudi e-invoicing; a company with an Indian GSTIN never needs it.
        const s = await sRes.json();
        setZatcaEnabled(Boolean(s.is_zatca_enable) && !s.gstin);
      }
      // R2-173: money actually moved lives in the Payment table, which
      // /billing/bills never returns, so a project with large receipts and no
      // settlement-type bill showed a structural ₹0 Total In. Pull the company
      // transaction feed and keep only this project's recorded payments so the
      // cash tiles match what the server reports elsewhere. The feed's rows
      // carry project_id; its aggregates are company-wide so they are not used.
      if (tRes.ok) {
        const body = await tRes.json();
        const rows: FinanceTxnRow[] = Array.isArray(body?.transactions) ? body.transactions : [];
        let received = 0;
        let paid = 0;
        const mine = rows.filter((r) => r.project_id === projectId);
        setFeedRows(mine);
        for (const r of mine) {
          const amt = Number(r.amount) || 0;
          if (r.type === "Payment In") received += amt;
          else if (r.type === "Payment Out") paid += amt;
        }
        setPaymentTotals({ received, paid });
      } else {
        setPaymentTotals(null);
      }
    } catch (e) {
      setError("Failed to load transactions.");
      setPaymentTotals(null);
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [companyId, projectId]);

  useEffect(() => {
    load();
  }, [load]);

  const memberName = useCallback(
    (id: string | undefined) => members.find((m) => m.company_team_id === id || m.user_id === id)?.name || "—",
    [members]
  );
  // A subcontractor billed through a work order is not a project member, so
  // fall back to the party name the finance feed resolved for that bill.
  const feedPartyById = useMemo(() => new Map(feedRows.map((r) => [r.id, r.party])), [feedRows]);
  const billParty = useCallback(
    (b: Bill) => {
      const n = memberName(b.party_company_user_id);
      return n !== "—" ? n : feedPartyById.get(b.id) || "—";
    },
    [memberName, feedPartyById]
  );

  // ── Summary cards: cash heads = settlement vouchers + recorded payments ────
  // R2-490: one classification for every canonical invoice_type, mirroring
  // backend/app/constants.py, with a single declared basis per head. In/Out are
  // cash movements (settlement vouchers plus the Payment records folded in
  // below); D1 R2-021: margin legs are ex-GST subtotals per founder decision,
  // so they reflect true revenue vs cost without pass-through GST. material_transfer
  // / material_return move stock, not money, so they belong to no money head by design.
  const { totalIn, totalOut, sales, expense, balance, margin } = useMemo(() => {
    let totalIn = 0, totalOut = 0, sales = 0, expense = 0;
    for (const b of bills) {
      const t = b.invoice_type;
      // A cancelled bill or voucher moved no money and earned or cost nothing.
      if ((b.status || "").toLowerCase() === "cancelled") continue;

      if (SETTLEMENT_TYPES.includes(t)) {
        const amt = Number(b.total_payable) || 0;
        if (t === "payment_in" || t === "i_received") {
          totalIn += amt;
        } else {
          totalOut += amt;
        }
        continue;
      }
      // D1: margin on ex-GST subtotals, not GST-inclusive total_payable
      const exGst = Number(b.subtotal) || 0;
      if (REVENUE_TYPES.includes(t)) {
        sales += exGst;
      } else if (EXPENSE_TYPES.includes(t)) {
        expense += exGst;
      }
    }
    // R2-173: fold in the recorded payments fetched above. null means the
    // finance feed failed; the tiles then stay voucher-only and a warning is
    // shown instead of presenting an understated total as complete.
    if (paymentTotals) {
      totalIn += paymentTotals.received;
      totalOut += paymentTotals.paid;
    }
    return {
      totalIn,
      totalOut,
      sales,
      expense,
      balance: totalIn - totalOut,
      margin: sales - expense,
    };
  }, [bills, paymentTotals]);

  // ── Unified ledger ─────────────────────────────────────────────────────────
  const ledger: LedgerRow[] = useMemo(() => {
    const rows: LedgerRow[] = [];
    for (const b of bills)
      rows.push({
        id: b.id,
        date: b.invoice_date,
        type: b.invoice_type,
        party: billParty(b),
        amount: Number(b.total_payable) || 0,
        direction: isInType(b.invoice_type) ? "in" : "out",
        kind: "Bill",
        ref: b.invoice_number,
        status: b.status,
      });
    for (const n of debits)
      rows.push({ id: n.id, date: n.created_at, type: "debit_note", party: memberName(n.party_company_user_id), amount: Number(n.total_amount) || 0, direction: "in", kind: "Debit Note", ref: n.reference_number || "—", status: approvalLabel(n.approval_flag) });
    for (const n of credits)
      rows.push({ id: n.id, date: n.created_at, type: "credit_note", party: memberName(n.party_company_user_id), amount: Number(n.total_amount) || 0, direction: "out", kind: "Credit Note", ref: n.reference_number || "—", status: approvalLabel(n.approval_flag) });
    for (const r of requests)
      rows.push({ id: r.id, date: r.created_at, type: TAXONOMY.some((t) => t.key === r.request_type) ? r.request_type : "payment_request", party: r.party_name || memberName(r.party_company_user_id), amount: Number(r.amount) || 0, direction: "out", kind: "Payment Request", ref: "—", status: r.approval_status });
    // Recorded payments: they fed the cash tiles but were never listed.
    for (const r of feedRows) {
      if (r.type !== "Payment In" && r.type !== "Payment Out") continue;
      const inbound = r.type === "Payment In";
      rows.push({ id: r.id, date: r.date, type: inbound ? "payment_in" : "payment_out", party: r.party || "—", amount: Number(r.amount) || 0, direction: inbound ? "in" : "out", kind: "Payment", ref: r.ref || "—", status: approvalLabel(r.status) });
    }
    return rows.sort((a, b) => (a.date < b.date ? 1 : -1));
  }, [bills, debits, credits, requests, memberName, billParty, feedRows]);

  const filtered = ledger.filter((r) => {
    if (typeFilter !== "All" && r.type !== canonicalType(typeFilter)) return false;
    if (search) {
      const q = search.toLowerCase();
      if (!r.party.toLowerCase().includes(q) && !r.ref.toLowerCase().includes(q) && !r.type.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const handleCancelTransaction = async (r: { kind: string; id: string; type: string }) => {
    if (!confirm(`Are you sure you want to cancel this ${r.kind}?`)) return;
    try {
      let url = "";
      if (r.kind === "Debit Note") {
        url = getApi(`/billing/debit-notes/${r.id}/cancel`);
      } else if (r.kind === "Credit Note") {
        url = getApi(`/billing/credit-notes/${r.id}/cancel`);
      } else if (r.kind === "Bill") {
        url = getApi(`/billing/bills/${r.id}/cancel`);
      } else {
        return;
      }
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
      });
      if (res.ok) {
        load();
      } else {
        const err = await readErrorDetail(res);
        alert(err || "Action failed");
      }
    } catch (e) {
      console.error(e);
      alert("Action failed");
    }
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <PageHeader
        title="Project Transactions"
        subtitle="Balance, margin & the full transaction taxonomy for this project."
      >
        <button
          onClick={() => setAddOpen(true)}
          className="rounded-md bg-primary px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
        >
          + Add Transaction
        </button>
      </PageHeader>
      <div className="flex-1 overflow-y-auto">
        <PageShell width="wide">

      {/* Summary cards */}
      {/* R2-490: the In/Out tiles are labelled as cash deliberately - they count
          settlement vouchers and recorded payments, not every accrual row the
          ledger below shows, and the label must not claim otherwise. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card label="Total In (Cash Received)" value={fmtINR(totalIn, currencyDecimalPlaces)} tone="emerald" />
        <Card label="Total Out (Cash Paid)" value={fmtINR(totalOut, currencyDecimalPlaces)} />
        <Card label="Project Balance (In − Out)" value={fmtINR(balance, currencyDecimalPlaces)} tone={balance >= 0 ? "emerald" : "rose"} />
        <Card label="Margin (Sales − Expense, ex-GST)" value={fmtINR(margin, currencyDecimalPlaces)} tone={margin >= 0 ? "emerald" : "rose"} />
      </div>

      {/* R2-173: never present voucher-only cash tiles as if they were complete */}
      {!loading && !paymentTotals && (
        <div className="rounded-md border border-warning/40 bg-warning/10 px-4 py-2 text-sm text-warning">
          Recorded payments could not be loaded, so Total In / Total Out cover settlement vouchers only and may understate actual cash moved.
        </div>
      )}

      {error && <div className="rounded-md border border-danger/40 bg-danger/10 px-4 py-2 text-sm text-danger">{error}</div>}

      {/* Taxonomy filter + search */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => setTypeFilter("All")}
          className={`rounded-lg px-3 py-1.5 text-xs font-semibold border transition-all cursor-pointer ${typeFilter === "All" ? "bg-elevated text-foreground border-border-custom" : "border-border-custom bg-card text-muted hover:bg-elevated/40 hover:text-foreground"}`}
        >
          All
        </button>
        {TAXONOMY.map((t) => (
          <button
            key={t.key}
            onClick={() => setTypeFilter(t.key)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold border transition-all cursor-pointer ${typeFilter === t.key ? "bg-elevated text-foreground border-border-custom" : "border-border-custom bg-card text-muted hover:bg-elevated/40 hover:text-foreground"}`}
          >
            {t.label}
          </button>
        ))}
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search party / ref / type"
          className="ml-auto min-w-[200px] flex-1 rounded-md border border-border-custom bg-card px-3 py-2 text-sm text-foreground"
        />
      </div>

      {/* Ledger table */}
      <div className="rounded-lg border border-border-custom overflow-hidden bg-card">
        <table className="w-full text-sm">
          <thead className="bg-elevated text-muted">
            <tr>
              <th className="text-left px-4 py-3 font-medium">Date</th>
              <th className="text-left px-4 py-3 font-medium">Type</th>
              <th className="text-left px-4 py-3 font-medium">Party</th>
              <th className="text-left px-4 py-3 font-medium">Ref</th>
              <th className="text-right px-4 py-3 font-medium">Amount</th>
              <th className="text-left px-4 py-3 font-medium">Status</th>
              {zatcaEnabled && <th className="text-left px-4 py-3 font-medium">ZATCA</th>}
              <th className="text-center px-4 py-3 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={zatcaEnabled ? 8 : 7} className="p-4">
                  <TableSkeleton rows={5} cols={7} />
                </td>
              </tr>
            )}
            {!loading && filtered.length === 0 && (
              <tr>
                <td colSpan={zatcaEnabled ? 8 : 7} className="p-8">
                  <EmptyState
                    title="No transactions found"
                    description="No transactions match this filter. Add a transaction to track project ledger activity."
                    action={{ label: "+ Add Transaction", onClick: () => setAddOpen(true) }}
                  />
                </td>
              </tr>
            )}
            {!loading && filtered.map((r) => (
              <tr key={`${r.kind}-${r.id}`} className="border-t border-border-custom hover:bg-elevated/50">
                <td className="px-4 py-3 text-muted whitespace-nowrap">{r.date ? formatDate(r.date) : "—"}</td>
                <td className="px-4 py-3">
                  <Badge tone="primary">{typeLabel(r.type)}</Badge>
                </td>
                <td className="px-4 py-3 text-foreground">{r.party}</td>
                <td className="px-4 py-3 text-muted">{r.ref}</td>
                <td className={`px-4 py-3 text-right font-medium ${r.direction === "in" ? "text-success" : "text-danger"}`}>
                  {r.direction === "in" ? "+" : "−"}
                  {fmtINR(r.amount, currencyDecimalPlaces)}
                </td>
                <td className="px-4 py-3 text-muted">{formatLabel(r.status)}</td>
                {zatcaEnabled && (
                  <td className="px-4 py-3">
                    {r.kind === "Bill" && r.type === "sale" ? (
                      <button
                        type="button"
                        onClick={() => setZatcaBillId(r.id)}
                        className="rounded-md border border-border-custom px-2 py-1 text-xs text-muted hover:border-primary hover:text-foreground"
                      >
                        ZATCA
                      </button>
                    ) : null}
                  </td>
                )}
                <td className="px-4 py-3 text-center">
                  {r.status !== "Cancelled" && r.status !== "cancelled" && ["Debit Note", "Credit Note", "Bill"].includes(r.kind) && (
                    <button
                      type="button"
                      onClick={() => handleCancelTransaction(r)}
                      className="rounded border border-danger/30 bg-danger/10 px-2 py-0.5 text-xs font-bold text-danger hover:bg-danger/20 cursor-pointer"
                      title={`Cancel ${r.kind}`}
                    >
                      Cancel
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {addOpen && (
        <NewTransactionModal
          initialType={startType}
          companyId={companyId}
          projectId={projectId}
          members={members}
          onMembersChanged={setMembers}
          costCodes={costCodes}
          bills={bills}
          onClose={() => setAddOpen(false)}
          onCreated={() => { setAddOpen(false); load(); }}
        />
      )}

      {zatcaBillId && (
        <Modal title="ZATCA E-Invoice" onClose={() => setZatcaBillId(null)}>
          <ZatcaInvoicePanel
            billId={zatcaBillId}
            companyId={companyId}
            onClose={() => setZatcaBillId(null)}
          />
        </Modal>
      )}
      </PageShell>
      </div>
    </div>
  );
}
