"use client";

import React, { useState, useEffect } from "react";
import { useParams } from "next/navigation";
import { useProject } from "@/context/ProjectContext";
import { getApiHost, readErrorDetail } from "@/lib/api";
import { authHeaders, formatDate, formatLabel } from "@/lib/siteflow";
import { isMissingOrDemoTenant, redirectToLogin } from "@/lib/company-guard";
import Icon from "@/components/marketing/Icon";
import PageShell from "@/components/layout/PageShell";
import PageHeader from "@/components/PageHeader";
import SegmentedTabs from "@/components/ui/Tabs";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { TableSkeleton } from "@/components/ui/Skeleton";

interface TallyAgent {
  id: string;
  company_id: string;
  machine_label: string;
  auth_key: string;
  status: string;
  created_at: string;
}

interface BankMapping {
  id: string;
  company_id: string;
  onsite_bank_account_details: string;
  tally_ledger_name: string;
}

interface SyncLog {
  id: string;
  company_id: string;
  exported_at?: string | null;
  marked_synced_at?: string | null;
  voucher_count: number;
  created_at: string;
}

interface PendingVoucher {
  id: string;
  type: string;
  number: string;
  date: string;
  party: string;
  amount: number;
}

export default function TallyIntegrationPage() {
  const params = useParams();
  const companyId = params?.company_id as string;
  const { activeProjectId } = useProject();

  useEffect(() => {
    if (isMissingOrDemoTenant(companyId)) {
      redirectToLogin();
    }
  }, [companyId]);

  const [tab, setTab] = useState<"agents" | "bank_mappings" | "ledger_mappings" | "sync_history" | "import_masters">("agents");

  // Ledger mappings state
  const [purchaseLedger, setPurchaseLedger] = useState("Purchase A/c");
  const [salesLedger, setSalesLedger] = useState("Sales A/c");
  const [freightLedger, setFreightLedger] = useState("");
  const [surchargeLedger, setSurchargeLedger] = useState("");
  const [roundOffLedger, setRoundOffLedger] = useState("");
  const [ledgerSaving, setLedgerSaving] = useState(false);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerMapId, setLedgerMapId] = useState<string | null>(null);
  const [salesMapId, setSalesMapId] = useState<string | null>(null);
  const [connId, setConnId] = useState<string | null>(null);

  // Agents state
  const [agents, setAgents] = useState<TallyAgent[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(false);
  const [showAgentModal, setShowAgentModal] = useState(false);
  const [agentForm, setAgentForm] = useState({
    machine_label: "",
    auth_key: "",
  });

  // Bank mappings state
  const [bankMappings, setBankMappings] = useState<BankMapping[]>([]);
  const [bankLoading, setBankLoading] = useState(false);
  const [showBankModal, setShowBankModal] = useState(false);
  const [bankForm, setBankForm] = useState({
    onsite_bank_account_details: "",
    tally_ledger_name: "",
  });

  // Sync state
  const [syncLogs, setSyncLogs] = useState<SyncLog[]>([]);
  const [pendingVouchers, setPendingVouchers] = useState<PendingVoucher[]>([]);
  const [pendingBillIds, setPendingBillIds] = useState<string[]>([]);
  const [pendingPaymentIds, setPendingPaymentIds] = useState<string[]>([]);
  const [syncLoading, setSyncLoading] = useState(false);
  const [unmarking, setUnmarking] = useState(false);
  // Bills and payments already marked as imported, so a wrong mark can be
  // undone by picking the record (the box used to ask for its internal ID).
  // Nothing is queued until Tally is set up, so an empty queue must not read
  // as "all synced" (it did, for a company that had never connected Tally).
  const [tallyConnected, setTallyConnected] = useState<boolean | null>(null);
  const [syncedRecords, setSyncedRecords] = useState<
    { kind: "bill" | "payment"; id: string; number: string; party: string; date: string; amount: number; type: string }[]
  >([]);

  const [toastMessage, setToastMessage] = useState("");
  // Import masters FROM Tally (one-time: brings existing suppliers, clients and
  // banks into SiteFlow so a new company does not start blank).
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importResult, setImportResult] = useState<any | null>(null);
  const [importError, setImportError] = useState("");

  async function runImport(dryRun: boolean) {
    if (!importFile) { setImportError("Choose the Tally ledger XML file first."); return; }
    setImportBusy(true); setImportError(""); if (!dryRun) setImportResult(null);
    try {
      const fd = new FormData();
      fd.append("company_id", companyId);
      fd.append("dry_run", dryRun ? "true" : "false");
      fd.append("file", importFile);
      const res = await fetch(`${getApiHost()}/apis/v3/tally/import-masters`, {
        method: "POST", headers: authHeaders(), body: fd,
      });
      if (!res.ok) { setImportError(await readErrorDetail(res)); return; }
      const data = await res.json();
      setImportResult(data);
      if (!dryRun) setToastMessage(`Imported ${data.parties_created} parties and ${data.banks_created} bank accounts from Tally.`);
    } catch (e: any) {
      setImportError(e?.message || "Import failed.");
    } finally { setImportBusy(false); }
  }

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(""), 3500);
  };

  const fetchAgents = async () => {
    if (!companyId) return;
    setAgentsLoading(true);
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/tally/agents?company_id=${companyId}`, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setAgents(Array.isArray(data) ? data : []);
      } else {
        setAgents([]);
      }
    } catch (e) {
      console.error("Failed to load Tally agents", e);
      setAgents([]);
    } finally {
      setAgentsLoading(false);
    }
  };

  const fetchBankMappings = async () => {
    if (!companyId) return;
    setBankLoading(true);
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/tally/mappings/bank?company_id=${companyId}`, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setBankMappings(Array.isArray(data) ? data : []);
      } else {
        setBankMappings([]);
      }
    } catch (e) {
      console.error("Failed to load bank mappings", e);
      setBankMappings([]);
    } finally {
      setBankLoading(false);
    }
  };

  const fetchSyncData = async () => {
    if (!companyId) return;
    setSyncLoading(true);
    try {
      const [logRes, pendingRes, syncedRes, connRes] = await Promise.all([
        fetch(`${getApiHost()}/apis/v3/tally/sync-logs?company_id=${companyId}`, { headers: authHeaders() }),
        fetch(`${getApiHost()}/apis/v3/tally/pending?company_id=${companyId}`, { headers: authHeaders() }),
        fetch(`${getApiHost()}/apis/v3/tally/synced?company_id=${companyId}`, { headers: authHeaders() }),
        fetch(`${getApiHost()}/apis/v3/tally/connections?company_id=${companyId}`, { headers: authHeaders() }),
      ]);
      if (connRes.ok) {
        const c = await connRes.json();
        setTallyConnected(!!(c && c.id));
      }
      if (syncedRes.ok) {
        const data = await syncedRes.json();
        setSyncedRecords(Array.isArray(data) ? data : []);
      }
      if (logRes.ok) {
        const data = await logRes.json();
        setSyncLogs(Array.isArray(data) ? data : []);
      }
      if (pendingRes.ok) {
        const data = await pendingRes.json();
        setPendingVouchers(Array.isArray(data.vouchers) ? data.vouchers : []);
        setPendingBillIds(Array.isArray(data.bill_ids) ? data.bill_ids : []);
        setPendingPaymentIds(Array.isArray(data.payment_ids) ? data.payment_ids : []);
      }
    } catch (e) {
      console.error("Failed to load sync data", e);
    } finally {
      setSyncLoading(false);
    }
  };

  const fetchGeneralLedgers = async () => {
    if (!companyId) return;
    setLedgerLoading(true);
    try {
      const [connRes, lmRes] = await Promise.all([
        fetch(`${getApiHost()}/apis/v3/tally/connections?company_id=${companyId}`, { headers: authHeaders() }),
        fetch(`${getApiHost()}/apis/v3/tally/mappings/ledger?company_id=${companyId}`, { headers: authHeaders() }),
      ]);
      if (connRes.ok) {
        const c = await connRes.json();
        if (c && c.id) {
          setConnId(c.id);
          setRoundOffLedger(c.round_off_ledger || "");
        }
      }
      if (lmRes.ok) {
        const lms = await lmRes.json();
        const purchase = lms.find((m: any) => m.onsite_transaction_type === "Material Purchase");
        if (purchase) {
          setLedgerMapId(purchase.id);
          setPurchaseLedger(purchase.tally_ledger_name || "Purchase A/c");
          setFreightLedger(purchase.freight_ledger || "");
          setSurchargeLedger(purchase.surcharge_ledger || "");
        }
        const sales = lms.find((m: any) => m.onsite_transaction_type === "Sales Invoice");
        if (sales) {
          setSalesMapId(sales.id);
          setSalesLedger(sales.tally_ledger_name || "Sales A/c");
        }
      }
    } catch (e) {
      console.error("Failed to load general ledgers", e);
    } finally {
      setLedgerLoading(false);
    }
  };

  const handleSaveGeneralLedgers = async (e: React.FormEvent) => {
    e.preventDefault();
    setLedgerSaving(true);
    try {
      if (ledgerMapId) {
        const res = await fetch(`${getApiHost()}/apis/v3/tally/mappings/ledger/${ledgerMapId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
          body: JSON.stringify({
            tally_ledger_name: purchaseLedger.trim() || "Purchase A/c",
            freight_ledger: freightLedger.trim() || null,
            surcharge_ledger: surchargeLedger.trim() || null,
          }),
        });
        if (!res.ok) {
          const err = await readErrorDetail(res);
          alert(err || "Failed to update ledger mappings");
          return;
        }
      } else {
        const res = await fetch(`${getApiHost()}/apis/v3/tally/mappings/ledger`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
          body: JSON.stringify({
            company_id: companyId,
            onsite_transaction_type: "Material Purchase",
            posting_mode: "lumpsum",
            tally_voucher_type: "Purchase",
            tally_ledger_name: purchaseLedger.trim() || "Purchase A/c",
            freight_ledger: freightLedger.trim() || null,
            surcharge_ledger: surchargeLedger.trim() || null,
          }),
        });
        if (!res.ok) {
          const err = await readErrorDetail(res);
          alert(err || "Failed to create ledger mappings");
          return;
        }
      }

      // Sales invoices post to their own ledger; this field was shown and
      // loaded but never saved.
      const salesName = salesLedger.trim() || "Sales A/c";
      const salesRes = salesMapId
        ? await fetch(`${getApiHost()}/apis/v3/tally/mappings/ledger/${salesMapId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
            body: JSON.stringify({ tally_ledger_name: salesName }),
          })
        : await fetch(`${getApiHost()}/apis/v3/tally/mappings/ledger`, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
            body: JSON.stringify({
              company_id: companyId,
              onsite_transaction_type: "Sales Invoice",
              posting_mode: "lumpsum",
              tally_voucher_type: "Sales",
              tally_ledger_name: salesName,
            }),
          });
      if (!salesRes.ok) {
        alert((await readErrorDetail(salesRes)) || "Failed to save the sales ledger");
        return;
      }

      if (connId) {
        await fetch(`${getApiHost()}/apis/v3/tally/connections/${connId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
          body: JSON.stringify({
            round_off_ledger: roundOffLedger.trim() || null,
          }),
        });
      }

      showToast("Tally general ledger & expense mappings saved successfully.");
      fetchGeneralLedgers();
    } catch (e: any) {
      alert("Failed to save ledger mappings: " + (e?.message || ""));
    } finally {
      setLedgerSaving(false);
    }
  };

  useEffect(() => {
    if (tab === "agents") fetchAgents();
    else if (tab === "bank_mappings") fetchBankMappings();
    else if (tab === "ledger_mappings") fetchGeneralLedgers();
    else if (tab === "sync_history") fetchSyncData();
  }, [companyId, tab]);

  const handleRegisterAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentForm.machine_label.trim() || !agentForm.auth_key.trim()) {
      alert("Please provide machine label and authentication key");
      return;
    }
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/tally/agents`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          company_id: companyId,
          machine_label: agentForm.machine_label.trim(),
          auth_key: agentForm.auth_key.trim(),
        }),
      });
      if (res.ok) {
        setShowAgentModal(false);
        setAgentForm({ machine_label: "", auth_key: "" });
        showToast("Tally Desktop Agent registered successfully");
        fetchAgents();
      } else {
        const err = await readErrorDetail(res);
        alert(err || "Failed to register agent");
      }
    } catch (e) {
      console.error(e);
      alert("Failed to register agent");
    }
  };

  const handleDeleteAgent = async (agentId: string) => {
    if (!confirm("Remove this Tally desktop agent?")) return;
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/tally/agents/${agentId}`, {
        method: "DELETE",
        headers: authHeaders() || {},
      });
      if (res.ok) {
        setAgents(prev => prev.filter(a => a.id !== agentId));
        showToast("Tally agent removed successfully");
      } else {
        const err = await readErrorDetail(res);
        alert(err || "Failed to remove agent");
      }
    } catch (e) {
      console.error(e);
      alert("Error removing agent");
    }
  };

  const handleDeleteBankMapping = async (mapId: string) => {
    if (!confirm("Delete this bank mapping?")) return;
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/tally/mappings/bank/${mapId}`, {
        method: "DELETE",
        headers: authHeaders() || {},
      });
      if (res.ok) {
        setBankMappings(prev => prev.filter(m => m.id !== mapId));
        showToast("Bank mapping deleted successfully");
      } else {
        const err = await readErrorDetail(res);
        alert(err || "Failed to delete bank mapping");
      }
    } catch (e) {
      console.error(e);
      alert("Error deleting bank mapping");
    }
  };

  const handleSaveBankMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bankForm.onsite_bank_account_details.trim() || !bankForm.tally_ledger_name.trim()) {
      alert("Please provide bank account details and Tally ledger name");
      return;
    }
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/tally/mappings/bank`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          company_id: companyId,
          onsite_bank_account_details: bankForm.onsite_bank_account_details.trim(),
          tally_ledger_name: bankForm.tally_ledger_name.trim(),
        }),
      });
      if (res.ok) {
        setShowBankModal(false);
        setBankForm({ onsite_bank_account_details: "", tally_ledger_name: "" });
        showToast("Bank mapping saved successfully");
        fetchBankMappings();
      } else {
        const err = await readErrorDetail(res);
        alert(err || "Failed to save bank mapping");
      }
    } catch (e) {
      console.error(e);
      alert("Failed to save bank mapping");
    }
  };

  const handleUnmarkSynced = async (type: "bill" | "payment", id: string, label: string) => {
    if (!confirm(`Put ${label} back in the export queue? It will be in the next Tally file again.`)) return;
    setUnmarking(true);
    try {
      const payload = {
        bill_ids: type === "bill" ? [id] : [],
        payment_ids: type === "payment" ? [id] : [],
      };
      const res = await fetch(`${getApiHost()}/apis/v3/tally/unmark-synced`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json();
        showToast(data.unmarked_bills || data.unmarked_payments ? `${label} is back in the export queue` : `${label} was already in the queue`);
        fetchSyncData();
      } else {
        const err = await readErrorDetail(res);
        alert(err || "Could not put it back in the queue. Try again.");
      }
    } catch (e) {
      console.error(e);
      alert("Could not reach the server. Try again.");
    } finally {
      setUnmarking(false);
    }
  };

  const generateAuthKey = () => {
    const randomKey = "SF_TALLY_" + Math.random().toString(36).substring(2, 10).toUpperCase() + "_" + Date.now().toString().slice(-4);
    setAgentForm(prev => ({ ...prev, auth_key: randomKey }));
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden font-sans">
      <PageHeader
        title="Tally Prime ERP Integration"
        subtitle="Desktop agent connectors, bank ledger mappings, and voucher export queue management"
      >
        <div className="flex items-center gap-2">
          {tab === "agents" && (
            <button
              onClick={() => {
                generateAuthKey();
                setShowAgentModal(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-white text-xs font-bold rounded-lg hover:bg-primary/95 transition-all cursor-pointer"
            >
              + Register Desktop Agent
            </button>
          )}
          {tab === "bank_mappings" && (
            <button
              onClick={() => setShowBankModal(true)}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-white text-xs font-bold rounded-lg hover:bg-primary/95 transition-all cursor-pointer"
            >
              + Add Bank Mapping
            </button>
          )}
          {tab === "sync_history" && (
            <button
              onClick={fetchSyncData}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-elevated border border-border-custom text-foreground text-xs font-bold rounded-lg hover:bg-card transition-all cursor-pointer"
            >
              <Icon name="refresh" className="w-3.5 h-3.5" /> Refresh Queue
            </button>
          )}
        </div>
      </PageHeader>

      <div className="px-6 py-2 border-b border-border-custom bg-card shrink-0 overflow-x-auto">
        <SegmentedTabs
          tabs={[
            { id: "agents", label: "Desktop Agents", icon: <Icon name="computer" className="w-3.5 h-3.5" /> },
            { id: "bank_mappings", label: "Bank Mappings", icon: <Icon name="bank" className="w-3.5 h-3.5" /> },
            { id: "ledger_mappings", label: "Ledger & Expense Mappings", icon: <Icon name="settings" className="w-3.5 h-3.5" /> },
            { id: "sync_history", label: "Export Queue & Sync History", icon: <Icon name="receipt" className="w-3.5 h-3.5" /> },
            { id: "import_masters", label: "Import from Tally", icon: <Icon name="inbox" className="w-3.5 h-3.5" /> },
          ]}
          activeTab={tab}
          onChange={(t) => setTab(t as any)}
        />
      </div>

      <main className="flex-1 overflow-y-auto p-6 bg-elevated/10">
        {toastMessage && (
          <div className="mb-4 p-3 bg-success/10 border border-success/20 text-success text-xs rounded-lg font-semibold flex items-center justify-between">
            <span>{toastMessage}</span>
            <button onClick={() => setToastMessage("")}><Icon name="close" className="w-4 h-4" /></button>
          </div>
        )}

        {/* ── AGENTS TAB ── */}
        {tab === "agents" && (
          <div className="space-y-6">
            <div className="bg-card border border-border-custom rounded-xl p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">On-Premise Desktop Agents</h3>
                  <p className="text-[10px] text-muted">Local background sync services communicating with Tally Prime on port 9000</p>
                </div>
                <button
                  type="button"
                  onClick={fetchAgents}
                  className="px-3 py-1.5 bg-elevated hover:bg-card border border-border-custom text-foreground rounded text-xs font-semibold cursor-pointer inline-flex items-center gap-1"
                >
                  <Icon name="refresh" className="w-3.5 h-3.5" /> Refresh
                </button>
              </div>

              {agentsLoading ? (
                <TableSkeleton rows={4} cols={5} />
              ) : agents.length === 0 ? (
                <EmptyState
                  title="No Tally Desktop Agents registered"
                  description="Register an on-premise agent instance installed on your accounting workstation or server."
                  action={{
                    label: "+ Register Desktop Agent",
                    onClick: () => {
                      generateAuthKey();
                      setShowAgentModal(true);
                    },
                  }}
                />
              ) : (
                <div className="border border-border-custom rounded-lg overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-elevated border-b border-border-custom text-muted text-[10px] uppercase font-bold tracking-wider">
                      <tr>
                        <th className="px-4 py-3">Machine Label</th>
                        <th className="px-4 py-3">Auth Key</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Registered At</th>
                        <th className="px-4 py-3 text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-custom/40">
                      {agents.map((ag) => (
                        <tr key={ag.id} className="hover:bg-elevated/40 transition-colors">
                          <td className="px-4 py-3 font-semibold text-foreground">{ag.machine_label}</td>
                          <td className="px-4 py-3 font-mono text-muted text-[11px]">{ag.auth_key}</td>
                          <td className="px-4 py-3">
                            <Badge tone={ag.status === "active" ? "success" : "neutral"} className="font-bold">
                              {formatLabel(ag.status)}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 text-muted">
                            {ag.created_at ? new Date(ag.created_at).toLocaleString("en-IN") : "—"}
                          </td>
                          <td className="px-4 py-3 text-center">
                            <button
                              type="button"
                              onClick={() => handleDeleteAgent(ag.id)}
                              className="px-2.5 py-1 rounded bg-elevated hover:bg-danger/10 hover:text-danger hover:border-danger/20 border border-border-custom text-muted text-xs font-medium transition-all cursor-pointer inline-flex items-center gap-1"
                              title="Remove agent"
                            >
                              <Icon name="trash" className="w-3 h-3" /> Remove
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="bg-card border border-border-custom rounded-xl p-5 space-y-2">
              <h4 className="text-xs font-bold text-foreground">Desktop Agent Setup Guide</h4>
              <ol className="text-xs text-muted space-y-1.5 list-decimal pl-4">
                <li>Install the SiteFlow Tally Agent utility on the Windows PC hosting Tally Prime.</li>
                <li>Ensure Tally Prime is running with ODBC/XML Server enabled on default port 9000.</li>
                <li>Copy the generated Auth Key from the registered agent and paste it into the agent config.</li>
                <li>The agent will automatically pull approved vouchers and push ledger balances.</li>
              </ol>
            </div>
          </div>
        )}

        {/* ── BANK MAPPINGS TAB ── */}
        {tab === "bank_mappings" && (
          <div className="space-y-6">
            <div className="bg-card border border-border-custom rounded-xl p-5">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">Company Bank Account Mappings</h3>
                  <p className="text-[10px] text-muted">Map SiteFlow bank accounts to corresponding Tally Prime Bank Ledgers</p>
                </div>
                <button
                  type="button"
                  onClick={fetchBankMappings}
                  className="px-3 py-1.5 bg-elevated hover:bg-card border border-border-custom text-foreground rounded text-xs font-semibold cursor-pointer inline-flex items-center gap-1"
                >
                  <Icon name="refresh" className="w-3.5 h-3.5" /> Refresh
                </button>
              </div>

              {bankLoading ? (
                <TableSkeleton rows={4} cols={3} />
              ) : bankMappings.length === 0 ? (
                <EmptyState
                  title="No bank ledger mappings configured"
                  description="Add mappings to ensure payment vouchers post to the correct Tally bank account ledger."
                  action={{
                    label: "+ Add Bank Mapping",
                    onClick: () => setShowBankModal(true),
                  }}
                />
              ) : (
                <div className="border border-border-custom rounded-lg overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-elevated border-b border-border-custom text-muted text-[10px] uppercase font-bold tracking-wider">
                      <tr>
                        <th className="px-4 py-3">SiteFlow Bank Account Details</th>
                        <th className="px-4 py-3">Tally Ledger Name</th>
                        <th className="px-4 py-3 text-right">Status</th>
                        <th className="px-4 py-3 text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-custom/40">
                      {bankMappings.map((bm) => (
                        <tr key={bm.id} className="hover:bg-elevated/40 transition-colors">
                          <td className="px-4 py-3 font-semibold text-foreground">{bm.onsite_bank_account_details}</td>
                          <td className="px-4 py-3 font-mono text-primary font-bold">{bm.tally_ledger_name}</td>
                          <td className="px-4 py-3 text-right">
                            <span className="text-[10px] bg-success/10 text-success border border-success/20 px-2 py-0.5 rounded font-bold">
                              Mapped
                            </span>
                          </td>
                          <td className="px-4 py-3 text-center">
                            <button
                              type="button"
                              onClick={() => handleDeleteBankMapping(bm.id)}
                              className="px-2.5 py-1 rounded bg-elevated hover:bg-danger/10 hover:text-danger hover:border-danger/20 border border-border-custom text-muted text-xs font-medium transition-all cursor-pointer inline-flex items-center gap-1"
                              title="Delete bank mapping"
                            >
                              <Icon name="trash" className="w-3 h-3" /> Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── LEDGER & EXPENSE MAPPINGS TAB ── */}
        {tab === "ledger_mappings" && (
          <div className="space-y-6">
            <div className="bg-card border border-border-custom rounded-xl p-5 space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">Tally Ledger & Expense Mappings</h3>
                  <p className="text-[10px] text-muted">Configure default nominal ledgers for purchases, sales, freight charges, surcharges, and fractional round-offs in Tally Prime.</p>
                </div>
                <button
                  type="button"
                  onClick={fetchGeneralLedgers}
                  className="px-3 py-1.5 bg-elevated hover:bg-card border border-border-custom text-foreground rounded text-xs font-semibold cursor-pointer inline-flex items-center gap-1"
                >
                  <Icon name="refresh" className="w-3.5 h-3.5" /> Refresh
                </button>
              </div>

              {ledgerLoading ? (
                <TableSkeleton rows={4} cols={2} />
              ) : (
                <form onSubmit={handleSaveGeneralLedgers} className="space-y-5">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="text-[10px] uppercase font-bold text-muted block mb-1">Purchase Ledger Name</label>
                      <input
                        type="text"
                        value={purchaseLedger}
                        onChange={(e) => setPurchaseLedger(e.target.value)}
                        placeholder="Purchase A/c"
                        className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-xs text-foreground focus:outline-none focus:border-primary font-mono"
                      />
                      <p className="text-[10px] text-muted mt-1">Default ledger for vendor material bills & procurement vouchers.</p>
                    </div>

                    <div>
                      <label className="text-[10px] uppercase font-bold text-muted block mb-1">Sales Ledger Name</label>
                      <input
                        type="text"
                        value={salesLedger}
                        onChange={(e) => setSalesLedger(e.target.value)}
                        placeholder="Sales A/c"
                        className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-xs text-foreground focus:outline-none focus:border-primary font-mono"
                      />
                      <p className="text-[10px] text-muted mt-1">Default ledger for client sales invoices & billing entries.</p>
                    </div>

                    <div>
                      <label className="text-[10px] uppercase font-bold text-muted block mb-1">Freight Ledger (Optional)</label>
                      <input
                        type="text"
                        value={freightLedger}
                        onChange={(e) => setFreightLedger(e.target.value)}
                        placeholder="Freight & Carriage Charges"
                        className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-xs text-foreground focus:outline-none focus:border-primary font-mono"
                      />
                      <p className="text-[10px] text-muted mt-1">Ledger allocated for transport & delivery costs in purchase vouchers.</p>
                    </div>

                    <div>
                      <label className="text-[10px] uppercase font-bold text-muted block mb-1">Surcharge Ledger (Optional)</label>
                      <input
                        type="text"
                        value={surchargeLedger}
                        onChange={(e) => setSurchargeLedger(e.target.value)}
                        placeholder="Surcharge / Extra Duties"
                        className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-xs text-foreground focus:outline-none focus:border-primary font-mono"
                      />
                      <p className="text-[10px] text-muted mt-1">Ledger allocated for custom duties, packing or incidental surcharges.</p>
                    </div>

                    <div className="md:col-span-2">
                      <label className="text-[10px] uppercase font-bold text-muted block mb-1">Round-off Ledger (Optional)</label>
                      <input
                        type="text"
                        value={roundOffLedger}
                        onChange={(e) => setRoundOffLedger(e.target.value)}
                        placeholder="Round Off A/c"
                        className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-xs text-foreground focus:outline-none focus:border-primary font-mono"
                      />
                      <p className="text-[10px] text-muted mt-1">Ledger used to absorb fractional rounding discrepancies in invoice totals.</p>
                    </div>
                  </div>

                  <div className="pt-2 flex justify-end">
                    <button
                      type="submit"
                      disabled={ledgerSaving}
                      className="px-5 py-2.5 bg-primary text-white text-xs font-bold rounded-lg hover:bg-primary/95 transition-all cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      <Icon name="check" className="w-4 h-4" />
                      {ledgerSaving ? "Saving Ledger Mappings..." : "Save Ledger Mappings"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}

        {/* ── SYNC HISTORY & RE-SYNC TAB ── */}
        {tab === "sync_history" && (
          <div className="space-y-6">
            {/* Unmark / Re-sync Box */}
            <div className="bg-card border border-border-custom rounded-xl p-5 space-y-4">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">Already Imported</h3>
                <p className="text-[10px] text-muted">
                  Bills and payments marked as imported into Tally, newest first. If one did not actually go into Tally, put it back so it is in the next file.
                </p>
              </div>
              {syncedRecords.length === 0 ? (
                <div className="text-xs text-muted text-center py-6 bg-elevated/30 rounded-lg">Nothing has been marked as imported yet.</div>
              ) : (
                <div className="border border-border-custom rounded-lg overflow-hidden max-h-72 overflow-y-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-elevated border-b border-border-custom text-muted text-[10px] uppercase font-bold tracking-wider">
                      <tr>
                        <th className="px-4 py-2.5">Type</th>
                        <th className="px-4 py-2.5">Number</th>
                        <th className="px-4 py-2.5">Party</th>
                        <th className="px-4 py-2.5">Date</th>
                        <th className="px-4 py-2.5 text-right">Amount</th>
                        <th className="px-4 py-2.5"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-custom">
                      {syncedRecords.map((r) => {
                        const kindLabel = r.kind === "bill" ? "Bill" : r.type === "in" ? "Payment received" : "Payment made";
                        const label = `${kindLabel}${r.number ? ` ${r.number}` : ""}`;
                        return (
                          <tr key={`${r.kind}-${r.id}`}>
                            <td className="px-4 py-2">{kindLabel}</td>
                            <td className="px-4 py-2 font-semibold text-foreground">{r.number || "-"}</td>
                            <td className="px-4 py-2">{r.party || "-"}</td>
                            <td className="px-4 py-2 whitespace-nowrap">{formatDate(r.date)}</td>
                            <td className="px-4 py-2 text-right">₹{Number(r.amount || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}</td>
                            <td className="px-4 py-2 text-right">
                              <button
                                type="button"
                                onClick={() => handleUnmarkSynced(r.kind, r.id, label)}
                                disabled={unmarking}
                                className="px-2.5 py-1 border border-border-custom rounded-md text-[11px] font-semibold hover:bg-elevated cursor-pointer disabled:opacity-50"
                              >
                                Put back in queue
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Pending Vouchers Queue */}
            <div className="bg-card border border-border-custom rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">Pending Export Queue</h3>
                  <p className="text-[10px] text-muted">{pendingVouchers.length} voucher(s) waiting for Tally Prime sync</p>
                </div>
              </div>

              {pendingVouchers.length === 0 ? (
                <div className="text-xs text-muted text-center py-6 bg-elevated/30 rounded-lg">
                  {tallyConnected === false ? (
                    <>
                      Tally is not set up for this company yet, so nothing is queued. Set it up under{" "}
                      <a href={`/c/${companyId}/d/finance`} className="text-primary underline">Finance</a> &gt; Tally Sync.
                    </>
                  ) : tallyConnected ? (
                    "Nothing waiting. Every bill and payment in the sync period is already marked as imported."
                  ) : (
                    "No vouchers waiting."
                  )}
                </div>
              ) : (
                <div className="border border-border-custom rounded-lg overflow-hidden max-h-64 overflow-y-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-elevated border-b border-border-custom text-muted text-[10px] uppercase font-bold tracking-wider">
                      <tr>
                        <th className="px-4 py-2.5">Type</th>
                        <th className="px-4 py-2.5">Number</th>
                        <th className="px-4 py-2.5">Party</th>
                        <th className="px-4 py-2.5 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-custom/40">
                      {pendingVouchers.map((v, i) => (
                        <tr key={i} className="hover:bg-elevated/40">
                          <td className="px-4 py-2 font-bold text-foreground">{v.type}</td>
                          <td className="px-4 py-2 font-mono text-muted">{v.number}</td>
                          <td className="px-4 py-2 text-foreground">{v.party}</td>
                          <td className="px-4 py-2 text-right font-sans font-bold text-foreground">
                            ₹{(v.amount || 0).toLocaleString("en-IN")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Sync Logs */}
            <div className="bg-card border border-border-custom rounded-xl p-5 space-y-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">Recent Sync Logs</h3>
              {syncLogs.length === 0 ? (
                <div className="text-xs text-muted text-center py-4">No sync history logs recorded yet.</div>
              ) : (
                <div className="border border-border-custom rounded-lg overflow-hidden">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-elevated border-b border-border-custom text-muted text-[10px] uppercase font-bold tracking-wider">
                      <tr>
                        <th className="px-4 py-2.5">Sync Event</th>
                        <th className="px-4 py-2.5 text-right">Voucher Count</th>
                        <th className="px-4 py-2.5">Marked Synced At</th>
                        <th className="px-4 py-2.5">Logged At</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-custom/40">
                      {syncLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-elevated/40">
                          <td className="px-4 py-2 font-semibold text-foreground">Batch Voucher Sync</td>
                          <td className="px-4 py-2 text-right font-sans font-bold text-primary">{log.voucher_count}</td>
                          <td className="px-4 py-2 text-muted">{log.marked_synced_at ? new Date(log.marked_synced_at).toLocaleString("en-IN") : "—"}</td>
                          <td className="px-4 py-2 text-muted">{log.created_at ? new Date(log.created_at).toLocaleString("en-IN") : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── Register Agent Modal ── */}
        {showAgentModal && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setShowAgentModal(false)}>
            <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-card border border-border-custom rounded-xl w-full max-w-md p-6 relative overflow-hidden" onClick={e => e.stopPropagation()}>
              <div className="flex justify-between items-start pb-3 border-b border-border-custom">
                <div>
                  <h3 className="text-xs font-bold text-foreground uppercase tracking-wider">Register Tally Desktop Agent</h3>
                  <p className="text-[10px] text-muted mt-0.5">Connect an on-premise sync agent</p>
                </div>
                <button onClick={() => setShowAgentModal(false)} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
              </div>

              <form onSubmit={handleRegisterAgent} className="space-y-3 my-4 text-xs">
                <div>
                  <label className="text-[10px] text-muted uppercase font-bold block mb-1">Machine Label / Computer Name*</label>
                  <input
                    type="text"
                    required
                    value={agentForm.machine_label}
                    onChange={(e) => setAgentForm({ ...agentForm, machine_label: e.target.value })}
                    placeholder="e.g. ACCOUNTS-DESKTOP-01"
                    className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[10px] text-muted uppercase font-bold">Authentication Key*</label>
                    <button
                      type="button"
                      onClick={generateAuthKey}
                      className="text-[10px] text-primary hover:underline font-bold"
                    >
                      Generate New Key
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    value={agentForm.auth_key}
                    onChange={(e) => setAgentForm({ ...agentForm, auth_key: e.target.value })}
                    className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs font-mono"
                  />
                </div>

                <div className="pt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAgentModal(false)}
                    className="px-4 py-2 rounded-lg border border-border-custom text-muted hover:text-foreground text-xs font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-primary text-white font-bold rounded-lg text-xs hover:bg-primary/95 transition-all"
                  >
                    Register Agent
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* ── Add Bank Mapping Modal ── */}
        {showBankModal && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setShowBankModal(false)}>
            <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-card border border-border-custom rounded-xl w-full max-w-md p-6 relative overflow-hidden" onClick={e => e.stopPropagation()}>
              <div className="flex justify-between items-start pb-3 border-b border-border-custom">
                <div>
                  <h3 className="text-xs font-bold text-foreground uppercase tracking-wider">Add Bank Ledger Mapping</h3>
                  <p className="text-[10px] text-muted mt-0.5">Map SiteFlow bank account to Tally ledger</p>
                </div>
                <button onClick={() => setShowBankModal(false)} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
              </div>

              <form onSubmit={handleSaveBankMapping} className="space-y-3 my-4 text-xs">
                <div>
                  <label className="text-[10px] text-muted uppercase font-bold block mb-1">SiteFlow Bank Account Details*</label>
                  <input
                    type="text"
                    required
                    value={bankForm.onsite_bank_account_details}
                    onChange={(e) => setBankForm({ ...bankForm, onsite_bank_account_details: e.target.value })}
                    placeholder="e.g. HDFC Bank - A/c 50200012345678"
                    className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                  />
                </div>

                <div>
                  <label className="text-[10px] text-muted uppercase font-bold block mb-1">Tally Ledger Name*</label>
                  <input
                    type="text"
                    required
                    value={bankForm.tally_ledger_name}
                    onChange={(e) => setBankForm({ ...bankForm, tally_ledger_name: e.target.value })}
                    placeholder="e.g. HDFC Bank A/c"
                    className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                  />
                </div>

                <div className="pt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowBankModal(false)}
                    className="px-4 py-2 rounded-lg border border-border-custom text-muted hover:text-foreground text-xs font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-primary text-white font-bold rounded-lg text-xs hover:bg-primary/95 transition-all"
                  >
                    Save Mapping
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* ── IMPORT MASTERS FROM TALLY TAB ── */}
        {tab === "import_masters" && (
          <div className="space-y-6 max-w-3xl">
            <div className="bg-card border border-border-custom rounded-xl p-5 space-y-4">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">Bring your Tally masters into SiteFlow</h3>
                <p className="text-xs text-muted mt-2 leading-relaxed">
                  Already keep your suppliers, clients and balances in Tally? Import them once so you do not type them again.
                  In TallyPrime open <span className="font-semibold">Gateway of Tally &rarr; Masters &rarr; Export &rarr; Ledgers</span>,
                  choose <span className="font-semibold">XML</span>, and upload that file here.
                </p>
                <ul className="text-xs text-muted mt-2 list-disc pl-4 space-y-1">
                  <li>Suppliers (your Creditors) come in with their GSTIN, PAN and what you owe them.</li>
                  <li>Clients (your Debtors) come in with what they owe you.</li>
                  <li>Bank accounts come in with their balance.</li>
                  <li>Salary, tax, asset and cash-in-hand ledgers are left out.</li>
                </ul>
              </div>

              <div className="flex items-center gap-3 flex-wrap">
                <input
                  type="file"
                  accept=".xml,text/xml,application/xml"
                  onChange={(e) => { setImportFile(e.target.files?.[0] || null); setImportResult(null); setImportError(""); }}
                  className="text-xs text-foreground file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-elevated file:text-foreground"
                />
              </div>

              {importError && (
                <div className="p-3 bg-danger/10 border border-danger/20 text-danger text-xs rounded-lg">{importError}</div>
              )}

              <div className="flex items-center gap-3">
                <button
                  onClick={() => runImport(true)}
                  disabled={importBusy || !importFile}
                  className="px-4 py-2 rounded-lg bg-elevated text-foreground text-xs font-semibold disabled:opacity-50"
                >
                  {importBusy ? "Reading..." : "Preview (no changes saved)"}
                </button>
                <button
                  onClick={() => runImport(false)}
                  disabled={importBusy || !importFile || !importResult}
                  className="px-4 py-2 rounded-lg bg-primary text-white text-xs font-semibold disabled:opacity-50"
                  title={!importResult ? "Preview first" : ""}
                >
                  {importBusy ? "Importing..." : "Import into SiteFlow"}
                </button>
              </div>

              {importResult && (
                <div className="border border-border-custom rounded-lg p-4 bg-elevated/30 text-xs space-y-2">
                  <p className="font-semibold text-foreground">
                    {importResult.dry_run ? "Preview — nothing saved yet" : "Imported"}
                  </p>
                  <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-muted">
                    <span>Suppliers in file</span><span className="text-foreground font-medium">{importResult.suppliers_in_file}</span>
                    <span>Clients in file</span><span className="text-foreground font-medium">{importResult.clients_in_file}</span>
                    <span>Bank accounts in file</span><span className="text-foreground font-medium">{importResult.banks_in_file}</span>
                    <span>{importResult.dry_run ? "Parties that would be created" : "Parties created"}</span><span className="text-foreground font-medium">{importResult.parties_created}</span>
                    <span>Parties already in SiteFlow (skipped)</span><span className="text-foreground font-medium">{importResult.parties_skipped_existing}</span>
                    <span>{importResult.dry_run ? "Banks that would be created" : "Banks created"}</span><span className="text-foreground font-medium">{importResult.banks_created}</span>
                    <span>Total payable to suppliers</span><span className="text-foreground font-medium">&#8377;{Number(importResult.total_payable_to_suppliers).toLocaleString("en-IN")}</span>
                    <span>Total receivable from clients</span><span className="text-foreground font-medium">&#8377;{Number(importResult.total_receivable_from_clients).toLocaleString("en-IN")}</span>
                  </div>
                  {Array.isArray(importResult.sample_new_parties) && importResult.sample_new_parties.length > 0 && (
                    <div className="pt-2">
                      <p className="text-muted">A few of the new parties:</p>
                      <ul className="list-disc pl-4 text-foreground mt-1">
                        {importResult.sample_new_parties.map((n: string, i: number) => <li key={i}>{n}</li>)}
                      </ul>
                    </div>
                  )}
                  {Array.isArray(importResult.cash_ledgers_not_imported) && importResult.cash_ledgers_not_imported.length > 0 && (
                    <p className="text-muted pt-1">
                      {importResult.cash_ledgers_not_imported.length} cash-in-hand ledger(s) (site imprest) were not imported — these are staff advances, not accounts.
                    </p>
                  )}
                  {importResult.dry_run && importResult.parties_created > 0 && (
                    <p className="text-primary font-medium pt-1">Looks right? Press "Import into SiteFlow" to save.</p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
