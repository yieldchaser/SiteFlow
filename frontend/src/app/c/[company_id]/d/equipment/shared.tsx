"use client";
import React, { useRef, useState } from "react";
import Badge, { type BadgeTone } from "@/components/ui/Badge";
import Icon from "@/components/marketing/Icon";
import { getApiHost, readErrorDetail } from "@/lib/api";
import { authHeaders, initials } from "@/lib/siteflow";

// ─── Types (match the equipment API) ─────────────────────────────────────────

export interface Equipment {
  id: string;
  company_id: string;
  name: string;
  code: string;
  category: string;
  ownership_type: string;
  status: string;
  hourly_rate: number | null;
  created_at: string;
  photo_url?: string | null;
  current_deployment_id?: string | null;
  current_project_id?: string | null;
  current_project_name?: string | null;
  deployed_since?: string | null;
  last_meter?: number | null;
  month_hours?: number | null;
  last_log_date?: string | null;
  last_log_status?: string | null;
  tools_count?: number;
  tools_missing?: number;
}

/** A tool or attachment kept with a machine (kelly bar, auger, bucket...). */
export interface Tool {
  id: string;
  equipment_id: string | null;
  equipment_name: string | null;
  equipment_code: string | null;
  where_project_id: string | null;
  where: string;
  name: string;
  tool_type: string | null;
  size: string | null;
  tag_number: string | null;
  value: number;
  status: "ok" | "missing" | "lost" | "scrapped";
  missing_since: string | null;
  missing_at_project_id: string | null;
  missing_at: string | null;
  lost_on: string | null;
  last_checked_on: string | null;
  notes: string | null;
}

/** "Auger 600 mm (A-07)": the tag tells two augers apart. */
export const toolLabel = (t: { name: string; tag_number?: string | null }): string =>
  `${t.name}${t.tag_number ? ` (${t.tag_number})` : ""}`;

export interface SiteOption {
  id: string;
  name: string;
}

export interface Deployment {
  id: string;
  equipment_id: string;
  project_id: string;
  start_date: string;
  end_date: string | null;
  hours_used: number | null;
  charged_hours?: number | null;
  start_meter: number | null;
  end_meter: number | null;
  remarks: string | null;
}

export interface FuelLog {
  id: string;
  equipment_id: string;
  project_id: string;
  logged_date: string;
  liters: number;
  cost_per_liter: number;
  total_cost: number;
  odometer_hours: number | null;
  remarks: string | null;
}

export interface MaintenanceItem {
  id: string;
  equipment_id: string;
  service_type: string;
  scheduled_date: string;
  completed_date: string | null;
  cost: number;
  status: string;
  remarks: string | null;
}

export interface DailyLog {
  id: string;
  equipment_id: string;
  equipment_name: string | null;
  equipment_code: string | null;
  ownership_type: string | null;
  deployment_id: string | null;
  project_id: string;
  project_name: string | null;
  log_date: string;
  hours_worked: number;
  meter_reading: number | null;
  work_status: string;
  remarks: string | null;
  diesel_litres: number;
  diesel_cost: number;
  machine_cost: number | null;
  created_by: string | null;
}

export type WorkStatus = "worked" | "idle" | "breakdown";

// ─── Small helpers ───────────────────────────────────────────────────────────

/** Empty box -> null. Anything else -> the number, so a meter of 0 stays 0. */
export const numOrNull = (value: string): number | null => {
  const text = value.trim();
  if (text === "") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};

