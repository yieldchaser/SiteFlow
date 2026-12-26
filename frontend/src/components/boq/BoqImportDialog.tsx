"use client";
import React, { useEffect, useRef, useState } from "react";
import { detailToMessage } from "@/lib/api";
import { getApi, authHeaders, downloadWithAuth, fmtINR } from "@/lib/siteflow";
import { useCompanySettings } from "@/context/CompanySettingsContext";
import Icon from "@/components/marketing/Icon";
import { shortBoqName } from "./BoqText";

type Preview = {
  imported_count: number;
  skipped_count: number;
  warnings: string[];
  notes: string[];
  total_estimated_cost: number;
  existing_count: number;
  boq_document_id: string | null;
  sample?: { item_name: string; unit: string; quantity: number; rate: number; amount: number }[];
};

type Props = {
  projectId: string;
  projectName?: string;
  docs: { id: string; title: string }[];
  /** BOQ to bring the lines into. Empty makes a new one. */
  initialDocId?: string;
  onClose: () => void;
  onImported: (docId: string, message: string) => void;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function RowList({ title, rows }: { title: string; rows: string[] }) {
  if (!rows.length) return null;
  return (
    <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning">
      <div className="font-bold">{title}</div>
      <ul className="mt-1 max-h-24 overflow-y-auto space-y-0.5">
        {rows.map((r, i) => <li key={i}>{r}</li>)}
      </ul>
    </div>
  );
}

export default function BoqImportDialog({ projectId, projectName, docs, initialDocId = "", onClose, onImported }: Props) {
  const { currencyDecimalPlaces } = useCompanySettings();
  const [file, setFile] = useState<File | null>(null);
  const [docId, setDocId] = useState(initialDocId);
  const [title, setTitle] = useState("");
  const [replace, setReplace] = useState(true);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<"" | "reading" | "saving">("");
  const [error, setError] = useState("");
  // Only the newest reading may fill the screen: changing the file or the BOQ
  // while an older one is on its way must not show the older sheet's figures.
  const latest = useRef(0);

  const send = async (asPreview: boolean): Promise<Preview> => {
    const body = new FormData();
    body.append("project_id", projectId);
    body.append("file", file as File);
    if (docId) body.append("boq_document_id", docId);
    else if (title.trim()) body.append("title", title.trim());
    if (asPreview) body.append("preview", "true");
    else if (docId && preview && preview.existing_count > 0 && replace) body.append("replace", "true");
    const res = await fetch(getApi("/budgeting/boq/import"), { method: "POST", headers: authHeaders(), body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(detailToMessage(data.detail, "This file could not be read. Please check it and try again."));
    return data;
  };

  const message = (e: unknown) =>
    e instanceof TypeError ? "Could not reach SiteFlow. Check the internet and try again." : e instanceof Error ? e.message : "Something went wrong. Please try again.";

  useEffect(() => {
    if (!file) return;
    const mine = ++latest.current;
    setBusy("reading");
    setError("");
    setPreview(null);
    send(true)
      .then((d) => { if (latest.current === mine) setPreview(d); })
      .catch((e) => { if (latest.current === mine) setError(message(e)); })
      .finally(() => { if (latest.current === mine) setBusy(""); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, docId]);

  const pick = (f?: File) => {
    if (!f) return;
    setFile(f);
    setTitle(f.name.replace(/\.[^.]+$/, ""));
  };

  const save = async () => {
    if (!preview || busy) return;
    setBusy("saving");
    setError("");
    try {
      const d = await send(false);
      onImported(
        d.boq_document_id || docId,
        `${plural(d.imported_count, "item")} brought in, worth ${fmtINR(d.total_estimated_cost, currencyDecimalPlaces)}.` +
          (d.skipped_count ? ` ${plural(d.skipped_count, "row")} left out.` : "")
      );
    } catch (e) {
      setError(message(e));
      setBusy("");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={(e) => e.stopPropagation()}>
      <div role="dialog" aria-modal="true" aria-label="Import BOQ from Excel" className="max-h-[calc(100dvh-2rem)] overflow-y-auto w-full max-w-2xl rounded-lg border border-border-custom bg-card p-6 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-lg font-semibold text-foreground">Import BOQ from Excel</h3>
            <p className="text-xs text-muted mt-0.5">
              {projectName ? `For ${projectName}. ` : ""}Nothing is saved until you check it and press the button at the bottom.
            </p>
          </div>
          <button type="button" aria-label="Close" disabled={busy === "saving"} onClick={onClose} className="text-muted hover:text-foreground cursor-pointer disabled:opacity-40">
            <Icon name="close" className="w-5 h-5" />
          </button>
        </div>

        <div>
          <div className="text-xs font-bold text-foreground mb-1">1. Choose the Excel file</div>
          <label
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); if (!busy) pick(e.dataTransfer.files?.[0]); }}
            className="block rounded-lg border border-dashed border-border-custom bg-input p-4 text-center text-xs text-muted cursor-pointer hover:border-primary/50"
          >
            {file ? <span className="font-semibold text-foreground">{file.name}</span> : "Click to choose, or drop the file here"}
            {file && <span className="block mt-1 text-primary">Choose a different file</span>}
            <input id="boq-import-file" type="file" accept=".xlsx,.xlsm" className="hidden" disabled={!!busy}
              onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
          <p className="mt-1 text-[11px] text-muted">
            It needs columns for item, unit, quantity and rate.{" "}
            <button type="button" className="text-primary font-semibold hover:underline"
              onClick={() => downloadWithAuth("/budgeting/boq-sample", "BOQ_sample.xlsx").catch(() => setError("The sample could not be downloaded. Please try again."))}>
              Download a sample sheet
            </button>
          </p>
        </div>

        <div>
          <div className="text-xs font-bold text-foreground mb-1">2. Where should it go?</div>
          <select aria-label="Where should it go?" value={docId} disabled={!!busy} onChange={(e) => setDocId(e.target.value)}
            className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-sm text-foreground">
            {docs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            <option value="">Make a new BOQ</option>
          </select>
          {!docId && file && (
            <input aria-label="Name of the new BOQ" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={255} placeholder="Name of the new BOQ"
              className="mt-2 w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-sm text-foreground placeholder-muted" />
          )}
        </div>

        {busy === "reading" && <div className="text-xs text-muted">Reading the file…</div>}
        {error && <div className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-xs text-danger">{error}</div>}

        {preview && (
          <div className="space-y-3">
            <div className="text-xs font-bold text-foreground">3. Check it</div>
            <div className="flex flex-wrap gap-6 rounded-lg border border-border-custom bg-elevated p-3">
              <div><div className="text-[10px] text-muted">Items found</div><div className="text-base font-bold text-foreground">{preview.imported_count}</div></div>
              <div><div className="text-[10px] text-muted">BOQ value</div><div className="text-base font-bold text-foreground">{fmtINR(preview.total_estimated_cost, currencyDecimalPlaces)}</div></div>
              {preview.skipped_count > 0 && <div><div className="text-[10px] text-muted">Rows left out</div><div className="text-base font-bold text-warning">{preview.skipped_count}</div></div>}
            </div>
            {!!preview.sample?.length && (
              <div className="overflow-x-auto">
                <table className="w-full text-[11px] text-left">
                  <thead><tr className="text-muted border-b border-border-custom">
                    <th className="py-1.5 pr-2">First few items</th><th className="py-1.5 px-2">Unit</th><th className="py-1.5 px-2 text-right">Qty</th>
                    <th className="py-1.5 px-2 text-right">Rate</th><th className="py-1.5 pl-2 text-right">Amount</th>
                  </tr></thead>
                  <tbody>
                    {preview.sample.map((s, i) => (
                      <tr key={i} className="border-b border-border-custom align-top">
                        <td className="py-1.5 pr-2 text-foreground">{shortBoqName(s.item_name, 80)}</td>
                        <td className="py-1.5 px-2 text-muted whitespace-nowrap">{s.unit}</td>
                        <td className="py-1.5 px-2 text-right text-muted">{s.quantity.toLocaleString("en-IN", { maximumFractionDigits: 4 })}</td>
                        <td className="py-1.5 px-2 text-right text-muted">{fmtINR(s.rate, currencyDecimalPlaces)}</td>
                        <td className="py-1.5 pl-2 text-right text-foreground">{fmtINR(s.amount, currencyDecimalPlaces)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <RowList title="Rows that will be left out" rows={preview.warnings} />
            <RowList title="Please check these" rows={preview.notes || []} />
            {docId && preview.existing_count > 0 && (
              <div className="rounded-lg border border-border-custom p-3 text-xs text-foreground space-y-2">
                <div className="font-bold">This BOQ already has {plural(preview.existing_count, "item")}.</div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="radio" name="boq-replace" checked={replace} onChange={() => setReplace(true)} className="accent-primary" />
                  Replace them with this file (the old items are removed)
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="radio" name="boq-replace" checked={!replace} onChange={() => setReplace(false)} className="accent-primary" />
                  Keep them and add these below
                </label>
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" disabled={busy === "saving"} onClick={onClose} className="px-4 py-2 bg-elevated text-muted text-sm rounded-lg disabled:opacity-40">Cancel</button>
          <button type="button" onClick={save} disabled={!preview || preview.imported_count === 0 || !!busy}
            className="px-4 py-2 bg-primary text-white text-sm font-bold rounded-lg disabled:opacity-40">
            {busy === "saving" ? "Bringing in…" : preview ? `${docId && replace && preview.existing_count > 0 ? "Replace with" : "Bring in"} ${plural(preview.imported_count, "item")}` : "Bring in items"}
          </button>
        </div>
      </div>
    </div>
  );
}
