"use client";
import React, { useState } from "react";
import { EQUIPMENT_CATEGORIES } from "@/lib/equipmentCategories";
import { localInputToInstantISO, nowLocalISO, todayLocalISO } from "@/lib/siteflow";
import {
  BTN_GHOST, BTN_PRIMARY, INPUT, ErrorLine, Field, Modal, apiCall, dayOnly, hoursText, isHired, isOnSite, machineLabel, numOrNull,
  uploadPhoto, useSaving, type DailyLog, type Equipment, type SiteOption, type WorkStatus,
} from "./shared";
import { ToolTicks, saveToolCheck, useMachineTools } from "./Tools";

// ─── Send to site / Move to another site ─────────────────────────────────────

export function SendToSiteModal({
  eq, machines, sites, presetSiteId, onClose, onDone,
}: {
  eq?: Equipment | null;
  /** When no machine is chosen yet, pick one from this list. */
  machines?: Equipment[];
  sites: SiteOption[];
  presetSiteId?: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { saving, run } = useSaving();
  const [machineId, setMachineId] = useState(eq?.id || "");
  const [siteId, setSiteId] = useState(presetSiteId || "");
  const [when, setWhen] = useState(nowLocalISO());
  const [meter, setMeter] = useState("");
  const [remarks, setRemarks] = useState("");
  const [error, setError] = useState("");

  const cur = eq || machines?.find((m) => m.id === machineId) || null;
  const moving = cur ? isOnSite(cur) : false;
  const choices = sites.filter((s) => s.id !== cur?.current_project_id);
  const site = sites.find((s) => s.id === siteId);
  const meterRequired = moving && cur?.last_meter != null;
  // The machine's tools go with it; unticked ones are left behind.
  const { tools, ticked, toggle } = useMachineTools(cur);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError("");
      if (!cur) return setError("Pick the machine.");
      if (!siteId) return setError("Pick the site.");
      const start = localInputToInstantISO(when);
      if (!start) return setError("Enter the date and time.");
      const meterNum = numOrNull(meter);
      if (meterRequired && meterNum === null) return setError(`Enter the hour meter reading now, so the hours ${machineLabel(cur)} worked can be closed.`);
      const body: Record<string, unknown> = { project_id: siteId, start_date: start };
      if (meterNum !== null) body.start_meter = meterNum;
      if (remarks.trim()) body.remarks = remarks.trim();
      // Tick off the tools before the move, while the machine is still where
      // it was: one left behind is missing there (or stays in the yard).
      let toolNote = "";
      if (tools && tools.length > 0) {
        const c = await saveToolCheck(cur, when.slice(0, 10), ticked);
        if (c.error) return setError(c.error);
        toolNote = c.summary ? ` ${c.summary}` : "";
      }
      const r = await apiCall(`/equipment/${cur.id}/deploy`, "POST", body);
      if (!r.ok) return setError(r.error);
      onDone((moving ? `${machineLabel(cur)} moved to ${site?.name || "the new site"}.` : `${machineLabel(cur)} sent to ${site?.name || "the site"}.`) + toolNote);
    });
  };

  return (
    <Modal title={cur ? `${moving ? "Move to another site" : "Send to site"}: ${machineLabel(cur)}` : "Bring a machine here"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-xs">
        {!eq && (
          <Field label="Machine">
            <select value={machineId} onChange={(e) => setMachineId(e.target.value)} className={INPUT}>
              <option value="">Pick a machine</option>
              {(machines || []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.code}) {isOnSite(m) ? `at ${m.current_project_name || "a site"}` : "in yard"}
                </option>
              ))}
            </select>
          </Field>
        )}
        {presetSiteId ? (
          <p className="text-foreground">Site: <strong>{site?.name || "This site"}</strong></p>
        ) : (
          <Field label="Site">
            <select value={siteId} onChange={(e) => setSiteId(e.target.value)} className={INPUT}>
              <option value="">Pick a site</option>
              {choices.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
        )}
        <Field label={moving ? "Date and time of the move" : "Date and time it reaches the site"}>
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className={INPUT} />
        </Field>
        <Field
          label={meterRequired ? "Hour meter reading now" : "Hour meter reading now (optional)"}
          hint={cur?.last_meter != null ? `Last reading written: ${cur.last_meter.toLocaleString("en-IN")}` : undefined}
        >
          <input type="number" inputMode="decimal" min="0" step="any" value={meter} onChange={(e) => setMeter(e.target.value)} className={INPUT} placeholder="e.g. 1250.5" />
        </Field>
        {moving && cur && (
          <p className="text-muted">
            {machineLabel(cur)} will leave {cur.current_project_name || "its current site"} at this reading and start at {site?.name || "the new site"}.
          </p>
        )}
        {cur && tools && tools.length > 0 && (
          <Field label="Tools going with it">
            <ToolTicks
              tools={tools}
              ticked={ticked}
              toggle={toggle}
              uncheckedMeans={moving ? `They will be marked missing at ${cur.current_project_name || "the old site"}.` : "They will stay in the yard."}
            />
          </Field>
        )}
        <Field label="Remarks (optional)">
          <input type="text" value={remarks} onChange={(e) => setRemarks(e.target.value)} className={INPUT} />
        </Field>
        <ErrorLine message={error} />
        <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
          <button type="button" onClick={onClose} className={BTN_GHOST}>Cancel</button>
          <button type="submit" disabled={saving} className={BTN_PRIMARY}>{saving ? "Saving..." : moving ? "Move machine" : "Send to site"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ─── Back to yard ────────────────────────────────────────────────────────────

export function BackToYardModal({ eq, onClose, onDone }: { eq: Equipment; onClose: () => void; onDone: (message: string) => void }) {
  const { saving, run } = useSaving();
  const [when, setWhen] = useState(nowLocalISO());
  const [meter, setMeter] = useState("");
  const [hours, setHours] = useState("");
  const [remarks, setRemarks] = useState("");
  const [error, setError] = useState("");
  const { tools, ticked, toggle } = useMachineTools(eq);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError("");
      if (!eq.current_deployment_id) return setError(`${machineLabel(eq)} is not on a site.`);
      const end = localInputToInstantISO(when);
      if (!end) return setError("Enter the date and time.");
      const body: Record<string, unknown> = { end_date: end };
      const meterNum = numOrNull(meter);
      const hoursNum = numOrNull(hours);
      if (meterNum !== null) body.end_meter = meterNum;
      if (hoursNum !== null) body.hours_used = hoursNum;
      if (remarks.trim()) body.remarks = remarks.trim();
      let toolNote = "";
      if (tools && tools.length > 0) {
        const c = await saveToolCheck(eq, when.slice(0, 10), ticked);
        if (c.error) return setError(c.error);
        toolNote = c.summary ? ` ${c.summary}` : "";
      }
      const r = await apiCall(`/equipment/deployments/${eq.current_deployment_id}/return`, "PATCH", body);
      if (!r.ok) return setError(r.error);
      onDone(`${machineLabel(eq)} is back in the yard.${toolNote}`);
    });
  };

  return (
    <Modal title={`Back to yard: ${machineLabel(eq)}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-xs">
        <p className="text-muted">{machineLabel(eq)} leaves {eq.current_project_name || "the site"} and goes to the yard.</p>
        <Field label="Date and time it left the site">
          <input type="datetime-local" max={nowLocalISO()} value={when} onChange={(e) => setWhen(e.target.value)} className={INPUT} />
        </Field>
        <Field
          label="Hour meter reading now"
          hint={eq.last_meter != null ? `Last reading written: ${eq.last_meter.toLocaleString("en-IN")}` : undefined}
        >
          <input type="number" inputMode="decimal" min="0" step="any" value={meter} onChange={(e) => setMeter(e.target.value)} className={INPUT} />
        </Field>
        <Field label="Hours worked on this site (optional)" hint="Leave empty to work it out from the meter.">
          <input type="number" inputMode="decimal" min="0" step="any" value={hours} onChange={(e) => setHours(e.target.value)} className={INPUT} />
        </Field>
        {tools && tools.length > 0 && (
          <Field label="Tools coming back with it">
            <ToolTicks tools={tools} ticked={ticked} toggle={toggle}
              uncheckedMeans={`They will be marked missing at ${eq.current_project_name || "the site"}.`} />
          </Field>
        )}
        <Field label="Remarks (optional)">
          <input type="text" value={remarks} onChange={(e) => setRemarks(e.target.value)} className={INPUT} />
        </Field>
        <ErrorLine message={error} />
        <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
          <button type="button" onClick={onClose} className={BTN_GHOST}>Cancel</button>
          <button type="submit" disabled={saving} className={BTN_PRIMARY}>{saving ? "Saving..." : "Back to yard"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ─── Daily log ───────────────────────────────────────────────────────────────

const STATUS_BUTTONS: { id: WorkStatus; label: string; on: string }[] = [
  { id: "worked", label: "Worked", on: "bg-success text-white border-success" },
  { id: "idle", label: "Idle", on: "bg-warning text-white border-warning" },
  { id: "breakdown", label: "Breakdown", on: "bg-danger text-white border-danger" },
];

function StatusButtons({ value, onChange }: { value: WorkStatus; onChange: (v: WorkStatus) => void }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {STATUS_BUTTONS.map((b) => (
        <button
          key={b.id}
          type="button"
          onClick={() => onChange(b.id)}
          className={`py-3 rounded-lg border text-sm font-bold cursor-pointer ${value === b.id ? b.on : "bg-input border-border-custom text-muted"}`}
        >
          {b.label}
        </button>
      ))}
    </div>
  );
}

export function DailyLogModal({ eq, onClose, onDone }: { eq: Equipment; onClose: () => void; onDone: (message: string) => void }) {
  const { saving, run } = useSaving();
  const [date, setDate] = useState(todayLocalISO());
  const [status, setStatus] = useState<WorkStatus>("worked");
  const [hours, setHours] = useState("");
  const [meter, setMeter] = useState("");
  const [litres, setLitres] = useState("");
  const [rate, setRate] = useState("");
  const [remarks, setRemarks] = useState("");
  const [error, setError] = useState("");

  const meterNum = numOrNull(meter);
  const live = meterNum !== null && eq.last_meter != null ? Math.round((meterNum - eq.last_meter) * 100) / 100 : null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError("");
      if (!date) return setError("Pick the date.");
      if (date > todayLocalISO()) return setError("The log date cannot be in the future.");
      const hoursNum = numOrNull(hours);
      const litresNum = numOrNull(litres);
      const rateNum = numOrNull(rate);
      if (hoursNum !== null && (hoursNum < 0 || hoursNum > 24)) return setError("Hours worked must be between 0 and 24.");
      if (status === "worked" && hoursNum === null && meterNum === null) {
        return setError("Enter the hours worked, or the hour meter reading at the end of the day.");
      }
      if (litresNum !== null && litresNum > 0 && rateNum === null) {
        return setError("Enter the diesel rate per litre, or 0 if the diesel came from the site's own stock.");
      }
      const body: Record<string, unknown> = { log_date: date, work_status: status };
      if (hoursNum !== null) body.hours_worked = hoursNum;
      if (meterNum !== null) body.meter_reading = meterNum;
      if (remarks.trim()) body.remarks = remarks.trim();
      if (litresNum !== null && litresNum > 0) {
        body.diesel_litres = litresNum;
        body.diesel_rate = rateNum;
      }
      const r = await apiCall<DailyLog>(`/equipment/${eq.id}/daily-logs`, "POST", body);
      if (!r.ok) return setError(r.error);
      const saved = r.data?.hours_worked;
      onDone(status === "worked" ? `Log saved for ${machineLabel(eq)}: ${hoursText(saved ?? 0)} worked.` : `Log saved for ${machineLabel(eq)}: ${status === "breakdown" ? "breakdown" : "idle"} day.`);
    });
  };

  return (
    <Modal title={`Daily log: ${machineLabel(eq)}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-xs">
        <p className="text-muted">{eq.current_project_name ? `At ${eq.current_project_name}` : ""}</p>
        <Field label="Date">
          <input type="date" max={todayLocalISO()} value={date} onChange={(e) => setDate(e.target.value)} className={INPUT} />
        </Field>
        <StatusButtons value={status} onChange={setStatus} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Hours worked">
            <input type="number" inputMode="decimal" min="0" max="24" step="any" value={hours} onChange={(e) => setHours(e.target.value)} className={INPUT} placeholder="e.g. 8.5" />
          </Field>
          <Field label="Hour meter at end of day" hint={eq.last_meter != null ? `Last: ${eq.last_meter.toLocaleString("en-IN")}` : undefined}>
            <input type="number" inputMode="decimal" min="0" step="any" value={meter} onChange={(e) => setMeter(e.target.value)} className={INPUT} placeholder="e.g. 1258" />
          </Field>
        </div>
        <p className="text-[10px] text-muted">Fill in one of the two. The meter gives the hours by itself.</p>
        {live !== null && (
          <p className={live < 0 || live > 24 ? "text-danger font-bold" : "text-success font-bold"}>
            {live < 0 ? `This is lower than the last reading (${eq.last_meter}). Check it.` : live > 24 ? `That is ${live.toLocaleString("en-IN")} hours since the last reading, more than a day. Enter today's hours worked instead, or fill in the days in between first.` : `Hours worked: ${live.toLocaleString("en-IN")}`}
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Diesel filled (litres)">
            <input type="number" inputMode="decimal" min="0" step="any" value={litres} onChange={(e) => setLitres(e.target.value)} className={INPUT} placeholder="e.g. 120" />
          </Field>
          <Field label="Diesel rate (₹ per litre)" hint="0 if from site stock">
            <input type="number" inputMode="decimal" min="0" step="any" value={rate} onChange={(e) => setRate(e.target.value)} className={INPUT} placeholder="e.g. 92" />
          </Field>
        </div>
        <Field label="Remarks (optional)">
          <input
            type="text"
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
            className={INPUT}
            placeholder={status === "breakdown" ? "What broke? e.g. hydraulic hose" : "Anything worth noting"}
          />
        </Field>
        <ErrorLine message={error} />
        <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
          <button type="button" onClick={onClose} className={BTN_GHOST}>Cancel</button>
          <button type="submit" disabled={saving} className={BTN_PRIMARY}>{saving ? "Saving..." : "Save log"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ─── Edit a log line ─────────────────────────────────────────────────────────

export function LogEditModal({ log, onClose, onDone }: { log: DailyLog; onClose: () => void; onDone: (message: string) => void }) {
  const { saving, run } = useSaving();
  const [status, setStatus] = useState<WorkStatus>((log.work_status as WorkStatus) || "worked");
  const [hours, setHours] = useState(String(log.hours_worked ?? ""));
  const [meter, setMeter] = useState(log.meter_reading != null ? String(log.meter_reading) : "");
  const [remarks, setRemarks] = useState(log.remarks || "");
  const [error, setError] = useState("");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError("");
      const hoursNum = numOrNull(hours);
      const meterNum = numOrNull(meter);
      if (hoursNum !== null && (hoursNum < 0 || hoursNum > 24)) return setError("Hours worked must be between 0 and 24.");
      const body: Record<string, unknown> = { work_status: status, remarks: remarks.trim() };
      if (hoursNum !== null && hoursNum !== log.hours_worked) body.hours_worked = hoursNum;
      if (meterNum !== log.meter_reading) body.meter_reading = meterNum;
      const r = await apiCall(`/equipment/daily-logs/${log.id}`, "PUT", body);
      if (!r.ok) return setError(r.error);
      onDone("Log line updated.");
    });
  };

  return (
    <Modal title={`Edit log: ${log.equipment_name || "Machine"}, ${dayOnly(log.log_date)}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-xs">
        <StatusButtons value={status} onChange={setStatus} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Hours worked">
            <input type="number" inputMode="decimal" min="0" max="24" step="any" value={hours} onChange={(e) => setHours(e.target.value)} className={INPUT} />
          </Field>
          <Field label="Hour meter at end of day">
            <input type="number" inputMode="decimal" min="0" step="any" value={meter} onChange={(e) => setMeter(e.target.value)} className={INPUT} />
          </Field>
        </div>
        <Field label="Remarks">
          <input type="text" value={remarks} onChange={(e) => setRemarks(e.target.value)} className={INPUT} />
        </Field>
        <ErrorLine message={error} />
        <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
          <button type="button" onClick={onClose} className={BTN_GHOST}>Cancel</button>
          <button type="submit" disabled={saving} className={BTN_PRIMARY}>{saving ? "Saving..." : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ─── Service / repair ────────────────────────────────────────────────────────

export interface ServiceInitial {
  equipmentId?: string;
  serviceType?: string;
  date?: string;
  cost?: string;
  status?: "scheduled" | "completed";
  remarks?: string;
}

export function ServiceModal({
  machines, initial, onClose, onDone,
}: {
  machines: Equipment[];
  initial?: ServiceInitial;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { saving, run } = useSaving();
  const [equipmentId, setEquipmentId] = useState(initial?.equipmentId || machines[0]?.id || "");
  const [serviceType, setServiceType] = useState(initial?.serviceType || "");
  const [date, setDate] = useState(initial?.date || todayLocalISO());
  const [cost, setCost] = useState(initial?.cost || "");
  const [status, setStatus] = useState<"scheduled" | "completed">(initial?.status || "scheduled");
  const [remarks, setRemarks] = useState(initial?.remarks || "");
  const [error, setError] = useState("");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError("");
      if (!equipmentId) return setError("Pick the machine.");
      if (!serviceType.trim()) return setError("Write what the service or repair is.");
      if (!date) return setError("Pick the date.");
      const costNum = numOrNull(cost);
      const r = await apiCall(`/equipment/${equipmentId}/maintenance`, "POST", {
        service_type: serviceType.trim(),
        scheduled_date: new Date(`${date}T09:00:00`).toISOString(),
        cost: costNum ?? 0,
        status,
        remarks: remarks.trim() || null,
      });
      if (!r.ok) return setError(r.error);
      onDone(status === "completed" ? "Service recorded as done." : "Service booked.");
    });
  };

  return (
    <Modal title="Service / repair" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-xs">
        <Field label="Machine">
          <select value={equipmentId} onChange={(e) => setEquipmentId(e.target.value)} className={INPUT}>
            {machines.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.code})</option>)}
          </select>
        </Field>
        <Field label="What is it">
          <input type="text" value={serviceType} onChange={(e) => setServiceType(e.target.value)} className={INPUT} placeholder="e.g. 500-hour service, hydraulic hose" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={INPUT} />
          </Field>
          <Field label="Cost (₹)">
            <input type="number" inputMode="decimal" min="0" step="any" value={cost} onChange={(e) => setCost(e.target.value)} className={INPUT} placeholder="e.g. 18000" />
          </Field>
        </div>
        <Field label="Status">
          <select value={status} onChange={(e) => setStatus(e.target.value as "scheduled" | "completed")} className={INPUT}>
            <option value="scheduled">Booked</option>
            <option value="completed">Done</option>
          </select>
        </Field>
        <Field label="Remarks (optional)">
          <input type="text" value={remarks} onChange={(e) => setRemarks(e.target.value)} className={INPUT} placeholder="Workshop, mechanic, parts" />
        </Field>
        <p className="text-[10px] text-muted">A booked service past its date shows the machine as due for service. Choose Done once the work is finished.</p>
        <ErrorLine message={error} />
        <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
          <button type="button" onClick={onClose} className={BTN_GHOST}>Cancel</button>
          <button type="submit" disabled={saving} className={BTN_PRIMARY}>{saving ? "Saving..." : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}

// ─── Add / edit a machine ────────────────────────────────────────────────────

export function MachineFormModal({
  companyId, eq, onClose, onDone,
}: {
  companyId: string;
  eq: Equipment | null;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { saving, run } = useSaving();
  const photo = useSaving();
  const [name, setName] = useState(eq?.name || "");
  const [code, setCode] = useState(eq?.code || "");
  const [category, setCategory] = useState(eq?.category || "Hydraulic Piling Rig");
  const [ownership, setOwnership] = useState(eq?.ownership_type || "Owned");
  const [rate, setRate] = useState(eq?.hourly_rate != null ? String(eq.hourly_rate) : "");
  const [statusVal, setStatusVal] = useState(eq && eq.status !== "deployed" ? eq.status : "available");
  const [photoUrl, setPhotoUrl] = useState(eq?.photo_url || "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState("");

  const onSite = eq ? isOnSite(eq) : false;
  const hired = isHired(ownership);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setError("");
      const errs: Record<string, string> = {};
      if (!name.trim()) errs.name = "Enter the machine name.";
      if (!code.trim()) errs.code = "Enter the machine code.";
      setErrors(errs);
      if (Object.keys(errs).length > 0) return;
      const body: Record<string, unknown> = {
        name: name.trim(),
        code: code.trim(),
        category,
        ownership_type: ownership,
        hourly_rate: numOrNull(rate) ?? 0,
      };
      if (eq) {
        if (!onSite && statusVal !== eq.status) body.status = statusVal;
      } else {
        body.company_id = companyId;
      }
      const r = await apiCall(eq ? `/equipment/${eq.id}` : "/equipment", eq ? "PUT" : "POST", body);
      if (!r.ok) return setError(r.error);
      onDone(eq ? `${name.trim()} updated.` : `${name.trim()} added. Open its card to add a photo or send it to a site.`);
    });
  };

  const pickPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !eq) return;
    void photo.run(async () => {
      setError("");
      const r = await uploadPhoto(eq.id, file);
      if (!r.ok) return setError(r.error);
      setPhotoUrl(r.data?.photo_url || "");
    });
  };

  const removePhoto = () => {
    if (!eq) return;
    void photo.run(async () => {
      setError("");
      const r = await apiCall(`/equipment/${eq.id}/photo`, "DELETE");
      if (!r.ok) return setError(r.error);
      setPhotoUrl("");
    });
  };

  const remove = () => {
    if (!eq) return;
    if (!window.confirm(`Delete ${machineLabel(eq)}? This cannot be undone.`)) return;
    void run(async () => {
      setError("");
      const r = await apiCall(`/equipment/${eq.id}`, "DELETE");
      if (!r.ok) return setError(r.status === 409 ? `${r.error} You can mark it Not in use instead.` : r.error);
      onDone(`${machineLabel(eq)} deleted.`);
    });
  };

  return (
    <Modal title={eq ? `Edit machine: ${machineLabel(eq)}` : "Add machine"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-xs">
        <Field label="Machine name">
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} className={INPUT} placeholder="Rotary Piling Rig XR-210i-01" />
          {errors.name && <p className="text-danger text-[10px]">{errors.name}</p>}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Machine code">
            <input type="text" value={code} onChange={(e) => setCode(e.target.value)} className={INPUT} placeholder="XR-210i-01" />
            {errors.code && <p className="text-danger text-[10px]">{errors.code}</p>}
          </Field>
          <Field
            label="Hourly rate (₹)"
            hint={hired ? "Hired machines are paid by their hire bills." : "Set the hourly rate so its hours are charged to the site."}
          >
            <input type="number" inputMode="decimal" min="0" step="any" value={rate} onChange={(e) => setRate(e.target.value)} className={INPUT} placeholder="e.g. 4000" />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category">
            <select value={category} onChange={(e) => setCategory(e.target.value)} className={INPUT}>
              {EQUIPMENT_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="Owned or hired">
            <select value={ownership} onChange={(e) => setOwnership(e.target.value)} className={INPUT}>
              <option value="Owned">Owned</option>
              <option value="Hired">Hired</option>
            </select>
          </Field>
        </div>
        {eq && (
          <Field label="Status" hint={onSite ? `It is at ${eq.current_project_name || "a site"}. Use Back to yard before changing this.` : undefined}>
            <select value={onSite ? "deployed" : statusVal} onChange={(e) => setStatusVal(e.target.value)} disabled={onSite} className={INPUT}>
              {onSite && <option value="deployed">On site</option>}
              <option value="available">Available</option>
              <option value="maintenance">In service/repair</option>
              <option value="inactive">Not in use</option>
            </select>
          </Field>
        )}
        {eq && (
          <Field label="Photo">
            <div className="flex items-center gap-3">
              {photoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={photoUrl} alt={eq.name} className="h-14 w-20 object-cover rounded-md border border-border-custom" />
              ) : (
                <span className="text-muted">No photo yet</span>
              )}
              <label className={`px-3 py-1.5 bg-elevated border border-border-custom rounded-md text-foreground font-bold cursor-pointer ${photo.saving ? "opacity-60 pointer-events-none" : ""}`}>
                {photo.saving ? "Saving..." : photoUrl ? "Change photo" : "Add photo"}
                <input type="file" accept="image/*" capture="environment" className="hidden" onChange={pickPhoto} disabled={photo.saving} />
              </label>
              {photoUrl && (
                <button type="button" onClick={removePhoto} disabled={photo.saving} className="text-danger hover:underline cursor-pointer disabled:opacity-60">Remove</button>
              )}
            </div>
          </Field>
        )}
        <ErrorLine message={error} />
        <div className="flex gap-2 justify-between border-t border-border-custom pt-4">
          {eq ? (
            <button type="button" onClick={remove} disabled={saving} className="px-3 py-2 text-danger text-xs hover:underline cursor-pointer disabled:opacity-60">Delete machine</button>
          ) : <span />}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className={BTN_GHOST}>Cancel</button>
            <button type="submit" disabled={saving} className={BTN_PRIMARY}>{saving ? "Saving..." : eq ? "Save changes" : "Add machine"}</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