export const inr = (n: number | null | undefined): string =>
  `₹${(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export const hoursText = (n: number | null | undefined): string =>
  `${(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })} h`;

/** A server timestamp as a moment. The server keeps UTC; one without a zone is UTC. */
export const asInstant = (value: string): Date =>
  new Date(/T\d{2}:\d{2}/.test(value) && !/(Z|[+-]\d{2}:?\d{2})$/.test(value) ? `${value}Z` : value);

/** "12 Dec 2026" */
export const day = (value: string | Date | null | undefined): string => {
  if (!value) return "—";
  const d = value instanceof Date ? value : asInstant(value);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};

/** A date-only value such as 2026-12-12 has no time zone, so read it as written. */
export const dayOnly = (value: string | null | undefined): string => {
  if (!value) return "—";
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return "—";
  return day(new Date(y, m - 1, d));
};

/** "Rotary Piling Rig (XR-210i-01)": several machines can share a name. */
export const machineLabel = (eq: { name?: string | null; code?: string | null }): string =>
  `${eq.name || "Machine"}${eq.code ? ` (${eq.code})` : ""}`;

export const hasRate = (eq: { hourly_rate?: number | null }): boolean => Number(eq.hourly_rate || 0) > 0;

export const isOnSite = (eq: Equipment): boolean => Boolean(eq.current_project_id);

export const isHired = (ownership: string | null | undefined): boolean =>
  String(ownership || "").toLowerCase() === "hired";

export function statusChip(eq: Equipment): { label: string; tone: BadgeTone } {
  if (isOnSite(eq)) return { label: "On site", tone: "primary" };
  if (eq.status === "maintenance") return { label: "In service", tone: "warning" };
  if (eq.status === "inactive") return { label: "Not in use", tone: "neutral" };
  return { label: "In yard", tone: "success" };
}

export function whereNow(eq: Equipment): string {
  if (isOnSite(eq)) {
    const since = eq.deployed_since ? ` since ${day(eq.deployed_since)}` : "";
    return `At ${eq.current_project_name || "a site"}${since}`;
  }
  return "In yard";
}

export function serviceChip(item: MaintenanceItem, today: string): { label: string; tone: BadgeTone } {
  if (item.completed_date || item.status === "completed") return { label: "Done", tone: "success" };
  const due = String(item.scheduled_date).slice(0, 10);
  if (item.status === "overdue" || due < today) return { label: "Overdue", tone: "danger" };
  return { label: "Booked", tone: "warning" };
}

export const INPUT = "w-full bg-input border border-border-custom rounded-lg p-2 text-sm text-foreground";
export const BTN_PRIMARY = "px-5 py-2.5 bg-primary text-white font-bold rounded-md text-xs disabled:opacity-60 disabled:cursor-not-allowed";
export const BTN_GHOST = "px-4 py-2 bg-elevated text-muted hover:text-foreground rounded-md text-xs";

// ─── API ─────────────────────────────────────────────────────────────────────

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string;
}

export async function apiCall<T = unknown>(path: string, method: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${getApiHost()}/apis/v3${path}`, {
      method,
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(authHeaders() || {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null, error: (await readErrorDetail(res)) || "Something went wrong. Try again." };
    }
    const data = res.status === 204 ? null : ((await res.json().catch(() => null)) as T | null);
    return { ok: true, status: res.status, data, error: "" };
  } catch {
    return { ok: false, status: 0, data: null, error: "Could not reach the server. Check your internet and try again." };
  }
}

export async function apiList<T>(path: string): Promise<T[] | null> {
  const r = await apiCall<T[]>(path, "GET");
  return r.ok && Array.isArray(r.data) ? r.data : null;
}

