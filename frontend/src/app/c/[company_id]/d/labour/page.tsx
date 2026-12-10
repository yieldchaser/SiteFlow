"use client";
import React, { useState, useEffect, useCallback } from "react";
import { useProject } from "@/context/ProjectContext";
import { useParams } from "next/navigation";
import { getApiHost, readErrorDetail } from "@/lib/api";
import { authHeaders, todayLocalISO, formatDate, downloadWithAuth, fmtINR } from "@/lib/siteflow";
import SegmentedTabs from "@/components/ui/Tabs";
import PageShell from "@/components/layout/PageShell";
import PageHeader from "@/components/PageHeader";
import SubconPerformance from "@/components/SubconPerformance";
import SitePicker from "@/components/SitePicker";
import FieldHint from "@/components/ui/FieldHint";
import { EmptyState } from "@/components/ui/EmptyState";
import { TableSkeleton } from "@/components/ui/Skeleton";

interface BOCWRecord {
  id: string;
  contractor_name: string;
  month_year: string;
  workers_count: number;
  wages_paid: number;
  contribution_amount: number;
  acknowledgement_number: string | null;
  created_at: string;
}

interface MusterRollEntry {
  id: string;
  contractor_id: string | null;
  date: string;
  labor_role: string;
  workers_present: number;
  workers_absent: number;
  hours_worked: number;
  overtime_hours: number;
  notes: string | null;
}

interface Subcontractor {
  company_team_id: string;
  name: string;
}

// The whole site in one line; or one trade, picked from these or typed.
const ALL_LABOUR = "All site labour";
const TRADES = [ALL_LABOUR, "Rig operator", "Rig helper", "Welder", "Fitter", "Crane operator", "Bar bender", "Mason", "Carpenter", "Helper", "Supervisor"];

// Last month as YYYY-MM: a BOCW return is filed for a month that has ended.
const lastMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

// "2026-08" reads as "Aug 2026".
const fmtMonth = (ym: string) => {
  const [y, m] = (ym || "").split("-").map(Number);
  return y && m ? new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "short", year: "numeric" }) : ym;
};

// Blank means "work it out from the records"; the server derives it.
const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

const inputCls = "w-full bg-card border border-border-custom rounded-md px-3 py-2 text-xs text-foreground outline-none focus:border-primary";
const labelCls = "text-[10px] uppercase font-bold text-muted block mb-1";

