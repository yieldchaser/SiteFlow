"use client";
// Retention money & deposits, company-wide.
//
// Two sources side by side:
//  - balances brought in from Tally (Retention Money Receivable, Security
//    Deposit Payable, Deposits (Asset) ledgers, and bank FDRs), with what has
//    since come back
//  - retention deducted on SiteFlow bills that is still held
// Green = money that should come back to us. Red = money we must pay out.
import React, { useCallback, useEffect, useState } from "react";
import { getApiHost, readErrorDetail, detailToMessage } from "@/lib/api";
import { authHeaders, formatDate, todayLocalISO } from "@/lib/siteflow";
import { Skeleton } from "@/components/ui/Skeleton";

type Kind = "retention_receivable" | "retention_payable" | "deposit_paid" | "fixed_deposit";
type Carried = { id: string; kind: Kind; ledger_name: string; party_name: string; amount: number; settled_amount: number; outstanding: number; settled_on: string | null; source: string; notes: string | null };
type FromBills = { kind: Kind; party_name: string; outstanding: number; bills: number };
type Data = { carried: Carried[]; from_bills: FromBills[]; totals: Record<Kind, number> };

const inr = (n: number) => `₹${(n || 0).toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(n || 0) ? 0 : 2, maximumFractionDigits: 2 })}`;

const KINDS: { kind: Kind; title: string; help: string; tone: "in" | "out"; settleLabel: string }[] = [
  { kind: "retention_receivable", title: "Retention held by clients", help: "Money clients kept back from our running bills. It comes back to us when they release it.", tone: "in", settleLabel: "Received back" },
  { kind: "deposit_paid", title: "Deposits & EMD we paid", help: "Security deposits and earnest money we lodged. These should be refunded to us.", tone: "in", settleLabel: "Refunded to us" },
  { kind: "fixed_deposit", title: "Fixed deposits (FDR)", help: "Our own fixed deposits with banks (for example FDRs with BOB lodged as bank guarantee margin). The money comes back when the FDR matures or is released.", tone: "in", settleLabel: "Matured / released" },
  { kind: "retention_payable", title: "Retention we hold for subcontractors", help: "Money we kept back from subcontractor bills. We must pay it out when the work is accepted.", tone: "out", settleLabel: "Paid out" },
];