export async function uploadPhoto(equipmentId: string, file: File): Promise<ApiResult<Equipment>> {
  try {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${getApiHost()}/apis/v3/equipment/${equipmentId}/photo`, {
      method: "POST",
      headers: { ...(authHeaders() || {}) },
      body: form,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null, error: (await readErrorDetail(res)) || "The photo could not be saved." };
    }
    return { ok: true, status: res.status, data: (await res.json()) as Equipment, error: "" };
  } catch {
    return { ok: false, status: 0, data: null, error: "Could not reach the server. Check your internet and try again." };
  }
}

/** Run a save once at a time: a second click while saving is ignored. */
export function useSaving() {
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      await fn();
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  return { saving, run };
}

// ─── Layout pieces ───────────────────────────────────────────────────────────

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-background border border-border-custom rounded-lg w-full max-w-md shadow-2xl p-6 space-y-4">
        <div className="flex justify-between items-center border-b border-border-custom pb-2">
          <h3 className="text-xs font-extrabold text-foreground">{title}</h3>
          <button type="button" onClick={onClose} className="text-muted hover:text-foreground cursor-pointer" aria-label="Close">
            <Icon name="close" className="w-5 h-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label className="text-muted block text-xs">{label}</label>
      {children}
      {hint && <p className="text-[10px] text-muted">{hint}</p>}
    </div>
  );
}

export function ErrorLine({ message }: { message: string }) {
  if (!message) return null;
  return <div className="p-3 bg-danger/10 border border-danger/20 text-danger rounded-lg text-xs">{message}</div>;
}

export function Banner({ error, notice }: { error: string; notice: string }) {
  return (
    <>
      {error && <div className="p-4 bg-danger/10 border border-danger/20 text-danger rounded-lg text-xs">{error}</div>}
      {notice && <div className="p-4 bg-success/10 border border-success/20 text-success rounded-lg text-xs">{notice}</div>}
    </>
  );
}

// ─── Machine card ────────────────────────────────────────────────────────────

export interface MachineCardProps {
  eq: Equipment;
  serviceOverdue: boolean;
  /** False where machines cannot be sent (the head office). */
  canMove: boolean;
  onSend: (eq: Equipment) => void;
  onMove: (eq: Equipment) => void;
  onYard: (eq: Equipment) => void;
  onLog: (eq: Equipment) => void;
  onEdit: (eq: Equipment) => void;
  onService: (eq: Equipment) => void;
  /** Opens the machine's tools and attachments. */
  onTools?: (eq: Equipment) => void;
  onPhotoSaved: (message: string) => void;
  onPhotoError: (message: string) => void;
}

export function MachineCard({
  eq, serviceOverdue, canMove, onSend, onMove, onYard, onLog, onEdit, onService, onTools, onPhotoSaved, onPhotoError,
}: MachineCardProps) {
  const { saving, run } = useSaving();
  const chip = statusChip(eq);
  const onSite = isOnSite(eq);
  const hired = isHired(eq.ownership_type);

  const pickPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    void run(async () => {
      const r = await uploadPhoto(eq.id, file);
      if (r.ok) onPhotoSaved(`Photo saved for ${eq.name}.`);
      else onPhotoError(r.error);
    });
  };

  const btn = "text-xs px-3 py-2 rounded-md transition-all font-bold inline-flex items-center gap-1 cursor-pointer";
  const quiet = "text-xs px-3 py-2 rounded-md transition-all inline-flex items-center gap-1 bg-elevated border border-border-custom text-muted hover:text-foreground cursor-pointer";

  return (
    <div className="bg-card border border-border-custom rounded-lg overflow-hidden flex flex-col">
      <div className="relative h-36 bg-elevated flex items-center justify-center">
        {eq.photo_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={eq.photo_url} alt={eq.name} className="h-full w-full object-cover" />
        ) : (
          <div className="text-center">
            <div className="text-3xl font-extrabold text-muted">{initials(eq.name)}</div>
            <div className="text-[10px] text-muted mt-1">{eq.category}</div>
          </div>
        )}
        <label className={`absolute bottom-2 right-2 text-[10px] font-bold px-2.5 py-1.5 rounded-md bg-background/90 border border-border-custom text-foreground cursor-pointer inline-flex items-center gap-1 ${saving ? "opacity-60 pointer-events-none" : ""}`}>
          <Icon name="camera" className="w-3 h-3" />
          {saving ? "Saving..." : eq.photo_url ? "Change photo" : "Add photo"}
          <input type="file" accept="image/*" capture="environment" className="hidden" onChange={pickPhoto} disabled={saving} />
        </label>
      </div>

      <div className="p-4 flex flex-col gap-3 flex-1">
        <div>
          <div className="flex justify-between items-start gap-2">
            <span className="text-sm font-bold text-foreground line-clamp-1">{eq.name}</span>
            <Badge tone={hired ? "info" : "neutral"} className="shrink-0">{hired ? "Hired" : "Owned"}</Badge>
          </div>
          <div className="text-[10px] text-muted mt-0.5">{eq.code} · {eq.category}</div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <Badge tone={chip.tone} className="uppercase font-bold">{chip.label}</Badge>
          {onSite && eq.status === "maintenance" && <Badge tone="warning" icon="wrench">Service due</Badge>}
          {serviceOverdue && <Badge tone="danger" icon="warning">Service overdue</Badge>}
          {eq.last_log_status === "breakdown" && <Badge tone="danger" icon="warning" className="uppercase font-bold">Breakdown</Badge>}
          {(eq.tools_missing || 0) > 0 && <Badge tone="danger" icon="warning">{eq.tools_missing} {eq.tools_missing === 1 ? "tool" : "tools"} missing</Badge>}
        </div>

        <div className="text-xs">
          <span className="text-[9px] uppercase font-bold text-muted block">Where it is now</span>
          <span className="text-foreground font-semibold">{whereNow(eq)}</span>
        </div>

        <div className="grid grid-cols-3 gap-2 text-xs border-t border-border-custom pt-3">
          <div>
            <span className="text-[9px] uppercase font-bold text-muted block">Last meter</span>
            <span className="font-bold text-foreground">{eq.last_meter != null ? eq.last_meter.toLocaleString("en-IN") : "—"}</span>
          </div>
          <div>
            <span className="text-[9px] uppercase font-bold text-muted block">Hours this month</span>
            <span className="font-bold text-foreground">{hoursText(eq.month_hours)}</span>
          </div>
          <div>
            <span className="text-[9px] uppercase font-bold text-muted block">Last log</span>
            <span className="font-bold text-foreground">{eq.last_log_date ? dayOnly(eq.last_log_date) : "—"}</span>
          </div>
        </div>

        <div className="text-xs text-muted">
          {hasRate(eq) ? (
            <span className="text-foreground font-bold">{`₹${(eq.hourly_rate || 0).toLocaleString("en-IN")}/hr`}</span>
          ) : hired ? null : (
            <span className="text-warning font-bold">Rate not set</span>
          )}
          {hired && <span>{hasRate(eq) ? " · " : ""}Paid by hire bill</span>}
        </div>

        {canMove && !onSite && eq.status !== "inactive" && (
          <div className="text-[11px] text-muted">Send to site to start daily logs.</div>
        )}

        <div className="flex flex-wrap gap-2 mt-auto pt-1">
          {canMove && !onSite && eq.status !== "inactive" && (
            <button type="button" onClick={() => onSend(eq)} className={`${btn} bg-success/10 border border-success/20 text-success`}>
              <Icon name="chevron_right" className="w-3 h-3" /> Send to site
            </button>
          )}
          {onSite && (
            <>
              <button type="button" onClick={() => onLog(eq)} className={`${btn} bg-primary text-white`}>
                <Icon name="clipboard" className="w-3 h-3" /> Daily log
              </button>
              {canMove && (
                <>
                  <button type="button" onClick={() => onMove(eq)} className={`${btn} bg-primary/10 border border-primary/20 text-primary`}>
                    <Icon name="truck" className="w-3 h-3" /> Move to another site
                  </button>
                  <button type="button" onClick={() => onYard(eq)} className={`${btn} bg-danger/10 border border-danger/20 text-danger`}>
                    <Icon name="close" className="w-3 h-3" /> Back to yard
                  </button>
                </>
              )}
            </>
          )}
          <button type="button" onClick={() => onEdit(eq)} className={quiet}>
            <Icon name="edit" className="w-3 h-3" /> Edit
          </button>
          <button type="button" onClick={() => onService(eq)} className={quiet}>
            <Icon name="wrench" className="w-3 h-3" /> Service / repair
          </button>
          {onTools && (
            <button type="button" onClick={() => onTools(eq)} className={quiet}>
              <Icon name="tool" className="w-3 h-3" /> Tools ({eq.tools_count || 0})
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
