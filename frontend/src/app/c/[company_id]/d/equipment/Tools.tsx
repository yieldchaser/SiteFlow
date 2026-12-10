"use client";
// Tools and attachments kept with each machine: kelly bar, augers, drilling
// buckets, casing, chisels. They travel with their machine and are easy to
// lose, so each move and each tool check ticks off what is there. A tool not
// there is missing at that site; written off, its value is charged there.
import React, { useEffect, useMemo, useState } from "react";
import Badge, { type BadgeTone } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { todayLocalISO } from "@/lib/siteflow";
import {
  BTN_GHOST, BTN_PRIMARY, INPUT, ErrorLine, Field, Modal, apiCall, apiList, dayOnly, inr, isOnSite, machineLabel, numOrNull,
  toolLabel, useSaving, type Equipment, type Tool,
} from "./shared";

// What a piling, marine and road contractor keeps with its machines.
export const TOOL_TYPES = [
  "Kelly bar", "Auger", "Drilling bucket", "Cleaning bucket", "Core barrel", "Casing", "Casing shoe",
  "Chisel", "Tremie pipe", "Hopper", "Teeth set", "Wire rope", "Hammer", "Other",
];

export function toolChip(t: Tool): { label: string; tone: BadgeTone } {
  if (t.status === "missing") return { label: "Missing", tone: "danger" };
  if (t.status === "lost") return { label: "Written off", tone: "neutral" };
  if (t.status === "scrapped") return { label: "Scrapped", tone: "neutral" };
  return { label: "In hand", tone: "success" };
}

// ─── Add / edit a tool ───────────────────────────────────────────────────────