export default function RetentionDeposits({ companyId }: { companyId: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settle, setSettle] = useState<{ row: Carried; amount: string; date: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<{ kind: Kind; party_name: string; amount: string; notes: string } | null>(null);
  const [importing, setImporting] = useState<{ source: string; file: File | null; preview: any | null } | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await fetch(`${getApiHost()}/apis/v3/billing/retention-deposits?company_id=${companyId}`, { headers: authHeaders() });
      if (!r.ok) { setError(detailToMessage(await readErrorDetail(r), "Could not load retention and deposits.")); return; }
      setData(await r.json());
    } catch {
      setError("Could not load retention and deposits. Please refresh.");
    }
  }, [companyId]);
  useEffect(() => { load(); }, [load]);

  const doSettle = async () => {
    if (!settle) return;
    const amt = parseFloat(settle.amount);
    if (!(amt > 0)) { alert("Enter the amount."); return; }
    setBusy(true);
    try {
      const r = await fetch(`${getApiHost()}/apis/v3/billing/retention-deposits/${settle.row.id}/settle`, {
        method: "POST", headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({ amount: amt, settled_on: settle.date }),
      });
      if (!r.ok) { alert(detailToMessage(await readErrorDetail(r), "Could not save.")); return; }
      setSettle(null);
      await load();
    } finally { setBusy(false); }
  };

  const doAdd = async () => {
    if (!adding) return;
    const amt = parseFloat(adding.amount);
    if (!adding.party_name.trim() || !(amt > 0)) { alert("Enter who it is with and the amount."); return; }
    setBusy(true);
    try {
      const r = await fetch(`${getApiHost()}/apis/v3/billing/retention-deposits`, {
        method: "POST", headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({ company_id: companyId, kind: adding.kind, party_name: adding.party_name.trim(), amount: amt, notes: adding.notes.trim() || null }),
      });
      if (!r.ok) { alert(detailToMessage(await readErrorDetail(r), "Could not save.")); return; }
      setAdding(null);
      await load();
    } finally { setBusy(false); }
  };

  const doImport = async (dryRun: boolean) => {
    if (!importing?.file || !importing.source.trim()) { alert("Pick the Tally ledger file and say which Tally company it is from."); return; }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("company_id", companyId);
      fd.append("source", importing.source.trim());
      fd.append("dry_run", String(dryRun));
      fd.append("file", importing.file);
      const r = await fetch(`${getApiHost()}/apis/v3/tally/import-retention`, { method: "POST", headers: authHeaders(), body: fd });
      if (!r.ok) { alert(detailToMessage(await readErrorDetail(r), "Could not read that file.")); return; }
      const res = await r.json();
      if (dryRun) setImporting({ ...importing, preview: res });
      else { setImporting(null); await load(); }
    } finally { setBusy(false); }
  };

  if (error) return <div className="p-3 text-xs rounded-lg bg-danger/10 border border-danger/20 text-danger">{error}</div>;
  if (!data) return <div className="space-y-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-64 w-full" /></div>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-foreground">Retention money & deposits</h2>
          <p className="text-[11px] text-muted mt-0.5 max-w-2xl">Everything held back or lodged, across all sites. Green is money that should come back to us, red is money we owe. Balances marked "Tally" were brought in from your Tally books; the rest comes from bills raised in SiteFlow.</p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => setImporting({ source: "", file: null, preview: null })} className="px-3 py-1.5 rounded-md border border-border-custom bg-card text-xs font-semibold text-foreground hover:bg-elevated cursor-pointer">Bring in from Tally</button>
          <button onClick={() => setAdding({ kind: "retention_receivable", party_name: "", amount: "", notes: "" })} className="px-3 py-1.5 rounded-md bg-primary text-white text-xs font-bold cursor-pointer">+ Add entry</button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {KINDS.map((k) => (
          <div key={k.kind} className="bg-card border border-border-custom rounded-lg p-4">
            <span className={`text-[10px] font-bold uppercase tracking-wider block ${k.tone === "in" ? "text-success/80" : "text-danger/80"}`}>{k.title}</span>
            <strong className={`text-xl font-extrabold block mt-1 ${k.tone === "in" ? "text-success" : "text-danger"}`}>{inr(data.totals[k.kind] || 0)}</strong>
            <span className="text-[10px] text-muted">{k.tone === "in" ? "To come back to us" : "To pay out"}</span>
          </div>
        ))}
      </div>

      {KINDS.map((k) => {
        const carried = data.carried.filter((r) => r.kind === k.kind);
        const bills = data.from_bills.filter((r) => r.kind === k.kind);
        if (!carried.length && !bills.length) return null;
        return (
          <div key={k.kind} className="bg-card border border-border-custom rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-border-custom">
              <h3 className="text-xs font-bold text-foreground">{k.title}</h3>
              <p className="text-[11px] text-muted">{k.help}</p>
            </div>
            <table className="w-full text-xs">
              <thead className="text-[10px] uppercase tracking-wider text-muted">
                <tr className="border-b border-border-custom">
                  <th className="p-3 text-left">With</th>
                  <th className="p-3 text-left">From</th>
                  <th className="p-3 text-right">Amount</th>
                  <th className="p-3 text-right">{k.settleLabel}</th>
                  <th className="p-3 text-right">Still outstanding</th>
                  <th className="p-3" />
                </tr>
              </thead>
              <tbody>
                {carried.map((r) => (
                  <tr key={r.id} className="border-b border-border-custom/60">
                    <td className="p-3"><div className="font-semibold text-foreground">{r.party_name}</div>{r.ledger_name !== r.party_name && <div className="text-[10px] text-muted">{r.ledger_name}</div>}</td>
                    <td className="p-3 text-muted">{r.source}</td>
                    <td className="p-3 text-right text-foreground">{r.amount < 0 ? `−${inr(-r.amount)}` : inr(r.amount)}</td>
                    <td className="p-3 text-right text-muted">{r.settled_amount > 0 ? <>{inr(r.settled_amount)}{r.settled_on && <div className="text-[10px]">{formatDate(r.settled_on)}</div>}</> : "—"}</td>
                    <td className={`p-3 text-right font-bold ${r.outstanding <= 0 ? "text-muted" : k.tone === "in" ? "text-success" : "text-danger"}`}>{r.amount < 0 ? <span title="This ledger sits on the other side in Tally, so it reduces the total">−{inr(-r.outstanding)}<span className="block text-[10px] font-normal">reduces the total</span></span> : r.outstanding <= 0 ? "Settled" : inr(r.outstanding)}</td>
                    <td className="p-3 text-right">
                      {r.outstanding > 0 && (
                        <button onClick={() => setSettle({ row: r, amount: String(r.outstanding), date: todayLocalISO() })} className="px-2 py-1 rounded border border-border-custom text-[10px] font-semibold text-foreground hover:bg-elevated cursor-pointer">{k.settleLabel}</button>
                      )}
                    </td>
                  </tr>
                ))}
                {bills.map((r, i) => (
                  <tr key={`b${i}`} className="border-b border-border-custom/60">
                    <td className="p-3 font-semibold text-foreground">{r.party_name}</td>
                    <td className="p-3 text-muted">SiteFlow bills ({r.bills})</td>
                    <td className="p-3 text-right text-muted">—</td>
                    <td className="p-3 text-right text-muted">—</td>
                    <td className={`p-3 text-right font-bold ${k.tone === "in" ? "text-success" : "text-danger"}`}>{inr(r.outstanding)}</td>
                    <td className="p-3 text-right text-[10px] text-muted">Release from the bill</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}

      {!data.carried.length && !data.from_bills.length && (
        <div className="bg-card border border-border-custom rounded-lg p-8 text-center text-xs text-muted">
          No retention or deposits yet. Press "Bring in from Tally" to load the balances from your Tally books, or "+ Add entry" to record one by hand.
        </div>
      )}

      {settle && (
        <Modal title={`${KINDS.find((k) => k.kind === settle.row.kind)?.settleLabel}: ${settle.row.party_name}`} onClose={() => setSettle(null)}>
          <p className="text-[11px] text-muted">Still outstanding {inr(settle.row.outstanding)}. Enter what was settled now; leave the full amount to close it.</p>
          <label className="block text-[11px] text-muted mt-2">Amount</label>
          <input type="number" value={settle.amount} onChange={(e) => setSettle({ ...settle, amount: e.target.value })} className="w-full bg-input border border-border-custom rounded-md p-2 text-xs text-foreground" />
          <label className="block text-[11px] text-muted mt-2">Date</label>
          <input type="date" value={settle.date} onChange={(e) => setSettle({ ...settle, date: e.target.value })} className="w-full bg-input border border-border-custom rounded-md p-2 text-xs text-foreground" />
          <button disabled={busy} onClick={doSettle} className="mt-3 w-full py-2 rounded-md bg-primary text-white text-xs font-bold cursor-pointer disabled:opacity-60">{busy ? "Saving..." : "Save"}</button>
        </Modal>
      )}

      {adding && (
        <Modal title="Add retention or deposit" onClose={() => setAdding(null)}>
          <label className="block text-[11px] text-muted">What is it</label>
          <select value={adding.kind} onChange={(e) => setAdding({ ...adding, kind: e.target.value as Kind })} className="w-full bg-input border border-border-custom rounded-md p-2 text-xs text-foreground">
            {KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.title}</option>)}
          </select>
          <label className="block text-[11px] text-muted mt-2">With whom (client, subcontractor or authority)</label>
          <input value={adding.party_name} onChange={(e) => setAdding({ ...adding, party_name: e.target.value })} className="w-full bg-input border border-border-custom rounded-md p-2 text-xs text-foreground" />
          <label className="block text-[11px] text-muted mt-2">Amount</label>
          <input type="number" value={adding.amount} onChange={(e) => setAdding({ ...adding, amount: e.target.value })} className="w-full bg-input border border-border-custom rounded-md p-2 text-xs text-foreground" />
          <label className="block text-[11px] text-muted mt-2">Note (optional)</label>
          <input value={adding.notes} onChange={(e) => setAdding({ ...adding, notes: e.target.value })} className="w-full bg-input border border-border-custom rounded-md p-2 text-xs text-foreground" />
          <button disabled={busy} onClick={doAdd} className="mt-3 w-full py-2 rounded-md bg-primary text-white text-xs font-bold cursor-pointer disabled:opacity-60">{busy ? "Saving..." : "Save"}</button>
        </Modal>
      )}

      {importing && (
        <Modal title="Bring retention & deposits in from Tally" onClose={() => setImporting(null)}>
          <p className="text-[11px] text-muted">In Tally, export the Ledgers (masters) as XML, the same file used for the party import. SiteFlow picks up the Retention Money Receivable, Security Deposit Payable and Deposits ledgers. Running it again updates the amounts and keeps what you marked as received.</p>
          <label className="block text-[11px] text-muted mt-2">Which Tally company is this file from</label>
          <input placeholder="e.g. Tally - Mumbai" value={importing.source} onChange={(e) => setImporting({ ...importing, source: e.target.value, preview: null })} className="w-full bg-input border border-border-custom rounded-md p-2 text-xs text-foreground" />
          <label className="block text-[11px] text-muted mt-2">Tally ledger file (.xml)</label>
          <input type="file" accept=".xml,.txt" onChange={(e) => setImporting({ ...importing, file: e.target.files?.[0] || null, preview: null })} className="w-full text-xs text-foreground" />
          {importing.preview && (
            <div className="mt-3 text-[11px] text-foreground bg-elevated/40 rounded-md p-2 space-y-0.5">
              <div>{importing.preview.created} new, {importing.preview.updated} to update, {importing.preview.unchanged} unchanged.</div>
              {KINDS.map((k) => importing.preview.totals?.[k.kind] ? <div key={k.kind}>{k.title}: {inr(importing.preview.totals[k.kind])}</div> : null)}
            </div>
          )}
          <div className="mt-3 flex gap-2">
            <button disabled={busy} onClick={() => doImport(true)} className="flex-1 py-2 rounded-md border border-border-custom text-xs font-semibold text-foreground cursor-pointer disabled:opacity-60">Preview</button>
            <button disabled={busy || !importing.preview} onClick={() => doImport(false)} className="flex-1 py-2 rounded-md bg-primary text-white text-xs font-bold cursor-pointer disabled:opacity-60">{busy ? "Working..." : "Bring in"}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <>
      <div onClick={onClose} className="fixed inset-0 bg-black/60 z-40" />
      <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[440px] max-w-[95vw] bg-card border border-border-custom rounded-lg shadow-2xl z-50 p-5">
        <div className="flex justify-between items-center mb-3">
          <h3 className="text-sm font-bold text-foreground">{title}</h3>
          <button onClick={onClose} className="text-muted hover:text-foreground text-xs cursor-pointer">Close</button>
        </div>
        {children}
      </div>
    </>
  );
}
