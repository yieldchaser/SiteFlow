"use client";

import { useCallback, useEffect, useState } from "react";
import AuthImage from "@/components/ui/AuthImage";
import { getApiHost, readErrorDetail } from "@/lib/api";
import { authHeaders, downloadWithAuth } from "@/lib/siteflow";

type Props = {
  companyId: string;
  enabled: boolean;
  letterheadUrl?: string | null;
  onToggle: (custom: boolean) => void;
  onLetterheadChange: (url: string | null) => void;
};

/** Default or Custom PDF look. Custom prints the company's own letterhead,
 *  header line and footer line on every document SiteFlow generates. */
export default function CustomPdfPanel({ companyId, enabled, letterheadUrl, onToggle, onLetterheadChange }: Props) {
  const base = `${getApiHost()}/apis/v3/settings`;
  const [note, setNote] = useState({ header_note: "", footer_note: "" });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<"" | "upload" | "save" | "sample">("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(() => {
    fetch(`${base}/pdf-template/${companyId}`, { headers: authHeaders() })
      .then((r) => { if (!r.ok) throw new Error("template"); return r.json(); })
      .then((d) => { setNote({ header_note: d.header_note || "", footer_note: d.footer_note || "" }); setLoaded(true); })
      .catch(() => setMessage({ ok: false, text: "Could not load your custom template. Please refresh the page." }));
  }, [base, companyId]);
  useEffect(() => { load(); }, [load]);

  const run = async (kind: "upload" | "save" | "sample", job: () => Promise<string>) => {
    setBusy(kind);
    setMessage(null);
    try {
      setMessage({ ok: true, text: await job() });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error && e.message ? e.message : "Something went wrong. Please try again." });
    } finally {
      setBusy("");
    }
  };
  const check = async (res: Response) => { if (!res.ok) throw new Error((await readErrorDetail(res)) || "Something went wrong. Please try again."); };

  const upload = (file: File) => run("upload", async () => {
    const fd = new FormData();
    fd.append("file", file);
    await check(await fetch(`${base}/company-file/${companyId}?asset_type=letterhead`, { method: "POST", headers: authHeaders(), body: fd }));
    onLetterheadChange(`${base}/company-file/${companyId}/letterhead?v=${Date.now()}`);
    return "Letterhead saved";
  });
  const remove = () => run("upload", async () => {
    await check(await fetch(`${base}/company-file/${companyId}/letterhead`, { method: "DELETE", headers: authHeaders() }));
    onLetterheadChange(null);
    return "Letterhead removed";
  });
  const save = () => run("save", async () => {
    await check(await fetch(`${base}/pdf-template/${companyId}`, {
      method: "PUT", headers: { "Content-Type": "application/json", ...(authHeaders() || {}) }, body: JSON.stringify(note),
    }));
    return "Custom template saved";
  });
  const sample = () => run("sample", async () => {
    await downloadWithAuth(`/settings/pdf-template/${companyId}/preview`, "sample-document.pdf");
    return "Sample downloaded. It uses your saved settings.";
  });

  const input = "w-full bg-elevated border border-border-custom focus:border-primary rounded-md px-4 py-2.5 text-xs text-foreground outline-none";
  const label = "text-[10px] uppercase tracking-wider text-muted font-bold";
  const image = letterheadUrl?.startsWith("/settings/") ? `/apis/v3${letterheadUrl}` : letterheadUrl;

  return (
    <div className="bg-card border border-border-custom rounded-lg p-6 space-y-4">
      <h3 className={label}>Choose your PDF template</h3>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {([
          { custom: false, t: "Default", d: "SiteFlow's standard layout with your logo, address and GSTIN." },
          { custom: true, t: "Custom", d: "Your own letterhead, header line and footer line." },
        ]).map((o) => (
          <button key={o.t} type="button" onClick={() => onToggle(o.custom)} aria-pressed={enabled === o.custom}
            className={`text-left rounded-lg border p-4 space-y-1.5 transition-all cursor-pointer ${enabled === o.custom ? "border-primary bg-elevated" : "border-border-custom bg-card hover:bg-elevated/40"}`}>
            <div className="text-xs font-bold text-foreground">{o.t}{enabled === o.custom && <span className="ml-2 text-primary">In use</span>}</div>
            <div className="text-[10px] text-muted">{o.d}</div>
          </button>
        ))}
      </div>

      {enabled && (
        <div className="space-y-4 border-t border-border-custom pt-4">
          <div className="space-y-2">
            <div className={label}>Your letterhead</div>
            <div className="min-h-20 flex items-center justify-center rounded-md border border-dashed border-border-custom bg-elevated overflow-hidden p-2">
              {image
                ? <AuthImage src={image} alt="Letterhead" className="max-h-28 max-w-full object-contain" fallback={<span className="text-[10px] text-muted">Letterhead</span>} />
                : <span className="text-[10px] text-muted">No letterhead yet. Your company name prints at the top instead.</span>}
            </div>
            <div className="flex items-center gap-3">
              <input type="file" accept="image/png,image/jpeg" id="up-letterhead" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} />
              <label htmlFor="up-letterhead" className="text-[10px] bg-primary/10 text-primary border border-primary/20 px-3 py-1 rounded-md cursor-pointer hover:bg-primary/20">
                {busy === "upload" ? "Working…" : image ? "Replace" : "Upload"}
              </label>
              {image && <button type="button" onClick={remove} disabled={busy !== ""} className="text-[10px] text-danger cursor-pointer disabled:opacity-50">Remove</button>}
            </div>
            <p className="text-[10px] text-muted">Use a wide PNG or JPG of just the top strip of your letterhead, up to 5 MB. It replaces the logo at the top of the first page. Your company name and GSTIN still print below it, because tax documents need them.</p>
          </div>

          <div className="space-y-1">
            <label htmlFor="pdf-header-note" className={label}>Header line</label>
            <input id="pdf-header-note" value={note.header_note} maxLength={300} disabled={!loaded} onChange={(e) => setNote({ ...note, header_note: e.target.value })}
              placeholder="For example: ISO 9001:2015 certified company" className={input} />
          </div>
          <div className="space-y-1">
            <label htmlFor="pdf-footer-note" className={label}>Footer line</label>
            <input id="pdf-footer-note" value={note.footer_note} maxLength={150} disabled={!loaded} onChange={(e) => setNote({ ...note, footer_note: e.target.value })}
              placeholder="For example: your website, email and phone" className={input} />
          </div>
          <button type="button" onClick={save} disabled={!loaded || busy !== ""} className="bg-primary text-white text-xs font-bold px-6 py-2.5 rounded-md disabled:opacity-50">{busy === "save" ? "Saving…" : "Save custom template"}</button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 border-t border-border-custom pt-4">
        <button type="button" onClick={sample} disabled={busy !== ""} className="border border-border-custom bg-elevated text-foreground text-xs font-bold px-4 py-2 rounded-md cursor-pointer disabled:opacity-50">{busy === "sample" ? "Preparing…" : "Download a sample PDF"}</button>
        <span className="text-[10px] text-muted">Applies to bills, purchase orders, BOQs, payslips and client reports.</span>
      </div>
      {message && <div role="status" className={`p-3 border text-xs rounded-lg ${message.ok ? "bg-success/10 border-success/20 text-success" : "bg-danger/10 border-danger/20 text-danger"}`}>{message.text}</div>}
    </div>
  );
}
