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

// ── Transaction taxonomy (exact list from build spec) ────────────────────────
type Endpoint = "bill" | "debit" | "credit" | "request" | "payment";
type TxnType = {
  key: string;
  label: string;
  endpoint: Endpoint;
  direction: "in" | "out";
  paymentMode?: boolean; // Payment In / Payment Out → Cash/Bank/Cheque conditional fields
};

const INVOICE_TYPES_IN = ["payment_in", "sales_invoice", "material_sales", "i_received", "sale", "material_sale"];

const REVENUE_TYPES = ["sale", "material_sale"];
const EXPENSE_TYPES = ["purchase", "subcon", "expense", "equipment"];
const SETTLEMENT_TYPES = ["payment_in", "payment_out", "i_paid", "i_received"];

const TAXONOMY: TxnType[] = [
  // Recorded as real payments so they settle the party's approved bills and
  // move the party balance. A bill-shaped voucher did neither.
  { key: "payment_in", label: "Payment In", endpoint: "payment", direction: "in", paymentMode: true },
  { key: "payment_out", label: "Payment Out", endpoint: "payment", direction: "out", paymentMode: true },
  // A debit note to a supplier cuts what we owe (in our favour); a credit
  // note to a client cuts what they owe us. The signs were the other way.
  { key: "debit_note", label: "Debit Note", endpoint: "debit", direction: "in" },
  { key: "credit_note", label: "Credit Note", endpoint: "credit", direction: "out" },
  { key: "party_to_party_payment", label: "Party-to-Party Payment", endpoint: "request", direction: "out" },
  { key: "sales_invoice", label: "Sales Invoice", endpoint: "bill", direction: "in" },
  { key: "material_sales", label: "Material Sales", endpoint: "bill", direction: "in" },
  { key: "material_purchase", label: "Material Purchase", endpoint: "bill", direction: "out" },
  // Goods sent back to a supplier are a debit note against that supplier.
  { key: "material_return", label: "Material Return", endpoint: "debit", direction: "in" },
  { key: "material_transfer", label: "Material Transfer", endpoint: "bill", direction: "out" },
  { key: "other_expense", label: "Other Expense", endpoint: "bill", direction: "out" },
  { key: "equipment_expense", label: "Equipment Expense", endpoint: "bill", direction: "out" },
  { key: "i_paid", label: "I Paid", endpoint: "bill", direction: "out" },
  { key: "i_received", label: "I Received", endpoint: "bill", direction: "in" },
  { key: "payment_request", label: "Payment Request", endpoint: "request", direction: "out" },
];

const isInType = (t: string) => INVOICE_TYPES_IN.includes(t);

// Payments and notes carry an approval state, not a paid state. A bare
// "Pending" on money already paid read as if it had not gone out.
function approvalLabel(flag?: string | null): string {
  const f = (flag || "").toLowerCase();
  if (f === "approved" || f === "auto_approved") return "Approved";
  if (f === "cancelled") return "Cancelled";
  if (f === "rejected") return "Rejected";
  if (f.startsWith("pending")) return "Awaiting approval";
  return flag || "—";
}

// Taxonomy key -> the invoice_type the backend stores. The filter tabs are
// taxonomy keys, so comparing them to stored types directly matched nothing for
// Sales Invoice, Material Sales, Material Purchase, Other Expense and Equipment.
const CANONICAL_TYPE: Record<string, string> = {
  sales_invoice: "sale",
  material_sales: "material_sale",
  material_purchase: "purchase",
  other_expense: "expense",
  equipment_expense: "equipment",
};
const canonicalType = (key: string) => CANONICAL_TYPE[key] || key;

// Stored type -> what the Type column shows.
const TYPE_LABEL: Record<string, string> = {
  ...Object.fromEntries(TAXONOMY.map((t) => [canonicalType(t.key), t.label])),
  subcon: "Subcontractor Bill",
};
const typeLabel = (t: string) => TYPE_LABEL[t] || t.replace(/_/g, " ");

// ── Backend shapes ───────────────────────────────────────────────────────────
type Bill = {
  id: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string | null;
  invoice_type: string;
  status: string;
  party_company_user_id: string;
  subtotal: number;
  gst_amount: number;
  total_payable: number;
  paid_amount: number;
  approval_flag: string;
  deductions: { deduction_type: string; amount: number }[];
};
type Note = {
  id: string;
  party_company_user_id: string;
  notes: string | null;
  total_amount: number;
  reference_number: string | null;
  approval_flag?: string | null;
  created_at: string;
};
type PRequest = {
  id: string;
  project_id?: string | null;
  party_company_user_id: string;
  party_name?: string | null;
  amount: number;
  details: string | null;
  status: string;
  due_date: string | null;
  approval_status: string;
  request_type: string;
  created_at: string;
};
type Member = { company_team_id: string; user_id: string | null; name: string; role: string | null; party_type?: string | null; gstin?: string | null; billing_address?: string | null };
type CostCode = { id: string; code: string; name: string };
type FinanceTxnRow = {
  id: string;
  date: string;
  type: string;
  party: string;
  status: string;
  ref: string;
  amount: number;
  project_id: string | null;
};

type LedgerRow = {
  id: string;
  date: string;
  type: string;
  party: string;
  amount: number;
  direction: "in" | "out";
  kind: string;
  ref: string;
  status: string;
};

