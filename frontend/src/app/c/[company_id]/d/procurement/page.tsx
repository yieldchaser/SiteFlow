"use client";
import Badge, { type BadgeTone } from "@/components/ui/Badge";
import UnitInput from "@/components/UnitInput";

import React, { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useProject } from "@/context/ProjectContext";
import SitePicker from "@/components/SitePicker";
import { useCompanySettings } from "@/context/CompanySettingsContext";
import { getApiHost, readErrorDetail } from "@/lib/api";
import { authHeaders, downloadWithAuth, formatDate, formatLabel, todayLocalISO } from "@/lib/siteflow";
import Icon, { type IconName } from "@/components/marketing/Icon";
import PageShell from "@/components/layout/PageShell";
import PageHeader from "@/components/PageHeader";
import SegmentedTabs from "@/components/ui/Tabs";
import { EmptyState } from "@/components/ui/EmptyState";
import FieldHint from "@/components/ui/FieldHint";
import RFQWorkspace from "./RFQWorkspace";
import VendorPerformance from "./VendorPerformance";

// Types
interface IndentItem {
  name: string;
  qty: number;
  unit: string;
  specOverride?: string;
  photoUrl?: string;
}

interface Indent {
  id: string;
  indentNumber: string;
  items: IndentItem[];
  status: "pending" | "approved" | "ordered" | "rejected" | "cancelled";
  projectId?: string;
  requestedBy: string;
  date: string;
  requiredBy?: string;
  notes?: string;
}

interface POItem {
  id?: string;
  name: string;
  qty: number;
  unit: string;
  rate: number;
  tax_pct?: number;
}

interface PO {
  id: string;
  poNumber: string;
  vendor: string;
  items: POItem[];
  grossAmount: number;
  taxAmount: number;
  totalAmount: number;
  status: "draft" | "approved" | "sent" | "partial" | "received" | "closed" | "cancelled";
  // "pending_approval" is a purchase order waiting on an approval rule.
  approvalFlag: "pending" | "pending_approval" | "approved" | "rejected";
  indentId?: string | null;
  rfqNumber?: string | null;
  vendorQuoteRef?: string | null;
  date: string;
  expectedDeliveryDate?: string | null;
}

// The parts of a /procurement/pos row the GRN list reads.
interface ApiPOItemRow { id: string; material_name: string; unit: string; rate: number }
interface ApiPORow { id: string; po_number: string; vendor_name?: string | null; vendor_id?: string | null; items?: ApiPOItemRow[] }

interface GRNItem {
  poItemId?: string;
  name: string;
  qty: number;
  unit: string;
  rate: number;
}

interface GRN {
  id: string;
  poId?: string;
  grnNumber: string;
  poNumber: string;
  vendor: string;
  receivedDate: string;
  receivedBy: string;
  items: GRNItem[];
  isBilled: boolean;
  isCancelled?: boolean;
  gatePhotoUrl?: string;
  challanNumber?: string;
  vehicleNumber?: string;
}

interface InventoryItem {
  name: string;
  onHand: number;
  reserved: number;
  unit: string;
  minAlertThreshold: number;
}

interface Transaction {
  id: string;
  materialName: string;
  qty: number;
  unit: string;
  type: string;
  sourceRef: string;
  reason: string;
  date: string;
}

// GST slabs, plus 0.25% (rough diamonds) and 3% (gold). Any other rate can be typed.
const GST_PRESETS = [0, 0.25, 3, 5, 12, 18, 28, 40];