export function ToolFormModal({
  companyId, tool, machines, presetMachineId, onClose, onDone,
}: {
  companyId: string;
  tool: Tool | null;
  machines: Equipment[];
  presetMachineId?: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { saving, run } = useSaving();
  const [name, setName] = useState(tool?.name || "");
  const [type, setType] = useState(tool?.tool_type || "");
  const [size, setSize] = useState(tool?.size || "");
  const [tag, setTag] = useState(tool?.tag_number || "");
  const [value, setValue] = useState(tool ? String(tool.value || "") : "");
  const [machineId, setMachineId] = useState(tool ? tool.equipment_id || "" : presetMachineId || "");
  const [notes, setNotes] = useState(tool?.notes || "");
  const [error, setError] = useState("");
  // A missing or written-off tool is moved by marking it found, not here.
  const canMove = !tool || tool.status === "ok";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError("");
      const label = name.trim() || [type, size.trim()].filter(Boolean).join(" ");
      if (!label) return setError("Give the tool a name, for example Auger 600 mm.");
      const val = numOrNull(value);
      if (val !== null && val < 0) return setError("The value cannot be below zero.");
      const body: Record<string, unknown> = {
        name: label, tool_type: type || null, size: size.trim() || null, tag_number: tag.trim() || null,
        value: val ?? 0, notes: notes.trim() || null,
      };
      if (canMove) body.equipment_id = machineId || null;
      const r = tool
        ? await apiCall(`/equipment/tools/${tool.id}`, "PUT", body)
        : await apiCall(`/equipment/tools`, "POST", { ...body, company_id: companyId });
      if (!r.ok) return setError(r.error);
      onDone(tool ? `${label} saved.` : `${label} added.`);
    });
  };

  return (
    <Modal title={tool ? `Edit ${toolLabel(tool)}` : "Add a tool"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-xs">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Type">
            <select value={type} onChange={(e) => setType(e.target.value)} className={INPUT}>
              <option value="">Pick a type</option>
              {TOOL_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </Field>
          <Field label="Size (optional)">
            <input type="text" value={size} onChange={(e) => setSize(e.target.value)} className={INPUT} placeholder="e.g. 600 mm" />
          </Field>
        </div>
        <Field label="Name" hint={!name.trim() && (type || size.trim()) ? `Leave empty to call it "${[type, size.trim()].filter(Boolean).join(" ")}".` : undefined}>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} className={INPUT} placeholder="e.g. Auger 600 mm" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Tag or serial number" hint="Painted or stamped on it, to tell two alike apart.">
            <input type="text" value={tag} onChange={(e) => setTag(e.target.value)} className={INPUT} placeholder="e.g. A-07" />
          </Field>
          <Field label="Value (₹)" hint="Charged to the site if it is lost there.">
            <input type="number" inputMode="decimal" min="0" step="any" value={value} onChange={(e) => setValue(e.target.value)} className={INPUT} />
          </Field>
        </div>
        {canMove ? (
          <Field label="Kept with">
            <select value={machineId} onChange={(e) => setMachineId(e.target.value)} className={INPUT}>
              <option value="">The yard (not with a machine)</option>
              {machines.map((m) => (
                <option key={m.id} value={m.id}>
                  {machineLabel(m)} {isOnSite(m) ? `at ${m.current_project_name || "a site"}` : "in yard"}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <p className="text-muted">{toolLabel(tool!)} is {tool!.status === "missing" ? "missing" : "written off"}. Mark it found to put it with a machine again.</p>
        )}
        <Field label="Notes (optional)">
          <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className={INPUT} />
        </Field>
        <ErrorLine message={error} />
        <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
          <button type="button" onClick={onClose} className={BTN_GHOST}>Cancel</button>
          <button type="submit" disabled={saving} className={BTN_PRIMARY}>{saving ? "Saving..." : tool ? "Save" : "Add tool"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ─── Found / write off ───────────────────────────────────────────────────────

export function FoundModal({ tool, machines, onClose, onDone }: { tool: Tool; machines: Equipment[]; onClose: () => void; onDone: (m: string) => void }) {
  const { saving, run } = useSaving();
  const [when, setWhen] = useState(todayLocalISO());
  const [machineId, setMachineId] = useState(tool.equipment_id || "");
  const [error, setError] = useState("");
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError("");
      const r = await apiCall(`/equipment/tools/${tool.id}/found`, "POST", { found_on: when, equipment_id: machineId || null });
      if (!r.ok) return setError(r.error);
      onDone(tool.status === "lost"
        ? `${toolLabel(tool)} found. Its write-off is taken off ${tool.missing_at || "the site"}.`
        : `${toolLabel(tool)} found.`);
    });
  };
  return (
    <Modal title={`Found: ${toolLabel(tool)}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-xs">
        <Field label="Found on">
          <input type="date" max={todayLocalISO()} value={when} onChange={(e) => e.target.value && setWhen(e.target.value)} className={INPUT} />
        </Field>
        <Field label="Now with">
          <select value={machineId} onChange={(e) => setMachineId(e.target.value)} className={INPUT}>
            <option value="">The yard</option>
            {machines.map((m) => <option key={m.id} value={m.id}>{machineLabel(m)}</option>)}
          </select>
        </Field>
        <ErrorLine message={error} />
        <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
          <button type="button" onClick={onClose} className={BTN_GHOST}>Cancel</button>
          <button type="submit" disabled={saving} className={BTN_PRIMARY}>{saving ? "Saving..." : "Mark found"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function WriteOffModal({ tool, onClose, onDone }: { tool: Tool; onClose: () => void; onDone: (m: string) => void }) {
  const { saving, run } = useSaving();
  const [when, setWhen] = useState(todayLocalISO());
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const site = tool.status === "missing" ? tool.missing_at : tool.where !== "Yard" ? tool.where : null;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError("");
      const r = await apiCall(`/equipment/tools/${tool.id}/write-off`, "POST", { lost_on: when, note: note.trim() || null });
      if (!r.ok) return setError(r.error);
      onDone(`${toolLabel(tool)} written off.${site ? ` ${inr(tool.value)} is charged to ${site}.` : ""}`);
    });
  };
  return (
    <Modal title={`Write off: ${toolLabel(tool)}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-xs">
        <p className="text-muted">
          {site
            ? <>Its value, <strong className="text-foreground">{inr(tool.value)}</strong>, is charged to <strong className="text-foreground">{site}</strong> as a machine cost.</>
            : "It went missing in the yard, so no site is charged."}
          {" "}If it turns up later, mark it found and the charge comes off.
        </p>
        <Field label="Written off on">
          <input type="date" max={todayLocalISO()} min={tool.missing_since || undefined} value={when} onChange={(e) => e.target.value && setWhen(e.target.value)} className={INPUT} />
        </Field>
        <Field label="What happened (optional)">
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} className={INPUT} placeholder="e.g. stuck in pile P-14, could not be pulled out" />
        </Field>
        <ErrorLine message={error} />
        <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
          <button type="button" onClick={onClose} className={BTN_GHOST}>Cancel</button>
          <button type="submit" disabled={saving} className={BTN_PRIMARY.replace("bg-primary", "bg-danger")}>{saving ? "Saving..." : "Write off"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ─── Tick off the tools with a machine ───────────────────────────────────────

/**
 * Tools kept with a machine, as ticks. Used in the tool check and when the
 * machine moves. All start ticked: the user unticks what is not there.
 */
export function useMachineTools(eq: Equipment | null) {
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!eq) return;
    let live = true;
    apiList<Tool>(`/equipment/${eq.company_id}/tools`).then((rows) => {
      if (!live) return;
      const mine = (rows || []).filter((t) => t.equipment_id === eq.id && (t.status === "ok" || t.status === "missing"));
      setTools(mine);
      setTicked(new Set(mine.filter((t) => t.status === "ok").map((t) => t.id)));
    });
    return () => { live = false; };
  }, [eq]);
  const toggle = (id: string) => setTicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return { tools, ticked, toggle };
}

export function ToolTicks({
  tools, ticked, toggle, uncheckedMeans,
}: {
  tools: Tool[] | null;
  ticked: Set<string>;
  toggle: (id: string) => void;
  /** What happens to a tool left unticked, in a few words. */
  uncheckedMeans: string;
}) {
  if (tools === null) return <p className="text-muted">Loading tools...</p>;
  if (tools.length === 0) return null;
  const left = tools.filter((t) => !ticked.has(t.id) && t.status === "ok");
  return (
    <div className="space-y-1.5">
      <ul className="border border-border-custom rounded-md divide-y divide-border-custom">
        {tools.map((t) => (
          <li key={t.id}>
            <label className="flex items-center gap-2 px-3 py-2 cursor-pointer">
              <input type="checkbox" checked={ticked.has(t.id)} onChange={() => toggle(t.id)} className="accent-primary" />
              <span className="flex-1 text-foreground">{toolLabel(t)}</span>
              {t.status === "missing" && <Badge tone="danger">Missing{t.missing_at ? ` at ${t.missing_at}` : ""}</Badge>}
            </label>
          </li>
        ))}
      </ul>
      {left.length > 0 && (
        <p className="text-warning">Not ticked: {left.map(toolLabel).join(", ")}. {uncheckedMeans}</p>
      )}
    </div>
  );
}

/** Save a tick-off. Returns an error message, or "" when saved. */
export async function saveToolCheck(eq: Equipment, checkDate: string, ticked: Set<string>): Promise<{ error: string; summary: string }> {
  const r = await apiCall<{ missing: string[]; found: string[]; left_in_yard: string[] }>(
    `/equipment/${eq.id}/tool-check`, "POST", { check_date: checkDate, present_ids: Array.from(ticked) });
  if (!r.ok) return { error: r.error, summary: "" };
  const d = r.data || { missing: [], found: [], left_in_yard: [] };
  const parts = [
    d.missing.length ? `Missing: ${d.missing.join(", ")}.` : "",
    d.found.length ? `Found: ${d.found.join(", ")}.` : "",
    d.left_in_yard.length ? `Left in the yard: ${d.left_in_yard.join(", ")}.` : "",
  ].filter(Boolean);
  return { error: "", summary: parts.join(" ") };
}

export function MachineToolsModal({
  eq, onClose, onDone, onAddTool,
}: {
  eq: Equipment;
  onClose: () => void;
  onDone: (message: string) => void;
  onAddTool: (eq: Equipment) => void;
}) {
  const { saving, run } = useSaving();
  const { tools, ticked, toggle } = useMachineTools(eq);
  const [when, setWhen] = useState(todayLocalISO());
  const [error, setError] = useState("");
  const onSite = isOnSite(eq);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError("");
      const r = await saveToolCheck(eq, when, ticked);
      if (r.error) return setError(r.error);
      onDone(`Tools checked on ${machineLabel(eq)}. ${r.summary || "All there."}`);
    });
  };

  return (
    <Modal title={`Tools with ${machineLabel(eq)}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-xs">
        {tools === null ? (
          // Nothing to tick or save until the list is in.
          <p className="text-muted py-6 text-center">Loading tools...</p>
        ) : tools.length === 0 ? (
          <EmptyState
            title="No tools listed with this machine"
            description="List its kelly bar, augers, buckets and casing, so you can tick them off at every move and see when one goes missing."
            action={{ label: "+ Add a tool", onClick: () => onAddTool(eq) }}
            compact
          />
        ) : (
          <>
            <p className="text-muted">Tick each tool that is with the machine{onSite ? ` at ${eq.current_project_name || "the site"}` : " in the yard"}.</p>
            <Field label="Checked on">
              <input type="date" max={todayLocalISO()} value={when} onChange={(e) => e.target.value && setWhen(e.target.value)} className={INPUT} />
            </Field>
            <ToolTicks
              tools={tools}
              ticked={ticked}
              toggle={toggle}
              uncheckedMeans={onSite ? `They will be marked missing at ${eq.current_project_name || "the site"}.` : "They will stay in the yard."}
            />
            <button type="button" onClick={() => onAddTool(eq)} className="text-primary font-bold hover:underline cursor-pointer">+ Add a tool to this machine</button>
            <ErrorLine message={error} />
            <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
              <button type="button" onClick={onClose} className={BTN_GHOST}>Close</button>
              <button type="submit" disabled={saving || !tools} className={BTN_PRIMARY}>{saving ? "Saving..." : "Save check"}</button>
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}

// ─── Tools tab ───────────────────────────────────────────────────────────────

type ToolFilter = "all" | "missing" | "site" | "yard" | "gone";

export function ToolsTab({
  companyId, machines, refreshKey, onChanged, onError,
}: {
  companyId: string;
  machines: Equipment[];
  refreshKey: number;
  onChanged: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [filter, setFilter] = useState<ToolFilter>("all");
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState<
    | { kind: "form"; tool: Tool | null }
    | { kind: "found"; tool: Tool }
    | { kind: "writeoff"; tool: Tool }
    | null
  >(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    apiList<Tool>(`/equipment/${companyId}/tools`).then((rows) => {
      if (!live) return;
      if (rows === null) onError("Could not load the tools. Check your internet and reload the page.");
      setTools(rows || []);
    });
    return () => { live = false; };
  }, [companyId, refreshKey, tick, onError]);

  const done = (message: string) => {
    setModal(null);
    setTick((k) => k + 1);
    onChanged(message);
  };

  const inHand = (t: Tool) => t.status === "ok" || t.status === "missing";
  const list = useMemo(() => tools || [], [tools]);
  const counts = useMemo(() => ({
    total: list.filter(inHand).length,
    site: list.filter((t) => t.status === "ok" && t.where_project_id).length,
    yard: list.filter((t) => t.status === "ok" && !t.where_project_id).length,
    missing: list.filter((t) => t.status === "missing"),
    lostValue: list.filter((t) => t.status === "lost").reduce((s, t) => s + (t.value || 0), 0),
  }), [list]);

  const needle = search.trim().toLowerCase();
  const shown = list.filter((t) => {
    if (filter === "missing" && t.status !== "missing") return false;
    if (filter === "site" && !(t.status === "ok" && t.where_project_id)) return false;
    if (filter === "yard" && !(t.status === "ok" && !t.where_project_id)) return false;
    if (filter === "gone" && !(t.status === "lost" || t.status === "scrapped")) return false;
    if (filter === "all" && !inHand(t)) return false;
    return !needle || [t.name, t.tag_number || "", t.tool_type || "", t.equipment_name || "", t.equipment_code || "", t.where]
      .some((x) => x.toLowerCase().includes(needle));
  });

  const act = async (t: Tool, kind: "scrap" | "delete") => {
    if (kind === "scrap" && !window.confirm(`Scrap ${toolLabel(t)}? It is worn out and no longer counted. No site is charged.`)) return;
    if (kind === "delete" && !window.confirm(`Delete ${toolLabel(t)}? Use this only for a tool added by mistake.`)) return;
    const r = kind === "scrap"
      ? await apiCall(`/equipment/tools/${t.id}/scrap`, "POST")
      : await apiCall(`/equipment/tools/${t.id}`, "DELETE");
    if (!r.ok) return onError(r.error);
    done(kind === "scrap" ? `${toolLabel(t)} scrapped.` : `${toolLabel(t)} deleted.`);
  };

  const FILTERS: { id: ToolFilter; label: string }[] = [
    { id: "all", label: "All in hand" },
    { id: "missing", label: `Missing${counts.missing.length ? ` (${counts.missing.length})` : ""}` },
    { id: "site", label: "On site" },
    { id: "yard", label: "In yard" },
    { id: "gone", label: "Written off and scrapped" },
  ];
  const btn = "px-2 py-1 rounded border border-border-custom text-[10px] font-semibold text-muted hover:text-foreground cursor-pointer";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted max-w-2xl">
          Kelly bars, augers, buckets, casing: each tool is kept with a machine and goes wherever it goes. Tick them off at every move or with Tools on the machine. One not there is missing at that site; written off, its value is charged to that site.
        </p>
        <button type="button" onClick={() => setModal({ kind: "form", tool: null })} className="text-xs bg-primary text-white px-3 py-1.5 rounded-md font-bold cursor-pointer">
          + Add tool
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: "Tools in hand", value: String(counts.total), color: "text-foreground" },
          { label: "With machines on site", value: String(counts.site), color: "text-primary" },
          { label: "Missing", value: String(counts.missing.length), color: counts.missing.length ? "text-danger" : "text-foreground" },
          { label: "Written off (value)", value: inr(counts.lostValue), color: "text-foreground" },
        ].map((s) => (
          <div key={s.label} className="bg-input border border-border-custom rounded-md p-4">
            <span className="text-[9px] uppercase text-muted tracking-wider block">{s.label}</span>
            <strong className={`text-lg font-extrabold mt-1 block ${s.color}`}>{s.value}</strong>
          </div>
        ))}
      </div>

      {counts.missing.length > 0 && filter !== "missing" && (
        <div className="p-3 bg-danger/10 border border-danger/20 text-danger rounded-lg text-xs">
          <strong className="text-foreground">Missing: </strong>
          {counts.missing.map((t) => `${toolLabel(t)} at ${t.missing_at || "the yard"} since ${dayOnly(t.missing_since)}`).join("; ")}.
          {" "}Find it, or write it off.
        </div>
      )}

      {tools === null ? (
        <p className="text-xs text-muted">Loading tools...</p>
      ) : list.length === 0 ? (
        <EmptyState
          title="No tools listed yet"
          description="Add each rig's kelly bar, augers, buckets and casing with their value, so a missing one shows up at the next move or check."
          action={{ label: "+ Add tool", onClick: () => setModal({ kind: "form", tool: null }) }}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-wrap gap-1.5">
              {FILTERS.map((f) => (
                <button key={f.id} type="button" onClick={() => setFilter(f.id)}
                  className={`text-xs px-3 py-1.5 rounded-full border font-semibold cursor-pointer ${filter === f.id ? "bg-primary text-white border-primary" : "bg-elevated text-muted border-border-custom hover:text-foreground"}`}>
                  {f.label}
                </button>
              ))}
            </div>
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search tool, tag, machine or site"
              className="ml-auto w-full sm:w-64 bg-input border border-border-custom rounded-lg p-2 text-sm text-foreground" />
          </div>
          <div className="bg-card border border-border-custom rounded-lg overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border-custom text-muted text-left">
                  <th className="px-4 py-3 font-semibold">Tool</th>
                  <th className="px-4 py-3 font-semibold">With machine</th>
                  <th className="px-4 py-3 font-semibold">Where</th>
                  <th className="px-4 py-3 font-semibold text-right">Value</th>
                  <th className="px-4 py-3 font-semibold">Last checked</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {shown.length === 0 ? (
                  <tr><td colSpan={7} className="p-6 text-center text-muted">
                    {needle ? "No tools match the search." : filter === "all" ? "No tools in hand. Written-off and scrapped ones are under Written off and scrapped." : "None here. Choose All in hand to see every tool."}
                  </td></tr>
                ) : shown.map((t) => {
                  const chip = toolChip(t);
                  return (
                    <tr key={t.id} className="border-b border-border-custom hover:bg-elevated">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-foreground">{toolLabel(t)}</div>
                        {t.tool_type && <div className="text-[10px] text-muted">{t.tool_type}{t.size ? `, ${t.size}` : ""}</div>}
                      </td>
                      <td className="px-4 py-3 text-muted">{t.equipment_name ? `${t.equipment_name}${t.equipment_code ? ` (${t.equipment_code})` : ""}` : "—"}</td>
                      <td className="px-4 py-3 text-foreground">
                        {t.where}
                        {t.status === "missing" && t.missing_since && <div className="text-[10px] text-danger">since {dayOnly(t.missing_since)}</div>}
                        {t.status === "lost" && t.missing_at && <div className="text-[10px] text-muted">charged to {t.missing_at}</div>}
                      </td>
                      <td className="px-4 py-3 text-right text-foreground">{t.value ? inr(t.value) : "—"}</td>
                      <td className="px-4 py-3 text-muted">{dayOnly(t.last_checked_on)}</td>
                      <td className="px-4 py-3"><Badge tone={chip.tone}>{chip.label}</Badge></td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5 justify-end">
                          {(t.status === "missing" || t.status === "lost") && (
                            <button type="button" onClick={() => setModal({ kind: "found", tool: t })} className={`${btn} text-success`}>Found</button>
                          )}
                          {(t.status === "missing" || t.status === "ok") && (
                            <button type="button" onClick={() => setModal({ kind: "writeoff", tool: t })} className={`${btn} hover:text-danger`}>Write off</button>
                          )}
                          {t.status !== "scrapped" && (
                            <button type="button" onClick={() => setModal({ kind: "form", tool: t })} className={btn}>Edit</button>
                          )}
                          {t.status === "ok" && (
                            <button type="button" onClick={() => void act(t, "scrap")} className={btn}>Scrap</button>
                          )}
                          {(t.status === "ok" || t.status === "scrapped") && (
                            <button type="button" onClick={() => void act(t, "delete")} className={`${btn} hover:text-danger`}>Delete</button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {modal?.kind === "form" && (
        <ToolFormModal companyId={companyId} tool={modal.tool} machines={machines} onClose={() => setModal(null)} onDone={done} />
      )}
      {modal?.kind === "found" && <FoundModal tool={modal.tool} machines={machines} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === "writeoff" && <WriteOffModal tool={modal.tool} onClose={() => setModal(null)} onDone={done} />}
    </div>
  );
}