function Card({ label, value, tone }: { label: string; value: string; tone?: "emerald" | "rose" }) {
  const color = tone === "emerald" ? "text-success" : tone === "rose" ? "text-danger" : "text-foreground";
  return (
    <div className="rounded-xl border border-border-custom bg-card p-5 shadow-sm">
      <div className="text-xs font-medium text-muted">{label}</div>
      <div className={`mt-2 text-2xl font-bold tracking-tight tabular-nums ${color}`}>{value}</div>
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto">
      <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto my-8 w-full max-w-2xl rounded-lg border border-border-custom bg-card p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold text-foreground">{title}</h3>
          <button onClick={onClose} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Lbl({ children }: { children: React.ReactNode }) {
  return <div className="mb-1 text-xs font-medium text-muted">{children}</div>;
}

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
      if (sRes.ok) setZatcaEnabled(Boolean((await sRes.json()).is_zatca_enable));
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

// ── New Transaction modal (full taxonomy + shared sub-entities) ──────────────
function NewTransactionModal({
  companyId, projectId, members, onMembersChanged, costCodes, bills = [], onClose, onCreated, initialType,
}: {
  onMembersChanged: (m: Member[]) => void;
  initialType?: string;
  companyId: string;
  projectId: string;
  members: Member[];
  costCodes: CostCode[];
  bills?: Bill[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const { currencyDecimalPlaces } = useCompanySettings();
  const [typeKey, setTypeKey] = useState<string>(
    initialType && TAXONOMY.some((t) => t.key === initialType) ? initialType : TAXONOMY[0].key,
  );
  const cfg = TAXONOMY.find((t) => t.key === typeKey)!;
  const isSalesInvoice = cfg.key === "sales_invoice";
  // A bill we raise on the client (as against one a supplier raises on us).
  const isClientBill = cfg.key === "sales_invoice" || cfg.key === "material_sales";
  // Offer only the parties that fit this transaction: a client bill or credit
  // note is billed to a Client; a supplier bill or debit note is from a
  // Supplier/Subcontractor. Staff rows (no party_type) and all parties stay
  // available as a fallback when nothing matches, so no valid party is hidden.
  const wantPartyTypes: string[] | null =
    isClientBill || cfg.endpoint === "credit"
      ? ["Client"]
      : cfg.endpoint === "debit" || (cfg.endpoint === "bill" && !isClientBill)
        ? ["Supplier", "Subcontractor"]
        : null;
  // R2-211: settlement types are cash movements, not taxable supplies — the
  // GST field is hidden and gst_pct forced to 0 for them.
  const isSettlement = cfg.endpoint === "bill" && SETTLEMENT_TYPES.includes(cfg.key);

  // R2-763: dynamically label the auxiliary text input so a payment request's
  // purpose is labelled Details and debit/credit notes are labelled Notes,
  // instead of misleadingly labelling all branches as Ship To addressing.
  const addressingLabel =
    cfg.endpoint === "bill"
      ? "Ship To (addressing)"
      : cfg.endpoint === "debit"
      ? "Notes (Debit Note remarks)"
      : cfg.endpoint === "credit"
      ? "Notes (Credit Note remarks)"
      : cfg.endpoint === "payment"
      ? "Notes"
      : "Details / Purpose";

  const addressingPlaceholder =
    cfg.endpoint === "bill"
      ? "Optional ship-to address"
      : cfg.endpoint === "debit"
      ? "Optional notes / reason for debit note"
      : cfg.endpoint === "credit"
      ? "Optional notes / reason for credit note"
      : cfg.endpoint === "payment"
      ? "Optional, for example which bill this is for"
      : "Purpose of payment request / details";

  // Custom Fields (Settings → Custom Fields, entity_type="invoice") — only surfaced
  // for the Sales Invoice transaction type, which is the entity this framework is wired to.
  const customFields = useCustomFields(companyId, "invoice");

  const [partyId, setPartyId] = useState("");
  // Parties offered in the Bill-To / party picker, narrowed to the types that
  // fit this transaction (see wantPartyTypes), with the selected party kept
  // and a fallback to all members so none is ever hidden.
  const clientOnly = isClientBill || cfg.endpoint === "credit";
  const partyOptions = (() => {
    if (!wantPartyTypes) return members;
    const want = wantPartyTypes.map((t) => t.toLowerCase());
    const filtered = members.filter((m) => m.party_type && want.includes(m.party_type.trim().toLowerCase()));
    // A bill or credit note to the client may only go to a Client: no
    // fallback to staff or suppliers (VCPL flagged this three times).
    if (clientOnly) return filtered;
    const sel = members.find((m) => m.company_team_id === partyId);
    if (sel && !filtered.some((m) => m.company_team_id === sel.company_team_id)) filtered.push(sel);
    return filtered.length ? filtered : members;
  })();
  // Company clients not yet on this project (e.g. the ones imported from
  // Tally). Picking one adds it to the project, so it can be billed at once.
  const [companyClients, setCompanyClients] = useState<{ id: string; name: string }[]>([]);
  const [attachingClient, setAttachingClient] = useState(false);
  useEffect(() => {
    if (!clientOnly || !companyId) return;
    fetch(getApi(`/library/parties/${companyId}?party_type=Client&limit=500`), { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => setCompanyClients(Array.isArray(d) ? d.map((p: { id: string; name: string }) => ({ id: p.id, name: p.name })) : []))
      .catch(() => setCompanyClients([]));
  }, [clientOnly, companyId]);
  const onProjectNames = new Set(partyOptions.map((m) => (m.name || "").trim().toLowerCase()));
  const otherClients = companyClients.filter((c) => !onProjectNames.has((c.name || "").trim().toLowerCase()));
  const pickParty = async (value: string) => {
    if (!value.startsWith("lib:")) { setPartyId(value); return; }
    setAttachingClient(true);
    try {
      const res = await fetch(getApi(`/projects/${projectId}/parties`), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({ party_id: value.slice(4) }),
      });
      if (!res.ok) { alert("Could not add this client to the project. Please try again."); return; }
      const d = await res.json();
      const mRes = await fetch(getApi(`/projects/${projectId}/members`), { headers: authHeaders() });
      if (mRes.ok) onMembersChanged(await mRes.json());
      setPartyId(d.company_team_id || "");
    } catch {
      alert("Could not add this client to the project. Please try again.");
    } finally {
      setAttachingClient(false);
    }
  };
  useEffect(() => {
    if (clientOnly && partyId && !attachingClient && !partyOptions.some((m) => m.company_team_id === partyId)) setPartyId("");
  }, [clientOnly, partyId, partyOptions, attachingClient]);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [date, setDate] = useState(todayLocalISO());
  const [dueDate, setDueDate] = useState("");
  const [gstPct, setGstPct] = useState("18");
  const [preTax, setPreTax] = useState(false);
  const [shipTo, setShipTo] = useState("");
  const [billTerms, setBillTerms] = useState("");
  // Site address, used to prefill Ship To on a client bill (delivery goes to the site).
  const [siteAddress, setSiteAddress] = useState("");
  useEffect(() => {
    let alive = true;
    fetch(getApi(`/projects/${projectId}`), { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => {
        if (!alive || !p) return;
        const line = [p.address, p.city, p.state].filter((x: unknown) => typeof x === "string" && x.trim()).join(", ");
        setSiteAddress(line);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [projectId]);
  const [shipToTouched, setShipToTouched] = useState(false);
  useEffect(() => {
    if (isClientBill && !shipToTouched && siteAddress) setShipTo(siteAddress);
  }, [isClientBill, shipToTouched, siteAddress]);

  // Debit / Credit note fields
  const [billId, setBillId] = useState("");
  const [debitWorkAmount, setDebitWorkAmount] = useState("");
  const [debitGstAmount, setDebitGstAmount] = useState("");
  const [creditAmount, setCreditAmount] = useState("");

  // Add Item rows (subtotal calculator; cost code from library)
  // R2-747: HSN/SAC is mandatory per line on a tax invoice (Rule 46, CGST
  // Rules) and the backend now rejects a revenue invoice without it, so the
  // editor has to be able to supply it rather than leaving the user blocked.
  // A bill starts with one empty line: an empty list made every bill a
  // "+ Add line" click before anything could be typed.
  const [items, setItems] = useState<{ desc: string; hsn: string; costCodeId: string; unit: string; qty: string; rate: string }[]>([
    { desc: "", hsn: "", costCodeId: "", unit: "", qty: "", rate: "" },
  ]);
  // Deduction rows
  const [deductions, setDeductions] = useState<{ type: string; mode: "amount" | "percent"; value: string; notes: string }[]>([]);
  const [retentionPct, setRetentionPct] = useState("");

  // Payment mode (Cash / Bank / Cheque) for Payment In / Out
  const [payMode, setPayMode] = useState<"Cash" | "Bank" | "Cheque">("Cash");
  const [bankName, setBankName] = useState("");
  // Company bank accounts: a bank or cheque payment names one so its balance
  // moves. The free-text bank name alone never touched any balance.
  const [bankAccounts, setBankAccounts] = useState<{ id: string; bank_name: string; account_number: string | null }[]>([]);
  const [accountId, setAccountId] = useState("");
  useEffect(() => {
    if (!cfg.paymentMode || cfg.endpoint !== "payment") return;
    fetch(getApi(`/finance/accounts/${companyId}`), { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => {
        const list = Array.isArray(rows) ? rows : [];
        setBankAccounts(list);
        if (list.length === 1) setAccountId(String(list[0].id));
      })
      .catch(() => setBankAccounts([]));
  }, [companyId, cfg.paymentMode, cfg.endpoint]);
  const [txnRef, setTxnRef] = useState("");
  const [chequeNo, setChequeNo] = useState("");
  const [payAmount, setPayAmount] = useState("");

  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // BOQ linkage (for Billed Value on the BOQ tab)
  const [boqDocId, setBoqDocId] = useState("");
  const [boqDocs, setBoqDocs] = useState<{ id: string; title: string; client_name: string | null }[]>([]);
  useEffect(() => {
    let alive = true;
    fetch(getApi(`/budgeting/boq-documents?project_id=${projectId}`), { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => { if (alive) setBoqDocs(d); })
      .catch(() => {});
    return () => { alive = false; };
  }, [projectId]);

  const subtotal = useMemo(
    () => items.reduce((s, it) => s + (parseFloat(it.qty) || 0) * (parseFloat(it.rate) || 0), 0),
    [items]
  );

  const addItem = () => setItems((s) => [...s, { desc: "", hsn: "", costCodeId: "", unit: "", qty: "", rate: "" }]);
  const addDeduction = () => setDeductions((s) => [...s, { type: "TDS", mode: "percent", value: "", notes: "" }]);

  const selectedMember = members.find((m) => m.company_team_id === partyId || m.user_id === partyId);

  const submit = async () => {
    setErr(null);
    if (!partyId) { setErr("Select a party."); return; }
    if (!invoiceNumber && cfg.endpoint === "bill") { setErr("Invoice / reference number is required."); return; }
    if (subtotal <= 0 && cfg.endpoint === "bill") { setErr("Add at least one line item with qty × rate > 0."); return; }
    if (cfg.endpoint === "payment" && !((parseFloat(payAmount) || 0) > 0)) { setErr("Enter the amount paid."); return; }
    if (isSalesInvoice) {
      const cfError = customFields.validate();
      if (cfError) { setErr(cfError); return; }
    }

    setSaving(true);
    try {
      const cid = companyId;
      const member = members.find((m) => m.company_team_id === partyId || m.user_id === partyId);
      if (!member) throw new Error("Party not found");
      const dt = `${date}T00:00:00`;
      const due = dueDate ? `${dueDate}T00:00:00` : null;

      const itemsJson = JSON.stringify(
        items.map((it) => {
          const cc = costCodes.find((c) => c.id === it.costCodeId);
          return {
            desc: it.desc,
            // R2-747: carried into the invoice so the HSN/SAC column is not
            // structurally blank.
            hsn_sac: it.hsn || "",
            cost_code_id: it.costCodeId || null,
            cost_code_name: cc ? `${cc.code} · ${cc.name}` : null,
            unit: it.unit || null,
            qty: parseFloat(it.qty) || 0,
            rate: parseFloat(it.rate) || 0,
            amount: (parseFloat(it.qty) || 0) * (parseFloat(it.rate) || 0),
          };
        })
      );

      const dedPayload = deductions
        .filter((d) => d.value)
        .map((d) => ({
          deduction_type: d.type,
          amount: d.mode === "amount" ? parseFloat(d.value) : 0,
          percentage: d.mode === "percent" ? parseFloat(d.value) : null,
          notes: d.notes || null,
        }));
      if (retentionPct) {
        const rp = parseFloat(retentionPct);
        if (!isNaN(rp) && rp > 0) dedPayload.push({ deduction_type: "Retention", amount: 0, percentage: rp, notes: "Auto retention" });
      }

      let res: Response;
      if (cfg.endpoint === "payment") {
        const ref = (payMode === "Cheque" ? chequeNo : payMode === "Bank" ? txnRef : "") || invoiceNumber;
        if (payMode !== "Cash" && bankAccounts.length > 0 && !accountId) {
          setErr(`Pick the bank account the money ${cfg.direction === "in" ? "went into" : "came from"}.`);
          setSaving(false);
          return;
        }
        const acct = bankAccounts.find((a) => String(a.id) === accountId);
        res = await fetch(getApi(`/finance/payments`), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
          body: JSON.stringify({
            company_id: cid,
            project_id: projectId,
            party_company_user_id: member.company_team_id,
            payment_type: cfg.direction,
            amount: parseFloat(payAmount),
            payment_method: payMode,
            reference_number: ref.trim() || null,
            description: [payMode !== "Cash" && !acct && bankName ? bankName : "", shipTo].filter(Boolean).join(". ") || null,
            account_id: payMode !== "Cash" && acct ? acct.id : null,
            payment_date: dt,
          }),
        });
      } else if (cfg.endpoint === "bill") {
        const canonicalType = {
          sales_invoice: "sale",
          material_sales: "material_sale",
          material_purchase: "purchase",
          other_expense: "expense",
          equipment_expense: "equipment",
          payment_in: "payment_in",
          payment_out: "payment_out",
          i_paid: "i_paid",
          i_received: "i_received",
          material_transfer: "material_transfer",
          material_return: "material_return",
        }[cfg.key] || cfg.key;

        res = await fetch(getApi(`/billing/bills`), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
          body: JSON.stringify({
            company_id: cid,
            project_id: projectId,
            party_company_user_id: member.company_team_id,
            invoice_number: invoiceNumber,
            invoice_date: dt,
            due_date: due,
            invoice_type: canonicalType,
            subtotal: subtotal,
            gst_pct: isSettlement ? 0 : parseFloat(gstPct) || 0,
            deductions: dedPayload,
            pre_tax_deductions: preTax,
            items_json: itemsJson,
            payment_mode: cfg.paymentMode ? payMode : null,
            payment_bank_name: cfg.paymentMode && payMode !== "Cash" ? bankName || null : null,
            payment_ref: cfg.paymentMode
              ? payMode === "Cheque"
                ? chequeNo || null
                : payMode === "Bank"
                ? txnRef || null
                : null
              : null,
            ship_to: isClientBill ? shipTo || null : null,
            boq_document_id: isClientBill ? boqDocId || null : null,
            terms: isClientBill ? billTerms.trim() || null : undefined,
            custom_fields: isSalesInvoice ? customFields.toPayload() : [],
          }),
        });
      } else if (cfg.endpoint === "debit") {
        const wAmt = parseFloat(debitWorkAmount) || 0;
        const gAmt = parseFloat(debitGstAmount) || 0;
        const tAmt = wAmt + gAmt;
        if (tAmt <= 0) { setErr("Please specify a valid work amount or GST amount for debit note."); setSaving(false); return; }
        res = await fetch(getApi(`/billing/debit-notes`), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
          body: JSON.stringify({
            project_id: projectId,
            company_id: cid,
            party_company_user_id: member.company_team_id,
            notes: shipTo || null,
            work_amount: wAmt,
            gst_amount: gAmt,
            total_amount: tAmt,
            bill_id: billId || null,
            reference_number: invoiceNumber || null,
          }),
        });
      } else if (cfg.endpoint === "credit") {
        const tAmt = parseFloat(creditAmount) || subtotal || 0;
        if (tAmt <= 0) { setErr("Please specify a valid credit note amount."); setSaving(false); return; }
        res = await fetch(getApi(`/billing/credit-notes`), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
          body: JSON.stringify({
            project_id: projectId,
            company_id: cid,
            party_company_user_id: member.company_team_id,
            notes: shipTo || null,
            total_amount: tAmt,
            bill_id: billId || null,
            reference_number: invoiceNumber || null,
          }),
        });
      } else {
        res = await fetch(getApi(`/finance/payment-requests/${cid}`), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
          body: JSON.stringify({
            project_id: projectId,
            party_company_user_id: member.user_id,
            amount: subtotal,
            details: shipTo || null,
            due_date: due,
            request_type: cfg.key,
            approval_status: "Pending",
          }),
        });
      }

      if (res.ok) onCreated();
      else {
        setErr((await readErrorDetail(res)) || "Could not save. Please try again.");
      }
    } catch (e: any) {
      setErr(e?.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={`Add ${cfg.label}`} onClose={onClose}>
      {/* Type selector */}
      <Lbl>Transaction Type</Lbl>
      <select
        value={typeKey}
        onChange={(e) => setTypeKey(e.target.value)}
        className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground mb-3"
      >
        {TAXONOMY.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
      </select>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="col-span-2">
          <Lbl>{cfg.endpoint === "payment" ? (cfg.direction === "in" ? "Received From" : "Paid To") : cfg.endpoint === "debit" ? "Supplier or subcontractor" : cfg.endpoint === "credit" ? "Client" : cfg.direction === "out" ? "Party (Bill From)" : "Party (Bill To)"}</Lbl>
          <select value={partyId} disabled={attachingClient} onChange={(e) => pickParty(e.target.value)} className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground">
            <option value="">{attachingClient ? "Adding client to this project..." : clientOnly ? "Select client" : "Select party"}</option>
            {clientOnly && otherClients.length > 0 ? (
              <>
                {partyOptions.length > 0 && (
                  <optgroup label="Clients on this project">
                    {partyOptions.map((m) => <option key={m.company_team_id} value={m.company_team_id}>{m.name}</option>)}
                  </optgroup>
                )}
                <optgroup label="Other company clients (added to this project when picked)">
                  {otherClients.map((c) => <option key={c.id} value={`lib:${c.id}`}>{c.name}</option>)}
                </optgroup>
              </>
            ) : (
              partyOptions.map((m) => (
                <option key={m.company_team_id} value={m.company_team_id}>{m.name}{m.party_type ? ` — ${m.party_type}` : m.role ? ` (${m.role})` : ""}</option>
              ))
            )}
          </select>
          {cfg.endpoint === "payment" && partyId && (() => {
            const want = cfg.direction === "in" ? REVENUE_TYPES : EXPENSE_TYPES;
            const open = bills.filter((b) =>
              b.party_company_user_id === partyId && want.includes(b.invoice_type)
              && (b.status || "").toLowerCase() !== "cancelled" && (b.approval_flag || "").toLowerCase() === "approved"
              && Number(b.total_payable || 0) - Number(b.paid_amount || 0) > 0.005);
            const due = open.reduce((a, b) => a + Number(b.total_payable || 0) - Number(b.paid_amount || 0), 0);
            return (
              <div className="mt-1 flex items-center gap-2 text-[11px] text-muted">
                {open.length > 0 ? (
                  <>
                    <span>{cfg.direction === "in" ? "They still owe" : "Still to pay them"} {fmtINR(due)} on {open.length} approved bill{open.length === 1 ? "" : "s"} at this site.</span>
                    {!payAmount && <button type="button" onClick={() => setPayAmount(String(Math.round(due * 100) / 100))} className="text-primary hover:underline cursor-pointer">Use this amount</button>}
                  </>
                ) : (
                  <span>No approved bill is open for them at this site, so this is held as an advance.</span>
                )}
              </div>
            );
          })()}
          {clientOnly && partyOptions.length === 0 && otherClients.length === 0 && (
            <FieldHint text="No client on this project yet. Add the client (party type Client) on the Party tab to bill them." href={`/c/${companyId}/p/${projectId}/party`} linkLabel="Go to Party" />
          )}
          {members.length === 0 && (
            <FieldHint text="No parties on this project yet. Add suppliers, subcontractors and clients on the Party tab." href={`/c/${companyId}/p/${projectId}/party`} linkLabel="Go to Party" />
          )}
        </div>

        {cfg.endpoint === "bill" && isClientBill && selectedMember && (
          <div className="col-span-2 rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">Bill To</div>
            <div className="font-medium">{selectedMember.name}</div>
            <div className="text-xs text-muted">GSTIN: {selectedMember.gstin || "not added"}</div>
            <div className="text-xs text-muted whitespace-pre-line">{selectedMember.billing_address || "No address added"}</div>
            {(!selectedMember.billing_address || !selectedMember.gstin) && (
              <div className="mt-1 text-[11px] text-muted">
                The client&apos;s {!selectedMember.billing_address && !selectedMember.gstin ? "address and GSTIN are" : !selectedMember.billing_address ? "address is" : "GSTIN is"} missing. Add {!selectedMember.billing_address && !selectedMember.gstin ? "them" : "it"} on the client&apos;s Party record in the Library so it prints on the invoice.
              </div>
            )}
          </div>
        )}

        {cfg.key === "material_transfer" && (
          <div className="col-span-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground">
            This records a bill only and does not move any stock. To send material to another site, use Transfer on this site&apos;s Material tab.{" "}
            <a href={`/c/${companyId}/p/${projectId}/material?transfer=1`} className="text-primary font-semibold hover:underline">Open Transfer</a>
          </div>
        )}

        {(cfg.endpoint === "debit" || cfg.endpoint === "credit") && (
          <div className="col-span-2 text-xs text-muted -mt-1">
            {cfg.endpoint === "debit"
              ? cfg.key === "material_return"
                ? "Material sent back to a supplier. It lowers what you owe them."
                : "You charge a supplier or subcontractor back, for example short supply, rejected material or a penalty. It lowers what you owe them."
              : "You give a client a reduction on a bill you raised, for example a rate correction. It lowers what they owe you."}
          </div>
        )}

        {(cfg.endpoint === "debit" || cfg.endpoint === "credit") && (
          <div className="col-span-2">
            <Lbl>Link to Invoice / Bill (Optional)</Lbl>
            <select
              value={billId}
              onChange={(e) => setBillId(e.target.value)}
              className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground"
            >
              <option value="">No invoice link (Standalone Note)</option>
              {bills
                .filter((b) => b.party_company_user_id === selectedMember?.company_team_id && b.status !== "Cancelled" && b.status !== "cancelled")
                // A debit note goes against a supplier's bill, a credit note
                // against a bill we raised; the list mixed both.
                .filter((b) => (cfg.endpoint === "debit" ? EXPENSE_TYPES : REVENUE_TYPES).includes(b.invoice_type))
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.invoice_number || "Bill"} · {formatDate(b.invoice_date)} · {fmtINR(Number(b.total_payable ?? b.subtotal ?? 0))}
                  </option>
                ))}
            </select>
          </div>
        )}

        {cfg.endpoint === "bill" && isClientBill && (
          <div className="col-span-2">
            <TermsBox companyId={companyId} docType="invoice" value={billTerms} onChange={setBillTerms} rows={3} />
          </div>
        )}
        {cfg.endpoint === "bill" && isClientBill && (
          <div className="col-span-2">
            <Lbl>Link to BOQ (Billed Value)</Lbl>
            <select
              value={boqDocId}
              onChange={(e) => setBoqDocId(e.target.value)}
              className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground"
            >
              <option value="">No BOQ link</option>
              {boqDocs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                  {d.client_name ? ` · ${d.client_name}` : ""}
                </option>
              ))}
            </select>
          </div>
        )}

        {cfg.endpoint === "payment" ? (
          <div>
            <Lbl>Amount</Lbl>
            <input type="number" min="0" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground" />
          </div>
        ) : (
          <div>
            <Lbl>{cfg.endpoint === "bill" ? "Invoice / Reference #" : "Reference #"}</Lbl>
            <input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground" />
          </div>
        )}
        <div>
          <Lbl>Date</Lbl>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground" />
        </div>

        {cfg.endpoint === "bill" && (
          <div>
            <Lbl>Due Date</Lbl>
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground" />
          </div>
        )}
        {cfg.endpoint === "bill" && !isSettlement && (
          <div>
            <Lbl>GST %</Lbl>
            <input value={gstPct} onChange={(e) => setGstPct(e.target.value)} className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground" />
          </div>
        )}

        {/* Payment mode conditional fields (Payment In / Out) */}
        {cfg.paymentMode && (
          <div className="col-span-2 rounded-md border border-border-custom p-3">
            <Lbl>Payment Mode</Lbl>
            <div className="flex gap-2 mb-2">
              {(["Cash", "Bank", "Cheque"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setPayMode(m)}
                  className={`rounded-md px-3 py-1.5 text-xs font-semibold border transition-all cursor-pointer ${payMode === m ? "bg-elevated text-foreground border-border-custom" : "border-border-custom bg-card text-muted hover:bg-elevated/40"}`}
                >
                  {m}
                </button>
              ))}
            </div>
            {cfg.endpoint === "payment" && (
              <p className="text-xs text-muted mb-2">
                {cfg.direction === "out"
                  ? "The payment is set against this party's approved bills, oldest first."
                  : "The receipt is set against this party's approved invoices, oldest first."}
              </p>
            )}
            {payMode !== "Cash" && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {cfg.endpoint === "payment" && bankAccounts.length > 0 ? (
                  <div>
                    <Lbl>{cfg.direction === "in" ? "Into bank account" : "From bank account"}</Lbl>
                    <select aria-label="Bank account" value={accountId} onChange={(e) => setAccountId(e.target.value)} className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground">
                      <option value="">Pick the account</option>
                      {bankAccounts.map((a) => (
                        <option key={a.id} value={a.id}>{a.bank_name}{a.account_number ? ` (…${String(a.account_number).slice(-4)})` : ""}</option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <Lbl>Bank Name</Lbl>
                    <input value={bankName} onChange={(e) => setBankName(e.target.value)} className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground" />
                    {cfg.endpoint === "payment" && (
                      <p className="text-[11px] text-muted mt-1">Add the company bank account under Finance, Accounts so its balance moves with this payment.</p>
                    )}
                  </div>
                )}
                {payMode === "Cheque" ? (
                  <div>
                    <Lbl>Cheque No.</Lbl>
                    <input value={chequeNo} onChange={(e) => setChequeNo(e.target.value)} className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground" />
                  </div>
                ) : (
                  <div>
                    <Lbl>Transaction Ref</Lbl>
                    <input value={txnRef} onChange={(e) => setTxnRef(e.target.value)} className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground" />
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Add Item sub-entity */}
        {cfg.endpoint === "bill" && (
          <div className="col-span-2 rounded-md border border-border-custom p-3">
            <div className="flex items-center justify-between mb-2">
              <Lbl>Add Item</Lbl>
              <button type="button" onClick={addItem} className="text-xs rounded-md border border-border-custom px-2 py-1 text-muted hover:text-foreground">+ Add line</button>
            </div>
            {items.map((it, i) => (
              <div key={i} className="grid grid-cols-12 gap-2 mb-3 pb-3 border-b border-border-custom/40 last:border-b-0">
                <input placeholder="Description" value={it.desc} onChange={(e) => setItems((s) => s.map((x, j) => j === i ? { ...x, desc: e.target.value } : x))} className={(cfg.key === "sales_invoice" || cfg.key === "material_sales" ? "col-span-9" : "col-span-12") + " rounded-md border border-border-custom bg-background px-2 py-1.5 text-sm text-foreground"} />
                {/* R2-747: HSN/SAC is required per line on a tax invoice, so the
                    field is shown exactly where the backend demands it. Showing
                    it only for revenue types keeps every other form unchanged. */}
                {(cfg.key === "sales_invoice" || cfg.key === "material_sales") && (
                  <input
                    placeholder="HSN/SAC"
                    title="HSN/SAC code: mandatory on a tax invoice (Rule 46, CGST Rules)"
                    value={it.hsn}
                    onChange={(e) => setItems((s) => s.map((x, j) => j === i ? { ...x, hsn: e.target.value } : x))}
                    className="col-span-3 rounded-md border border-border-custom bg-background px-2 py-1.5 text-sm text-foreground"
                  />
                )}
                <select value={it.costCodeId} onChange={(e) => setItems((s) => s.map((x, j) => j === i ? { ...x, costCodeId: e.target.value } : x))} className="col-span-3 rounded-md border border-border-custom bg-background px-2 py-1.5 text-sm text-foreground">
                  <option value="">Cost Code</option>
                  {costCodes.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
                </select>
                <UnitInput autoComplete="off" placeholder="Unit" value={it.unit} onChange={(e) => setItems((s) => s.map((x, j) => j === i ? { ...x, unit: e.target.value } : x))} className="col-span-2 rounded-md border border-border-custom bg-background px-2 py-1.5 text-sm text-foreground" />
                <input type="number" placeholder="Qty" value={it.qty} onChange={(e) => setItems((s) => s.map((x, j) => j === i ? { ...x, qty: e.target.value } : x))} className="col-span-2 rounded-md border border-border-custom bg-background px-2 py-1.5 text-sm text-foreground" />
                <input type="number" placeholder="Rate" value={it.rate} onChange={(e) => setItems((s) => s.map((x, j) => j === i ? { ...x, rate: e.target.value } : x))} className="col-span-3 rounded-md border border-border-custom bg-background px-2 py-1.5 text-sm text-foreground" />
                <div className="col-span-2 flex items-center justify-end text-sm text-muted">
                  {fmtINR((parseFloat(it.qty) || 0) * (parseFloat(it.rate) || 0), currencyDecimalPlaces)}
                </div>
              </div>
            ))}
            <div className="text-right text-sm font-medium text-foreground">Subtotal: {fmtINR(subtotal, currencyDecimalPlaces)}</div>
          </div>
        )}

        {/* Deduction + Retention sub-entities */}
        {cfg.endpoint === "bill" && (
          <div className="col-span-2 rounded-md border border-border-custom p-3">
            <div className="flex items-center justify-between mb-2">
              <Lbl>Deductions</Lbl>
              <button type="button" onClick={addDeduction} className="text-xs rounded-md border border-border-custom px-2 py-1 text-muted hover:text-foreground">+ Add deduction</button>
            </div>
            {deductions.map((d, i) => (
              <div key={i} className="grid grid-cols-12 gap-2 mb-2">
                <select value={d.type} onChange={(e) => setDeductions((s) => s.map((x, j) => j === i ? { ...x, type: e.target.value } : x))} className="col-span-4 rounded-md border border-border-custom bg-background px-2 py-1.5 text-sm text-foreground">
                  <option value="TDS">TDS</option>
                  <option value="Retention">Retention</option>
                  <option value="Security Deposit">Security Deposit</option>
                  <option value="Advance Recovery">Advance Recovery</option>
                  <option value="Material Recovery">Material Recovery</option>
                </select>
                <select value={d.mode} onChange={(e) => setDeductions((s) => s.map((x, j) => j === i ? { ...x, mode: e.target.value as any } : x))} className="col-span-2 rounded-md border border-border-custom bg-background px-2 py-1.5 text-sm text-foreground">
                  <option value="amount">₹ Amt</option>
                  <option value="percent">% </option>
                </select>
                <input type="number" placeholder="Value" value={d.value} onChange={(e) => setDeductions((s) => s.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} className="col-span-2 rounded-md border border-border-custom bg-background px-2 py-1.5 text-sm text-foreground" />
                <input placeholder="Notes" value={d.notes} onChange={(e) => setDeductions((s) => s.map((x, j) => j === i ? { ...x, notes: e.target.value } : x))} className="col-span-4 rounded-md border border-border-custom bg-background px-2 py-1.5 text-sm text-foreground" />
              </div>
            ))}
            <div className="flex items-center gap-2 mt-1">
              <Lbl>Retention %</Lbl>
              <input type="number" value={retentionPct} onChange={(e) => setRetentionPct(e.target.value)} placeholder="e.g. 5" className="w-24 rounded-md border border-border-custom bg-background px-2 py-1.5 text-sm text-foreground" />
              <label className="flex items-center gap-2 text-sm text-muted ml-3">
                <input type="checkbox" checked={preTax} onChange={(e) => setPreTax(e.target.checked)} /> Pre-tax deductions
              </label>
            </div>
          </div>
        )}

        {/* Custom Fields (Settings → Custom Fields, entity_type="invoice") */}
        {isSalesInvoice && (
          <CustomFieldsSection
            fields={customFields.fields}
            values={customFields.values}
            setValue={customFields.setValue}
          />
        )}

        {/* Debit Note Breakdown & Live Arithmetic */}
        {cfg.endpoint === "debit" && (
          <div className="col-span-2 rounded-md border border-border-custom p-3 space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-muted">Debit Note Breakdown & Arithmetic</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Lbl>Taxable Work Amount (₹)</Lbl>
                <input
                  type="number"
                  step="0.01"
                  value={debitWorkAmount}
                  onChange={(e) => setDebitWorkAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>
              <div>
                <Lbl>GST Amount (₹)</Lbl>
                <input
                  type="number"
                  step="0.01"
                  value={debitGstAmount}
                  onChange={(e) => setDebitGstAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>
            </div>
            <div className="rounded-md bg-elevated/50 p-2.5 text-xs text-foreground font-mono flex items-center justify-between border border-border-custom">
              <span>Work Amount (₹{(parseFloat(debitWorkAmount) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}) + GST (₹{(parseFloat(debitGstAmount) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })})</span>
              <span className="font-bold text-danger">
                Total: ₹{((parseFloat(debitWorkAmount) || 0) + (parseFloat(debitGstAmount) || 0)).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
              </span>
            </div>
          </div>
        )}

        {/* Credit Note Amount */}
        {cfg.endpoint === "credit" && (
          <div className="col-span-2 rounded-md border border-border-custom p-3 space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-muted">Credit Note Amount</div>
            <div>
              <Lbl>Total Credit Amount (₹)</Lbl>
              <input
                type="number"
                step="0.01"
                value={creditAmount}
                onChange={(e) => setCreditAmount(e.target.value)}
                placeholder="0.00"
                className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground"
              />
            </div>
          </div>
        )}

        {/* Bill / Ship addressing / Notes / Details depending on branch (R2-763).
            A ship-to address belongs on a bill we raise; on a supplier's
            bill it had no meaning. */}
        {!(cfg.endpoint === "bill" && !isClientBill) && (
        <div className="col-span-2">
          <Lbl>{addressingLabel}</Lbl>
          <input
            value={shipTo}
            onChange={(e) => { setShipToTouched(true); setShipTo(e.target.value); }}
            placeholder={addressingPlaceholder}
            className="w-full rounded-md border border-border-custom bg-background px-3 py-2 text-sm text-foreground"
          />
        </div>
        )}
      </div>

      {err && <div className="mt-3 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{err}</div>}

      <div className="flex justify-end gap-2 mt-4">
        <button onClick={onClose} className="rounded-md border border-border-custom px-4 py-2 text-sm text-foreground hover:border-primary">Cancel</button>
        <button onClick={submit} disabled={saving} className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-40">
          {saving ? "Saving…" : "Save Transaction"}
        </button>
      </div>
    </Modal>
  );
}
