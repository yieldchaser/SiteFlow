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
  Banner, MachineCard, apiList, serviceChip,
  type DailyLog, type Deployment, type Equipment, type FuelLog, type MaintenanceItem, type SiteOption,
} from "../../../d/equipment/shared";
import { BackToYardModal, DailyLogModal, MachineFormModal, SendToSiteModal, ServiceModal, type ServiceInitial } from "../../../d/equipment/Modals";
import { MachineToolsModal, ToolFormModal } from "../../../d/equipment/Tools";
import { DieselList, LogBook, ServiceList, SiteHistory } from "../../../d/equipment/Lists";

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

type TabId = "fleet" | "assets" | "logbook" | "timeline" | "fuel" | "maintenance" | "expenses";

type ModalState =
  | { kind: "send"; eq: Equipment }
  | { kind: "bring" }
  | { kind: "yard"; eq: Equipment }
  | { kind: "log"; eq: Equipment }
  | { kind: "service"; initial?: ServiceInitial }
  | { kind: "edit"; eq: Equipment | null }
  | { kind: "tools"; eq: Equipment }
  | { kind: "addTool"; eq: Equipment }
  | null;

// Plant and machinery a piling, marine and roads contractor runs.

export default function EquipmentTrackingPage() {
  const params = useParams();
  const companyId = params?.company_id as string;
  const projectId = params.project_id as string;
  const { projects } = useProject();

  const [activeTab, setActiveTab] = useState<TabId>("fleet");

  const [fleet, setFleet] = useState<Equipment[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceItem[]>([]);
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [siteLogs, setSiteLogs] = useState<DailyLog[]>([]);
  const [fuelLogs, setFuelLogs] = useState<FuelLog[]>([]);
  const [expenseBills, setExpenseBills] = useState<EquipmentExpenseBill[]>([]);
  const [loading, setLoading] = useState(true);
  const [tabLoading, setTabLoading] = useState(false);

  const [modal, setModal] = useState<ModalState>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const thisProject = projects.find((p) => p.id === projectId);
  const isOffice = Boolean(thisProject?.is_office);
  const sites: SiteOption[] = useMemo(
    () => projects.filter((p) => p.id && !p.is_office).map((p) => ({ id: p.id as string, name: p.name || p.project_name || "Site" })),
    [projects]
  );
  const siteName = useCallback(
    (id: string) => {
      const p = projects.find((x) => x.id === id);
      return p?.name || p?.project_name || "A site";
    },
    [projects]
  );

  const fetchFleet = useCallback(
    async () => ({
      list: await apiList<Equipment>(`/equipment/${companyId}`),
      services: await apiList<MaintenanceItem>(`/equipment/${companyId}/maintenance`),
    }),
    [companyId]
  );
  const applyFleet = useCallback((res: { list: Equipment[] | null; services: MaintenanceItem[] | null }) => {
    if (!res.list) {
      setError("Could not load equipment data");
    } else {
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

  // This site's history, diesel and bills load again after every change.
  useEffect(() => {
    if (!companyId || !projectId) return;
    let live = true;
    (async () => {
      const [deps, fuel, logs] = await Promise.all([
        apiList<Deployment>(`/equipment/deployments/${projectId}`),
        apiList<FuelLog>(`/equipment/fuel-logs/${projectId}`),
        apiList<DailyLog>(`/equipment/${companyId}/daily-logs?project_id=${projectId}&limit=2000`),
      ]);
      if (!live) return;
      setDeployments(deps || []);
      setFuelLogs(fuel || []);
      setSiteLogs(logs || []);
      setTabLoading(false);
    })();
    return () => {
      live = false;
    };
  }, [companyId, projectId, refreshKey]);

  useEffect(() => {
    if (!projectId) return;
    let live = true;
    fetch(`${getApiHost()}/apis/v3/billing/bills?project_id=${projectId}&invoice_type=equipment`, { headers: authHeaders() })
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
  }, [projectId, refreshKey]);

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
  const here = fleet.filter((e) => e.current_project_id === projectId);
  // Machines that work or worked at this site, for the service list.
  const siteMachines = fleet.filter((e) => e.current_project_id === projectId || deployments.some((d) => d.equipment_id === e.id));
  const overdueHere = maintenance.filter((m) => serviceChip(m, today).label === "Overdue" && here.some((e) => e.id === m.equipment_id));
  const overdueIds = new Set(overdueHere.map((m) => m.equipment_id));
  // Yard machines, and machines on other sites (moving them here).
  const bringable = fleet.filter((e) => e.current_project_id !== projectId && e.status !== "inactive");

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
          subtitle="Which machines are at this site, how many hours they worked, and what they cost"
        >
          <div className="flex gap-2">
            {!isOffice && (
              <button onClick={() => setModal({ kind: "bring" })} className="px-3.5 py-1.5 bg-primary rounded-md text-xs font-bold text-white hover:opacity-90 transition-all cursor-pointer">
                Bring a machine here
              </button>
            )}
            <button onClick={() => setModal({ kind: "edit", eq: null })} className="px-3.5 py-1.5 bg-elevated border border-border-custom rounded-md text-xs font-bold text-foreground hover:opacity-90 transition-all cursor-pointer">
              + Add machine
            </button>
          </div>
        </PageHeader>

        {/* Tab Controls */}
        <div className="px-6 py-2 border-b border-border-custom bg-card shrink-0 overflow-x-auto">
          <SegmentedTabs
            tabs={[
              { id: "fleet", icon: <Icon name="tractor" className="w-3.5 h-3.5" />, label: "Machines here" },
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
                  {isOffice && (
                    <div className="p-4 bg-info/10 border border-info/20 text-foreground rounded-lg text-xs">
                      The head office is not a site. Machines are sent to sites.
                    </div>
                  )}

                  {overdueHere.length > 0 && (
                    <div className="p-4 bg-danger/10 border border-danger/20 text-danger rounded-lg flex items-start gap-3 text-xs">
                      <Icon name="warning" className="w-5 h-5 shrink-0" />
                      <div>
                        <strong className="font-extrabold block text-foreground">Service overdue</strong>
                        <p className="text-muted mt-0.5">These machines at this site should be serviced now.</p>
                        <ul className="list-disc pl-5 mt-1.5 space-y-1 text-[11px]">
                          {overdueHere.map((m) => {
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

                  {here.length === 0 ? (
                    isOffice ? null : (
                      <EmptyState
                        icon="tractor"
                        title="No machines at this site"
                        description="Bring a machine here from the yard, or move one from another site. Then use Daily log to write its hours."
                        action={bringable.length > 0 ? { label: "Bring a machine here", onClick: () => setModal({ kind: "bring" }) } : { label: "+ Add machine", onClick: () => setModal({ kind: "edit", eq: null }) }}
                      />
                    )
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                      {here.map((eq) => (
                        <MachineCard
                          key={eq.id}
                          eq={eq}
                          serviceOverdue={overdueIds.has(eq.id)}
                          canMove={!isOffice}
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
                </div>
              )}

              {activeTab === "logbook" && (
                <LogBook
                  companyId={companyId}
                  projectId={projectId}
                  machines={siteMachines}
                  sites={sites}
                  refreshKey={refreshKey}
                  onChanged={(m) => {
                    setError("");
                    setNotice(m);
                    void loadFleet();
                    setRefreshKey((k) => k + 1);
                  }}
                  onError={setError}
                  onSendHint={() => setActiveTab("fleet")}
                />
              )}

              {activeTab === "timeline" && (
                tabLoading ? <CardSkeleton /> : <SiteHistory deployments={deployments} machines={fleet} siteName={siteName} logs={siteLogs} />
              )}

              {activeTab === "fuel" && (
                tabLoading ? <CardSkeleton /> : <DieselList fuel={fuelLogs} machines={fleet} siteName={siteName} showSite={false} />
              )}

              {activeTab === "maintenance" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold text-muted uppercase tracking-wider">Service / repair</h3>
                    <button
                      type="button"
                      onClick={() => setModal({ kind: "service" })}
                      disabled={siteMachines.length === 0}
                      className="text-xs bg-primary text-white px-3 py-1.5 rounded-md font-bold disabled:opacity-50 cursor-pointer"
                    >
                      + Service / repair
                    </button>
                  </div>
                  <ServiceList items={maintenance} machines={siteMachines} onMarkDone={markDone} />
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
                                description="Hire charges and repair bills for machines appear here. To add one, open Transaction, click Add Transaction and pick Equipment Expense."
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
      {modal?.kind === "bring" && (
        <SendToSiteModal machines={bringable} sites={sites} presetSiteId={projectId} onClose={() => setModal(null)} onDone={afterChange} />
      )}
      {modal?.kind === "yard" && <BackToYardModal eq={modal.eq} onClose={() => setModal(null)} onDone={afterChange} />}
      {modal?.kind === "log" && <DailyLogModal eq={modal.eq} onClose={() => setModal(null)} onDone={afterChange} />}
      {modal?.kind === "service" && (
        <ServiceModal machines={modal.initial?.equipmentId ? fleet : siteMachines} initial={modal.initial} onClose={() => setModal(null)} onDone={afterChange} />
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
          onDone={() => setModal({ kind: "tools", eq: modal.eq })}
        />
      )}
      {modal?.kind === "edit" && (
        <MachineFormModal companyId={companyId} eq={modal.eq} onClose={() => setModal(null)} onDone={afterChange} />
      )}
    </div>
  );
}
