"use client";
import { isCompanyAsset } from "@/lib/equipmentCategories";
import CompanyAssets from "@/components/CompanyAssets";
import Badge from "@/components/ui/Badge";
import { getApiHost } from "@/lib/api";
import { authHeaders, downloadWithAuth, formatDate, toLocalISODate, todayLocalISO } from "@/lib/siteflow";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { useProject } from "@/context/ProjectContext";
import Icon from "@/components/marketing/Icon";
import SegmentedTabs from "@/components/ui/Tabs";
import PageShell from "@/components/layout/PageShell";
import PageHeader from "@/components/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { CardSkeleton } from "@/components/ui/Skeleton";
import {
  Banner, MachineCard, apiList, hoursText, isOnSite, serviceChip,
  type DailyLog, type Deployment, type Equipment, type FuelLog, type MaintenanceItem, type SiteOption,
} from "./shared";
import { BackToYardModal, DailyLogModal, MachineFormModal, SendToSiteModal, ServiceModal, type ServiceInitial } from "./Modals";
import { DieselList, LogBook, ServiceList, SiteHistory } from "./Lists";
import { MachineToolsModal, ToolFormModal, ToolsTab } from "./Tools";

interface EquipmentExpenseBill {
  id: string;
  invoice_number: string;
  invoice_date: string;
  subtotal: number;
  gst_amount: number;
  total_payable: number;
  status: string;
  terms?: string | null;
}

type TabId = "fleet" | "tools" | "assets" | "timeline" | "logbook" | "fuel" | "maintenance" | "expenses";
type FleetFilter = "all" | "site" | "yard" | "service" | "idle";

type ModalState =
  | { kind: "send"; eq: Equipment }
  | { kind: "yard"; eq: Equipment }
  | { kind: "log"; eq: Equipment }
  | { kind: "service"; initial?: ServiceInitial }
  | { kind: "edit"; eq: Equipment | null }
  | { kind: "tools"; eq: Equipment }
  | { kind: "addTool"; eq: Equipment }
  | null;

const FILTERS: { id: FleetFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "site", label: "On site" },
  { id: "yard", label: "In yard" },
  { id: "service", label: "In service" },
  { id: "idle", label: "Not in use" },
];

const inFilter = (eq: Equipment, f: FleetFilter): boolean => {
  if (f === "all") return true;
  if (f === "site") return isOnSite(eq);
  if (f === "service") return eq.status === "maintenance";
  if (f === "idle") return !isOnSite(eq) && eq.status === "inactive";
  return !isOnSite(eq) && eq.status === "available";
};

// Plant and machinery a piling, marine and roads contractor runs.

