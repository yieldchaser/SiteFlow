"use client";
// Tally Books: the company's full TallyPrime books, readable inside SiteFlow.
//
// A read-only copy of every ledger and every voucher from each Tally company
// (Mumbai, Goa, Gujarat). Three views: Trial Balance (every ledger by group),
// Day Book (every voucher), and a Ledger statement with a running balance.
// It never changes SiteFlow's own bills or party balances, so nothing is
// counted twice. Tally's sign: a negative amount is Debit, positive is Credit.
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { getApiHost, readErrorDetail, detailToMessage } from "@/lib/api";
import { authHeaders, formatDate } from "@/lib/siteflow";

type Source = { source: string; ledgers: number; vouchers: number; first_date?: string; last_date?: string; ledgers_updated?: string; voucher_types: string[] };
type Ledger = { name: string; parent: string | null; primary_group: string | null; nature: string | null; period_start: string | null; opening_balance: number; closing_balance: number; gstin: string | null; pan: string | null };
type Voucher = { id: string; date: string; voucher_type: string | null; voucher_number: string | null; party: string | null; narration: string | null; reference: string | null; amount: number; cancelled: boolean; items: { item: string; qty: string; rate: string; amount: number }[]; entries: { ledger: string; amount: number }[] };
type Statement = { ledger: string; parent: string | null; primary_group: string | null; nature: string | null; date_from: string; opening_balance: number; page_opening: number; closing_balance: number | null; total: number; lines: { date: string; voucher_type: string | null; voucher_number: string | null; party: string | null; narration: string | null; amount: number; balance: number; voucher_id: string }[] };

// A plain, worded loading state: grey boxes alone read as "empty" to site staff.
function Loading({ what }: { what: string }) {
  return (
    <div className="p-6 bg-card border border-border-custom rounded-lg flex items-center gap-3 text-xs text-muted" role="status" aria-live="polite">
      <span className="inline-block w-4 h-4 rounded-full border-2 border-primary border-t-transparent animate-spin" />
      <span>Loading {what}... The first load after a quiet spell can take up to a minute.</span>
    </div>
  );
}

// Click a column heading to sort by it; click again to flip the order.
type SortState = { key: string; dir: "asc" | "desc" };
function SortTh({ label, k, sort, onSort, right, className = "" }: { label: string; k: string; sort: SortState; onSort: (s: SortState) => void; right?: boolean; className?: string }) {
  const on = sort.key === k;
  return (
    <th className={`${right ? "text-right" : "text-left"} ${className}`} aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => onSort({ key: k, dir: on ? (sort.dir === "desc" ? "asc" : "desc") : (right ? "desc" : "asc") })}
        className={`inline-flex items-center gap-1 uppercase cursor-pointer hover:text-foreground ${on ? "text-foreground font-bold" : ""}`}>
        {label}<span className="text-[9px]">{on ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}</span>
      </button>
    </th>
  );
}
// Debit and credit as separate positive numbers (Tally: negative = Dr).
const drOf = (n: number) => (n < 0 ? -n : 0);
const crOf = (n: number) => (n > 0 ? n : 0);
function sortLedgers(ls: Ledger[], s: SortState): Ledger[] {
  const v = (l: Ledger): string | number => s.key === "name" ? l.name.toLowerCase() : s.key === "group" ? (l.parent || "").toLowerCase()
    : s.key === "dr" ? drOf(l.closing_balance) : s.key === "cr" ? crOf(l.closing_balance) : s.key === "opening" ? Math.abs(l.opening_balance) : Math.abs(l.closing_balance);
  const m = s.dir === "asc" ? 1 : -1;
  return [...ls].sort((a, b) => { const x = v(a), y = v(b); return (x < y ? -1 : x > y ? 1 : 0) * m; });
}

const fmt = (n: number) => `₹${Math.abs(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// Tally: negative = Debit, positive = Credit.
const drcr = (n: number) => (Math.abs(n) < 0.005 ? "₹0.00" : `${fmt(n)} ${n < 0 ? "Dr" : "Cr"}`);
const NATURE_ORDER = ["Liabilities", "Assets", "Income", "Expenses"];
const NATURE_HELP: Record<string, string> = {
  Liabilities: "What the company owes: capital, loans, creditors, taxes payable",
  Assets: "What the company owns or is owed: fixed assets, banks, debtors, deposits",
  Income: "Sales and other income this year",
  Expenses: "Purchases and expenses this year",
};

function fyStart(d = new Date()) {
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-04-01`;
}