export default function ProcurementPage() {
  const { company_id } = useParams();
  const companyId = company_id || "demo-company";
  const { activeProjectId, projects } = useProject();
  const projectId = activeProjectId;
  const { quantityDecimalPlaces } = useCompanySettings();

  const fmtQty = (val: number | string | null | undefined) => {
    const num = Number(val) || 0;
    return new Intl.NumberFormat("en-IN", {
      minimumFractionDigits: 0,
      maximumFractionDigits: quantityDecimalPlaces,
    }).format(num);
  };

  const [tab, setTab] = useState<"po" | "indent" | "rfq" | "inventory" | "ledger" | "unbilled" | "vendors">("po");

  useEffect(() => {
    if (typeof window !== "undefined") {
      const queryParams = new URLSearchParams(window.location.search);
      const queryTab = queryParams.get("tab");
      if (queryTab && ["po", "indent", "rfq", "inventory", "ledger", "unbilled", "vendors"].includes(queryTab)) {
        setTab(queryTab as any);
      }
      // "Raise PO from this RFQ" on the stand-alone RFQ page lands here.
      const qRfq = queryParams.get("rfq");
      if (qRfq) setPendingRfqForPO(qRfq);
    }
  }, []);

  // State managers
  const [indents, setIndents] = useState<Indent[]>([]);
  const [indentScope, setIndentScope] = useState<"project" | "company">("project");
  const [pos, setPos] = useState<PO[]>([]);
  // Which project the lists were last loaded for. Until it matches, the
  // tables say Loading instead of "No purchase orders found".
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [grns, setGrns] = useState<GRN[]>([]);
  const [isOffline, setIsOffline] = useState(false);

  const fetchIndentsByScope = async (scope: "project" | "company" = indentScope) => {
    try {
      const apiHost = getApiHost();
      const url = scope === "company"
        ? `${apiHost}/apis/v3/procurement/indents/company/${companyId}`
        : `${apiHost}/apis/v3/procurement/indents?project_id=${projectId}`;
      const indentsRes = await fetch(url, { headers: authHeaders() });
      if (indentsRes.ok) {
        const data = await indentsRes.json();
        const mapped = (Array.isArray(data) ? data : []).map((ind: any) => ({
          id: ind.id,
          indentNumber: ind.indent_number,
          projectId: ind.project_id,
          projectName: ind.project_id === projectId ? "Active Project" : `Project ${String(ind.project_id).slice(0, 8)}`,
          items: (ind.items || []).map((item: any) => ({ name: item.material_name, qty: item.quantity, unit: item.unit })),
          status: ind.status,
          requestedBy: teamMembers.find((t) => t.id === String(ind.requested_by))?.name || "Not recorded",
          date: ind.created_at ? ind.created_at.split("T")[0] : "",
          requiredBy: ind.required_by || "",
          notes: ind.notes || "",
        }));
        setIndents(mapped);
      }
    } catch (e) {
      console.error("Failed to fetch indents by scope", e);
    }
  };

  const fetchProcurementData = async () => {
    if (!projectId) return;
    try {
      const apiHost = getApiHost();
      const [teamRes, indentsRes, posRes, grnsRes, invRes, vendorsRes, materialsRes, matchesRes, txnsRes] = await Promise.all([
        fetch(`${apiHost}/apis/v3/crm/team-members/${companyId}`, { headers: authHeaders() }),
        fetch(indentScope === "company" ? `${apiHost}/apis/v3/procurement/indents/company/${companyId}` : `${apiHost}/apis/v3/procurement/indents?project_id=${projectId}`, { headers: authHeaders() }),
        fetch(`${apiHost}/apis/v3/procurement/pos?project_id=${projectId}`, { headers: authHeaders() }),
        fetch(`${apiHost}/apis/v3/procurement/grns?project_id=${projectId}`, { headers: authHeaders() }),
        fetch(`${apiHost}/apis/v3/procurement/inventory?project_id=${projectId}`, { headers: authHeaders() }),
        fetch(`${apiHost}/apis/v3/library/parties/${companyId}`, { headers: authHeaders() }),
        fetch(`${apiHost}/apis/v3/library/materials/${companyId}`, { headers: authHeaders() }),
        fetch(`${apiHost}/apis/v3/three-way/${companyId}`, { headers: authHeaders() }),
        fetch(`${apiHost}/apis/v3/procurement/transactions?project_id=${projectId}`, { headers: authHeaders() }),
      ]);

      const cancelledGrnIds = new Set<string>();
      if (txnsRes.ok) {
        const txData = await txnsRes.json();
        const txArr = Array.isArray(txData) ? txData : [];
        txArr.forEach((t: any) => {
          if (t.type === "grn_cancellation" && t.source_ref_id) {
            cancelledGrnIds.add(String(t.source_ref_id));
          }
        });
        setTransactions(txArr.map((t: any) => ({
          id: t.id,
          materialName: t.material_name,
          qty: t.qty,
          unit: t.unit || "Unit",
          type: t.type,
          sourceRef: t.source_ref_id ? String(t.source_ref_id) : "",
          reason: t.reason || "",
          date: t.created_at ? t.created_at.split("T")[0] : "",
        })));
      }

      const billedGrnIds = new Set<string>();
      if (matchesRes.ok) {
        const mdata = await matchesRes.json();
        (Array.isArray(mdata) ? mdata : []).forEach((m: any) => {
          if (m.grn_id) billedGrnIds.add(String(m.grn_id));
        });
      }

      const teamMembersArr: Array<{ id: string; name: string }> = [];
      if (teamRes.ok) {
        const tdata = await teamRes.json();
        (Array.isArray(tdata) ? tdata : []).forEach((t: any) => {
          teamMembersArr.push({ id: String(t.id), name: t.name || "Member" });
        });
        setTeamMembers(teamMembersArr);
      }
      const teamById: Record<string, string> = {};
      teamMembersArr.forEach((t) => (teamById[t.id] = t.name));

      if (materialsRes.ok) {
        const mdata = await materialsRes.json();
        setMaterials(mdata.map((m: any) => ({ id: m.id, name: m.name, unit: m.unit || "", gst_rate: typeof m.gst_rate === "number" ? m.gst_rate : null })));
      }

      const vendorOptionsArr: Array<{ id: string; name: string }> = [];
      if (vendorsRes.ok) {
        const vdata = await vendorsRes.json();
        // Purchase orders buy materials, so the vendor comes from the party
        // master. This used to read /billing/subcontractors, which meant the
        // "Supplier Vendor" picker offered only subcontractors and a registered
        // Supplier could never be selected on a PO.
        const buyable = new Set(["supplier", "material supplier", "equipment supplier", "contractor", "subcontractor", "labour contractor"]);
        (vdata || [])
          .filter((v: any) => !v.party_type || buyable.has(String(v.party_type).toLowerCase()))
          .forEach((v: any) => vendorOptionsArr.push({ id: String(v.id), name: v.name }));
        setVendorOptions(vendorOptionsArr);
      }
      const vendorById: Record<string, string> = {};
      vendorOptionsArr.forEach((v) => (vendorById[v.id] = v.name));

      if (indentsRes.ok) {
        const data = await indentsRes.json();
        const mapped = data.map((ind: any) => ({
          id: ind.id,
          indentNumber: ind.indent_number,
          projectId: ind.project_id,
          projectName: ind.project_id === projectId ? "Active Project" : `Project ${String(ind.project_id).slice(0, 8)}`,
          items: (ind.items || []).map((item: any) => ({ name: item.material_name, qty: item.quantity, unit: item.unit })),
          status: ind.status,
          requestedBy: ind.requested_by ? (teamById[String(ind.requested_by)] || "Former member") : "Not recorded",
          date: ind.created_at ? ind.created_at.split("T")[0] : "",
          requiredBy: ind.required_by || "",
          notes: ind.notes || "",
        }));
        setIndents(mapped);
      }
      // GRNs carry only po_id and po_item_id; their PO number, supplier, item
      // names and rates come from the POs, or the Unbilled tab shows blanks,
      // a value of zero and a false "Item mismatch" on every receipt.
      let poRows: ApiPORow[] = [];
      if (posRes.ok) {
        const data = await posRes.json();
        poRows = Array.isArray(data) ? data : [];
        const mapped = data.map((po: any) => ({
          id: po.id,
          poNumber: po.po_number,
          vendor: po.vendor_name || (po.vendor_id ? (vendorById[String(po.vendor_id)] || "—") : "—"),
          items: (po.items || []).map((item: any) => ({
            id: item.id,
            name: item.material_name,
            qty: item.quantity,
            unit: item.unit,
            rate: item.rate,
            tax_pct: item.tax_pct ?? 18,
          })),
          grossAmount: po.gross_amount,
          taxAmount: po.tax_amount,
          totalAmount: po.total_amount,
          status: po.status,
          approvalFlag: po.approval_flag,
          indentId: po.indent_id || null,
          rfqNumber: po.rfq_number || null,
          vendorQuoteRef: po.vendor_quote_ref || null,
          date: po.po_date ? po.po_date.split("T")[0] : "",
          expectedDeliveryDate: po.expected_delivery_date || null,
        }));
        setPos(mapped);
      }
      if (grnsRes.ok) {
        const data = await grnsRes.json();
        const poById: Record<string, ApiPORow> = {};
        const poItemById: Record<string, ApiPOItemRow> = {};
        poRows.forEach((po) => {
          poById[String(po.id)] = po;
          (po.items || []).forEach((it) => (poItemById[String(it.id)] = it));
        });
        const mapped = data.map((grn: any) => {
          const po = poById[String(grn.po_id)];
          return {
          id: grn.id,
          poId: String(grn.po_id),
          grnNumber: grn.grn_number,
          poNumber: po?.po_number || "",
          vendor: po ? (po.vendor_name || (po.vendor_id ? (vendorById[String(po.vendor_id)] || "") : "")) : "",
          receivedDate: grn.received_date ? grn.received_date.split("T")[0] : "",
          receivedBy: grn.received_by ? (teamById[String(grn.received_by)] || "Former member") : "Not recorded",
          items: (grn.items || []).map((item: any) => {
            const poItem = poItemById[String(item.po_item_id)];
            return { poItemId: String(item.po_item_id), name: poItem?.material_name || "", qty: item.received_qty, unit: poItem?.unit || "", rate: poItem?.rate || 0 };
          }),
          isBilled: billedGrnIds.has(String(grn.id)),
          isCancelled: cancelledGrnIds.has(String(grn.id)),
          challanNumber: grn.challan_number || "",
          vehicleNumber: grn.vehicle_number || "",
          };
        });
        setGrns(mapped);
      }
      if (invRes.ok) {
        const data = await invRes.json();
        const mapped = data.map((inv: any) => ({
          name: inv.material_name,
          onHand: inv.on_hand_qty,
          reserved: inv.reserved_qty,
          unit: inv.unit,
          minAlertThreshold: 0,
        }));
        setInventory(mapped);
      }
      setIsOffline(false);
    } catch (err) {
      console.error("Procurement API unavailable", err);
      setIsOffline(true);
    } finally {
      setLoadedFor(projectId);
    }
  };

  useEffect(() => {
    fetchProcurementData();
  }, [projectId]);

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch(`${getApiHost()}/apis/v3/settings/company-terms/${companyId}`, { headers: authHeaders() });
        if (r.ok) {
          const d = await r.json();
          setPoDefaultTerms(d.purchase_order_terms || "");
        }
        const rt = await fetch(`${getApiHost()}/apis/v3/settings/terms-templates?doc_type=purchase_order`, { headers: authHeaders() });
        if (rt.ok) {
          const dt = await rt.json();
          if (Array.isArray(dt.templates)) setPoTemplates(dt.templates);
        }
      } catch {
        /* ignore: terms are optional */
      }
    })();
  }, [companyId]);

  // Modal and drawer control states
  const [showIndentModal, setShowIndentModal] = useState(false);
  const [showPOModal, setShowPOModal] = useState(false);
  const [showGRNModal, setShowGRNModal] = useState(false);
  const [showUseModal, setShowUseModal] = useState(false);
  const [showRFQDrawer, setShowRFQDrawer] = useState(false);
  const [selectedRFQItem, setSelectedRFQItem] = useState<string>("");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  // Team members for user attribution
  const [teamMembers, setTeamMembers] = useState<Array<{ id: string; name: string }>>([]);

  // New Indent form state
  const [newIndentNum, setNewIndentNum] = useState("");
  // One request can ask for several materials (cement, steel and binding
  // wire for the same pours); it used to carry only one.
  const [newIndentLines, setNewIndentLines] = useState<{ name: string; qty: number; unit: string }[]>([{ name: "", qty: 0, unit: "" }]);
  const [newIndentRequiredBy, setNewIndentRequiredBy] = useState("");
  const [newIndentNotes, setNewIndentNotes] = useState("");
  const updateIndentLine = (i: number, patch: Partial<{ name: string; qty: number; unit: string }>) =>
    setNewIndentLines((lines) => lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const [newIndentRequestedBy, setNewIndentRequestedBy] = useState("");

  // New PO form state (Multi-item support with tax and expected delivery date)
  const [newPONum, setNewPONum] = useState("");
  const [newPOVendor, setNewPOVendor] = useState("");
  const [newPOExpectedDeliveryDate, setNewPOExpectedDeliveryDate] = useState("");
  const [vendorOptions, setVendorOptions] = useState<Array<{ id: string; name: string }>>([]);
  const [materials, setMaterials] = useState<Array<{ id: string; name: string; unit: string; gst_rate: number | null }>>([]);
  // Rows where the person picked "Other rate" for GST.
  const [gstCustomRows, setGstCustomRows] = useState<Record<number, boolean>>({});
  const [poFormItems, setPoFormItems] = useState<POItem[]>([
    { name: "", qty: 0, unit: "", rate: 0, tax_pct: 18 }
  ]);
  const [newPOTerms, setNewPOTerms] = useState("");
  // Set when the PO is raised from an approved indent, so the backend links
  // the two, caps quantities at what was approved and marks the indent ordered.
  const [poIndent, setPoIndent] = useState<Indent | null>(null);
  const [poDefaultTerms, setPoDefaultTerms] = useState("");
  // RFQ this PO is placed against, and the vendor's own quotation no./date.
  const [poRfqId, setPoRfqId] = useState("");
  const [poQuoteRef, setPoQuoteRef] = useState("");
  const [poQuoteDate, setPoQuoteDate] = useState("");
  const [rfqOptions, setRfqOptions] = useState<Array<{ id: string; rfq_number: string; status: string }>>([]);
  const [pendingRfqForPO, setPendingRfqForPO] = useState<string | null>(null);
  const [poTemplates, setPoTemplates] = useState<{ id: string; name: string; body: string }[]>([]);

  useEffect(() => {
    if (!showPOModal || !projectId) return;
    fetch(`${getApiHost()}/apis/v3/procurement/rfq/${projectId}`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => setRfqOptions(Array.isArray(rows) ? rows.map((r: any) => ({ id: String(r.id), rfq_number: r.rfq_number, status: r.status })) : []))
      .catch(() => setRfqOptions([]));
  }, [showPOModal, projectId]);

  useEffect(() => {
    if (showPOModal && !newPOTerms) setNewPOTerms(poDefaultTerms);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPOModal]);

  // GRN form state
  const [selectedPOForGRN, setSelectedPOForGRN] = useState<PO | null>(null);
  const [grnNum, setGrnNum] = useState("");
  const [grnReceivedBy, setGrnReceivedBy] = useState("");
  // The supplier's delivery challan, the truck / transit mixer, and the day it
  // arrived (a delivery is often entered the next morning).
  const [grnChallan, setGrnChallan] = useState("");
  const [grnVehicle, setGrnVehicle] = useState("");
  const [grnDate, setGrnDate] = useState("");
  const [grnItemsChecked, setGrnItemsChecked] = useState<Record<string, boolean>>({});
  const [grnReceivedQtys, setGrnReceivedQtys] = useState<Record<string, string>>({});
  // D-010: gate photo upload removed until object storage exists
  // Material usage form state
  const [useMaterialName, setUseMaterialName] = useState("");
  const [useQty, setUseQty] = useState(0);
  const [useSourceRef, setUseSourceRef] = useState("");
  const [savingUse, setSavingUse] = useState(false);
  // Save buttons: a second click while a save is running is ignored. The ref
  // answers at once, before React has repainted the disabled button.
  const savingRef = useRef<Record<string, boolean>>({});
  const [savingIndent, setSavingIndent] = useState(false);
  const [savingPO, setSavingPO] = useState(false);
  const [savingGRN, setSavingGRN] = useState(false);

  // Add Material Indent Submission
  const handleCreateIndent = async () => {
    if (savingRef.current.indent) return;
    const lines = newIndentLines.filter((l) => l.name || l.qty > 0);
    if (lines.length === 0 || lines.some((l) => !l.name)) {
      alert("Pick the material on every line, or remove the empty line.");
      return;
    }
    const noQty = lines.find((l) => !(l.qty > 0));
    if (noQty) {
      alert(`Enter the quantity needed for ${noQty.name}.`);
      return;
    }
    savingRef.current.indent = true;
    setSavingIndent(true);
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/procurement/indents`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          company_id: companyId,
          project_id: projectId,
          indent_number: newIndentNum.trim(),
          requested_by: newIndentRequestedBy || null,
          items: lines.map((l) => ({ material_name: l.name, quantity: l.qty, unit: l.unit })),
          required_by: newIndentRequiredBy || null,
          notes: newIndentNotes.trim() || null,
        }),
      });
      if (!res.ok) {
        const err = await readErrorDetail(res);
        alert(err || "The indent was not saved. Please try again.");
        return;
      }
      setShowIndentModal(false);
      setNewIndentNum("");
      setNewIndentRequestedBy("");
      setNewIndentLines([{ name: "", qty: 0, unit: "" }]);
      setNewIndentRequiredBy("");
      setNewIndentNotes("");
      // Show what the server saved, not a guess.
      await fetchProcurementData();
    } catch (err) {
      console.error("Indent create error:", err);
      alert("The indent was not saved. Check your connection and try again.");
    } finally {
      savingRef.current.indent = false;
      setSavingIndent(false);
    }
  };

  // Approve Indent
  const handleApproveIndent = async (id: string) => {
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/procurement/indents/${id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(`Approval failed: ${typeof err.detail === "string" ? err.detail : `HTTP ${res.status}`}`);
        return;
      }
      fetchProcurementData();
    } catch (err) {
      console.error("Indent approve error:", err);
      alert("Approval failed. Check your connection.");
    }
  };

  // Reject Indent
  const handleRejectIndent = async (id: string) => {
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/procurement/indents/${id}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(`Rejection failed: ${typeof err.detail === "string" ? err.detail : `HTTP ${res.status}`}`);
        return;
      }
      fetchProcurementData();
    } catch (err) {
      console.error("Indent reject error:", err);
      alert("Rejection failed. Check your connection.");
    }
  };

  // Cancel Indent
  const handleCancelIndent = async (id: string) => {
    if (!confirm("Are you sure you want to cancel this indent? Any reserved stock held for this indent will be released.")) {
      return;
    }
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/procurement/indents/${id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(`Cancellation failed: ${typeof err.detail === "string" ? err.detail : `HTTP ${res.status}`}`);
        return;
      }
      fetchProcurementData();
    } catch (err) {
      console.error("Indent cancel error:", err);
      alert("Cancellation failed. Check your connection.");
    }
  };

  // The rate last paid for a material on this site's orders, so a buyer does
  // not have to dig out the previous PO to know what RMC or cement cost.
  const siteName = projects.find((p) => p.id === projectId)?.project_name || projects.find((p) => p.id === projectId)?.name || "this site";

  // How much of each PO line has arrived, from receipts that were not cancelled.
  const receivedByPoItem = grns.reduce<Record<string, number>>((acc, g) => {
    if (g.isCancelled) return acc;
    for (const it of g.items) if (it.poItemId) acc[it.poItemId] = (acc[it.poItemId] || 0) + Number(it.qty || 0);
    return acc;
  }, {});

  const lastRateFor = (name: string): { rate: number; vendor: string; date: string } | null => {
    let best: { rate: number; vendor: string; date: string } | null = null;
    for (const p of pos) {
      if (p.status === "cancelled" || p.approvalFlag === "rejected") continue;
      const line = p.items.find((i) => i.name === name && Number(i.rate) > 0);
      if (line && (!best || p.date > best.date)) best = { rate: Number(line.rate), vendor: p.vendor, date: p.date };
    }
    return best;
  };

  const openPOFromIndent = (ind: Indent) => {
    setPoIndent(ind);
    // The supplier should deliver by the day the site asked for.
    setNewPOExpectedDeliveryDate(ind.requiredBy || "");
    // An indent can be split between suppliers: offer only what the orders
    // already raised for it have not covered.
    const ordered: Record<string, number> = {};
    pos.filter(p => p.indentId === ind.id && p.status !== "cancelled" && p.approvalFlag !== "rejected")
      .forEach(p => p.items.forEach(i => { ordered[i.name] = (ordered[i.name] || 0) + Number(i.qty || 0); }));
    const lines = ind.items
      .map(it => ({ it, left: Number((it.qty - (ordered[it.name] || 0)).toFixed(4)) }))
      .filter(x => x.left > 0);
    setPoFormItems(lines.map(({ it, left }) => ({
      name: it.name,
      qty: left,
      unit: it.unit,
      rate: lastRateFor(it.name)?.rate || 0,
      tax_pct: materials.find(m => m.name === it.name)?.gst_rate ?? 18,
    })));
    setShowPOModal(true);
  };

  // Fill the PO from an RFQ's quotes: each item at the chosen vendor's quoted
  // rate (or the lowest quote when no vendor is picked yet).
  const fillPOFromRfq = async (rfqId: string, vendorPartyId?: string) => {
    setPoRfqId(rfqId);
    if (!rfqId) return;
    try {
      const r = await fetch(`${getApiHost()}/apis/v3/procurement/rfq/${rfqId}/comparison`, { headers: authHeaders() });
      if (!r.ok) return;
      const rows: any[] = await r.json();
      if (!rows.length) return;
      const vendorName = vendorOptions.find((v) => v.id === (vendorPartyId ?? newPOVendor))?.name?.trim().toLowerCase();
      let pickedVendor: string | null = vendorName || null;
      if (!pickedVendor) {
        // Lowest total across all items decides the vendor to suggest.
        const totals: Record<string, number> = {};
        rows.forEach((row) => (row.vendors || []).forEach((q: any) => {
          const k = String(q.vendor_name).trim().toLowerCase();
          totals[k] = (totals[k] || 0) + Number(q.quoted_rate) * Number(row.quantity);
        }));
        pickedVendor = Object.entries(totals).sort((a, b) => a[1] - b[1])[0]?.[0] || null;
        const match = vendorOptions.find((v) => v.name.trim().toLowerCase() === pickedVendor);
        if (match) setNewPOVendor(match.id);
      }
      setPoFormItems(rows.map((row) => {
        const q = (row.vendors || []).find((x: any) => String(x.vendor_name).trim().toLowerCase() === pickedVendor)
          || (row.vendors || []).find((x: any) => x.is_lowest);
        return {
          name: row.material_name, qty: Number(row.quantity) || 0, unit: row.unit,
          rate: q ? Number(q.quoted_rate) : 0,
          tax_pct: materials.find((m) => m.name === row.material_name)?.gst_rate ?? 18,
        };
      }));
    } catch { /* leave lines as they are */ }
  };

  useEffect(() => {
    if (!pendingRfqForPO || !vendorOptions.length) return;
    const id = pendingRfqForPO;
    setPendingRfqForPO(null);
    setTab("po");
    setShowPOModal(true);
    fillPOFromRfq(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRfqForPO, vendorOptions]);

  const closePOModal = () => {
    setShowPOModal(false);
    setPoRfqId("");
    setPoQuoteRef("");
    setPoQuoteDate("");
    setPoIndent(null);
    setPoFormItems([{ name: "", qty: 0, unit: "", rate: 0, tax_pct: 18 }]);
  };

  // Add Purchase Order Submission (Multi-item support with line-item tax and delivery date)
  const handleCreatePO = async () => {
    if (!newPOVendor) {
      alert("Pick the supplier this order goes to.");
      return;
    }
    const badLine = poFormItems.find(item => !item.name || !(item.qty > 0) || !(item.rate > 0));
    if (badLine) {
      alert(badLine.name
        ? `Enter the quantity and rate for ${badLine.name}.`
        : "Pick a material on every line, or remove the empty line.");
      return;
    }
    if (savingRef.current.po) return;
    savingRef.current.po = true;
    setSavingPO(true);
    try {
      const apiHost = getApiHost();
      const dupRes = newPONum.trim()
        ? await fetch(`${apiHost}/apis/v3/procurement/duplicate-po-check?company_id=${companyId}&po_number=${encodeURIComponent(newPONum.trim())}`, { headers: authHeaders() })
        : null;
      if (dupRes?.ok) {
        const dupData = await dupRes.json();
        if (dupData.is_duplicate) {
          alert(`Duplicate PO number: ${dupData.message}`);
          return;
        }
      }

      const res = await fetch(`${apiHost}/apis/v3/procurement/pos`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          company_id: companyId,
          project_id: projectId,
          po_number: newPONum.trim(),
          po_date: new Date().toISOString(),
          expected_delivery_date: newPOExpectedDeliveryDate ? new Date(newPOExpectedDeliveryDate).toISOString() : null,
          // The picker lists Party Library entries, so send the party id and
          // let the backend resolve the company_team row that vendor_id must
          // point at. Sending a party id as vendor_id would violate that FK.
          vendor_party_id: newPOVendor || null,
          items: poFormItems.map(item => ({
            material_name: item.name,
            quantity: item.qty,
            unit: item.unit,
            rate: item.rate,
            tax_pct: typeof item.tax_pct === "number" ? item.tax_pct : 18.0,
          })),
          terms: newPOTerms || null,
          indent_id: poIndent?.id || null,
          rfq_id: poRfqId || null,
          vendor_quote_ref: poQuoteRef.trim() || null,
          vendor_quote_date: poQuoteDate || null,
        }),
      });
      if (!res.ok) {
        const err = await readErrorDetail(res);
        alert(err || "The purchase order was not saved. Please try again.");
        return;
      }
      closePOModal();
      setNewPOTerms("");
      setNewPONum("");
      setNewPOVendor("");
      setNewPOExpectedDeliveryDate("");
      // Show the amounts the server worked out, and the indent's new status.
      await fetchProcurementData();
    } catch (err) {
      console.error("PO create error:", err);
      alert("The purchase order was not saved. Check your connection and try again.");
    } finally {
      savingRef.current.po = false;
      setSavingPO(false);
    }
  };

  // Approve PO
  const handleApprovePO = async (id: string) => {
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/procurement/pos/${id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
      });
      if (!res.ok) {
        const err = await readErrorDetail(res);
        alert(err || "Failed to approve purchase order");
        return;
      }
      fetchProcurementData();
    } catch (err) {
      console.error("PO approve error:", err);
      alert("Approval failed. Check your connection.");
    }
  };

  // Reject PO
  const handleRejectPO = async (id: string) => {
    if (!confirm("Are you sure you want to reject this purchase order?")) return;
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/procurement/pos/${id}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
      });
      if (!res.ok) {
        const err = await readErrorDetail(res);
        alert(err || "Failed to reject purchase order");
        return;
      }
      fetchProcurementData();
    } catch (err) {
      console.error("PO reject error:", err);
      alert("Failed to reject purchase order. Check your connection.");
    }
  };

  // Cancel PO
  const handleCancelPO = async (id: string) => {
    if (!confirm("Are you sure you want to cancel this purchase order?")) return;
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/procurement/pos/${id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
      });
      if (!res.ok) {
        const err = await readErrorDetail(res);
        alert(err || "Failed to cancel purchase order");
        return;
      }
      fetchProcurementData();
    } catch (err) {
      console.error("PO cancel error:", err);
      alert("Failed to cancel purchase order. Check your connection.");
    }
  };

  // Close PO
  const handleClosePO = async (id: string) => {
    if (!confirm("Are you sure you want to mark this purchase order as closed / completed?")) return;
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/procurement/pos/${id}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
      });
      if (!res.ok) {
        const err = await readErrorDetail(res);
        alert(err || "Failed to close purchase order");
        return;
      }
      fetchProcurementData();
    } catch (err) {
      console.error("PO close error:", err);
      alert("Failed to close purchase order. Check your connection.");
    }
  };

  // Initialize GRN items
  // Quantity already received per PO line, from receipts that are not cancelled.
  const receivedOnLiveGrns = (po: PO): Record<string, number> => {
    const out: Record<string, number> = {};
    grns
      .filter((g) => g.poId === po.id && !g.isCancelled)
      .forEach((g) => g.items.forEach((i) => {
        if (i.poItemId) out[i.poItemId] = (out[i.poItemId] || 0) + Number(i.qty || 0);
      }));
    return out;
  };
  const remainingFor = (po: PO, item: POItem, received: Record<string, number>) =>
    Math.max(Number((item.qty - (item.id ? received[item.id] || 0 : 0)).toFixed(4)), 0);

  const handleOpenGRNModal = (po: PO) => {
    setSelectedPOForGRN(po);
    const checks: Record<string, boolean> = {};
    const qtys: Record<string, string> = {};
    const received = receivedOnLiveGrns(po);
    po.items.forEach((item, idx) => {
      // Offer what is still to come, not the full order again.
      const left = remainingFor(po, item, received);
      checks[idx.toString()] = left > 0;
      qtys[idx.toString()] = left.toString();
    });
    setGrnItemsChecked(checks);
    setGrnReceivedQtys(qtys);
    setShowGRNModal(true);
  };

  // GRN submission
  const handleCreateGRN = async () => {
    if (!selectedPOForGRN) return;
    
    if (savingRef.current.grn) return;
    const receivedItems = selectedPOForGRN.items
      .map((item, idx) => ({
        id: item.id,
        name: item.name,
        qty: parseFloat(grnReceivedQtys[idx.toString()] || "0"),
        unit: item.unit,
        rate: item.rate
      }))
      .filter((item, idx) => grnItemsChecked[idx.toString()] && item.qty > 0);

    if (receivedItems.length === 0) {
      alert("Enter the quantity received for at least one item.");
      return;
    }
    if (receivedItems.some((item) => !item.id)) {
      alert("Some PO items are missing references; GRN not submitted");
      return;
    }
    if (!grnReceivedBy) {
      alert("Select who received the goods (Store / Site Incharge). This name prints on the GRN, not the admin.");
      return;
    }

    savingRef.current.grn = true;
    setSavingGRN(true);
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/procurement/grns`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          company_id: companyId,
          project_id: projectId,
          po_id: selectedPOForGRN.id,
          ...(grnNum.trim() ? { grn_number: grnNum.trim() } : {}),
          received_date: grnDate || todayLocalISO(),
          received_by: grnReceivedBy || null,
          challan_number: grnChallan.trim() || null,
          vehicle_number: grnVehicle.trim() || null,
          items: receivedItems.map((item) => ({ po_item_id: item.id, received_qty: item.qty })),
        }),
      });
      if (!res.ok) {
        const err = await readErrorDetail(res);
        alert(`Failed to record GRN: ${err}`);
        return;
      }
    } catch (err) {
      console.error("GRN create error:", err);
      alert("Failed to record GRN. Check your connection.");
      return;
    } finally {
      savingRef.current.grn = false;
      setSavingGRN(false);
    }

    setShowGRNModal(false);
    setSelectedPOForGRN(null);
    setGrnReceivedBy("");
    setGrnChallan("");
    setGrnVehicle("");
    setGrnDate("");
    fetchProcurementData();
  };

  // Record material usage
  const handleRecordUsage = async () => {
    const qty = parseFloat(useQty as any) || 0;
    if (qty <= 0) {
      alert("Enter how much was used.");
      return;
    }
    if (!useMaterialName) {
      alert("Select a material first.");
      return;
    }
    const atSite = inventory.find((inv) => inv.name === useMaterialName);
    const have = atSite ? atSite.onHand : 0;
    if (qty > have && !window.confirm(
      `This site shows only ${fmtQty(have)} ${atSite?.unit || ""} of ${useMaterialName}. Logging ${fmtQty(qty)} will take its stock below zero. Log it anyway?`
    )) return;
    if (savingRef.current.use) return;
    savingRef.current.use = true;
    setSavingUse(true);
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/procurement/transactions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          project_id: projectId,
          material_name: useMaterialName,
          qty,
          type: "used",
          reason: useSourceRef.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(`Failed to log usage: ${typeof err.detail === "string" ? err.detail : `HTTP ${res.status}`}`);
        return;
      }
      setShowUseModal(false);
      setUseSourceRef("");
      setUseMaterialName("");
      setUseQty(0);
      fetchProcurementData();
    } catch (e) {
      console.error("Usage log error:", e);
      alert("Failed to log usage. Check your connection.");
    } finally {
      savingRef.current.use = false;
      setSavingUse(false);
    }
  };

  // Open the request form with one material already on it (from a stock row).
  const openIndentFor = (name: string, unit: string) => {
    setNewIndentLines([{ name, qty: 0, unit }]);
    setShowIndentModal(true);
  };
  const openUsageFor = (name: string) => {
    setUseMaterialName(name);
    setUseQty(0);
    setShowUseModal(true);
  };

  const [cancellingGrnId, setCancellingGrnId] = useState<string | null>(null);

  const handleCancelGRN = async (grn: GRN) => {
    const grnLabel = grn.grnNumber || "this GRN";
    const ok = window.confirm(
      `Are you sure you want to cancel ${grnLabel}? Received material quantities will be deducted back out of warehouse inventory.`
    );
    if (!ok) return;

    setCancellingGrnId(grn.id);
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/procurement/grns/${grn.id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
      });
      if (res.ok) {
        fetchProcurementData();
      } else {
        const err = await readErrorDetail(res);
        alert(err || "Failed to cancel GRN");
      }
    } catch (e: any) {
      alert(e?.message || "Failed to cancel GRN. Check your connection.");
    } finally {
      setCancellingGrnId(null);
    }
  };

  // 3-way matching check helper
  const getThreeWayMatchStatus = (grn: GRN) => {
    const matchingPO = pos.find(p => p.poNumber === grn.poNumber);
    if (!matchingPO) return { match: false, text: "No PO Found" };
    
    let match = true;
    let reason = "";

    grn.items.forEach(gItem => {
      const poItem = matchingPO.items.find(p => p.name === gItem.name);
      if (!poItem) {
        match = false;
        reason = "Item mismatch";
      } else {
        if (poItem.rate !== gItem.rate) {
          match = false;
          reason = "Rate mismatch";
        }
        if (gItem.qty > poItem.qty) {
          match = false;
          reason = "Qty excess";
        }
      }
    });

    return { match, text: match ? "3-Way Match Verified" : `Mismatch: ${reason}` };
  };
  // Compute unbilled GRNs grouped by vendor
  const unbilledGRNs = grns.filter(g => !g.isBilled);
  const unbilledByVendor = unbilledGRNs.reduce<Record<string, { vendor: string; grns: GRN[]; totalValue: number }>>((acc, g) => {
    if (!acc[g.vendor]) acc[g.vendor] = { vendor: g.vendor, grns: [], totalValue: 0 };
    acc[g.vendor].grns.push(g);
    acc[g.vendor].totalValue += g.items.reduce((s, i) => s + i.qty * i.rate, 0);
    return acc;
  }, {});

  return (
    <div className="flex-1 flex flex-col overflow-hidden">

      {/* Main Framework */}
      <main className="flex-1 flex flex-col overflow-hidden h-full">
        {isOffline && (
          <div className="px-6 py-2.5 bg-warning/10 border-b border-warning/20 text-warning text-xs">
            Offline mode: backend connection unavailable
          </div>
        )}
        <PageHeader
          title="Site Material Procurement"
          subtitle="Material requests, purchase orders, deliveries and site stock"
        >
          <div className="flex flex-wrap items-center justify-end gap-2 [&>button]:whitespace-nowrap">
            <SitePicker />
            <button onClick={() => setTab("rfq")} title="Ask vendors for rates (Request for Quotation) and record their quotes" className="px-3.5 py-1.5 bg-primary/15 border border-primary/30 hover:bg-primary/25 rounded-md text-xs font-bold text-primary transition-all inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer">
              <Icon name="envelope" className="w-3.5 h-3.5" />RFQs
            </button>
            <button onClick={() => { setSelectedRFQItem(""); setShowRFQDrawer(true); }} className="px-3.5 py-1.5 border border-primary/20 hover:bg-primary/10 rounded-md text-xs font-bold text-primary transition-all inline-flex items-center gap-1.5 cursor-pointer">
              <Icon name="bolt" className="w-3.5 h-3.5" />Compare RFQs
            </button>
            <button onClick={() => setShowIndentModal(true)} className="px-3.5 py-1.5 border border-border-custom hover:bg-elevated rounded-md text-xs font-bold text-foreground transition-all cursor-pointer">
              + Material Indent
            </button>
            <button onClick={() => setShowPOModal(true)} className="px-3.5 py-1.5 border border-border-custom hover:bg-elevated rounded-md text-xs font-bold text-foreground transition-all cursor-pointer">
              + Purchase Order
            </button>
            <button onClick={() => setShowUseModal(true)} className="px-3.5 py-1.5 bg-primary rounded-md text-xs font-bold text-white hover:opacity-90 transition-all cursor-pointer">
              Log Usage
            </button>
          </div>
        </PageHeader>
        <div className="px-6 py-2 border-b border-border-custom bg-card/60 text-[11px] text-muted flex flex-wrap items-center gap-1.5">
          <span className="font-semibold text-foreground">How buying works:</span>
          <button onClick={() => setTab("indent")} className="hover:text-primary hover:underline cursor-pointer">1. Material Indent (site asks)</button><span>→</span>
          <button onClick={() => setTab("rfq")} className="text-primary font-semibold hover:underline cursor-pointer">2. RFQ (ask vendors for rates)</button><span>→</span>
          <button onClick={() => setTab("rfq")} className="hover:text-primary hover:underline cursor-pointer">3. Compare RFQs</button><span>→</span>
          <button onClick={() => setTab("po")} className="hover:text-primary hover:underline cursor-pointer">4. Purchase Order</button><span>→</span>
          <button onClick={() => setTab("po")} className="hover:text-primary hover:underline cursor-pointer">5. GRN (goods received)</button>
        </div>
        {/* ── Top Bar Switcher ── */}
        <div className="px-6 py-2 border-b border-border-custom bg-card shrink-0 flex items-center justify-between overflow-x-auto gap-3">
          <SegmentedTabs
            tabs={[
              { id: "po", label: "PO", icon: <Icon name="description" className="w-3.5 h-3.5" /> },
              { id: "indent", label: "Indent", icon: <Icon name="inbox" className="w-3.5 h-3.5" /> },
              { id: "rfq", label: "RFQs", icon: <Icon name="envelope" className="w-3.5 h-3.5" /> },
              { id: "inventory", label: "Inventory", icon: <Icon name="package" className="w-3.5 h-3.5" /> },
              { id: "ledger", label: "Ledger", icon: <Icon name="receipt" className="w-3.5 h-3.5" /> },
              { id: "unbilled", label: "Unbilled", icon: <Icon name="warning" className="w-3.5 h-3.5" /> },
              { id: "vendors", label: "Vendor Performance", icon: <Icon name="bar_chart" className="w-3.5 h-3.5" /> },
            ]}
            activeTab={tab}
            onChange={(t) => setTab(t as any)}
          />

        </div>

        {/* Content Workspace */}
        <div className="flex-1 overflow-y-auto">
          <PageShell width="wide">

          {tab === "rfq" && (
            <RFQWorkspace embedded onRaisePO={(rfqId) => { setTab("po"); setShowPOModal(true); fillPOFromRfq(rfqId); }} />
          )}
          {tab === "vendors" && <VendorPerformance embedded />}
          
          {/* TAB 1: INDENTS / REQUISITIONS */}
          {tab === "indent" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div>
                  <h2 className="text-xs font-bold text-muted uppercase tracking-wider">Indent & Requisitions</h2>
                  <p className="text-[10px] text-muted mt-0.5">
                    {indentScope === "company" ? "Requests from every site" : `Requests from ${siteName}`}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 bg-card border border-border-custom p-1 rounded-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setIndentScope("project");
                      fetchIndentsByScope("project");
                    }}
                    className={`px-3 py-1 text-xs font-bold rounded cursor-pointer transition-all ${
                      indentScope === "project" ? "bg-primary text-white" : "text-muted hover:text-foreground"
                    }`}
                  >
                    Project Indents
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIndentScope("company");
                      fetchIndentsByScope("company");
                    }}
                    className={`px-3 py-1 text-xs font-bold rounded cursor-pointer transition-all ${
                      indentScope === "company" ? "bg-primary text-white" : "text-muted hover:text-foreground"
                    }`}
                  >
                    Company All Indents
                  </button>
                </div>
              </div>
              {indents.length === 0 && loadedFor !== projectId ? (
                <div className="p-8 text-center text-muted text-sm">Loading requests...</div>
              ) : indents.length === 0 ? (
                <EmptyState
                  title={indentScope === "company" ? "No company indents found" : "No project indents found"}
                  description={indentScope === "company" ? "No requisitions have been raised across any company projects." : "Create your first material requisition to request site materials from procurement."}
                  action={{
                    label: "+ Material Indent",
                    onClick: () => setShowIndentModal(true),
                  }}
                />
              ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {indents.map((ind) => (
                  <div key={ind.id} className="bg-card border border-border-custom rounded-lg p-5 space-y-4">
                    <div className="flex justify-between items-center text-xs">
                      <div className="flex items-center gap-2">
                        <strong className="text-foreground font-extrabold">{ind.indentNumber}</strong>
                        {indentScope === "company" && (
                          <span className="text-[10px] bg-elevated text-muted px-2 py-0.5 rounded font-semibold border border-border-custom">
                            {(ind as any).projectName || "Project"}
                          </span>
                        )}
                      </div>
                      <Badge tone={ind.status === "approved" ? "success" : (ind.status === "cancelled" || ind.status === "rejected") ? "neutral" : "warning"} className="uppercase font-bold">{formatLabel(ind.status)}</Badge>
                    </div>

                    <div className="space-y-2 border-t border-border-custom pt-3">
                      {ind.items.map((item, i) => {
                        // Find current warehouse stock context directly on indent card (Screen 5720)
                        const stock = inventory.find(inv => inv.name === item.name);
                        return (
                          <div key={i} className="flex justify-between items-center text-xs">
                            <span className="font-semibold text-foreground">{item.name}</span>
                            <div className="flex items-center gap-3">
                              <span className="text-muted font-sans font-bold">{item.qty} {item.unit}</span>
                              {stock && (() => {
                                const avail = stock.onHand - stock.reserved;
                                return (
                                  <span title="Stock at this site, and how much of it is not already kept for an approved request"
                                    className={`text-[10px] px-2 py-0.5 rounded font-sans ${avail < 0 ? "bg-danger/10 text-danger border border-danger/20 font-bold" : "bg-elevated text-muted"}`}>
                                    {stock.onHand} at site, free <span className={`font-bold ${avail < 0 ? "text-danger" : "text-foreground"}`}>{avail}</span>
                                    {avail < 0 && <span className="ml-1 text-[9px] font-normal">(needs reconciling)</span>}
                                  </span>
                                );
                              })()}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {(ind.requiredBy || ind.notes) && (
                      <div className="text-[11px] space-y-0.5">
                        {ind.requiredBy && (() => {
                          const late = ind.status === "pending" || ind.status === "approved" ? ind.requiredBy < new Date().toISOString().slice(0, 10) : false;
                          return <div className={late ? "text-danger font-bold" : "text-foreground font-semibold"}>Needed by {formatDate(ind.requiredBy)}{late ? " (date passed)" : ""}</div>;
                        })()}
                        {ind.notes && <div className="text-muted">For: {ind.notes}</div>}
                      </div>
                    )}

                    {(() => {
                      const ordered = pos.filter((p) => p.indentId === ind.id && p.status !== "cancelled");
                      if (!ordered.length) return null;
                      return (
                        <div className="text-[11px] text-muted">
                          Ordered on {ordered.map((p) => `${p.poNumber}${p.vendor && p.vendor !== "—" ? ` (${p.vendor})` : ""}`).join(", ")}
                        </div>
                      );
                    })()}

                    <div className="flex justify-between items-center pt-2 border-t border-border-custom text-[11px] text-muted">
                      <span>{ind.requestedBy === "Not recorded" ? "Raised" : `By ${ind.requestedBy}`} on {formatDate(ind.date)}</span>
                      {ind.status === "pending" && (
                        <div className="flex gap-2">
                          <button onClick={() => handleApproveIndent(ind.id)} className="px-3 py-1 bg-success/10 text-success border border-success/20 rounded font-bold hover:bg-success/20">Approve</button>
                          <button onClick={() => handleRejectIndent(ind.id)} className="px-3 py-1 bg-danger/10 text-danger border border-danger/20 rounded font-bold hover:bg-danger/20">Reject</button>
                        </div>
                      )}
                      {(ind.status === "approved" || ind.status === "ordered") && (
                        <div className="flex gap-2">
                          {ind.status === "approved" && (!ind.projectId || ind.projectId === projectId) && (
                            <button onClick={() => openPOFromIndent(ind)} className="px-3 py-1 bg-primary/10 text-primary border border-primary/20 rounded font-bold hover:bg-primary/20">Raise PO</button>
                          )}
                          {ind.status === "approved" && (
                            <button onClick={() => handleCancelIndent(ind.id)} className="px-3 py-1 bg-danger/10 text-danger border border-danger/20 rounded font-bold hover:bg-danger/20">Cancel Indent</button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              )}
            </div>
          )}

          {/* TAB 2: PURCHASE ORDERS */}
          {tab === "po" && (
            <div className="space-y-4">
              <h2 className="text-xs font-bold text-muted uppercase tracking-wider">Purchase Orders</h2>
              <div className="bg-card border border-border-custom rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-elevated text-muted border-b border-border-custom">
                      <tr>
                        <th className="px-5 py-3 font-semibold">PO No.</th>
                        <th className="px-5 py-3 font-semibold">Vendor</th>
                        <th className="px-5 py-3 font-semibold">Item Line(s)</th>
                        <th className="px-5 py-3 font-semibold">Status</th>
                        <th className="px-5 py-3 font-semibold text-right">Total Amount</th>
                        <th className="px-5 py-3 font-semibold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pos.length === 0 && loadedFor !== projectId ? (
                        <tr>
                          <td colSpan={6} className="p-8 text-center text-muted text-sm">Loading purchase orders...</td>
                        </tr>
                      ) : pos.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="p-8">
                            <EmptyState
                              title="No purchase orders found"
                              description="Create purchase orders to procure materials and equipment from suppliers."
                              action={{
                                label: "+ Purchase Order",
                                onClick: () => setShowPOModal(true),
                              }}
                            />
                          </td>
                        </tr>
                      ) : (
                        pos.map((po) => (
                          <tr key={po.id} className="border-b border-border-custom hover:bg-elevated transition-all align-top">
                            <td className="px-5 py-3 font-sans text-foreground whitespace-nowrap">
                              <div className="font-bold text-foreground">{po.poNumber}</div>
                              {po.rfqNumber && <div className="text-[10px] text-primary font-semibold">Against {po.rfqNumber}</div>}
                              <div className="text-[10px] text-muted font-normal">Date: {formatDate(po.date)}</div>
                              {po.expectedDeliveryDate && (() => {
                                const late = !["received", "closed", "cancelled"].includes(po.status) && po.expectedDeliveryDate.slice(0, 10) < todayLocalISO();
                                return (
                                  <div className={`text-[10px] font-medium mt-0.5 ${late ? "text-danger font-bold" : "text-primary"}`}>
                                    Due {formatDate(po.expectedDeliveryDate)}{late ? " (late)" : ""}
                                  </div>
                                );
                              })()}
                              {po.indentId && indents.find((ind) => ind.id === po.indentId) && (
                                <div className="text-[10px] text-muted mt-0.5">For {indents.find((ind) => ind.id === po.indentId)?.indentNumber}</div>
                              )}
                            </td>
                            <td className="px-5 py-3 text-foreground min-w-[8rem]">{po.vendor}</td>
                            <td className="px-5 py-3 space-y-1 min-w-[13rem]">
                              {po.items.map((item, i) => (
                                <div key={i} className="text-muted text-xs">
                                  <span className="font-semibold text-foreground">{item.name}</span>{" "}
                                  <span className="text-muted whitespace-nowrap">{item.qty} {item.unit} @ ₹{item.rate.toLocaleString("en-IN")}</span>
                                  {po.status === "partial" && item.id && (
                                    <span className={`text-[10px] ml-1 whitespace-nowrap font-semibold ${(receivedByPoItem[item.id] || 0) >= item.qty ? "text-success" : "text-warning"}`}>
                                      {(receivedByPoItem[item.id] || 0) >= item.qty ? "all received" : `${receivedByPoItem[item.id] || 0} received`}
                                    </span>
                                  )}
                                  {typeof item.tax_pct === "number" && item.tax_pct > 0 ? (
                                    <span className="text-[10px] ml-1 bg-elevated px-1.5 py-0.2 rounded text-muted font-medium border border-border-custom whitespace-nowrap">+{item.tax_pct}% GST</span>
                                  ) : (
                                    <span className="text-[10px] ml-1 bg-elevated px-1.5 py-0.2 rounded text-muted border border-border-custom">0% Tax</span>
                                  )}
                                </div>
                              ))}
                            </td>
                            <td className="px-5 py-3 space-y-1">
                              {/* Approval shows only while it still matters: waiting or refused. */}
                              {po.approvalFlag !== "approved" && po.status !== "cancelled" ? (
                                <Badge tone={po.approvalFlag === "rejected" ? "danger" : "warning"} className="uppercase font-bold whitespace-nowrap">{po.approvalFlag === "rejected" ? "Rejected" : "Waiting approval"}</Badge>
                              ) : (
                                <Badge tone={(po.status === "received" || po.status === "closed") ? "success" : "primary"} className="uppercase font-bold whitespace-nowrap">{formatLabel(po.status)}</Badge>
                              )}
                            </td>
                            <td className="px-5 py-3 text-right font-sans whitespace-nowrap">
                              <div className="font-bold text-foreground">₹{po.totalAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                              <div className="text-[10px] text-muted font-normal">Before GST ₹{po.grossAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                              <div className="text-[10px] text-muted font-normal">GST ₹{po.taxAmount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                            </td>
                            <td className="px-5 py-3 text-right">
                              <div className="flex flex-wrap gap-1.5 justify-end min-w-[9rem] max-w-[14rem] ml-auto [&>button]:whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await downloadWithAuth(`/procurement/pos/${po.id}/pdf`);
                                    } catch (e) {
                                      alert(`Download failed (${e instanceof Error ? e.message : "unknown error"}).`);
                                    }
                                  }}
                                  className="px-3 py-1.5 bg-elevated hover:bg-elevated border border-border-custom text-muted rounded-lg text-[10px] font-bold cursor-pointer"
                                >
                                  PDF
                                </button>
                                {(po.approvalFlag === "pending" || po.approvalFlag === "pending_approval") && po.status !== "cancelled" && po.status !== "closed" && (
                                    <>
                                      <button
                                        onClick={() => handleApprovePO(po.id)}
                                        className="px-2.5 py-1.5 bg-primary/10 hover:bg-primary/20 border border-primary/20 text-primary rounded-lg text-[10px] font-bold cursor-pointer"
                                      >
                                        Approve
                                      </button>
                                      <button
                                        onClick={() => handleRejectPO(po.id)}
                                        className="px-2.5 py-1.5 bg-danger/10 hover:bg-danger/20 border border-danger/20 text-danger rounded-lg text-[10px] font-bold cursor-pointer"
                                      >
                                        Reject
                                      </button>
                                    </>
                                  )}
                                  {(po.status === "sent" || po.status === "partial") && po.approvalFlag === "approved" && (
                                    <button
                                      onClick={() => handleOpenGRNModal(po)}
                                      className="px-2.5 py-1.5 bg-success/10 hover:bg-success/20 border border-success/20 text-success rounded-lg text-[10px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                                    >
                                      <Icon name="truck" className="w-3 h-3" />Record GRN
                                    </button>
                                  )}
                                  {po.status !== "cancelled" && po.status !== "closed" && (
                                    <>
                                      <button
                                        onClick={() => handleClosePO(po.id)}
                                        className="px-2.5 py-1.5 bg-elevated hover:bg-card border border-border-custom text-foreground rounded-lg text-[10px] font-bold cursor-pointer"
                                        title="Close PO"
                                      >
                                        Close
                                      </button>
                                      <button
                                        onClick={() => handleCancelPO(po.id)}
                                        className="px-2.5 py-1.5 bg-elevated hover:bg-danger/10 border border-border-custom text-muted hover:text-danger rounded-lg text-[10px] font-bold cursor-pointer"
                                        title="Cancel PO"
                                      >
                                        Cancel
                                      </button>
                                    </>
                                  )}
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: INVENTORY */}
          {tab === "inventory" && (
            <div className="space-y-4">
              <div>
                <h2 className="text-xs font-bold text-muted uppercase tracking-wider">Stock at {siteName}</h2>
                <p className="text-[10px] text-muted mt-1">Goes up when a delivery is recorded, down when usage is logged. &quot;Kept for requests&quot; is stock set aside when a material request was approved.</p>
              </div>
              <div className="bg-card border border-border-custom rounded-lg overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-elevated text-muted border-b border-border-custom">
                    <tr>
                      <th className="px-5 py-3 font-semibold">Material</th>
                      <th className="px-5 py-3 font-semibold text-right">In stock</th>
                      <th className="px-5 py-3 font-semibold text-right">Kept for requests</th>
                      <th className="px-5 py-3 font-semibold text-right">Free to use</th>
                      <th className="px-5 py-3 font-semibold text-right" title="Stock at site times the rate last paid on this site's orders">Value</th>
                      <th className="px-5 py-3 font-semibold">Status</th>
                      <th className="px-5 py-3 font-semibold text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inventory.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-8">
                          <EmptyState
                            title={loadedFor !== projectId ? "Loading stock..." : "No stock at this site yet"}
                            description="Stock appears here once a delivery is recorded against a purchase order (Record GRN on the PO tab)."
                          />
                        </td>
                      </tr>
                    ) : (
                    inventory.map((inv) => {
                      const free = inv.onHand - inv.reserved;
                      const rate = lastRateFor(inv.name)?.rate || 0;
                      const status = inv.onHand < 0 || free < 0
                        ? { label: "Below zero", tone: "danger", hint: "More was logged as used than was received. Check the Ledger." }
                        : inv.onHand === 0
                          ? { label: "Out of stock", tone: "warning", hint: "" }
                          : free <= 0
                            ? { label: "All kept for requests", tone: "warning", hint: "Everything at site is set aside for approved requests." }
                            : { label: "In stock", tone: "success", hint: "" };
                      return (
                        <tr key={inv.name} className="border-b border-border-custom hover:bg-elevated transition-all">
                          <td className="px-5 py-3 font-bold text-foreground">{inv.name}</td>
                          <td className={`px-5 py-3 text-right font-sans font-bold whitespace-nowrap ${inv.onHand < 0 ? "text-danger" : "text-foreground"}`}>{fmtQty(inv.onHand)} {inv.unit}</td>
                          <td className="px-5 py-3 text-right text-muted font-sans whitespace-nowrap">{inv.reserved ? `${fmtQty(inv.reserved)} ${inv.unit}` : "-"}</td>
                          <td className={`px-5 py-3 text-right font-sans font-semibold whitespace-nowrap ${free < 0 ? "text-danger" : "text-foreground"}`}>{fmtQty(free)} {inv.unit}</td>
                          <td className="px-5 py-3 text-right text-muted font-sans whitespace-nowrap">{rate && inv.onHand > 0 ? `₹${Math.round(inv.onHand * rate).toLocaleString("en-IN")}` : "-"}</td>
                          <td className="px-5 py-3">
                            <Badge tone={status.tone as "danger" | "warning" | "success"} className="font-bold whitespace-nowrap">{status.label}</Badge>
                            {status.hint && <span className="block text-[10px] text-muted mt-1 max-w-[14rem]">{status.hint}</span>}
                          </td>
                          <td className="px-5 py-3 text-right">
                            <div className="flex gap-1.5 justify-end flex-wrap">
                              <button onClick={() => openUsageFor(inv.name)} disabled={inv.onHand <= 0} className="px-2.5 py-1 border border-border-custom rounded font-bold text-foreground hover:bg-elevated disabled:opacity-40 whitespace-nowrap cursor-pointer">Log usage</button>
                              <button onClick={() => openIndentFor(inv.name, inv.unit)} className="px-2.5 py-1 bg-primary/10 text-primary border border-primary/20 rounded font-bold hover:bg-primary/20 whitespace-nowrap cursor-pointer">Request more</button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: LEDGER */}
          {tab === "ledger" && (
            <div className="space-y-4">
              <div>
                <h2 className="text-xs font-bold text-muted uppercase tracking-wider">Stock movements at {siteName}</h2>
                <p className="text-[10px] text-muted mt-1">Every delivery, usage, transfer and correction, newest first.</p>
              </div>
              <div className="bg-card border border-border-custom rounded-lg overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-elevated text-muted border-b border-border-custom">
                    <tr>
                      <th className="px-5 py-3 font-semibold">Date</th>
                      <th className="px-5 py-3 font-semibold">Material</th>
                      <th className="px-5 py-3 font-semibold">What happened</th>
                      <th className="px-5 py-3 font-semibold text-right">Quantity</th>
                      <th className="px-5 py-3 font-semibold">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {transactions.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-8">
                          <EmptyState
                            title={loadedFor !== projectId ? "Loading movements..." : "No stock movements yet"}
                            description="Deliveries, usage and transfers at this site will be listed here."
                          />
                        </td>
                      </tr>
                    ) : (
                    transactions.map((txn) => {
                      // Movements that take stock out of this site show as minus.
                      const out = ["used", "transferred", "grn_cancellation"].includes(txn.type) || (txn.type === "adjustment" && txn.qty < 0);
                      const label: Record<string, string> = {
                        received: txn.reason.startsWith("Transferred from ") ? "Transfer in" : "Delivered",
                        returned: "Returned to store",
                        used: "Used",
                        transferred: "Sent to another site",
                        grn_cancellation: "Delivery cancelled",
                        adjustment: "Stock correction",
                      };
                      const grn = txn.sourceRef ? grns.find((g) => g.id === txn.sourceRef) : undefined;
                      const details = [grn ? `${grn.grnNumber}${grn.poNumber ? ` (${grn.poNumber})` : ""}${grn.challanNumber ? `, challan ${grn.challanNumber}` : ""}` : "", txn.reason].filter(Boolean).join(" · ");
                      return (
                        <tr key={txn.id} className="border-b border-border-custom hover:bg-elevated transition-all">
                          <td className="px-5 py-3 text-muted whitespace-nowrap">{formatDate(txn.date)}</td>
                          <td className="px-5 py-3 font-bold text-foreground">{txn.materialName}</td>
                          <td className="px-5 py-3">{label[txn.type] || formatLabel(txn.type)}</td>
                          <td className={`px-5 py-3 text-right font-sans font-bold whitespace-nowrap ${out ? "text-warning" : "text-success"}`}>
                            {out ? "-" : "+"}{fmtQty(Math.abs(txn.qty))} {txn.unit === "Unit" ? (inventory.find((i) => i.name === txn.materialName)?.unit || "") : txn.unit}
                          </td>
                          <td className="px-5 py-3 text-muted">{details || "-"}</td>
                        </tr>
                      );
                    })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 5: UNBILLED MATERIALS TRACKER */}
          {tab === "unbilled" && (
            <div className="space-y-5">
              <div className="flex items-start justify-between">
                <div>
                  <h2 className="text-xs font-bold text-muted uppercase tracking-wider">Unbilled Materials Tracker</h2>
                  <p className="text-[10px] text-muted mt-1 max-w-lg">Goods received that are not yet matched to a supplier bill. Enter the bill under Billing, then match it to the PO and GRN so the payable is on the books.</p>
                </div>
                {unbilledGRNs.length === 0 && (
                  <Badge tone="success" icon="check" className="font-bold">Every GRN Matched to a Bill</Badge>
                )}
              </div>

              {/* Summary Strip */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                <div className="bg-input border border-border-custom rounded-md p-4">
                  <span className="text-[9px] uppercase text-muted tracking-wider block">Unbilled GRN Count</span>
                  <strong className={`text-xl font-extrabold mt-1 block ${unbilledGRNs.length > 0 ? "text-warning" : "text-success"}`}>{unbilledGRNs.length}</strong>
                </div>
                <div className="bg-input border border-border-custom rounded-md p-4">
                  <span className="text-[9px] uppercase text-muted tracking-wider block">Unbilled Value (before GST)</span>
                  <strong className={`text-xl font-extrabold mt-1 block font-sans ${unbilledGRNs.length > 0 ? "text-warning" : "text-success"}`}>
                    ₹{unbilledGRNs.reduce((s, g) => s + g.items.reduce((a, i) => a + i.qty * i.rate, 0), 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}
                  </strong>
                </div>
                <div className="bg-input border border-border-custom rounded-md p-4">
                  <span className="text-[9px] uppercase text-muted tracking-wider block">Vendors Pending</span>
                  <strong className="text-xl font-extrabold mt-1 block text-foreground">{Object.keys(unbilledByVendor).length}</strong>
                </div>
              </div>

              {/* Vendor-grouped GRN cards */}
              {Object.values(unbilledByVendor).length === 0 ? (
                <div className="text-center py-14 text-muted text-xs">No unbilled GRNs. All received goods have matching invoices.</div>
              ) : (
                Object.values(unbilledByVendor).map(group => (
                  <div key={group.vendor} className="bg-background border border-border-custom rounded-lg overflow-hidden">
                    {/* Vendor header */}
                    <div className="flex items-center justify-between px-5 py-3 bg-warning/5 border-b border-warning/10">
                      <div className="flex items-center gap-3">
                        <span className="text-[9px] font-extrabold uppercase tracking-widest text-warning inline-flex items-center gap-1"><Icon name="warning" className="w-3 h-3" />Unbilled</span>
                        <span className="text-xs font-bold text-foreground">{group.vendor || "Supplier not recorded on the PO"}</span>
                        <span className="text-[9px] text-muted">{group.grns.length} GRN{group.grns.length > 1 ? "s" : ""} pending</span>
                      </div>
                      <div className="text-right">
                        <span className="text-[9px] text-muted block">Est. Unbilled Value</span>
                        <strong className="text-sm font-extrabold text-warning font-sans">₹{group.totalValue.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</strong>
                      </div>
                    </div>

                    {/* Individual GRN rows */}
                    <table className="w-full text-xs text-left">
                      <thead>
                        <tr className="border-b border-border-custom text-muted font-bold uppercase tracking-wider text-[9px]">
                          <th className="px-5 py-2.5 font-semibold">GRN No.</th>
                          <th className="px-5 py-2.5 font-semibold">Received Date</th>
                          <th className="px-5 py-2.5 font-semibold">Items</th>
                          <th className="px-5 py-2.5 text-center font-semibold">3-Way Match Check</th>
                          <th className="px-5 py-2.5 text-right font-semibold">Value (before GST)</th>
                          <th className="px-5 py-2.5 text-right font-semibold">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.grns.map(grn => {
                          const grnValue = grn.items.reduce((s, i) => s + i.qty * i.rate, 0);
                          const threeWay = getThreeWayMatchStatus(grn);
                          return (
                            <tr key={grn.id} className="border-b border-border-custom hover:bg-elevated transition-all">
                              <td className="px-5 py-3">
                                <span className="font-sans font-bold text-foreground">{grn.grnNumber}</span>
                                <span className="block text-[9px] text-muted mt-0.5">PO: {grn.poNumber}</span>
                                {(grn.challanNumber || grn.vehicleNumber) && (
                                  <span className="block text-[9px] text-muted">
                                    {grn.challanNumber ? `Challan ${grn.challanNumber}` : ""}{grn.challanNumber && grn.vehicleNumber ? " · " : ""}{grn.vehicleNumber}
                                  </span>
                                )}
                              </td>
                              <td className="px-5 py-3 text-muted">{formatDate(grn.receivedDate)}</td>
                              <td className="px-5 py-3">
                                {grn.items.map((item, i) => (
                                  <div key={i} className="text-muted">
                                    {item.name}: <span className="font-sans font-bold">{item.qty} {item.unit}</span> @ ₹{item.rate.toLocaleString("en-IN", { maximumFractionDigits: 2 })}
                                  </div>
                                ))}
                              </td>
                              <td className="px-5 py-3 text-center">
                                <Badge tone={threeWay.match ? "success" : "danger"} icon={threeWay.match ? "check" : "warning"} className="font-bold">{threeWay.text}</Badge>
                              </td>
                              <td className="px-5 py-3 text-right font-sans font-bold text-warning">₹{grnValue.toLocaleString("en-IN")}</td>
                              <td className="px-5 py-3 text-right">
                                <div className="flex items-center justify-end gap-2">
                                  {grn.isCancelled ? (
                                    <Badge tone="danger" className="font-bold">CANCELLED</Badge>
                                  ) : (
                                    <>
                                      <Link
                                        href={`/c/${companyId}/d/three-way`}
                                        className="px-3 py-1.5 text-[10px] font-bold bg-success/10 hover:bg-success/20 border border-success/20 text-success rounded-lg transition-all inline-flex items-center gap-1 cursor-pointer"
                                      >
                                        <Icon name="check" className="w-3 h-3" /> Match to bill
                                      </Link>
                                      <button
                                        onClick={() => handleCancelGRN(grn)}
                                        disabled={cancellingGrnId === grn.id}
                                        className="px-2.5 py-1.5 text-[10px] font-bold bg-danger/10 hover:bg-danger/20 border border-danger/20 text-danger rounded-lg transition-all inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                        title="Cancel GRN and reverse received stock"
                                      >
                                        <Icon name="trash" className="w-3 h-3" /> {cancellingGrnId === grn.id ? "Cancelling..." : "Cancel GRN"}
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ))
              )}

              {/* Already-billed GRNs reference section */}
              {grns.filter(g => g.isBilled).length > 0 && (
                <div className="mt-6">
                  <h3 className="text-[10px] uppercase font-bold text-muted tracking-wider mb-3 inline-flex items-center gap-1">
                    <Icon name="check" className="w-3 h-3" /> Reconciled GRNs (Billed)
                  </h3>
                  <div className="bg-background border border-border-custom rounded-lg overflow-hidden opacity-60">
                    <table className="w-full text-xs">
                      <tbody>
                        {grns.filter(g => g.isBilled).map(grn => (
                          <tr key={grn.id} className="border-b border-border-custom">
                            <td className="px-5 py-3 font-sans font-bold text-muted">{grn.grnNumber}</td>
                            <td className="px-5 py-3 text-muted">{grn.vendor}</td>
                            <td className="px-5 py-3 text-muted">{formatDate(grn.receivedDate)}</td>
                            <td className="px-5 py-3 text-right">
                              {grn.isCancelled ? (
                                <Badge tone="danger" className="font-bold">CANCELLED</Badge>
                              ) : (
                                <Badge tone="success" className="font-bold">BILLED</Badge>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
          </PageShell>
        </div>
      </main>

      {/* Add Indent Modal Drawer (Specs overrides per item) */}
      {showIndentModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-background border border-border-custom rounded-lg w-full max-w-md shadow-2xl p-6 space-y-4 text-xs">
            <div className="flex justify-between items-center border-b border-border-custom pb-2">
              <h3 className="text-xs font-extrabold text-foreground">Create Material Indent (Requisition)</h3>
              <button onClick={() => setShowIndentModal(false)} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
            </div>

            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-muted">Indent Number</label>
                <input type="text" value={newIndentNum} onChange={(e) => setNewIndentNum(e.target.value)} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" placeholder="Leave blank for the next number" />
              </div>

              <div className="space-y-1">
                <label className="text-muted">Requested By (Team Member)</label>
                <select value={newIndentRequestedBy} onChange={(e) => setNewIndentRequestedBy(e.target.value)} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground">
                  <option value="">Me</option>
                  {teamMembers.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </div>
              
              <div className="space-y-2">
                <label className="text-muted">Materials needed</label>
                {newIndentLines.map((line, i) => (
                  <div key={i} className="grid grid-cols-[1fr_5rem_4.5rem_auto] gap-2 items-center">
                    <select
                      aria-label={`Material ${i + 1}`}
                      value={line.name}
                      onChange={(e) => {
                        // Take the unit from the library (cum for RMC, MT for
                        // steel) instead of a hardcoded one.
                        const picked = materials.find((m) => m.name === e.target.value);
                        updateIndentLine(i, { name: e.target.value, ...(picked?.unit ? { unit: picked.unit } : {}) });
                      }}
                      className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground"
                    >
                      <option value="">Select Material</option>
                      {materials.map((m) => (
                        <option key={m.id} value={m.name}>{m.name}</option>
                      ))}
                    </select>
                    <input type="number" aria-label={`Quantity ${i + 1}`} placeholder="Qty" value={line.qty || ""} min="0" onChange={(e) => updateIndentLine(i, { qty: parseFloat(e.target.value) || 0 })} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
                    <UnitInput type="text" aria-label={`Unit ${i + 1}`} placeholder="Unit" autoComplete="off" value={line.unit} onChange={(e) => updateIndentLine(i, { unit: e.target.value })} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
                    <button
                      type="button"
                      onClick={() => setNewIndentLines((ls) => (ls.length > 1 ? ls.filter((_, k) => k !== i) : [{ name: "", qty: 0, unit: "" }]))}
                      className="text-muted hover:text-danger cursor-pointer"
                      aria-label={`Remove line ${i + 1}`}
                    >
                      <Icon name="close" className="w-4 h-4" />
                    </button>
                  </div>
                ))}
                <button type="button" onClick={() => setNewIndentLines((ls) => [...ls, { name: "", qty: 0, unit: "" }])} className="text-primary font-bold hover:underline cursor-pointer">
                  + Add another material
                </button>
                {materials.length === 0 && (
                  <FieldHint text="No materials yet. Add one in Library." href={`/c/${companyId}/d/library`} linkLabel="Go to Library" />
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-muted">Needed at site by</label>
                  <input type="date" value={newIndentRequiredBy} onChange={(e) => setNewIndentRequiredBy(e.target.value)} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
                </div>
                <div className="space-y-1">
                  <label className="text-muted">For (optional)</label>
                  <input type="text" maxLength={1000} value={newIndentNotes} onChange={(e) => setNewIndentNotes(e.target.value)} placeholder="e.g. Pile P-14 to P-20 pour" className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
                </div>
              </div>

            </div>

            <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
              <button onClick={() => setShowIndentModal(false)} className="px-4 py-2 bg-elevated text-muted hover:text-foreground rounded-md">Cancel</button>
              <button onClick={handleCreateIndent} disabled={savingIndent} className="px-5 py-2.5 bg-primary text-white font-bold rounded-md disabled:opacity-50">{savingIndent ? "Saving..." : "Submit Indent"}</button>
            </div>
          </div>
        </div>
      )}

      {/* Log GRN PO Checklist Modal (Screen 5767-5768) */}
      {showGRNModal && selectedPOForGRN && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-background border border-border-custom rounded-lg w-full max-w-lg shadow-2xl p-6 space-y-4 text-xs">
            <div className="flex justify-between items-center border-b border-border-custom pb-2">
              <div>
                <h3 className="text-xs font-extrabold text-foreground">Record Goods Receipt Note (GRN)</h3>
                <p className="text-[10px] text-muted mt-0.5">PO: {selectedPOForGRN.poNumber} · Vendor: {selectedPOForGRN.vendor}</p>
              </div>
              <button onClick={() => { setShowGRNModal(false); setSelectedPOForGRN(null); }} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
            </div>

            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-muted">GRN Number (leave blank for automatic)</label>
                <input type="text" value={grnNum} onChange={(e) => setGrnNum(e.target.value)} placeholder="Auto-assigned from GRN Numbering setting" className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
              </div>

              <div className="space-y-1">
                <label className="text-muted">Received By (Store / Site Incharge) <span className="text-danger">*</span></label>
                <select value={grnReceivedBy} onChange={(e) => setGrnReceivedBy(e.target.value)} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground">
                  <option value="">Me</option>
                  {teamMembers.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-muted">Supplier challan no.</label>
                  <input type="text" maxLength={100} value={grnChallan} onChange={(e) => setGrnChallan(e.target.value)} placeholder="From the delivery slip" className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
                </div>
                <div className="space-y-1">
                  <label className="text-muted">Vehicle no.</label>
                  <input type="text" maxLength={50} value={grnVehicle} onChange={(e) => setGrnVehicle(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} placeholder="e.g. MH12AB1234" className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
                </div>
                <div className="space-y-1">
                  <label className="text-muted">Received on</label>
                  <input type="date" value={grnDate || todayLocalISO()} max={todayLocalISO()} onChange={(e) => setGrnDate(e.target.value)} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
                </div>
              </div>

              {/* Checklist list of PO items (Screen 5768) */}
              <div className="space-y-2">
                <span className="text-muted font-bold block uppercase tracking-wider text-[10px]">Select Delivered PO Items</span>
                {selectedPOForGRN.items.map((item, idx) => {
                  const idxStr = idx.toString();
                  const receivedMap = receivedOnLiveGrns(selectedPOForGRN);
                  const receivedSoFar = item.id ? receivedMap[item.id] || 0 : 0;
                  const remaining = remainingFor(selectedPOForGRN, item, receivedMap);
                  const done = remaining <= 0;
                  return (
                    <div key={idx} className="p-3 bg-input border border-border-custom rounded-md flex items-center justify-between gap-4">
                      <div>
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={grnItemsChecked[idxStr] || false}
                            disabled={done}
                            onChange={(e) => setGrnItemsChecked({ ...grnItemsChecked, [idxStr]: e.target.checked })}
                            className="accent-primary h-4 w-4 rounded cursor-pointer disabled:opacity-50"
                          />
                          <span className="text-foreground font-bold">{item.name}</span>
                        </div>
                        <div className="text-[10px] text-muted mt-1 ml-6">
                          {done
                            ? `Done: all ${fmtQty(item.qty)} ${item.unit} received`
                            : `Ordered ${fmtQty(item.qty)} · Received ${fmtQty(receivedSoFar)} · Remaining ${fmtQty(remaining)} ${item.unit}`}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-muted">Rec Qty:</span>
                        <input
                          type="number"
                          value={grnReceivedQtys[idxStr] || "0"}
                          onChange={(e) => setGrnReceivedQtys({ ...grnReceivedQtys, [idxStr]: e.target.value })}
                          disabled={!grnItemsChecked[idxStr] || done}
                          min="0"
                          max={remaining}
                          className="bg-elevated border border-border-custom rounded px-2 py-1 text-foreground w-20 text-center font-bold disabled:opacity-50"
                        />
                        <span className="text-muted">{item.unit}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

            </div>

            <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
              <button onClick={() => { setShowGRNModal(false); setSelectedPOForGRN(null); }} className="px-4 py-2 bg-elevated text-muted hover:text-foreground rounded-md">Cancel</button>
              <button onClick={handleCreateGRN} disabled={savingGRN} className="px-5 py-2.5 bg-primary text-white font-bold rounded-md disabled:opacity-50">{savingGRN ? "Saving..." : "Record GRN Items"}</button>
            </div>
          </div>
        </div>
      )}

      {/* Log Material Usage Drawer */}
      {showUseModal && (() => {
        const atSite = inventory.find((inv) => inv.name === useMaterialName);
        const others = materials.filter((m) => !inventory.some((inv) => inv.name === m.name));
        return (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-background border border-border-custom rounded-lg w-full max-w-md shadow-2xl p-6 space-y-4 text-xs">
            <div className="flex justify-between items-center border-b border-border-custom pb-2">
              <div>
                <h3 className="text-xs font-extrabold text-foreground">Log material used</h3>
                <p className="text-[10px] text-muted mt-0.5">At {siteName}. Takes it out of this site&apos;s stock.</p>
              </div>
              <button onClick={() => setShowUseModal(false)} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
            </div>

            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-muted">Material</label>
                <select value={useMaterialName} onChange={(e) => setUseMaterialName(e.target.value)} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground">
                  <option value="">Select Material</option>
                  {inventory.length > 0 && (
                    <optgroup label="In stock at this site">
                      {inventory.map((inv) => (
                        <option key={inv.name} value={inv.name}>{inv.name} ({fmtQty(inv.onHand)} {inv.unit})</option>
                      ))}
                    </optgroup>
                  )}
                  {others.length > 0 && (
                    <optgroup label="Not in stock here">
                      {others.map((m) => (
                        <option key={m.id} value={m.name}>{m.name}</option>
                      ))}
                    </optgroup>
                  )}
                </select>
                {materials.length === 0 && inventory.length === 0 && (
                  <FieldHint text="No materials yet. Add one in Library." href={`/c/${companyId}/d/library`} linkLabel="Go to Library" />
                )}
              </div>

              <div className="space-y-1">
                <label className="text-muted">Quantity used{atSite ? ` (${atSite.unit})` : ""}</label>
                <input type="number" value={useQty || ""} min="0" onChange={(e) => setUseQty(parseFloat(e.target.value) || 0)} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
                {useMaterialName && (
                  <p className={`text-[10px] ${useQty > (atSite?.onHand || 0) ? "text-danger font-semibold" : "text-muted"}`}>
                    {atSite ? `${fmtQty(atSite.onHand)} ${atSite.unit} at site` : "None of this at site"}{useQty > 0 && atSite ? `, ${fmtQty(atSite.onHand - useQty)} left after this` : ""}
                  </p>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-muted">Used for (optional)</label>
                <input type="text" maxLength={255} value={useSourceRef} onChange={(e) => setUseSourceRef(e.target.value)} placeholder="e.g. Pile P-14 pour" className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
              </div>
            </div>

            <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
              <button onClick={() => setShowUseModal(false)} className="px-4 py-2 bg-elevated text-muted hover:text-foreground rounded-md">Cancel</button>
              <button onClick={handleRecordUsage} disabled={savingUse} className="px-5 py-2.5 bg-primary text-white font-bold rounded-md disabled:opacity-50">{savingUse ? "Saving..." : "Log usage"}</button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* PO Creation modal */}
      {showPOModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-background border border-border-custom rounded-lg w-full max-w-lg shadow-2xl p-6 space-y-4 text-xs font-sans max-h-[85vh] overflow-y-auto">
            <div className="flex justify-between items-center border-b border-border-custom pb-2">
              <div>
                <h3 className="text-xs font-extrabold text-foreground">Create Purchase Order (PO)</h3>
                <p className="text-[10px] text-muted mt-0.5">{poIndent ? `For indent ${poIndent.indentNumber}${poIndent.notes ? ` (${poIndent.notes})` : ""}. Quantities cannot go above what is still left to order on it.` : "Procurement order with line-item tax and vendor promised delivery date"}</p>
              </div>
              <button onClick={closePOModal} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-muted font-bold">PO Number</label>
                  <input type="text" value={newPONum} onChange={(e) => setNewPONum(e.target.value)} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" placeholder="Leave blank for the next number" />
                </div>
                <div className="space-y-1">
                  <label className="text-muted font-bold">Expected Delivery Date</label>
                  <input type="date" value={newPOExpectedDeliveryDate} onChange={(e) => setNewPOExpectedDeliveryDate(e.target.value)} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-muted font-bold">Supplier Vendor</label>
                <select value={newPOVendor} onChange={(e) => setNewPOVendor(e.target.value)} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground">
                  <option value="">Select Vendor</option>
                  {vendorOptions.map(v => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </select>
                {vendorOptions.length === 0 && (
                  <FieldHint text="No suppliers yet. Add one in the Party Library." href={`/c/${companyId}/d/library`} linkLabel="Go to Library" />
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2 border border-border-custom rounded-lg p-2 bg-card/50">
                <div className="space-y-1 md:col-span-3">
                  <label className="text-muted font-bold">Against RFQ <span className="font-normal">(optional)</span></label>
                  <div className="flex gap-2">
                    <select value={poRfqId} onChange={(e) => setPoRfqId(e.target.value)} className="flex-1 bg-input border border-border-custom rounded-lg p-2 text-foreground">
                      <option value="">No RFQ</option>
                      {rfqOptions.map((r) => <option key={r.id} value={r.id}>{r.rfq_number}{r.status === "closed" ? " (closed)" : ""}</option>)}
                    </select>
                    {poRfqId && (
                      <button type="button" onClick={() => fillPOFromRfq(poRfqId)} title="Put the RFQ's items on this PO at the chosen vendor's quoted rates"
                        className="px-2.5 rounded-lg border border-primary/30 bg-primary/10 text-primary font-bold cursor-pointer whitespace-nowrap">Fill lines from RFQ</button>
                    )}
                  </div>
                  {rfqOptions.length === 0 && <p className="text-[10px] text-muted">No RFQs on this site yet. Use the RFQs tab to ask vendors for rates first.</p>}
                </div>
                <div className="space-y-1 md:col-span-2">
                  <label className="text-muted font-bold">Vendor&apos;s quotation no.</label>
                  <input type="text" value={poQuoteRef} onChange={(e) => setPoQuoteRef(e.target.value)} placeholder="e.g. BSPL/SALES/VI/DEC/2026-27" className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
                </div>
                <div className="space-y-1">
                  <label className="text-muted font-bold">Quotation date</label>
                  <input type="date" value={poQuoteDate} onChange={(e) => setPoQuoteDate(e.target.value)} className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
                </div>
              </div>

              {/* Multi-item list form */}
              <div className="space-y-2 border-t border-border-custom pt-3">
                <div className="flex justify-between items-center">
                  <span className="text-muted font-bold uppercase tracking-wider text-[9px]">PO Line Items</span>
                  <button type="button" onClick={() => setPoFormItems([...poFormItems, { name: "", qty: 0, unit: "", rate: 0, tax_pct: 18 }])}
                    className="text-[9px] text-primary font-bold hover:underline">+ Add Item Line</button>
                </div>
                {poFormItems.map((item, idx) => (
                  <div key={idx} className="bg-elevated p-3 rounded-lg border border-border-custom space-y-2 relative">
                    <button type="button" onClick={() => setPoFormItems(poFormItems.filter((_, i) => i !== idx))}
                      className="absolute top-2 right-2 text-muted hover:text-danger cursor-pointer"><Icon name="close" className="w-4 h-4" /></button>
                    <div className="space-y-1">
                      <label className="text-muted text-[9px]">Item Name</label>
                      <select value={item.name}
                        onChange={e => {
                          const next = [...poFormItems];
                          next[idx].name = e.target.value;
                          // The unit and the tax rate belong to the material in
                          // the library. This used to guess from the name:
                          // anything containing "Cement" became bags, everything
                          // else became tons, so a PO for 12mm TMT read "tons"
                          // and a PO for sand read "tons" too.
                          const picked = materials.find((m) => m.name === e.target.value);
                          next[idx].unit = picked?.unit || "";
                          if (picked?.gst_rate != null) next[idx].tax_pct = picked.gst_rate;
                          setPoFormItems(next);
                        }}
                        className="w-full bg-input border border-border-custom rounded p-1 text-foreground text-[11px]">
                        <option value="">Select Material</option>
                        {materials.map((m) => (
                          <option key={m.id} value={m.name}>{m.name}</option>
                        ))}
                      </select>
                      {materials.length === 0 && (
                        <FieldHint text="No materials yet. Add one in Library." href={`/c/${companyId}/d/library`} linkLabel="Go to Library" />
                      )}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                      <div className="space-y-1">
                        <label className="text-muted text-[9px]">Quantity ({item.unit || "unit"})</label>
                        <input type="number" value={item.qty || ""} min="0"
                          onChange={e => { const next = [...poFormItems]; next[idx].qty = parseFloat(e.target.value) || 0; setPoFormItems(next); }}
                          className="w-full bg-input border border-border-custom rounded p-1 text-foreground text-[11px]" />
                      </div>
                      <div className="space-y-1">
                        <label className="text-muted text-[9px]">Rate (₹)</label>
                        <input type="number" value={item.rate || ""} min="0"
                          onChange={e => { const next = [...poFormItems]; next[idx].rate = parseFloat(e.target.value) || 0; setPoFormItems(next); }}
                          className="w-full bg-input border border-border-custom rounded p-1 text-foreground text-[11px]" />
                        {item.name && (() => {
                          const last = lastRateFor(item.name);
                          if (!last) return null;
                          return (
                            <button type="button" title="Use this rate"
                              onClick={() => { const next = [...poFormItems]; next[idx].rate = last.rate; setPoFormItems(next); }}
                              className="block text-left text-[9px] text-muted hover:text-primary cursor-pointer">
                              Last paid ₹{last.rate.toLocaleString("en-IN")}{last.vendor && last.vendor !== "—" ? ` to ${last.vendor}` : ""} on {formatDate(last.date)}
                            </button>
                          );
                        })()}
                      </div>
                      <div className="space-y-1">
                        <label className="text-muted text-[9px]">GST Tax %</label>
                        <div className="flex gap-1">
                          <select
                            value={GST_PRESETS.includes(item.tax_pct ?? 18) && !gstCustomRows[idx] ? String(item.tax_pct ?? 18) : "custom"}
                            onChange={e => {
                              const custom = e.target.value === "custom";
                              setGstCustomRows(r => ({ ...r, [idx]: custom }));
                              if (custom) return;
                              const next = [...poFormItems]; next[idx].tax_pct = parseFloat(e.target.value) || 0; setPoFormItems(next);
                            }}
                            className="w-full bg-input border border-border-custom rounded p-1 text-foreground text-[11px]"
                          >
                            {GST_PRESETS.map(r => (
                              <option key={r} value={String(r)}>{r}%{r === 0 ? " (Exempt)" : r === 18 ? " (Standard GST)" : ""}</option>
                            ))}
                            <option value="custom">Other rate</option>
                          </select>
                          {(!GST_PRESETS.includes(item.tax_pct ?? 18) || gstCustomRows[idx]) && (
                            <input type="number" min={0} max={100} step="0.01" value={item.tax_pct ?? 0}
                              aria-label="GST rate in percent"
                              onChange={e => { const next = [...poFormItems]; next[idx].tax_pct = Math.min(100, Math.max(0, parseFloat(e.target.value) || 0)); setPoFormItems(next); }}
                              className="w-16 shrink-0 bg-input border border-border-custom rounded p-1 text-foreground text-[11px]" />
                          )}
                        </div>
                      </div>
                    </div>
                    {item.qty > 0 && item.rate > 0 && (
                      <div className="text-[10px] text-muted flex justify-between pt-1 border-t border-border-custom/50">
                        <span>Line Total (incl. {item.tax_pct ?? 18}% tax):</span>
                        <span className="font-semibold text-foreground">
                          ₹{((item.qty * item.rate) * (1 + (item.tax_pct ?? 18) / 100)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Running total calculation breakdown matching backend */}
              {(() => {
                let subtotal = 0;
                let totalTax = 0;
                poFormItems.forEach(it => {
                  const lineSub = (it.qty || 0) * (it.rate || 0);
                  const taxRate = typeof it.tax_pct === "number" ? it.tax_pct : 18;
                  const lineTax = lineSub * (taxRate / 100);
                  subtotal += lineSub;
                  totalTax += lineTax;
                });
                const grandTotal = subtotal + totalTax;
                return (
                  <div className="bg-card/70 border border-border-custom rounded-lg p-3 space-y-1.5 text-xs">
                    <div className="flex justify-between text-muted">
                      <span>Items Subtotal:</span>
                      <span className="font-semibold text-foreground">₹{subtotal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <div className="flex justify-between text-muted">
                      <span>GST Tax Amount:</span>
                      <span className="font-semibold text-foreground">₹{totalTax.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <div className="flex justify-between border-t border-border-custom pt-1.5 font-bold text-sm text-foreground">
                      <span>Grand Total:</span>
                      <span className="text-primary font-sans">₹{grandTotal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                  </div>
                );
              })()}

              <div className="space-y-1 border-t border-border-custom pt-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-muted font-bold">Terms &amp; Conditions</label>
                  <div className="flex items-center gap-2">
                    {poTemplates.length > 0 && (
                      <select value="" onChange={(e) => {
                          const tpl = poTemplates.find((x) => x.id === e.target.value);
                          if (!tpl) return;
                          if (newPOTerms.trim() && !window.confirm(`Replace the current terms with the "${tpl.name}" template? You can edit it after.`)) return;
                          setNewPOTerms(tpl.body);
                        }}
                        className="bg-input border border-border-custom rounded-md px-2 py-1 text-[11px] text-foreground outline-none">
                        <option value="">Insert template…</option>
                        {poTemplates.map((x) => (<option key={x.id} value={x.id}>{x.name}</option>))}
                      </select>
                    )}
                    <a href={`/c/${companyId}/settings?tab=docfields&doc=terms`} target="_blank" rel="noopener noreferrer" className="text-xs text-primary hover:underline">Edit default</a>
                  </div>
                </div>
                <textarea value={newPOTerms} onChange={(e) => setNewPOTerms(e.target.value)}
                  placeholder="Pre-filled from company Purchase Order Terms; edit as needed" rows={3}
                  className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground" />
              </div>
            </div>

            <div className="flex gap-2 justify-end border-t border-border-custom pt-4">
              <button onClick={closePOModal} className="px-4 py-2 bg-elevated text-muted hover:text-foreground rounded-md">Cancel</button>
              <button onClick={handleCreatePO} disabled={savingPO} className="px-5 py-2.5 bg-primary text-white font-bold rounded-md disabled:opacity-50">{savingPO ? "Saving..." : "Save PO Draft"}</button>
            </div>
          </div>
        </div>
      )}

      {/* RFQ Comparison Drawer */}
      {showRFQDrawer && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-end">
          <div className="bg-background border-l border-border-custom w-full max-w-xl h-full shadow-2xl flex flex-col overflow-hidden text-xs">
            <div className="px-6 py-4 border-b border-border-custom flex items-center justify-between bg-background">
              <div>
                <span className="text-[9px] uppercase tracking-wider font-extrabold text-primary">Supplier Quotes</span>
                <h2 className="text-base font-extrabold text-foreground mt-1">Compare Supplier Prices</h2>
              </div>
              <button onClick={() => setShowRFQDrawer(false)} className="text-muted hover:text-foreground cursor-pointer inline-flex items-center gap-1"><Icon name="close" className="w-4 h-4" /> Close</button>
            </div>

            <div className="flex-1 p-6 overflow-y-auto space-y-6">
              <EmptyState
                title="No vendor quotes yet"
                description="Once suppliers send prices for an RFQ, you can compare them here side by side."
                action={{
                  label: "Go to RFQs",
                  href: `/c/${companyId}/d/procurement/rfq`,
                }}
              />
            </div>
          </div>
        </div>
      )}

      {previewUrl && (
        <div
          className="fixed inset-0 bg-black/60 flex items-center justify-center z-[60] p-4"
          onClick={() => setPreviewUrl(null)}
        >
          <div
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-card border border-border-custom rounded-lg p-4 max-w-3xl w-full"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-end mb-2">
              <button onClick={() => setPreviewUrl(null)} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
            </div>
            <img src={previewUrl} className="max-h-[70vh] rounded-lg mx-auto" alt="Item photo proof" />
          </div>
        </div>
      )}
    </div>
  );
}