export default function EquipmentTrackingPage() {
  const params = useParams();
  const companyId = params?.company_id as string;
  const { activeProjectId: projectId, projects } = useProject();

  const [activeTab, setActiveTab] = useState<TabId>("fleet");

  const [fleet, setFleet] = useState<Equipment[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceItem[]>([]);
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [historyLogs, setHistoryLogs] = useState<DailyLog[]>([]);
  const [fuelLogs, setFuelLogs] = useState<FuelLog[]>([]);
  const [expenseBills, setExpenseBills] = useState<EquipmentExpenseBill[]>([]);
  const [loading, setLoading] = useState(true);
  const [tabLoading, setTabLoading] = useState(false);

  const [modal, setModal] = useState<ModalState>(null);
  const [filter, setFilter] = useState<FleetFilter>("all");
  const [search, setSearch] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Every project of the company. Machines are only ever sent to real sites.
  const siteNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) if (p.id) map.set(p.id, p.name || p.project_name || "Site");
    return map;
  }, [projects]);
  const sites: SiteOption[] = useMemo(
    () => projects.filter((p) => p.id && !p.is_office).map((p) => ({ id: p.id as string, name: p.name || p.project_name || "Site" })),
    [projects]
  );
  const siteName = useCallback((id: string) => siteNames.get(id) || "A site", [siteNames]);

  // A failed load is not an empty fleet: do not invite adding machines that exist.
  const [loadFailed, setLoadFailed] = useState(false);

  const fetchFleet = useCallback(
    async () => ({
      list: await apiList<Equipment>(`/equipment/${companyId}`),
      services: await apiList<MaintenanceItem>(`/equipment/${companyId}/maintenance`),
    }),
    [companyId]
  );
  const applyFleet = useCallback((res: { list: Equipment[] | null; services: MaintenanceItem[] | null }) => {
    if (!res.list) {
      setError("Could not load your machines. Check your internet and reload the page.");
      setLoadFailed(true);
    } else {
      setLoadFailed(false);
      setFleet(res.list.filter((e) => !isCompanyAsset(e.category)));
      setMaintenance(res.services || []);
    }
    setLoading(false);
  }, []);
  const loadFleet = useCallback(async () => {
    applyFleet(await fetchFleet());
  }, [fetchFleet, applyFleet]);

  useEffect(() => {
    let live = true;
    fetchFleet().then((res) => {
      if (live) applyFleet(res);
    });
    return () => {
      live = false;
    };
  }, [fetchFleet, applyFleet]);

  useEffect(() => {
    if (!companyId) return;
    let live = true;
    const url = projectId
      ? `${getApiHost()}/apis/v3/billing/bills?project_id=${projectId}&invoice_type=equipment`
      : `${getApiHost()}/apis/v3/billing/bills?company_id=${companyId}&invoice_type=equipment`;
    fetch(url, { headers: authHeaders() })
      .then((res) => (res.ok ? res.json() : []))
      .then((rows) => {
        if (live) setExpenseBills(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (live) setExpenseBills([]);
      });
    return () => {
      live = false;
    };
  }, [companyId, projectId, refreshKey]);

  // Site history: the API lists deployments per site, so ask once per site, a few at a time.
  useEffect(() => {
    if (activeTab !== "timeline" || !companyId || projects.length === 0) return;
    let live = true;
    const ids = projects.map((p) => p.id).filter((id): id is string => Boolean(id));
    (async () => {
      setTabLoading(true);
      const all: Deployment[] = [];
      for (let i = 0; i < ids.length; i += 5) {
        const chunk = await Promise.all(ids.slice(i, i + 5).map((id) => apiList<Deployment>(`/equipment/deployments/${id}`)));
        for (const rows of chunk) if (rows) all.push(...rows);
      }
      const logs = await apiList<DailyLog>(`/equipment/${companyId}/daily-logs?limit=2000`);
      if (!live) return;
      setDeployments(all);
      setHistoryLogs(logs || []);
      setTabLoading(false);
    })();
    return () => {
      live = false;
    };
  }, [activeTab, companyId, projects, refreshKey]);

  useEffect(() => {
    if (activeTab !== "fuel" || !companyId) return;
    let live = true;
    (async () => {
      setTabLoading(true);
      const rows = await apiList<FuelLog>(`/equipment/${companyId}/fuel-logs`);
      if (!live) return;
      setFuelLogs(rows || []);
      setTabLoading(false);
    })();
    return () => {
      live = false;
    };
  }, [activeTab, companyId, refreshKey]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 7000);
    return () => clearTimeout(t);
  }, [notice]);

  const afterChange = (message: string) => {
    setModal(null);
    setError("");
    setNotice(message);
    setRefreshKey((k) => k + 1);
    void loadFleet();
  };

  const today = todayLocalISO();
  const overdue = maintenance.filter((m) => serviceChip(m, today).label === "Overdue" && fleet.some((e) => e.id === m.equipment_id));
  const overdueIds = new Set(overdue.map((m) => m.equipment_id));

  const needle = search.trim().toLowerCase();
  const shown = fleet.filter(
    (eq) =>
      inFilter(eq, filter) &&
      (!needle || [eq.name, eq.code, eq.category, eq.current_project_name || ""].some((t) => t.toLowerCase().includes(needle)))
  );

  const stats = [
    { label: "Machines on site", value: String(fleet.filter(isOnSite).length), color: "text-primary" },
    { label: "In yard", value: String(fleet.filter((e) => !isOnSite(e) && e.status === "available").length), color: "text-success" },
    { label: "In service", value: String(fleet.filter((e) => e.status === "maintenance").length), color: "text-warning" },
    { label: "Hours logged this month", value: hoursText(fleet.reduce((s, e) => s + (e.month_hours || 0), 0)), color: "text-foreground" },
    { label: "Breakdowns today", value: String(fleet.filter((e) => e.last_log_status === "breakdown" && e.last_log_date === today).length), color: "text-danger" },
  ];

  const markDone = (m: MaintenanceItem) =>
    setModal({
      kind: "service",
      initial: {
        equipmentId: m.equipment_id,
        serviceType: m.service_type,
        date: toLocalISODate(m.scheduled_date),
        cost: m.cost ? String(m.cost) : "",
        status: "completed",
        remarks: m.remarks ?? "",
      },
    });

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <main className="flex-1 flex flex-col overflow-hidden">
        <PageHeader
          title="Equipment & Machinery"
          subtitle="Where every machine is, how many hours it worked, and what it costs each site"
        >
          <button onClick={() => setModal({ kind: "edit", eq: null })} className="px-3.5 py-1.5 bg-primary rounded-md text-xs font-bold text-white hover:opacity-90 transition-all cursor-pointer">
            + Add machine
          </button>
        </PageHeader>

        {/* Tab Controls */}
        <div className="px-6 py-2 border-b border-border-custom bg-card shrink-0 overflow-x-auto">
          <SegmentedTabs
            tabs={[
              { id: "fleet", icon: <Icon name="tractor" className="w-3.5 h-3.5" />, label: "Machines" },
              { id: "tools", icon: <Icon name="tool" className="w-3.5 h-3.5" />, label: "Tools & attachments" },
              { id: "assets", icon: <Icon name="briefcase" className="w-3.5 h-3.5" />, label: "Company Assets" },
              { id: "logbook", icon: <Icon name="clipboard" className="w-3.5 h-3.5" />, label: "Log book" },
              { id: "timeline", icon: <Icon name="site" className="w-3.5 h-3.5" />, label: "Site history" },
              { id: "fuel", icon: <Icon name="fuel_pump" className="w-3.5 h-3.5" />, label: "Diesel" },
              { id: "maintenance", icon: <Icon name="wrench" className="w-3.5 h-3.5" />, label: "Service / repair" },
              { id: "expenses", icon: <Icon name="receipt" className="w-3.5 h-3.5" />, label: "Equipment Expenses & Invoices" },
            ]}
            activeTab={activeTab}
            onChange={(t) => setActiveTab(t as TabId)}
          />
        </div>

        {/* Workspace */}
        <div className="flex-1 overflow-y-auto">
          <PageShell width="wide">
            <Banner error={error} notice={notice} />
            {activeTab === "assets" ? (
              <CompanyAssets companyId={companyId} />
            ) : loading ? (
              <CardSkeleton />
            ) : (
            <>
              {activeTab === "fleet" && (
                <div className="space-y-6">
                  <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                    {stats.map((s) => (
                      <div key={s.label} className="bg-input border border-border-custom rounded-md p-4">
                        <span className="text-[9px] uppercase text-muted tracking-wider block">{s.label}</span>
                        <strong className={`text-lg font-extrabold mt-1 block ${s.color}`}>{s.value}</strong>
                      </div>
                    ))}
                  </div>

                  {overdue.length > 0 && (
                    <div className="p-4 bg-danger/10 border border-danger/20 text-danger rounded-lg flex items-start gap-3 text-xs">
                      <Icon name="warning" className="w-5 h-5 shrink-0" />
                      <div>
                        <strong className="font-extrabold block text-foreground">Service overdue</strong>
                        <p className="text-muted mt-0.5">These machines should be serviced now.</p>
                        <ul className="list-disc pl-5 mt-1.5 space-y-1 text-[11px]">
                          {overdue.map((m) => {
                            const eq = fleet.find((e) => e.id === m.equipment_id);
                            return (
                              <li key={m.id}>
                                <span className="text-foreground font-bold">{eq?.name} ({eq?.code})</span>: {m.service_type}, due {formatDate(m.scheduled_date)}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    </div>
                  )}

                  {loadFailed && fleet.length === 0 ? null : fleet.length === 0 ? (
                    <EmptyState
                      title="No machines yet"
                      description="Add your rigs and cranes. Then use Send to site on a machine to put it to work and start its daily log."
                      action={{ label: "+ Add machine", onClick: () => setModal({ kind: "edit", eq: null }) }}
                    />
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex flex-wrap gap-1.5">
                          {FILTERS.map((f) => (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => setFilter(f.id)}
                              className={`text-xs px-3 py-1.5 rounded-full border font-semibold cursor-pointer ${filter === f.id ? "bg-primary text-white border-primary" : "bg-elevated text-muted border-border-custom hover:text-foreground"}`}
                            >
                              {f.label}
                            </button>
                          ))}
                        </div>
                        <input
                          type="search"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                          placeholder="Search by name, code or site"
                          className="ml-auto w-full sm:w-64 bg-input border border-border-custom rounded-lg p-2 text-sm text-foreground"
                        />
                      </div>

                      {shown.length === 0 ? (
                        <EmptyState title="No machines match" description="Choose All, or clear the search box." compact />
                      ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                          {shown.map((eq) => (
                            <MachineCard
                              key={eq.id}
                              eq={eq}
                              serviceOverdue={overdueIds.has(eq.id)}
                              canMove
                              onSend={(m) => setModal({ kind: "send", eq: m })}
                              onMove={(m) => setModal({ kind: "send", eq: m })}
                              onYard={(m) => setModal({ kind: "yard", eq: m })}
                              onLog={(m) => setModal({ kind: "log", eq: m })}
                              onEdit={(m) => setModal({ kind: "edit", eq: m })}
                              onService={(m) => setModal({ kind: "service", initial: { equipmentId: m.id } })}
                              onTools={(m) => setModal({ kind: "tools", eq: m })}
                              onPhotoSaved={afterChange}
                              onPhotoError={setError}
                            />
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {activeTab === "tools" && (
                <ToolsTab
                  companyId={companyId}
                  machines={fleet}
                  refreshKey={refreshKey}
                  onChanged={(m) => {
                    setError("");
                    setNotice(m);
                    void loadFleet();
                  }}
                  onError={setError}
                />
              )}

              {activeTab === "logbook" && (
                <LogBook
                  companyId={companyId}
                  machines={fleet}
                  sites={sites}
                  refreshKey={refreshKey}
                  onChanged={(m) => {
                    setError("");
                    setNotice(m);
                    void loadFleet();
                  }}
                  onError={setError}
                  onSendHint={() => setActiveTab("fleet")}
                />
              )}

              {activeTab === "timeline" && (
                tabLoading ? <CardSkeleton /> : <SiteHistory deployments={deployments} machines={fleet} siteName={siteName} logs={historyLogs} />
              )}

              {activeTab === "fuel" && (
                tabLoading ? <CardSkeleton /> : <DieselList fuel={fuelLogs} machines={fleet} siteName={siteName} showSite />
              )}

              {activeTab === "maintenance" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold text-muted uppercase tracking-wider">Service / repair</h3>
                    <button
                      type="button"
                      onClick={() => setModal({ kind: "service" })}
                      disabled={fleet.length === 0}
                      className="text-xs bg-primary text-white px-3 py-1.5 rounded-md font-bold disabled:opacity-50 cursor-pointer"
                    >
                      + Service / repair
                    </button>
                  </div>
                  <ServiceList items={maintenance} machines={fleet} onMarkDone={markDone} />
                </div>
              )}

              {activeTab === "expenses" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold text-muted uppercase tracking-wider">Equipment Expense Bills & Invoices</h3>
                    <span className="text-[10px] text-muted">{expenseBills.length} invoice entries</span>
                  </div>

                  <div className="bg-background border border-border-custom rounded-lg overflow-hidden">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-border-custom text-muted text-left">
                          <th className="px-5 py-3 font-semibold">Bill / Invoice #</th>
                          <th className="px-5 py-3 font-semibold">Date</th>
                          <th className="px-5 py-3 text-right font-semibold">Subtotal</th>
                          <th className="px-5 py-3 text-right font-semibold">GST</th>
                          <th className="px-5 py-3 text-right font-semibold">Total Payable</th>
                          <th className="px-5 py-3 text-center font-semibold">Status</th>
                          <th className="px-5 py-3 text-right font-semibold">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {expenseBills.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="p-8">
                              <EmptyState
                                title="No equipment expense bills recorded"
                                description="Billed equipment maintenance, rentals, and fuel adjustments will appear here."
                              />
                            </td>
                          </tr>
                        ) : expenseBills.map((bill) => (
                          <tr key={bill.id} className="border-b border-white/[0.03] hover:bg-elevated transition-all">
                            <td className="px-5 py-3">
                              <span className="font-bold text-primary font-sans">{bill.invoice_number}</span>
                              {bill.terms && <span className="block text-[9px] text-muted truncate max-w-xs">{bill.terms}</span>}
                            </td>
                            <td className="px-5 py-3 text-muted">
                              {formatDate(bill.invoice_date)}
                            </td>
                            <td className="px-5 py-3 text-right font-sans text-muted">
                              ₹{(bill.subtotal || 0).toLocaleString("en-IN")}
                            </td>
                            <td className="px-5 py-3 text-right font-sans text-muted">
                              ₹{(bill.gst_amount || 0).toLocaleString("en-IN")}
                            </td>
                            <td className="px-5 py-3 text-right font-sans font-bold text-foreground">
                              ₹{(bill.total_payable || 0).toLocaleString("en-IN")}
                            </td>
                            <td className="px-5 py-3 text-center">
                              <Badge
                                tone={bill.status === "Paid" ? "success" : bill.status === "Cancelled" ? "danger" : "warning"}
                                className="uppercase font-bold text-[9px]"
                              >
                                {bill.status || "Unpaid"}
                              </Badge>
                            </td>
                            <td className="px-5 py-3 text-right">
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await downloadWithAuth(`/equipment/expenses/${bill.id}/pdf`);
                                  } catch (e) {
                                    alert(`Download failed: ${e instanceof Error ? e.message : "unknown error"}`);
                                  }
                                }}
                                className="px-2.5 py-1 bg-elevated hover:bg-elevated/70 border border-border-custom text-foreground text-xs font-bold rounded transition-all cursor-pointer inline-flex items-center gap-1"
                              >
                                <Icon name="receipt" className="w-3.5 h-3.5" /> PDF
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
          </PageShell>
        </div>
      </main>

      {modal?.kind === "send" && (
        <SendToSiteModal eq={modal.eq} sites={sites} onClose={() => setModal(null)} onDone={afterChange} />
      )}
      {modal?.kind === "yard" && <BackToYardModal eq={modal.eq} onClose={() => setModal(null)} onDone={afterChange} />}
      {modal?.kind === "log" && <DailyLogModal eq={modal.eq} onClose={() => setModal(null)} onDone={afterChange} />}
      {modal?.kind === "service" && (
        <ServiceModal machines={fleet} initial={modal.initial} onClose={() => setModal(null)} onDone={afterChange} />
      )}
      {modal?.kind === "tools" && (
        <MachineToolsModal eq={modal.eq} onClose={() => setModal(null)} onDone={afterChange} onAddTool={(m) => setModal({ kind: "addTool", eq: m })} />
      )}
      {modal?.kind === "addTool" && (
        <ToolFormModal
          companyId={companyId}
          tool={null}
          machines={fleet}
          presetMachineId={modal.eq.id}
          onClose={() => setModal({ kind: "tools", eq: modal.eq })}
          onDone={(m) => { setNotice(m); setRefreshKey((k) => k + 1); void loadFleet(); setModal({ kind: "tools", eq: modal.eq }); }}
        />
      )}
      {modal?.kind === "edit" && (
        <MachineFormModal companyId={companyId} eq={modal.eq} onClose={() => setModal(null)} onDone={afterChange} />
      )}
    </div>
  );
}