export default function TallyBooks({ companyId }: { companyId: string }) {
  const [sources, setSources] = useState<Source[] | null>(null);
  const [source, setSource] = useState<string>("");
  const [view, setView] = useState<"tb" | "daybook" | "ledger">("tb");
  const [error, setError] = useState<string | null>(null);
  const [ledgerName, setLedgerName] = useState<string>("");
  const [importing, setImporting] = useState<{ source: string; files: File[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string[]>([]);

  const loadSources = useCallback(async () => {
    setError(null);
    try {
      const r = await fetch(`${getApiHost()}/apis/v3/tally/books/summary?company_id=${companyId}`, { headers: authHeaders() });
      if (!r.ok) { setError(detailToMessage(await readErrorDetail(r), "Could not load the Tally books.")); setSources([]); return; }
      const s: Source[] = await r.json();
      setSources(s);
      setSource((cur) => (cur && s.some((x) => x.source === cur) ? cur : s[0]?.source || ""));
    } catch {
      setError("Could not load the Tally books. Please refresh.");
      setSources([]);
    }
  }, [companyId]);
  useEffect(() => { loadSources(); }, [loadSources]);

  const openLedger = (name: string) => { setLedgerName(name); setView("ledger"); };

  // Which Tally company a file belongs to: typed in the box, or read off the
  // file name ("01 - Mumbai - vouchers part 1 of 6.xml" -> "Tally - Mumbai",
  // the same label the Retention & Deposits register uses).
  const sourceFor = (f: File, typed: string) => {
    if (typed.trim()) return typed.trim();
    const n = f.name.toLowerCase();
    for (const [key, label] of [["mum", "Tally - Mumbai"], ["goa", "Tally - Goa"], ["guj", "Tally - Gujarat"]] as const) {
      if (n.includes(key)) return label;
    }
    return "";
  };

  const doImport = async () => {
    if (!importing || importing.files.length === 0) { alert("Pick the Tally export file(s)."); return; }
    const missing = importing.files.filter((f) => !sourceFor(f, importing.source));
    if (missing.length) { alert(`Say which Tally company "${missing[0].name}" is from.`); return; }
    // Ledgers first, so vouchers land against ledgers that are already there.
    const files = [...importing.files].sort((a, b) => {
      const la = /ledger|master/i.test(a.name) ? 0 : 1, lb = /ledger|master/i.test(b.name) ? 0 : 1;
      return la - lb || a.name.localeCompare(b.name);
    });
    setBusy(true);
    const log: string[] = [];
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const src = sourceFor(f, importing.source);
        log.push(`${i + 1}/${files.length} ${f.name}: bringing in...`);
        setProgress([...log]);
        const fd = new FormData();
        fd.append("company_id", companyId);
        fd.append("source", src);
        fd.append("kind", "auto");
        fd.append("file", f);
        let msg: string;
        try {
          const r = await fetch(`${getApiHost()}/apis/v3/tally/books/import`, { method: "POST", headers: authHeaders(), body: fd });
          if (!r.ok) {
            msg = `not brought in: ${detailToMessage(await readErrorDetail(r), "could not read that file")}`;
          } else {
            const res = await r.json();
            msg = res.kind === "ledgers"
              ? `${src}: ${res.ledgers} ledgers (${res.created} new, ${res.updated} updated)${res.retention_created || res.retention_updated ? `; retention/deposits/FDR: ${res.retention_created} new, ${res.retention_updated} updated` : ""}`
              : `${src}: ${res.vouchers} vouchers (${res.created} new, ${res.replaced} refreshed)`;
          }
        } catch {
          msg = "not brought in: the connection dropped. Bring this file in again; nothing is duplicated.";
        }
        log[log.length - 1] = `${i + 1}/${files.length} ${f.name}: ${msg}`;
        setProgress([...log]);
      }
      await loadSources();
    } finally { setBusy(false); }
  };

  const cur = sources?.find((s) => s.source === source);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-foreground">Tally Books</h2>
          <p className="text-[11px] text-muted mt-0.5 max-w-3xl">
            Your full books from TallyPrime: every ledger and every voucher, for each Tally company. This is a read-only copy for looking things up.
            It does not change SiteFlow&apos;s own bills or party balances. <b>Dr</b> = debit, <b>Cr</b> = credit, as in Tally.
          </p>
        </div>
        <button onClick={() => { setProgress([]); setImporting({ source: "", files: [] }); }} className="px-3 py-1.5 rounded-md border border-border-custom bg-card text-xs font-semibold text-foreground hover:bg-elevated cursor-pointer">Bring in from Tally</button>
      </div>

      {error && <div className="p-3 text-xs rounded-lg bg-danger/10 border border-danger/20 text-danger">{error}</div>}
      {!sources && <Loading what="your Tally books" />}

      {sources && sources.length === 0 && !error && (
        <div className="bg-card border border-border-custom rounded-lg p-6 text-center">
          <p className="text-sm font-semibold text-foreground">No Tally books brought in yet</p>
          <p className="text-[11px] text-muted mt-1 max-w-xl mx-auto">
            In TallyPrime, export <b>All Masters</b> (ledgers) and the <b>Day Book</b> (vouchers) as XML, then use &quot;Bring in from Tally&quot; above.
            Bringing the same file in again is safe: nothing is duplicated.
          </p>
        </div>
      )}

      {sources && sources.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-muted font-semibold">Tally company:</span>
            {sources.map((s) => (
              <button key={s.source} onClick={() => { setSource(s.source); setLedgerName(""); if (view === "ledger") setView("tb"); }}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer ${s.source === source ? "bg-primary text-white border-primary" : "bg-card border-border-custom text-foreground hover:bg-elevated"}`}>
                {s.source}
              </button>
            ))}
          </div>
          {cur && (
            <p className="text-[11px] text-muted">
              {cur.ledgers.toLocaleString("en-IN")} ledgers · {cur.vouchers.toLocaleString("en-IN")} vouchers
              {cur.first_date && cur.last_date ? ` · ${formatDate(cur.first_date)} to ${formatDate(cur.last_date)}` : ""}
              {cur.ledgers_updated ? ` · last brought in ${formatDate(cur.ledgers_updated)}` : ""}
            </p>
          )}

          <div className="flex gap-1 border-b border-border-custom">
            {([["tb", "Trial Balance"], ["daybook", "Day Book"], ["ledger", "Ledger Statement"]] as const).map(([id, label]) => (
              <button key={id} onClick={() => setView(id)}
                className={`px-3 py-2 text-xs font-semibold border-b-2 -mb-px cursor-pointer ${view === id ? "border-primary text-primary" : "border-transparent text-muted hover:text-foreground"}`}>
                {label}
              </button>
            ))}
          </div>

          {source && view === "tb" && <TrialBalance companyId={companyId} source={source} onOpen={openLedger} />}
          {source && view === "daybook" && <DayBook companyId={companyId} source={source} types={cur?.voucher_types || []} onOpen={openLedger} />}
          {source && view === "ledger" && <LedgerStatement companyId={companyId} source={source} name={ledgerName} onPick={setLedgerName} />}
        </>
      )}

      {importing && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={() => !busy && setImporting(null)}>
          <div className="bg-card border border-border-custom rounded-lg w-full max-w-md p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-sm font-bold text-foreground">Bring in from Tally</h3>
            <p className="text-[11px] text-muted">Pick one or more Tally XML exports: <b>All Masters</b> (ledgers) and <b>Day Book</b> (vouchers). You can pick them all at once; ledgers go in first.</p>
            <input type="file" multiple accept=".xml,text/xml" onChange={(e) => setImporting({ ...importing, files: Array.from(e.target.files || []) })} className="block w-full text-xs text-foreground" />
            <label className="block text-[11px] font-semibold text-muted">Which Tally company are they from?
              <input list="tb-sources" value={importing.source} onChange={(e) => setImporting({ ...importing, source: e.target.value })} placeholder="Leave blank if the file names say Mumbai / Goa / Gujarat"
                className="mt-1 w-full px-2 py-1.5 rounded-md border border-border-custom bg-background text-xs text-foreground" />
              <datalist id="tb-sources">{(sources || []).map((s) => <option key={s.source} value={s.source} />)}</datalist>
            </label>
            {importing.files.length > 0 && (
              <ul className="text-[11px] text-foreground max-h-32 overflow-y-auto border border-border-custom rounded-md p-2 space-y-0.5">
                {importing.files.map((f) => <li key={f.name}>{f.name} <span className="text-muted">→ {sourceFor(f, importing.source) || "which company?"}</span></li>)}
              </ul>
            )}
            {progress.length > 0 && (
              <ul className="text-[11px] max-h-40 overflow-y-auto bg-elevated rounded-md p-2 space-y-0.5">
                {progress.map((l, i) => <li key={i} className={l.includes("not brought in") ? "text-danger" : "text-foreground"}>{l}</li>)}
              </ul>
            )}
            <p className="text-[10px] text-muted">Bringing the same file in again refreshes it without making copies. A big file can take a minute.</p>
            <div className="flex justify-end gap-2 pt-1">
              <button disabled={busy} onClick={() => setImporting(null)} className="px-3 py-1.5 rounded-md border border-border-custom text-xs font-semibold cursor-pointer">{progress.length && !busy ? "Close" : "Cancel"}</button>
              <button disabled={busy} onClick={doImport} className="px-3 py-1.5 rounded-md bg-primary text-white text-xs font-bold cursor-pointer disabled:opacity-60">{busy ? "Bringing in..." : "Bring in"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TrialBalance({ companyId, source, onOpen }: { companyId: string; source: string; onOpen: (name: string) => void }) {
  const [rows, setRows] = useState<Ledger[] | null>(null);
  const [q, setQ] = useState("");
  const [hideZero, setHideZero] = useState(true);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [tbSort, setTbSort] = useState<SortState>({ key: "bal", dir: "desc" });
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setRows(null); setErr(null);
    fetch(`${getApiHost()}/apis/v3/tally/books/ledgers?company_id=${companyId}&source=${encodeURIComponent(source)}`, { headers: authHeaders() })
      .then(async (r) => { if (!r.ok) { setErr(detailToMessage(await readErrorDetail(r), "Could not load ledgers.")); setRows([]); return; } setRows(await r.json()); })
      .catch(() => { setErr("Could not load ledgers. Please refresh."); setRows([]); });
  }, [companyId, source]);

  const grouped = useMemo(() => {
    const out: Record<string, Record<string, Ledger[]>> = {};
    const needle = q.trim().toLowerCase();
    for (const l of rows || []) {
      if (hideZero && Math.abs(l.closing_balance) < 0.005 && Math.abs(l.opening_balance) < 0.005) continue;
      if (needle && !(`${l.name} ${l.parent || ""} ${l.gstin || ""}`.toLowerCase().includes(needle))) continue;
      const nat = l.nature || "Other";
      const grp = l.primary_group || "Other";
      ((out[nat] ||= {})[grp] ||= []).push(l);
    }
    return out;
  }, [rows, q, hideZero]);

  if (err) return <div className="p-3 text-xs rounded-lg bg-danger/10 border border-danger/20 text-danger">{err}</div>;
  if (!rows) return <Loading what="the trial balance" />;
  const totDr = rows.reduce((a, l) => a + (l.closing_balance < 0 ? -l.closing_balance : 0), 0);
  const totCr = rows.reduce((a, l) => a + (l.closing_balance > 0 ? l.closing_balance : 0), 0);
  const asOn = rows.find((l) => l.period_start)?.period_start;
  const natures = [...NATURE_ORDER, ...Object.keys(grouped).filter((n) => !NATURE_ORDER.includes(n))].filter((n) => grouped[n]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a ledger, group or GSTIN" className="px-3 py-1.5 rounded-md border border-border-custom bg-background text-xs text-foreground w-72" />
        <label className="flex items-center gap-1.5 text-[11px] text-muted cursor-pointer"><input type="checkbox" checked={hideZero} onChange={(e) => setHideZero(e.target.checked)} /> Hide ledgers with no balance</label>
        <span className="text-[11px] text-muted ml-auto">Closing balances for the year from {asOn ? formatDate(asOn) : "1 April"}, as in Tally</span>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="bg-card border border-border-custom rounded-lg p-3"><span className="text-[10px] uppercase font-bold text-muted">Total debit</span><strong className="block text-base text-foreground">{fmt(totDr)}</strong></div>
        <div className="bg-card border border-border-custom rounded-lg p-3"><span className="text-[10px] uppercase font-bold text-muted">Total credit</span><strong className="block text-base text-foreground">{fmt(totCr)}</strong></div>
        <div className="bg-card border border-border-custom rounded-lg p-3 col-span-2"><span className="text-[10px] uppercase font-bold text-muted">Difference</span><strong className="block text-base text-foreground">{fmt(totDr - totCr)}</strong><span className="text-[10px] text-muted">Usually closing stock, which Tally adds to the balance sheet separately.</span></div>
      </div>
      {natures.map((nat) => {
        const groups = grouped[nat];
        const natTotal = Object.values(groups).flat().reduce((a, l) => a + l.closing_balance, 0);
        return (
          <div key={nat} className="bg-card border border-border-custom rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-border-custom flex items-center justify-between">
              <div><h3 className="text-xs font-bold text-foreground">{nat}</h3><p className="text-[10px] text-muted">{NATURE_HELP[nat] || ""}</p></div>
              <span className="text-xs font-bold text-foreground">{drcr(natTotal)}</span>
            </div>
            {Object.entries(groups).sort((a, b) => a[0].localeCompare(b[0])).map(([grp, ls]) => {
              const key = `${nat}|${grp}`;
              const isOpen = open[key] ?? !!q.trim();
              const sum = ls.reduce((a, l) => a + l.closing_balance, 0);
              return (
                <div key={grp} className="border-b border-border-custom last:border-b-0">
                  <button onClick={() => setOpen({ ...open, [key]: !isOpen })} className="w-full px-4 py-2 flex items-center justify-between text-left hover:bg-elevated cursor-pointer">
                    <span className="text-xs font-semibold text-foreground">{isOpen ? "▾" : "▸"} {grp} <span className="text-muted font-normal">({ls.length})</span></span>
                    <span className="text-xs font-semibold text-foreground">{drcr(sum)}</span>
                  </button>
                  {isOpen && (
                    <table className="w-full text-xs">
                      <thead><tr className="text-[10px] uppercase text-muted"><SortTh label="Ledger" k="name" sort={tbSort} onSort={setTbSort} className="px-6 py-1" /><SortTh label="Under" k="group" sort={tbSort} onSort={setTbSort} className="px-2 py-1" /><SortTh label="Opening" k="opening" sort={tbSort} onSort={setTbSort} right className="px-2 py-1" /><SortTh label="Debit" k="dr" sort={tbSort} onSort={setTbSort} right className="px-2 py-1" /><SortTh label="Credit" k="cr" sort={tbSort} onSort={setTbSort} right className="px-4 py-1" /></tr></thead>
                      <tbody>
                        {sortLedgers(ls, tbSort).map((l) => (
                          <tr key={l.name} className="border-t border-border-custom/50 hover:bg-elevated">
                            <td className="px-6 py-1.5"><button onClick={() => onOpen(l.name)} className="text-primary hover:underline text-left cursor-pointer">{l.name}</button>{l.gstin ? <span className="ml-2 text-[10px] text-muted">{l.gstin}</span> : null}</td>
                            <td className="px-2 py-1.5 text-muted">{l.parent}</td>
                            <td className="px-2 py-1.5 text-right text-muted">{drcr(l.opening_balance)}</td>
                            <td className="px-2 py-1.5 text-right font-semibold text-foreground">{l.closing_balance < 0 ? fmt(l.closing_balance) : ""}</td>
                            <td className="px-4 py-1.5 text-right font-semibold text-foreground">{l.closing_balance > 0 ? fmt(l.closing_balance) : ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
      {natures.length === 0 && <p className="text-xs text-muted p-4">No ledgers match.</p>}
    </div>
  );
}

function DayBook({ companyId, source, types, onOpen }: { companyId: string; source: string; types: string[]; onOpen: (name: string) => void }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [vtype, setVtype] = useState("");
  const [q, setQ] = useState("");
  const [qDebounced, setQDebounced] = useState("");
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<Voucher[] | null>(null);
  const [total, setTotal] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [dbSort, setDbSort] = useState<SortState>({ key: "date", dir: "desc" });
  const [err, setErr] = useState<string | null>(null);
  const LIMIT = 100;

  useEffect(() => { const t = setTimeout(() => setQDebounced(q), 400); return () => clearTimeout(t); }, [q]);
  useEffect(() => { setOffset(0); }, [source, from, to, vtype, qDebounced, dbSort]);
  useEffect(() => {
    setRows(null); setErr(null);
    const p = new URLSearchParams({ company_id: companyId, source, offset: String(offset), limit: String(LIMIT), sort: dbSort.key, direction: dbSort.dir });
    if (from) p.set("date_from", from);
    if (to) p.set("date_to", to);
    if (vtype) p.set("voucher_type", vtype);
    if (qDebounced.trim()) p.set("q", qDebounced.trim());
    fetch(`${getApiHost()}/apis/v3/tally/books/daybook?${p}`, { headers: authHeaders() })
      .then(async (r) => {
        if (!r.ok) { setErr(detailToMessage(await readErrorDetail(r), "Could not load vouchers.")); setRows([]); return; }
        setTotal(parseInt(r.headers.get("X-Total-Count") || "0", 10));
        setRows(await r.json());
      })
      .catch(() => { setErr("Could not load vouchers. Please refresh."); setRows([]); });
  }, [companyId, source, from, to, vtype, qDebounced, offset, dbSort]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-[10px] text-muted font-semibold">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="block mt-0.5 px-2 py-1 rounded-md border border-border-custom bg-background text-xs text-foreground" /></label>
        <label className="text-[10px] text-muted font-semibold">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="block mt-0.5 px-2 py-1 rounded-md border border-border-custom bg-background text-xs text-foreground" /></label>
        <label className="text-[10px] text-muted font-semibold">Type<select value={vtype} onChange={(e) => setVtype(e.target.value)} className="block mt-0.5 px-2 py-1 rounded-md border border-border-custom bg-background text-xs text-foreground"><option value="">All types</option>{types.map((t) => <option key={t} value={t}>{t}</option>)}</select></label>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search party, narration, voucher no." className="px-3 py-1.5 rounded-md border border-border-custom bg-background text-xs text-foreground w-72" />
        <span className="text-[11px] text-muted ml-auto">{total.toLocaleString("en-IN")} vouchers</span>
      </div>
      {err && <div className="p-3 text-xs rounded-lg bg-danger/10 border border-danger/20 text-danger">{err}</div>}
      {!rows ? <Loading what="vouchers" /> : (
        <div className="bg-card border border-border-custom rounded-lg overflow-x-auto">
          <table className="w-full text-xs">
            <thead><tr className="text-[10px] uppercase text-muted border-b border-border-custom"><SortTh label="Date" k="date" sort={dbSort} onSort={setDbSort} className="px-3 py-2" /><SortTh label="Type" k="type" sort={dbSort} onSort={setDbSort} className="px-2 py-2" /><SortTh label="No." k="number" sort={dbSort} onSort={setDbSort} className="px-2 py-2" /><SortTh label="Party / Particulars" k="party" sort={dbSort} onSort={setDbSort} className="px-2 py-2" /><SortTh label="Amount" k="amount" sort={dbSort} onSort={setDbSort} right className="px-3 py-2" /></tr></thead>
            <tbody>
              {rows.map((v) => (
                <React.Fragment key={v.id}>
                  <tr onClick={() => setOpenId(openId === v.id ? null : v.id)} className={`border-t border-border-custom/50 hover:bg-elevated cursor-pointer ${v.cancelled ? "opacity-50" : ""}`}>
                    <td className="px-3 py-1.5 whitespace-nowrap">{formatDate(v.date)}</td>
                    <td className="px-2 py-1.5">{v.voucher_type}{v.cancelled ? " (cancelled)" : ""}</td>
                    <td className="px-2 py-1.5 text-muted">{v.voucher_number || "-"}</td>
                    <td className="px-2 py-1.5"><span className="text-foreground">{v.party}</span>{v.narration ? <span className="block text-[10px] text-muted truncate max-w-xl">{v.narration}</span> : null}</td>
                    <td className="px-3 py-1.5 text-right font-semibold">{fmt(v.amount)}</td>
                  </tr>
                  {openId === v.id && (
                    <tr className="bg-elevated/50"><td colSpan={5} className="px-6 py-2">
                      <table className="w-full text-[11px]"><tbody>
                        {v.entries.map((e, i) => (
                          <tr key={i}><td className="py-0.5"><button onClick={(ev) => { ev.stopPropagation(); onOpen(e.ledger); }} className="text-primary hover:underline cursor-pointer">{e.ledger}</button></td><td className="text-right w-36">{e.amount < 0 ? fmt(e.amount) : ""}</td><td className="text-right w-36">{e.amount > 0 ? fmt(e.amount) : ""}</td></tr>
                        ))}
                        <tr className="text-[10px] text-muted"><td></td><td className="text-right">Debit</td><td className="text-right">Credit</td></tr>
                      </tbody></table>
                      {v.items.length > 0 && (
                        <div className="mt-2"><span className="text-[10px] font-bold uppercase text-muted">Items</span>
                          {v.items.map((it, i) => <div key={i} className="text-[11px] text-foreground">{it.item} · {it.qty} {it.rate ? `@ ${it.rate}` : ""} · {fmt(it.amount)}</div>)}
                        </div>
                      )}
                      {v.reference ? <div className="text-[10px] text-muted mt-1">Reference: {v.reference}</div> : null}
                      {v.narration ? <div className="text-[11px] text-muted mt-1">{v.narration}</div> : null}
                    </td></tr>
                  )}
                </React.Fragment>
              ))}
              {rows.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-muted">No vouchers match.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {total > LIMIT && (
        <div className="flex items-center justify-end gap-2 text-xs">
          <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - LIMIT))} className="px-3 py-1 rounded-md border border-border-custom disabled:opacity-40 cursor-pointer">Previous</button>
          <span className="text-muted">{offset + 1}-{Math.min(offset + LIMIT, total)} of {total.toLocaleString("en-IN")}</span>
          <button disabled={offset + LIMIT >= total} onClick={() => setOffset(offset + LIMIT)} className="px-3 py-1 rounded-md border border-border-custom disabled:opacity-40 cursor-pointer">Next</button>
        </div>
      )}
    </div>
  );
}

function LedgerStatement({ companyId, source, name, onPick }: { companyId: string; source: string; name: string; onPick: (n: string) => void }) {
  const [all, setAll] = useState<string[]>([]);
  const [rows, setRows] = useState<Ledger[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [lsSort, setLsSort] = useState<SortState>({ key: "bal", dir: "desc" });
  const [pick, setPick] = useState(name);
  const [from, setFrom] = useState(fyStart());
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<Statement | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const LIMIT = 200;

  useEffect(() => { setPick(name); }, [name]);
  useEffect(() => {
    setListLoading(true);
    fetch(`${getApiHost()}/apis/v3/tally/books/ledgers?company_id=${companyId}&source=${encodeURIComponent(source)}`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : [])).then((ls: Ledger[]) => { setRows([...ls].sort((a, b) => Math.abs(b.closing_balance) - Math.abs(a.closing_balance))); setAll(ls.map((l) => l.name).sort((a, b) => a.localeCompare(b))); }).catch(() => { setAll([]); setRows([]); }).finally(() => setListLoading(false));
  }, [companyId, source]);
  useEffect(() => { setOffset(0); }, [name, from, to, source]);
  useEffect(() => {
    if (!name) { setData(null); return; }
    setLoading(true); setErr(null);
    const p = new URLSearchParams({ company_id: companyId, source, name, offset: String(offset), limit: String(LIMIT) });
    if (from) p.set("date_from", from);
    if (to) p.set("date_to", to);
    fetch(`${getApiHost()}/apis/v3/tally/books/ledger?${p}`, { headers: authHeaders() })
      .then(async (r) => { if (!r.ok) { setErr(detailToMessage(await readErrorDetail(r), "Could not load the ledger.")); setData(null); return; } setData(await r.json()); })
      .catch(() => setErr("Could not load the ledger. Please refresh."))
      .finally(() => setLoading(false));
  }, [companyId, source, name, from, to, offset]);

  const dr = (data?.lines || []).reduce((a, l) => a + (l.amount < 0 ? -l.amount : 0), 0);
  const cr = (data?.lines || []).reduce((a, l) => a + (l.amount > 0 ? l.amount : 0), 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-[10px] text-muted font-semibold">Ledger
          <input list="tb-ledgers" value={pick} onChange={(e) => { setPick(e.target.value); if (all.includes(e.target.value)) onPick(e.target.value); }} placeholder="Type a ledger name"
            className="block mt-0.5 px-2 py-1 rounded-md border border-border-custom bg-background text-xs text-foreground w-80" />
          <datalist id="tb-ledgers">{all.map((n) => <option key={n} value={n} />)}</datalist>
        </label>
        <label className="text-[10px] text-muted font-semibold">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="block mt-0.5 px-2 py-1 rounded-md border border-border-custom bg-background text-xs text-foreground" /></label>
        <label className="text-[10px] text-muted font-semibold">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="block mt-0.5 px-2 py-1 rounded-md border border-border-custom bg-background text-xs text-foreground" /></label>
      </div>
      {!name && listLoading && <Loading what="ledgers" />}
      {!name && !listLoading && (() => {
        const q = pick.trim().toLowerCase();
        const shown = rows.filter((l) => !q || l.name.toLowerCase().includes(q) || (l.parent || "").toLowerCase().includes(q) || (l.gstin || "").toLowerCase().includes(q));
        const sorted = sortLedgers(shown, lsSort);
        return (
          <div className="bg-card border border-border-custom rounded-lg overflow-hidden">
            <p className="px-4 py-2 text-[11px] text-muted border-b border-border-custom">
              Click a ledger to see every entry with a running balance. {shown.length.toLocaleString("en-IN")} ledgers{q ? " match" : ""}; type above to narrow down, or click a column heading to sort.
            </p>
            <div className="max-h-[60vh] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-card"><tr className="text-[10px] uppercase text-muted border-b border-border-custom"><SortTh label="Ledger" k="name" sort={lsSort} onSort={setLsSort} className="px-4 py-2" /><SortTh label="Under" k="group" sort={lsSort} onSort={setLsSort} className="px-4 py-2" /><SortTh label="Debit" k="dr" sort={lsSort} onSort={setLsSort} right className="px-4 py-2" /><SortTh label="Credit" k="cr" sort={lsSort} onSort={setLsSort} right className="px-4 py-2" /></tr></thead>
                <tbody>
                  {sorted.slice(0, 300).map((l) => (
                    <tr key={l.name} className="border-b border-border-custom/40 hover:bg-background cursor-pointer" onClick={() => { setPick(l.name); onPick(l.name); }}>
                      <td className="px-4 py-1.5 text-primary font-semibold">{l.name}</td>
                      <td className="px-4 py-1.5 text-muted">{l.parent || l.primary_group}</td>
                      <td className="px-4 py-1.5 text-right font-semibold text-foreground whitespace-nowrap">{l.closing_balance < 0 ? fmt(l.closing_balance) : ""}</td>
                      <td className="px-4 py-1.5 text-right font-semibold text-foreground whitespace-nowrap">{l.closing_balance > 0 ? fmt(l.closing_balance) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {shown.length > 300 && <p className="px-4 py-2 text-[11px] text-muted">Showing the first 300. Type a name to find the rest.</p>}
              {shown.length === 0 && <p className="px-4 py-3 text-xs text-muted">No ledger matches &quot;{pick}&quot;.</p>}
            </div>
          </div>
        );
      })()}
      {err && <div className="p-3 text-xs rounded-lg bg-danger/10 border border-danger/20 text-danger">{err}</div>}
      {name && loading && <Loading what="this ledger" />}
      {name && !loading && data && (
        <div className="bg-card border border-border-custom rounded-lg overflow-x-auto">
          <div className="px-4 py-2.5 border-b border-border-custom flex flex-wrap items-center justify-between gap-2">
            <div><h3 className="text-xs font-bold text-foreground">{data.ledger}</h3><p className="text-[10px] text-muted">{data.parent}{data.primary_group && data.primary_group !== data.parent ? ` · ${data.primary_group}` : ""}{data.nature === "Income" || data.nature === "Expenses" ? " · income/expense ledgers start again from zero each 1 April" : ""}</p></div>
            <span className="text-[11px] text-muted">Tally closing: <b className="text-foreground">{data.closing_balance == null ? "-" : drcr(data.closing_balance)}</b></span>
          </div>
          <table className="w-full text-xs">
            <thead><tr className="text-[10px] uppercase text-muted border-b border-border-custom"><th className="text-left px-3 py-2">Date</th><th className="text-left px-2 py-2">Particulars</th><th className="text-left px-2 py-2">Type / No.</th><th className="text-right px-2 py-2">Debit</th><th className="text-right px-2 py-2">Credit</th><th className="text-right px-3 py-2">Balance</th></tr></thead>
            <tbody>
              <tr className="bg-elevated/40"><td className="px-3 py-1.5">{formatDate(data.date_from)}</td><td className="px-2 py-1.5 font-semibold" colSpan={4}>{offset ? "Brought forward" : "Opening balance"}</td><td className="px-3 py-1.5 text-right font-semibold">{drcr(data.page_opening)}</td></tr>
              {data.lines.map((l, i) => (
                <tr key={i} className="border-t border-border-custom/50">
                  <td className="px-3 py-1.5 whitespace-nowrap">{formatDate(l.date)}</td>
                  <td className="px-2 py-1.5"><span className="text-foreground">{l.party}</span>{l.narration ? <span className="block text-[10px] text-muted truncate max-w-md">{l.narration}</span> : null}</td>
                  <td className="px-2 py-1.5 text-muted whitespace-nowrap">{l.voucher_type} {l.voucher_number || ""}</td>
                  <td className="px-2 py-1.5 text-right">{l.amount < 0 ? fmt(l.amount) : ""}</td>
                  <td className="px-2 py-1.5 text-right">{l.amount > 0 ? fmt(l.amount) : ""}</td>
                  <td className="px-3 py-1.5 text-right font-semibold">{drcr(l.balance)}</td>
                </tr>
              ))}
              {data.lines.length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-muted">No entries in this period.</td></tr>}
              <tr className="border-t border-border-custom font-semibold"><td colSpan={3} className="px-3 py-2 text-right text-muted">Totals on this page</td><td className="px-2 py-2 text-right">{fmt(dr)}</td><td className="px-2 py-2 text-right">{fmt(cr)}</td><td className="px-3 py-2 text-right">{data.lines.length ? drcr(data.lines[data.lines.length - 1].balance) : drcr(data.page_opening)}</td></tr>
            </tbody>
          </table>
          {data.total > LIMIT && (
            <div className="flex items-center justify-end gap-2 text-xs p-2">
              <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - LIMIT))} className="px-3 py-1 rounded-md border border-border-custom disabled:opacity-40 cursor-pointer">Previous</button>
              <span className="text-muted">{offset + 1}-{Math.min(offset + LIMIT, data.total)} of {data.total.toLocaleString("en-IN")}</span>
              <button disabled={offset + LIMIT >= data.total} onClick={() => setOffset(offset + LIMIT)} className="px-3 py-1 rounded-md border border-border-custom disabled:opacity-40 cursor-pointer">Next</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
