"use client";
import React, { useEffect, useRef, useState } from "react";
import Badge from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { CardSkeleton } from "@/components/ui/Skeleton";
import { todayLocalISO } from "@/lib/siteflow";
import { LogEditModal } from "./Modals";
import {
  INPUT, apiCall, apiList, asInstant, day, dayOnly, hasRate, hoursText, inr, isHired, machineLabel, serviceChip,
  type DailyLog, type Deployment, type Equipment, type FuelLog, type MaintenanceItem, type SiteOption,
} from "./shared";

const TH = "px-4 py-3 font-semibold";
const TD = "px-4 py-3";

// ─── Log book ────────────────────────────────────────────────────────────────

const WORK_CHIP: Record<string, { label: string; tone: "success" | "neutral" | "danger" }> = {
  worked: { label: "Worked", tone: "success" },
  idle: { label: "Idle", tone: "neutral" },
  breakdown: { label: "Breakdown", tone: "danger" },
};

const monthRange = (month: string): { from: string; to: string } | null => {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return null;
  const last = new Date(Number(m[1]), Number(m[2]), 0).getDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
};

const csvCell = (v: string | number | null | undefined): string => {
  const t = v == null ? "" : String(v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

export function LogBook({
  companyId, projectId, machines, sites, refreshKey, onChanged, onError, onSendHint,
}: {
  companyId: string;
  /** Set on a site page: only that site's lines. */
  projectId?: string;
  machines: Equipment[];
  sites: SiteOption[];
  refreshKey: number;
  onChanged: (message: string) => void;
  onError: (message: string) => void;
  /** Text that says where to start when nothing is logged yet. */
  onSendHint?: () => void;
}) {
  const [month, setMonth] = useState(todayLocalISO().slice(0, 7));
  const [siteFilter, setSiteFilter] = useState("");
  const [machineFilter, setMachineFilter] = useState("");
  const [logs, setLogs] = useState<DailyLog[]>([]);
  const [loadedKey, setLoadedKey] = useState("");
  const [tick, setTick] = useState(0);
  const [editing, setEditing] = useState<DailyLog | null>(null);
  const deleting = useRef(false);

  const queryKey = [companyId, projectId, siteFilter, machineFilter, month, refreshKey, tick].join("|");
  const loading = loadedKey !== queryKey;

  useEffect(() => {
    let live = true;
    const qs = new URLSearchParams({ limit: "2000" });
    const site = projectId || siteFilter;
    if (site) qs.set("project_id", site);
    if (machineFilter) qs.set("equipment_id", machineFilter);
    const range = monthRange(month);
    if (range) {
      qs.set("date_from", range.from);
      qs.set("date_to", range.to);
    }
    apiList<DailyLog>(`/equipment/${companyId}/daily-logs?${qs.toString()}`).then((rows) => {
      if (!live) return;
      if (rows) setLogs(rows);
      else onError("Could not load the log book. Try again.");
      setLoadedKey(queryKey);
    });
    return () => {
      live = false;
    };
    // onError is a stable page callback; reloading on it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, projectId, siteFilter, machineFilter, month, refreshKey, tick]);

  const rateKnown = (log: DailyLog) => {
    const m = machines.find((x) => x.id === log.equipment_id);
    return m ? hasRate(m) : (log.machine_cost || 0) > 0;
  };
  const costText = (log: DailyLog) => {
    if (isHired(log.ownership_type)) return "Hire bill";
    if (!rateKnown(log)) return "-";
    return inr(log.machine_cost);
  };

  const totalHours = logs.reduce((s, l) => s + (l.hours_worked || 0), 0);
  const totalDiesel = logs.reduce((s, l) => s + (l.diesel_cost || 0), 0);
  const totalLitres = logs.reduce((s, l) => s + (l.diesel_litres || 0), 0);
  const totalCost = logs.reduce((s, l) => s + (isHired(l.ownership_type) || !rateKnown(l) ? 0 : l.machine_cost || 0), 0);

  const remove = async (log: DailyLog) => {
    if (deleting.current) return;
    if (!window.confirm(`Delete the log line for ${log.equipment_name || "this machine"} on ${dayOnly(log.log_date)}?`)) return;
    deleting.current = true;
    const r = await apiCall(`/equipment/daily-logs/${log.id}`, "DELETE");
    deleting.current = false;
    if (!r.ok) return onError(r.error);
    onChanged("Log line deleted.");
    setTick((t) => t + 1);
  };

  const download = () => {
    const head = ["Date", "Machine", "Code", "Site", "Status", "Hours", "Meter", "Diesel litres", "Diesel Rs", "Cost Rs", "Remarks", "Entered by"];
    const rows = logs.map((l) => [
      l.log_date, l.equipment_name, l.equipment_code, l.project_name, WORK_CHIP[l.work_status]?.label || l.work_status,
      l.hours_worked, l.meter_reading, l.diesel_litres || "", l.diesel_cost || "",
      isHired(l.ownership_type) ? "Hire bill" : rateKnown(l) ? l.machine_cost : "", l.remarks, l.created_by,
    ]);
    const csv = [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `log-book-${month || "all"}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label className="text-[10px] uppercase font-bold text-muted block">Month</label>
          <div className="flex gap-1">
            <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className={`${INPUT} w-40`} />
            {month && <button type="button" onClick={() => setMonth("")} className="text-[10px] text-primary hover:underline cursor-pointer px-1">All months</button>}
          </div>
        </div>
        {!projectId && (
          <div className="space-y-1">
            <label className="text-[10px] uppercase font-bold text-muted block">Site</label>
            <select value={siteFilter} onChange={(e) => setSiteFilter(e.target.value)} className={`${INPUT} w-48`}>
              <option value="">All sites</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        )}
        <div className="space-y-1">
          <label className="text-[10px] uppercase font-bold text-muted block">Machine</label>
          <select value={machineFilter} onChange={(e) => setMachineFilter(e.target.value)} className={`${INPUT} w-48`}>
            <option value="">All machines</option>
            {machines.map((m) => <option key={m.id} value={m.id}>{machineLabel(m)}</option>)}
          </select>
        </div>
        <button
          type="button"
          onClick={download}
          disabled={logs.length === 0}
          className="ml-auto px-3 py-2 bg-elevated border border-border-custom rounded-md text-xs font-bold text-foreground disabled:opacity-50 cursor-pointer"
        >
          Download as spreadsheet
        </button>
      </div>

      {loading ? (
        <CardSkeleton />
      ) : logs.length === 0 ? (
        <EmptyState
          title="No log lines yet"
          description={
            month || siteFilter || machineFilter
              ? "Nothing was logged for this choice. Try All months, or another machine or site. Daily logs start once a machine is on a site: press Send to site on its card, then Daily log."
              : "A machine's daily hours show here once it is on a site. Send a machine to a site, then use Daily log on its card."
          }
          action={onSendHint ? { label: "Go to Machines", onClick: onSendHint } : undefined}
        />
      ) : (
        <div className="bg-background border border-border-custom rounded-lg overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border-custom text-muted text-left">
                <th className={TH}>Date</th>
                <th className={TH}>Machine</th>
                <th className={TH}>Site</th>
                <th className={TH}>Status</th>
                <th className={`${TH} text-right`}>Hours</th>
                <th className={`${TH} text-right`}>Meter</th>
                <th className={`${TH} text-right`}>Diesel</th>
                <th className={`${TH} text-right`}>Cost</th>
                <th className={TH}>Entered by</th>
                <th className={`${TH} text-right`}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => {
                const chip = WORK_CHIP[l.work_status] || { label: l.work_status, tone: "neutral" as const };
                return (
                  <tr key={l.id} className="border-b border-border-custom hover:bg-elevated transition-all">
                    <td className={`${TD} text-muted whitespace-nowrap`}>{dayOnly(l.log_date)}</td>
                    <td className={TD}>
                      <span className="font-bold text-foreground">{l.equipment_name || "Machine"}</span>
                      <span className="block text-[9px] text-muted">{l.equipment_code}</span>
                    </td>
                    <td className={`${TD} text-muted`}>{l.project_name || "—"}</td>
                    <td className={TD}>
                      <Badge tone={chip.tone}>{chip.label}</Badge>
                      {l.remarks && <span className="block text-[9px] text-muted mt-0.5 max-w-[12rem] truncate" title={l.remarks}>{l.remarks}</span>}
                    </td>
                    <td className={`${TD} text-right font-bold text-foreground`}>{hoursText(l.hours_worked)}</td>
                    <td className={`${TD} text-right text-muted`}>{l.meter_reading != null ? l.meter_reading.toLocaleString("en-IN") : "—"}</td>
                    <td className={`${TD} text-right text-muted whitespace-nowrap`}>
                      {l.diesel_litres > 0 ? `${l.diesel_litres.toLocaleString("en-IN")} L, ${inr(l.diesel_cost)}` : "—"}
                    </td>
                    <td className={`${TD} text-right font-bold text-foreground whitespace-nowrap`}>{costText(l)}</td>
                    <td className={`${TD} text-muted`}>{l.created_by || "—"}</td>
                    <td className={`${TD} text-right whitespace-nowrap`}>
                      <button type="button" onClick={() => setEditing(l)} className="text-primary hover:underline cursor-pointer mr-3">Edit</button>
                      <button type="button" onClick={() => void remove(l)} className="text-danger hover:underline cursor-pointer">Delete</button>
                    </td>
                  </tr>
                );
              })}
              <tr className="bg-elevated font-bold text-foreground">
                <td className={TD} colSpan={4}>Total ({logs.length} lines)</td>
                <td className={`${TD} text-right`}>{hoursText(totalHours)}</td>
                <td className={TD} />
                <td className={`${TD} text-right whitespace-nowrap`}>{totalLitres > 0 ? `${totalLitres.toLocaleString("en-IN")} L, ${inr(totalDiesel)}` : "—"}</td>
                <td className={`${TD} text-right`}>{logs.some((l) => !isHired(l.ownership_type) && rateKnown(l)) ? inr(totalCost) : "-"}</td>
                <td className={TD} colSpan={2} />
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {logs.length >= 2000 && <p className="text-[10px] text-muted">Showing the latest 2,000 lines. Pick a month to narrow it down.</p>}

      {editing && (
        <LogEditModal
          log={editing}
          onClose={() => setEditing(null)}
          onDone={(m) => {
            setEditing(null);
            setTick((t) => t + 1);
            onChanged(m);
          }}
        />
      )}
    </div>
  );
}

// ─── Site history ────────────────────────────────────────────────────────────

const shortDay = (value: string, withYear: boolean): string =>
  asInstant(value).toLocaleDateString("en-IN", withYear ? { day: "numeric", month: "short", year: "numeric" } : { day: "numeric", month: "short" });

export function SiteHistory({
  deployments, machines, siteName, logs,
}: {
  deployments: Deployment[];
  machines: Equipment[];
  siteName: (id: string) => string;
  logs: DailyLog[];
}) {
  const logged = new Map<string, number>();
  for (const l of logs) if (l.deployment_id) logged.set(l.deployment_id, (logged.get(l.deployment_id) || 0) + (l.hours_worked || 0));

  const rows = deployments
    .filter((d) => machines.some((m) => m.id === d.equipment_id))
    .sort((a, b) => asInstant(b.start_date).getTime() - asInstant(a.start_date).getTime());

  if (rows.length === 0) {
    return (
      <EmptyState
        title="No site history yet"
        description="When a machine is sent to a site, where it went and how long it worked there is written here. Go to Machines and choose Send to site."
      />
    );
  }

  return (
    <div className="bg-card border border-border-custom rounded-lg divide-y divide-border-custom">
      {rows.map((d) => {
        const mach = machines.find((m) => m.id === d.equipment_id);
        const name = mach ? machineLabel(mach) : "A machine";
        const site = siteName(d.project_id);
        // The hours the site is charged for, worked out by the server.
        const hrs = d.charged_hours ?? logged.get(d.id) ?? (d.hours_used || 0);
        const hoursPart = hrs > 0 ? `${hrs.toLocaleString("en-IN", { maximumFractionDigits: 2 })} hours` : "no hours logged";
        let meterPart = "";
        if (d.start_meter != null && d.end_meter != null) meterPart = ` (meter ${d.start_meter.toLocaleString("en-IN")} to ${d.end_meter.toLocaleString("en-IN")})`;
        else if (d.start_meter != null) meterPart = ` (meter from ${d.start_meter.toLocaleString("en-IN")})`;
        const sameYear = !d.end_date || asInstant(d.start_date).getFullYear() === asInstant(d.end_date).getFullYear();
        const text = d.end_date
          ? `${name} at ${site}, ${shortDay(d.start_date, !sameYear)} to ${shortDay(d.end_date, true)}, ${hoursPart}${meterPart}`
          : `${name} at ${site}, since ${day(d.start_date)}, ${hoursPart} so far${meterPart}`;
        return (
          <div key={d.id} className="px-4 py-3 text-xs flex items-start justify-between gap-3">
            <p className="text-foreground">{text}</p>
            {!d.end_date && <Badge tone="primary">On site now</Badge>}
          </div>
        );
      })}
    </div>
  );
}

// ─── Diesel ──────────────────────────────────────────────────────────────────

export function DieselList({
  fuel, machines, siteName, showSite,
}: {
  fuel: FuelLog[];
  machines: Equipment[];
  siteName: (id: string) => string;
  showSite: boolean;
}) {
  const rows = fuel.filter((f) => machines.some((m) => m.id === f.equipment_id));
  if (rows.length === 0) {
    return (
      <EmptyState
        title="No diesel recorded yet"
        description="Diesel filled on a machine's daily log shows here. Send a machine to a site, then use Daily log on its card."
      />
    );
  }
  const litres = rows.reduce((s, f) => s + f.liters, 0);
  const money = rows.reduce((s, f) => s + f.total_cost, 0);
  return (
    <div className="bg-background border border-border-custom rounded-lg overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-border-custom text-muted text-left">
            <th className={TH}>Date</th>
            <th className={TH}>Machine</th>
            {showSite && <th className={TH}>Site</th>}
            <th className={`${TH} text-right`}>Litres</th>
            <th className={`${TH} text-right`}>Rate</th>
            <th className={`${TH} text-right`}>Amount</th>
            <th className={TH}>Note</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((f) => (
            <tr key={f.id} className="border-b border-border-custom hover:bg-elevated transition-all">
              <td className={`${TD} text-muted whitespace-nowrap`}>{day(f.logged_date)}</td>
              <td className={`${TD} font-bold text-foreground`}>{(() => { const mm = machines.find((m) => m.id === f.equipment_id); return mm ? machineLabel(mm) : "Machine"; })()}</td>
              {showSite && <td className={`${TD} text-muted`}>{siteName(f.project_id)}</td>}
              <td className={`${TD} text-right`}>{f.liters.toLocaleString("en-IN")} L</td>
              <td className={`${TD} text-right text-muted`}>{f.cost_per_liter > 0 ? inr(f.cost_per_liter) : "Site stock"}</td>
              <td className={`${TD} text-right font-bold text-foreground`}>{inr(f.total_cost)}</td>
              <td className={`${TD} text-muted`}>{f.remarks || "—"}</td>
            </tr>
          ))}
          <tr className="bg-elevated font-bold text-foreground">
            <td className={TD} colSpan={showSite ? 3 : 2}>Total</td>
            <td className={`${TD} text-right`}>{litres.toLocaleString("en-IN")} L</td>
            <td className={TD} />
            <td className={`${TD} text-right`}>{inr(money)}</td>
            <td className={TD} />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ─── Service / repair list ───────────────────────────────────────────────────

export function ServiceList({
  items, machines, onMarkDone,
}: {
  items: MaintenanceItem[];
  machines: Equipment[];
  onMarkDone: (item: MaintenanceItem) => void;
}) {
  const today = todayLocalISO();
  const rows = items.filter((m) => machines.some((e) => e.id === m.equipment_id));
  if (rows.length === 0) {
    return (
      <EmptyState
        title="No service or repair recorded"
        description="Book a service, or record a repair that is done, with the Service / repair button."
      />
    );
  }
  return (
    <div className="bg-background border border-border-custom rounded-lg overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-border-custom text-muted text-left">
            <th className={TH}>Machine</th>
            <th className={TH}>Service / repair</th>
            <th className={TH}>Date</th>
            <th className={TH}>Done on</th>
            <th className={`${TH} text-right`}>Cost</th>
            <th className={`${TH} text-center`}>Status</th>
            <th className={TH}>Remarks</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((log) => {
            const eq = machines.find((e) => e.id === log.equipment_id);
            const chip = serviceChip(log, today);
            return (
              <tr key={log.id} className="border-b border-border-custom hover:bg-elevated transition-all">
                <td className={TD}>
                  <span className="font-bold text-foreground">{eq?.name ?? "Machine"}</span>
                  <span className="block text-[9px] text-muted">{eq?.code}</span>
                </td>
                <td className={`${TD} text-muted font-medium`}>{log.service_type}</td>
                <td className={`${TD} text-muted`}>{day(log.scheduled_date)}</td>
                <td className={`${TD} text-muted`}>{day(log.completed_date)}</td>
                <td className={`${TD} text-right font-bold text-foreground`}>{log.cost > 0 ? inr(log.cost) : <span className="text-muted">—</span>}</td>
                <td className={`${TD} text-center`}>
                  <Badge tone={chip.tone}>{chip.label}</Badge>
                  {chip.label !== "Done" && (
                    <button type="button" onClick={() => onMarkDone(log)} className="block mx-auto mt-1 text-[10px] text-primary hover:underline cursor-pointer">
                      Mark done
                    </button>
                  )}
                </td>
                <td className={`${TD} text-muted italic max-w-xs truncate`} title={log.remarks || ""}>{log.remarks || "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