export default function LabourPage() {
  const { company_id } = useParams();
  const companyId = String(company_id || "");
  const { activeProjectId, projects, projectsLoadingState } = useProject();
  // Registers are kept site by site. Only a real site of this company counts as picked.
  const activeSite = projects.find((p) => p.id === activeProjectId);
  const projectId = activeSite ? activeProjectId : "";
  const siteName = activeSite ? (activeSite.name || activeSite.project_name || "") : "";

  const [activeTab, setActiveTab] = useState<"muster" | "bocw" | "reliability">("muster");
  const [bocw, setBocw] = useState<BOCWRecord[]>([]);
  const [muster, setMuster] = useState<MusterRollEntry[]>([]);
  const [subs, setSubs] = useState<Subcontractor[]>([]);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const loading = Boolean(projectId) && loadedFor !== projectId;

  const [showMusterModal, setShowMusterModal] = useState(false);
  const [musterDate, setMusterDate] = useState(todayLocalISO());
  const [musterRole, setMusterRole] = useState(ALL_LABOUR);
  const [musterContractor, setMusterContractor] = useState("");
  // Blank by default: a figure left blank is worked out from that day's
  // attendance punches and crew counts.
  const [musterPresent, setMusterPresent] = useState("");
  const [musterAbsent, setMusterAbsent] = useState("");
  const [musterHours, setMusterHours] = useState("");
  const [musterOT, setMusterOT] = useState("");
  const [musterNotes, setMusterNotes] = useState("");
  const [savingMuster, setSavingMuster] = useState(false);

  const [showBocwModal, setShowBocwModal] = useState(false);
  const [bocwContractorId, setBocwContractorId] = useState("");
  const [bocwContractor, setBocwContractor] = useState("");
  const [bocwMonth, setBocwMonth] = useState(lastMonth());
  // Blank by default, like the muster: the server fills workers from
  // attendance, wages from payroll and the cess as 1% of the site's cost.
  // The form used to send 0 for all three, which was filed as fact.
  const [bocwWorkers, setBocwWorkers] = useState("");
  const [bocwWages, setBocwWages] = useState("");
  const [bocwContribution, setBocwContribution] = useState("");
  const [bocwAck, setBocwAck] = useState("");
  const [savingBocw, setSavingBocw] = useState(false);

  const fetchData = useCallback(async () => {
    if (!projectId) return;
    try {
      const [bocwRes, mRes] = await Promise.all([
        fetch(`${getApiHost()}/apis/v3/labour/bocw/${projectId}`, { headers: authHeaders() }),
        fetch(`${getApiHost()}/apis/v3/labour/muster-roll/${projectId}`, { headers: authHeaders() }),
      ]);
      setBocw(bocwRes.ok ? await bocwRes.json() : []);
      setMuster(mRes.ok ? await mRes.json() : []);
    } catch (e) {
      console.error(e);
    } finally {
      setLoadedFor(projectId);
    }
  }, [projectId]);

  useEffect(() => {
    const t = setTimeout(() => { fetchData(); }, 0);
    return () => clearTimeout(t);
  }, [fetchData]);

  useEffect(() => {
    if (!companyId) return;
    fetch(`${getApiHost()}/apis/v3/billing/subcontractors?company_id=${companyId}`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => setSubs(Array.isArray(d) ? d : []))
      .catch(() => setSubs([]));
  }, [companyId]);

  const subName = (id: string | null) => (id ? subs.find((s) => s.company_team_id === id)?.name || "Subcontractor" : "");

  const openMuster = () => {
    setMusterDate(todayLocalISO());
    setMusterRole(ALL_LABOUR);
    setMusterContractor("");
    setMusterPresent(""); setMusterAbsent(""); setMusterHours(""); setMusterOT(""); setMusterNotes("");
    setShowMusterModal(true);
  };

  const handleMusterSubmit = async () => {
    if (!musterRole.trim()) {
      alert("Say which trade this line is for, or pick All site labour.");
      return;
    }
    setSavingMuster(true);
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/labour/muster-roll`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          company_id: companyId,
          project_id: projectId,
          contractor_id: musterContractor || null,
          date: `${musterDate}T00:00:00Z`,
          labor_role: musterRole.trim(),
          workers_present: numOrNull(musterPresent),
          workers_absent: numOrNull(musterAbsent),
          hours_worked: numOrNull(musterHours),
          overtime_hours: numOrNull(musterOT),
          notes: musterNotes || null,
        }),
      });
      if (res.ok) {
        await fetchData();
        setShowMusterModal(false);
      } else {
        alert((await readErrorDetail(res)) || "Could not save the muster line.");
      }
    } catch (e) {
      console.error(e);
      alert("Could not save the muster line. Check your connection.");
    } finally {
      setSavingMuster(false);
    }
  };

  const deleteRow = async (kind: "muster-roll" | "bocw", id: string, what: string) => {
    if (!confirm(`Delete ${what}?`)) return;
    const res = await fetch(`${getApiHost()}/apis/v3/labour/${kind}/${id}`, { method: "DELETE", headers: authHeaders() });
    if (!res.ok) {
      alert((await readErrorDetail(res)) || "Could not delete it.");
      return;
    }
    fetchData();
  };

  // Fetched with the login token: opening the address in a new tab could not
  // send it, so the export only ever showed "Could not validate credentials".
  const handleBOCWExport = async () => {
    try {
      await downloadWithAuth(`/labour/bocw/${projectId}/export`, "bocw-returns.csv");
    } catch (e) {
      alert(e instanceof Error && e.message === "HTTP 404"
        ? "No BOCW returns for this site yet."
        : "Could not export the BOCW returns. Check your connection and try again.");
    }
  };

  const openBocw = () => {
    setBocwContractorId(""); setBocwContractor(""); setBocwMonth(lastMonth());
    setBocwWorkers(""); setBocwWages(""); setBocwContribution(""); setBocwAck("");
    setShowBocwModal(true);
  };

  const handleBocwSubmit = async () => {
    if (!bocwContractorId && !bocwContractor.trim()) {
      alert("Pick the contractor, or type the name of the employer filing this return.");
      return;
    }
    setSavingBocw(true);
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/labour/bocw`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          company_id: companyId,
          project_id: projectId,
          contractor_id: bocwContractorId || null,
          contractor_name: bocwContractorId ? "" : bocwContractor.trim(),
          month_year: bocwMonth,
          workers_count: numOrNull(bocwWorkers),
          wages_paid: numOrNull(bocwWages),
          contribution_amount: numOrNull(bocwContribution),
          acknowledgement_number: bocwAck.trim() || null,
        }),
      });
      if (res.ok) {
        await fetchData();
        setShowBocwModal(false);
      } else {
        alert((await readErrorDetail(res)) || "Could not save the BOCW return.");
      }
    } catch (e) {
      console.error(e);
      alert("Could not save the BOCW return. Check your connection.");
    } finally {
      setSavingBocw(false);
    }
  };

  const sortedMuster = [...muster].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  const sortedBocw = [...bocw].sort((a, b) => (b.month_year || "").localeCompare(a.month_year || ""));

  return (
    <div className="flex-1 flex flex-col overflow-hidden font-sans">
      <div className="flex-1 flex flex-col overflow-hidden relative font-sans">
        <PageHeader
          title="Labour Registers"
          subtitle={siteName ? `Daily muster roll, BOCW returns and subcontractor performance at ${siteName}` : "Daily muster roll, BOCW returns and subcontractor performance, site by site"}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <SitePicker />
            {projectId && activeTab === "muster" && <button onClick={openMuster} className="px-3.5 py-1.5 rounded-md bg-primary text-xs font-bold text-white hover:opacity-90 cursor-pointer">+ Add muster line</button>}
            {projectId && activeTab === "bocw" && <button onClick={openBocw} className="px-3.5 py-1.5 rounded-md bg-primary text-xs font-bold text-white hover:opacity-90 cursor-pointer">+ Add BOCW return</button>}
            {projectId && activeTab === "bocw" && bocw.length > 0 && <button onClick={handleBOCWExport} className="px-3.5 py-1.5 rounded-md border border-border-custom text-xs font-bold hover:bg-elevated cursor-pointer">Download CSV</button>}
          </div>
        </PageHeader>

        <div className="px-6 py-2 border-b border-border-custom bg-card shrink-0 overflow-x-auto">
          <SegmentedTabs
            tabs={[
              { id: "muster", label: "Muster Roll" },
              { id: "bocw", label: "BOCW Returns" },
              { id: "reliability", label: "Subcontractor Performance" },
            ]}
            activeTab={activeTab}
            onChange={(t) => setActiveTab(t as "reliability" | "bocw" | "muster")}
          />
        </div>

        <div className="flex-1 overflow-y-auto z-10">
          <PageShell width="wide">
            {!projectId ? (
              projectsLoadingState === "loading" ? (
                <div className="text-center text-muted text-xs py-8">Loading your sites...</div>
              ) : (
                <EmptyState
                  title={projectsLoadingState === "failed" ? "Could not load your sites" : projects.length ? "Pick the site" : "No sites yet"}
                  description={projectsLoadingState === "failed" ? "Check your connection and reload the page." : "The muster roll and BOCW returns are kept site by site. Pick the site at the top right."}
                />
              )
            ) : loading && activeTab !== "reliability" ? (
              <TableSkeleton rows={4} cols={5} />
            ) : (
              <>
                {activeTab === "reliability" && <SubconPerformance projectId={projectId} />}

                {activeTab === "muster" && (
                  <div className="bg-card border border-border-custom rounded-lg overflow-hidden">
                    <div className="px-5 py-4 border-b border-border-custom">
                      <h2 className="text-xs font-bold uppercase tracking-wider text-muted">Muster Roll</h2>
                      <p className="text-[11px] text-muted mt-1">Leave the numbers blank and they are filled from that day&apos;s attendance and subcontractor crews.</p>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead><tr className="border-b border-border-custom text-muted"><th className="px-5 py-3 font-bold">Date</th><th className="px-5 py-3 font-bold">Trade</th><th className="px-5 py-3 font-bold">Contractor</th><th className="px-5 py-3 font-bold text-right">Present</th><th className="px-5 py-3 font-bold text-right">Absent</th><th className="px-5 py-3 font-bold text-right">Man-hours</th><th className="px-5 py-3 font-bold text-right">Overtime hours</th><th className="px-5 py-3 font-bold">Notes</th><th className="px-5 py-3"></th></tr></thead>
                        <tbody>
                          {sortedMuster.map((m) => (
                            <tr key={m.id} className="border-b border-border-custom hover:bg-elevated transition-all">
                              <td className="px-5 py-3.5 text-muted whitespace-nowrap">{formatDate(m.date)}</td>
                              <td className="px-5 py-3.5 text-foreground font-semibold">{m.labor_role}</td>
                              <td className="px-5 py-3.5 text-muted">{subName(m.contractor_id) || "—"}</td>
                              <td className="px-5 py-3.5 text-right text-success">{m.workers_present}</td>
                              <td className="px-5 py-3.5 text-right text-danger">{m.workers_absent}</td>
                              <td className="px-5 py-3.5 text-right">{m.hours_worked}</td>
                              <td className="px-5 py-3.5 text-right text-warning">{m.overtime_hours}</td>
                              <td className="px-5 py-3.5 text-muted">{m.notes || "—"}</td>
                              <td className="px-5 py-3.5 text-right">
                                <button type="button" onClick={() => deleteRow("muster-roll", m.id, `the ${m.labor_role} line for ${formatDate(m.date)}`)} className="px-2 py-1 rounded border border-border-custom text-[10px] font-semibold text-muted hover:text-danger cursor-pointer">Delete</button>
                              </td>
                            </tr>
                          ))}
                          {muster.length === 0 && (
                            <tr>
                              <td colSpan={9} className="p-8">
                                <EmptyState
                                  title={`No muster roll at ${siteName || "this site"} yet`}
                                  description="Add a line for each day: the whole site, or one trade. Numbers you leave blank are taken from attendance and crew counts."
                                  action={{ label: "+ Add muster line", onClick: openMuster }}
                                />
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {activeTab === "bocw" && (
                  <div className="bg-card border border-border-custom rounded-lg overflow-hidden">
                    <div className="px-5 py-4 border-b border-border-custom">
                      <h2 className="text-xs font-bold uppercase tracking-wider text-muted">BOCW Returns</h2>
                      <p className="text-[11px] text-muted mt-1">Building and Other Construction Workers returns, month by month. Blank figures are worked out from attendance, payroll and the site&apos;s bills.</p>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead><tr className="border-b border-border-custom text-muted"><th className="px-5 py-3 font-bold">Month</th><th className="px-5 py-3 font-bold">Employer</th><th className="px-5 py-3 font-bold text-right">Workers</th><th className="px-5 py-3 font-bold text-right">Wages paid</th><th className="px-5 py-3 font-bold text-right">Cess</th><th className="px-5 py-3 font-bold">Acknowledgement</th><th className="px-5 py-3"></th></tr></thead>
                        <tbody>
                          {sortedBocw.map((r) => (
                            <tr key={r.id} className="border-b border-border-custom hover:bg-elevated transition-all">
                              <td className="px-5 py-3.5 text-muted whitespace-nowrap">{fmtMonth(r.month_year)}</td>
                              <td className="px-5 py-3.5 text-foreground font-semibold">{r.contractor_name}</td>
                              <td className="px-5 py-3.5 text-right">{r.workers_count}</td>
                              <td className="px-5 py-3.5 text-right">{fmtINR(r.wages_paid)}</td>
                              <td className="px-5 py-3.5 text-right">{fmtINR(r.contribution_amount)}</td>
                              <td className="px-5 py-3.5 text-muted">{r.acknowledgement_number || "Not filed yet"}</td>
                              <td className="px-5 py-3.5 text-right">
                                <button type="button" onClick={() => deleteRow("bocw", r.id, `the ${fmtMonth(r.month_year)} return for ${r.contractor_name}`)} className="px-2 py-1 rounded border border-border-custom text-[10px] font-semibold text-muted hover:text-danger cursor-pointer">Delete</button>
                              </td>
                            </tr>
                          ))}
                          {bocw.length === 0 && (
                            <tr>
                              <td colSpan={7} className="p-8">
                                <EmptyState
                                  title={`No BOCW returns at ${siteName || "this site"} yet`}
                                  description="Add each month's return. Leave the figures blank and they are worked out from the site's records."
                                  action={{ label: "+ Add BOCW return", onClick: openBocw }}
                                />
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </PageShell>
        </div>
      </div>

      {showMusterModal && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4 z-50" onClick={() => setShowMusterModal(false)}>
          <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-card border border-border-custom rounded-lg w-full max-w-md p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div>
              <h3 className="text-sm font-extrabold text-foreground">Add muster line</h3>
              <p className="text-[11px] text-muted mt-1">{siteName}. Leave a number blank to take it from that day&apos;s attendance and crews.</p>
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Date</label>
                  <input type="date" value={musterDate} max={todayLocalISO()} onChange={(e) => e.target.value && setMusterDate(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Trade</label>
                  <input type="text" list="labour-trades" value={musterRole} onChange={(e) => setMusterRole(e.target.value)} onFocus={(e) => e.target.select()} className={inputCls} />
                  <datalist id="labour-trades">{TRADES.map((t) => <option key={t} value={t} />)}</datalist>
                </div>
              </div>
              <div>
                <label className={labelCls}>Contractor</label>
                <select value={musterContractor} onChange={(e) => setMusterContractor(e.target.value)} className={inputCls}>
                  <option value="">Our own staff and all crews</option>
                  {subs.map((s) => <option key={s.company_team_id} value={s.company_team_id}>{s.name}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Present</label>
                  <input type="number" min={0} placeholder="From attendance" value={musterPresent} onChange={(e) => setMusterPresent(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Absent</label>
                  <input type="number" min={0} placeholder="From attendance" value={musterAbsent} onChange={(e) => setMusterAbsent(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Man-hours</label>
                  <input type="number" step="0.5" min={0} placeholder="From attendance" value={musterHours} onChange={(e) => setMusterHours(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Overtime hours</label>
                  <input type="number" step="0.5" min={0} placeholder="From attendance" value={musterOT} onChange={(e) => setMusterOT(e.target.value)} className={inputCls} />
                </div>
              </div>
              <div>
                <label className={labelCls}>Notes</label>
                <textarea value={musterNotes} onChange={(e) => setMusterNotes(e.target.value)} rows={2} className={inputCls} />
              </div>
            </div>
            <div className="flex gap-3 justify-end pt-2">
              <button onClick={() => setShowMusterModal(false)} className="px-4 py-2 rounded-md border border-border-custom text-xs font-bold hover:bg-elevated cursor-pointer">Cancel</button>
              <button onClick={handleMusterSubmit} disabled={savingMuster} className="bg-primary hover:opacity-90 text-white px-5 py-2 rounded-md text-xs font-bold cursor-pointer disabled:opacity-50">{savingMuster ? "Saving..." : "Save"}</button>
            </div>
          </div>
        </div>
      )}

      {showBocwModal && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4 z-50" onClick={() => setShowBocwModal(false)}>
          <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-card border border-border-custom rounded-lg w-full max-w-md p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div>
              <h3 className="text-sm font-extrabold text-foreground">Add BOCW return</h3>
              <p className="text-[11px] text-muted mt-1">{siteName}. Leave a figure blank to work it out from the site&apos;s records.</p>
            </div>
            <div className="space-y-3">
              <div>
                <label className={labelCls}>Employer</label>
                <select value={bocwContractorId} onChange={(e) => setBocwContractorId(e.target.value)} className={inputCls}>
                  <option value="">Type a name below</option>
                  {subs.map((s) => <option key={s.company_team_id} value={s.company_team_id}>{s.name}</option>)}
                </select>
                {!bocwContractorId && (
                  <input type="text" value={bocwContractor} onChange={(e) => setBocwContractor(e.target.value)} placeholder="e.g. your company, or a contractor not in the list" className={`${inputCls} mt-2`} />
                )}
                {subs.length === 0 && <FieldHint text="Subcontractors you add are listed here." href={`/c/${companyId}/d/subcon`} linkLabel="Add a subcontractor" />}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Month</label>
                  <input type="month" value={bocwMonth} onChange={(e) => e.target.value && setBocwMonth(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Workers</label>
                  <input type="number" min="0" placeholder={bocwContractorId ? "From their crews" : "From attendance"} value={bocwWorkers} onChange={(e) => setBocwWorkers(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Wages paid (₹)</label>
                  <input type="number" min="0" step="0.01" placeholder={bocwContractorId ? "From their bills" : "From payroll"} value={bocwWages} onChange={(e) => setBocwWages(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Cess (₹)</label>
                  <input type="number" min="0" step="0.01" placeholder={bocwContractorId ? "1% of their bills" : "1% of the month's cost"} value={bocwContribution} onChange={(e) => setBocwContribution(e.target.value)} className={inputCls} />
                </div>
              </div>
              <div>
                <label className={labelCls}>Acknowledgement number</label>
                <input type="text" value={bocwAck} onChange={(e) => setBocwAck(e.target.value)} placeholder="Once filed" className={inputCls} />
              </div>
            </div>
            <div className="flex gap-3 justify-end pt-2">
              <button onClick={() => setShowBocwModal(false)} className="px-4 py-2 rounded-md border border-border-custom text-xs font-bold hover:bg-elevated cursor-pointer">Cancel</button>
              <button onClick={handleBocwSubmit} disabled={savingBocw} className="bg-primary hover:opacity-90 text-white px-5 py-2 rounded-md text-xs font-bold cursor-pointer disabled:opacity-50">{savingBocw ? "Saving..." : "Save"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
