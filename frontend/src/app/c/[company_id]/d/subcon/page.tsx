"use client";
import Badge, { type BadgeTone } from "@/components/ui/Badge";

import React, { useState, useEffect } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useProject } from "@/context/ProjectContext";
import { getApiHost, readErrorDetail, detailToMessage} from "@/lib/api";
import { authHeaders, downloadWithAuth, formatLabel, todayLocalISO, toLocalISODate, formatDate } from "@/lib/siteflow";
import { shortBoqName } from "@/components/boq/BoqText";
import Icon from "@/components/marketing/Icon";
import SubconPerformance from "@/components/SubconPerformance";
import { isMissingOrDemoTenant, redirectToLogin } from "@/lib/company-guard";
import PageShell from "@/components/layout/PageShell";
import PageHeader from "@/components/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { TableSkeleton } from "@/components/ui/Skeleton";
import FieldHint from "@/components/ui/FieldHint";
import SegmentedTabs from "@/components/ui/Tabs";
import SitePicker from "@/components/SitePicker";

interface WorkOrder {
  id: string;
  woNumber: string;
  sNo: number;
  subContractor: string;
  subcontractorId?: string;
  woDate?: string;
  progress: string;
  progressPct?: number | null;
  woValue: number;
  billedValue: number;
  status: string;
  terms?: string | null;
  items?: any[];
}

interface BOQItemOption {
  id: string;
  item_name: string;
  section_name?: string;
  unit: string;
  quantity: number;
  rate: number;
}

interface TaskOption {
  id: string;
  name: string;
  wbs_code?: string;
}

// "none": the line is described in words, e.g. "Boring 600 mm dia" per rmt,
// for work that has no BOQ item or task to point at.
type WORef = "boq" | "task" | "none";

interface WOFormItem {
  referenceType: WORef;
  boq_item_id?: string;
  task_id?: string;
  description: string;
  unit: string;
  quantity: number;
  rate: number;
}

interface Subcontractor {
  id: string;
  name: string;
  gstin?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  bank_name?: string | null;
  account_number?: string | null;
  ifsc_code?: string | null;
}

// Crew roles on a piling site, offered as suggestions; any other role can be typed.
const LABOUR_ROLES = ["Rig operator", "Rig helper", "Welder", "Fitter", "Crane operator", "Bar bender", "Mason", "Carpenter", "Helper", "Supervisor"];

const SHIFT_OPTIONS = [
  { value: 1, label: "Full day" },
  { value: 0.5, label: "Half day" },
  { value: 1.5, label: "One and a half" },
  { value: 2, label: "Double shift" },
];
const shiftLabel = (v: number) => SHIFT_OPTIONS.find((o) => o.value === Number(v))?.label || `${v} shifts`;

const blankLine = (ref: WORef = "boq"): WOFormItem => ({ referenceType: ref, boq_item_id: "", task_id: "", description: "", unit: "", quantity: 1, rate: 0 });

// The day before a YYYY-MM-DD date, as YYYY-MM-DD.
const dayBefore = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d - 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
};

interface AttendanceLog {
  id: string;
  project_id: string;
  subcontractor_id: string;
  attendance_date: string;
  labor_role: string;
  worker_count: number;
  shift_multiplier: number;
  overtime_hours: number;
  allowance: number;
  deduction: number;
  notes?: string | null;
  created_at: string;
}


export default function SubconPage() {
  const params = useParams();
  const router = useRouter();
  const { activeProjectId, projects, projectsLoadingState } = useProject();
  const companyId = params?.company_id as string;

  useEffect(() => {
    if (isMissingOrDemoTenant(companyId)) {
      redirectToLogin();
    }
  }, [companyId]);
  // Work orders and attendance are kept site by site. Only a real site of this
  // company counts as picked; the page used to show whichever site was last
  // used, with nothing saying which.
  const activeSite = projects.find((p) => p.id === activeProjectId);
  const projectId = activeSite ? activeProjectId : "";
  const siteName = activeSite ? (activeSite.name || activeSite.project_name || "") : "";

  const [activeTab, setActiveTab] = useState<"work_orders" | "attendance" | "performance">("work_orders");

  // Real backend-backed data
  const [workOrders, setWorkOrders] = useState<WorkOrder[]>([]);
  const [subcontractors, setSubcontractors] = useState<Subcontractor[]>([]);
  const [loading, setLoading] = useState(false);

  // Attendance state
  const [attendanceDate, setAttendanceDate] = useState(todayLocalISO());
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceLog[]>([]);
  const [attendanceLoading, setAttendanceLoading] = useState(false);
  const [showAttendanceModal, setShowAttendanceModal] = useState(false);
  const [attendanceForm, setAttendanceForm] = useState({
    subcontractor_id: "",
    labor_role: "",
    worker_count: 1,
    shift_multiplier: 1.0,
    overtime_hours: 0,
    allowance: 0,
    deduction: 0,
    notes: "",
  });
  // Set while an existing entry is open: its subcontractor and role stay fixed,
  // because an entry is one crew of one subcontractor on one day.
  const [editingAttendanceId, setEditingAttendanceId] = useState<string | null>(null);
  const [copyingDay, setCopyingDay] = useState(false);

  // Performance state

  const [searchQuery, setSearchQuery] = useState("");
  const [toastMessage, setToastMessage] = useState("");

  // Modals & Drawers
  const [showWOModal, setShowWOModal] = useState(false);
  const [editingWoId, setEditingWoId] = useState<string | null>(null);
  const [showAddPartyDrawer, setShowAddPartyDrawer] = useState(false);
  const [editingSubId, setEditingSubId] = useState<string | null>(null);

  // Scope & Terms state
  const [boqItems, setBoqItems] = useState<BOQItemOption[]>([]);
  const [tasks, setTasks] = useState<TaskOption[]>([]);
  const [defaultSubconTerms, setDefaultSubconTerms] = useState("");

  // Form states
  const [woForm, setWoForm] = useState<{
    woNumber: string;
    partyId: string;
    date: string;
    terms: string;
    items: WOFormItem[];
  }>({
    woNumber: "",
    partyId: "",
    date: todayLocalISO(),
    terms: "",
    items: [blankLine()],
  });

  const [partyForm, setPartyForm] = useState({
    name: "",
    phone: "",
    email: "",
    gstin: "",
    bank_name: "",
    account_number: "",
    ifsc_code: "",
    address: ""
  });

  const fetchProjectScopes = async () => {
    if (!projectId) return;
    try {
      const [bRes, tRes] = await Promise.all([
        fetch(`${getApiHost()}/apis/v3/budgeting/boq?project_id=${projectId}`, { headers: authHeaders() }),
        fetch(`${getApiHost()}/apis/v3/planning/tasks?project_id=${projectId}`, { headers: authHeaders() }),
      ]);
      if (bRes.ok) {
        const data = await bRes.json();
        setBoqItems(Array.isArray(data) ? data : []);
      }
      if (tRes.ok) {
        const data = await tRes.json();
        setTasks(Array.isArray(data) ? data : []);
      }
    } catch (e) {
      console.error("Failed to load BOQ or tasks", e);
    }
  };

  const fetchCompanyTerms = async () => {
    if (!companyId || isMissingOrDemoTenant(companyId)) return;
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/settings/company-terms/${companyId}`, { headers: authHeaders() });
      if (res.ok) {
        const d = await res.json();
        const terms = d.subcon_terms || "";
        setDefaultSubconTerms(terms);
        setWoForm(prev => ({ ...prev, terms: prev.terms || terms }));
      }
    } catch (e) {
      /* ignore */
    }
  };

  const fetchSubconData = async () => {
    if (!projectId || isMissingOrDemoTenant(companyId)) return;
    setLoading(true);
    try {
      const [woRes, subRes] = await Promise.all([
        fetch(`${getApiHost()}/apis/v3/billing/work-orders?project_id=${projectId}`, { headers: authHeaders() }),
        fetch(`${getApiHost()}/apis/v3/billing/subcontractors?company_id=${companyId}`, { headers: authHeaders() }),
      ]);
      if (woRes.ok) {
        const data = await woRes.json();
        setWorkOrders(
          (data as any[]).map((wo: any, i: number) => ({
            id: wo.id,
            woNumber: wo.wo_number || `WO-${i + 1}`,
            sNo: i + 1,
            subContractor: wo.subcontractor_name || "Unknown",
            subcontractorId: wo.subcontractor_id || undefined,
            woDate: wo.wo_date || undefined,
            progress: wo.progress_pct !== null && wo.progress_pct !== undefined ? `${Math.min(100, Math.max(0, wo.progress_pct))}%` : "—",
            progressPct: wo.progress_pct !== null && wo.progress_pct !== undefined ? Number(wo.progress_pct) : null,
            woValue: Number(wo.estimated_work_amount) || 0,
            billedValue: Number(wo.billed_amount) || 0,
            status: wo.status || "—",
            terms: wo.terms ?? null,
            items: wo.items ?? [],
          }))
        );
      }
      if (subRes.ok) {
        const data = await subRes.json();
        setSubcontractors(
          (data as any[]).map((t: any) => ({
            id: String(t.company_team_id),
            name: t.name,
            gstin: t.gstin ?? null,
            phone: t.phone ?? null,
            email: t.email ?? null,
            address: t.address ?? null,
            bank_name: t.bank_name ?? null,
            account_number: t.account_number ?? null,
            ifsc_code: t.ifsc_code ?? null,
          }))
        );
      }
    } catch (e) {
      console.error("Failed to load subcon data", e);
    } finally {
      setLoading(false);
    }
  };

  const fetchAttendance = async (dateStr?: string) => {
    if (!projectId) return;
    const d = dateStr || attendanceDate;
    setAttendanceLoading(true);
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/subcon/attendance/${projectId}/${d}`, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setAttendanceLogs(Array.isArray(data) ? data : []);
      } else {
        setAttendanceLogs([]);
      }
    } catch (e) {
      console.error("Failed to load attendance", e);
      setAttendanceLogs([]);
    } finally {
      setAttendanceLoading(false);
    }
  };

  const handleDeleteAttendance = async (attId: string) => {
    if (!confirm("Delete this attendance entry?")) return;
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/subcon/attendance/${attId}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (res.ok) {
        showToast("Attendance entry deleted");
        fetchAttendance(attendanceDate);
      } else {
        const err = await readErrorDetail(res);
        alert(err || "Failed to delete attendance log");
      }
    } catch (e) {
      console.error("Delete attendance error", e);
      alert("Failed to delete attendance log. Check your connection.");
    }
  };

  const handleCreateAttendance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectId || !attendanceForm.subcontractor_id) {
      alert("Pick the subcontractor.");
      return;
    }
    if (!attendanceForm.labor_role.trim()) {
      alert("Say which crew this is, for example Rig helper.");
      return;
    }
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/subcon/attendance`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          project_id: projectId,
          subcontractor_id: attendanceForm.subcontractor_id,
          attendance_date: `${attendanceDate}T00:00:00Z`,
          labor_role: attendanceForm.labor_role,
          worker_count: Number(attendanceForm.worker_count) || 1,
          shift_multiplier: Number(attendanceForm.shift_multiplier) || 1.0,
          overtime_hours: Number(attendanceForm.overtime_hours) || 0,
          allowance: Number(attendanceForm.allowance) || 0,
          deduction: Number(attendanceForm.deduction) || 0,
          notes: attendanceForm.notes || null,
        }),
      });
      if (res.ok) {
        setShowAttendanceModal(false);
        showToast(editingAttendanceId ? "Attendance updated" : "Attendance recorded");
        setEditingAttendanceId(null);
        resetAttendanceForm();
        fetchAttendance(attendanceDate);
      } else {
        const err = await readErrorDetail(res);
        alert(err || "Failed to record attendance");
      }
    } catch (err) {
      console.error(err);
      alert("Network error recording attendance");
    }
  };

  const resetAttendanceForm = () =>
    setAttendanceForm({
      subcontractor_id: "",
      labor_role: "",
      worker_count: 1,
      shift_multiplier: 1.0,
      overtime_hours: 0,
      allowance: 0,
      deduction: 0,
      notes: "",
    });

  const openNewAttendance = () => {
    setEditingAttendanceId(null);
    resetAttendanceForm();
    setShowAttendanceModal(true);
  };

  const openEditAttendance = (log: AttendanceLog) => {
    setEditingAttendanceId(log.id);
    setAttendanceForm({
      subcontractor_id: log.subcontractor_id,
      labor_role: log.labor_role,
      worker_count: log.worker_count,
      shift_multiplier: Number(log.shift_multiplier) || 1,
      overtime_hours: Number(log.overtime_hours) || 0,
      allowance: Number(log.allowance) || 0,
      deduction: Number(log.deduction) || 0,
      notes: log.notes || "",
    });
    setShowAttendanceModal(true);
  };

  // Most days the same crews are on site as the day before. Copy them over,
  // then change only what differs.
  const copyPreviousDay = async () => {
    if (!projectId) return;
    const prev = dayBefore(attendanceDate);
    setCopyingDay(true);
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/subcon/attendance/${projectId}/${prev}`, { headers: authHeaders() });
      const rows: AttendanceLog[] = res.ok ? await res.json() : [];
      if (!rows.length) {
        alert(`Nothing was recorded on ${formatDate(prev)} to copy.`);
        return;
      }
      let saved = 0;
      for (const r of rows) {
        const post = await fetch(`${getApiHost()}/apis/v3/subcon/attendance`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
          body: JSON.stringify({
            project_id: projectId,
            subcontractor_id: r.subcontractor_id,
            attendance_date: `${attendanceDate}T00:00:00Z`,
            labor_role: r.labor_role,
            worker_count: r.worker_count,
            shift_multiplier: r.shift_multiplier,
            overtime_hours: 0,
            allowance: 0,
            deduction: 0,
            notes: null,
          }),
        });
        if (!post.ok) {
          alert((await readErrorDetail(post)) || "Could not copy the attendance.");
          break;
        }
        saved += 1;
      }
      if (saved) showToast(`Copied ${saved} ${saved === 1 ? "crew" : "crews"} from ${formatDate(prev)}`);
      fetchAttendance(attendanceDate);
    } finally {
      setCopyingDay(false);
    }
  };

  useEffect(() => {
    fetchSubconData();
    fetchCompanyTerms();
    fetchProjectScopes();
    if (activeTab === "attendance") {
      fetchAttendance(attendanceDate);
    }
  }, [projectId, companyId, activeTab]);

  // The Attendance page sends supervisors here to log crews for a day.
  // Read through the router: on an in-app link the address bar is not yet
  // updated when the page first runs.
  const searchParams = useSearchParams();
  const linkTab = searchParams.get("tab");
  const linkDate = searchParams.get("date") || "";
  useEffect(() => {
    if (linkTab !== "attendance") return;
    const t = setTimeout(() => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(linkDate)) setAttendanceDate(linkDate);
      setActiveTab("attendance");
    }, 0);
    return () => clearTimeout(t);
  }, [linkTab, linkDate]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("create_wo") === "true") {
        const pId = sp.get("party_id") || "";
        const t = setTimeout(() => {
          setWoForm((prev) => ({
            ...prev,
            partyId: pId || prev.partyId,
            terms: prev.terms || defaultSubconTerms,
          }));
          setShowWOModal(true);
        }, 0);
        return () => clearTimeout(t);
      }
    }
  }, [defaultSubconTerms]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(""), 3000);
  };

  const fmt = (n: number) => "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const handleCancelWorkOrder = async (woId: string, woNumber: string) => {
    if (!confirm(`Are you sure you want to cancel Work Order ${woNumber}?`)) return;
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/billing/work-orders/${woId}/cancel`, {
        method: "POST",
        headers: authHeaders(),
      });
      if (!res.ok) {
        const err = await readErrorDetail(res);
        alert(err || "Failed to cancel work order");
        return;
      }
      showToast(`Work Order ${woNumber} cancelled successfully`);
      fetchSubconData();
    } catch (err: any) {
      console.error("Cancel WO error:", err);
      alert(err?.message || "Failed to cancel work order");
    }
  };

  // A site with no BOQ starts each line as a described line.
  const defaultRef: WORef = boqItems.length ? "boq" : "none";

  const handleOpenCreateWO = (partyId = "") => {
    setEditingWoId(null);
    setWoForm({
      woNumber: "",
      partyId,
      date: todayLocalISO(),
      terms: defaultSubconTerms,
      items: [blankLine(defaultRef)],
    });
    setShowWOModal(true);
  };

  const handleOpenEditWO = (wo: WorkOrder) => {
    setEditingWoId(wo.id);
    const items: WOFormItem[] = (wo.items && wo.items.length > 0)
      ? wo.items.map((it: any): WOFormItem => ({
          referenceType: it.boq_item_id ? "boq" : it.task_id ? "task" : "none",
          boq_item_id: it.boq_item_id || "",
          task_id: it.task_id || "",
          description: it.description || "",
          unit: it.unit || "",
          quantity: Number(it.quantity) || 1,
          rate: Number(it.rate) || 0,
        }))
      : [blankLine(defaultRef)];

    setWoForm({
      woNumber: wo.woNumber,
      partyId: wo.subcontractorId || "",
      date: wo.woDate ? toLocalISODate(wo.woDate) : todayLocalISO(),
      terms: wo.terms ?? defaultSubconTerms,
      items,
    });
    setShowWOModal(true);
  };

  const handleSaveWorkorder = async () => {
    if (!woForm.partyId) {
      alert("Pick the subcontractor.");
      return;
    }
    if (!projectId) {
      alert("Pick the site first.");
      return;
    }
    if (woForm.items.length === 0) {
      alert("Add at least one line to the work order.");
      return;
    }
    for (let i = 0; i < woForm.items.length; i++) {
      const it = woForm.items[i];
      if (it.referenceType === "boq" && !it.boq_item_id) {
        alert(`Line ${i + 1}: pick the BOQ item.`);
        return;
      }
      if (it.referenceType === "task" && !it.task_id) {
        alert(`Line ${i + 1}: pick the task.`);
        return;
      }
      if (it.referenceType === "none" && !it.description.trim()) {
        alert(`Line ${i + 1}: say what the work is, for example Boring 600 mm dia.`);
        return;
      }
      if (Number(it.quantity) <= 0) {
        alert(`Line ${i + 1}: the quantity must be more than 0.`);
        return;
      }
      if (Number(it.rate) <= 0) {
        alert(`Line ${i + 1}: enter the subcontractor's rate.`);
        return;
      }
    }

    try {
      const isEdit = Boolean(editingWoId);
      const url = isEdit
        ? `${getApiHost()}/apis/v3/billing/work-orders/${editingWoId}`
        : `${getApiHost()}/apis/v3/billing/work-orders`;
      const method = isEdit ? "PUT" : "POST";

      const payload: any = {
        subcontractor_id: woForm.partyId,
        wo_date: new Date(woForm.date).toISOString(),
        terms: woForm.terms || null,
        items: woForm.items.map((it) => ({
          boq_item_id: it.referenceType === "boq" ? it.boq_item_id : null,
          task_id: it.referenceType === "task" ? it.task_id : null,
          description: it.description.trim() || null,
          unit: it.unit.trim() || null,
          quantity: Number(it.quantity),
          rate: Number(it.rate),
        })),
      };
      // On create, omit wo_number when blank so the backend assigns the next sequential number.
      // On edit, always send the current wo_number (required by WOUpdateRequest).
      if (isEdit || woForm.woNumber.trim()) {
        payload.wo_number = woForm.woNumber.trim();
      }
      if (!isEdit) {
        payload.company_id = companyId;
        payload.project_id = projectId;
      }

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await readErrorDetail(res);
        alert(err || (isEdit ? "Failed to update work order" : "Failed to create work order"));
        return;
      }
      await fetchSubconData();
      setShowWOModal(false);
      setEditingWoId(null);
      setWoForm({
        woNumber: "",
        partyId: "",
        date: todayLocalISO(),
        terms: defaultSubconTerms,
        items: [blankLine(defaultRef)],
      });
      showToast(isEdit ? "Work order saved" : "Work order created");
    } catch (err: any) {
      alert(err?.message || "Error saving work order");
    }
  };

  const emptyPartyForm = { name: "", phone: "", email: "", gstin: "", bank_name: "", account_number: "", ifsc_code: "", address: "" };

  const openAddSubcontractor = () => {
    setEditingSubId(null);
    setPartyForm(emptyPartyForm);
    setShowAddPartyDrawer(true);
  };

  const openEditSubcontractor = (sub: Subcontractor) => {
    setEditingSubId(sub.id);
    setPartyForm({
      name: sub.name,
      phone: sub.phone || "",
      email: sub.email || "",
      gstin: sub.gstin || "",
      bank_name: sub.bank_name || "",
      account_number: sub.account_number || "",
      ifsc_code: sub.ifsc_code || "",
      address: sub.address || "",
    });
    setShowAddPartyDrawer(true);
  };

  const handleSaveParty = async () => {
    if (!partyForm.name.trim()) {
      alert("Enter the subcontractor's name.");
      return;
    }
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/billing/subcontractors${editingSubId ? `/${editingSubId}` : ""}`, {
        method: editingSubId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          company_id: companyId,
          name: partyForm.name.trim(),
          phone: partyForm.phone || null,
          email: partyForm.email || null,
          tax_no: partyForm.gstin || null,
          bank_name: partyForm.bank_name || null,
          account_number: partyForm.account_number || null,
          ifsc_code: partyForm.ifsc_code || null,
          address: partyForm.address || null,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(detailToMessage(err.detail, "Could not save the subcontractor"));
      }
      const saved = await res.json().catch(() => ({}));
      await fetchSubconData();
      setShowAddPartyDrawer(false);
      showToast(editingSubId ? `${partyForm.name.trim()} saved` : `${partyForm.name.trim()} added`);
      // Added from inside the work order or attendance form: pick them there.
      if (!editingSubId && saved?.company_team_id) {
        const newId = String(saved.company_team_id);
        if (showWOModal) setWoForm((prev) => ({ ...prev, partyId: newId }));
        if (showAttendanceModal) setAttendanceForm((prev) => ({ ...prev, subcontractor_id: newId }));
      }
      setEditingSubId(null);
      setPartyForm(emptyPartyForm);
    } catch (e: any) {
      console.error(e);
      alert(e.message || "Failed to add subcontractor");
    }
  };

  const handleDeleteSubcontractor = async (subId: string) => {
    const sub = subcontractors.find((s) => s.id === subId);
    if (!confirm(`Remove ${sub?.name || "this subcontractor"} from the list?`)) return;
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/billing/subcontractors/${subId}`, {
        method: "DELETE",
        headers: authHeaders() || {},
      });
      if (res.ok) {
        setSubcontractors(prev => prev.filter(s => s.id !== subId));
        showToast(`${sub?.name || "Subcontractor"} removed`);
      } else {
        const err = await readErrorDetail(res);
        alert(err || "Failed to remove subcontractor");
      }
    } catch (e) {
      console.error(e);
      alert("Error removing subcontractor");
    }
  };

  const woWork = (wo: WorkOrder) =>
    (wo.items || [])
      .map((it: { description?: string | null; boq_item_id?: string | null; task_id?: string | null }) => it.description || boqItems.find((b) => b.id === it.boq_item_id)?.item_name || tasks.find((t) => t.id === it.task_id)?.name || "")
      .filter(Boolean)
      .join(", ");

  const q = searchQuery.trim().toLowerCase();
  const filteredWO = workOrders.filter(wo =>
    !q || wo.subContractor.toLowerCase().includes(q) || wo.woNumber.toLowerCase().includes(q) || woWork(wo).toLowerCase().includes(q)
  );

  // Per subcontractor on this site: how many live orders, and their value.
  const ordersBySub = workOrders.reduce<Record<string, { n: number; value: number }>>((acc, wo) => {
    if (wo.status === "cancelled" || !wo.subcontractorId) return acc;
    const cur = acc[wo.subcontractorId] || { n: 0, value: 0 };
    acc[wo.subcontractorId] = { n: cur.n + 1, value: cur.value + wo.woValue };
    return acc;
  }, {});

  const attendanceTotals = attendanceLogs.reduce(
    (t, l) => ({ workers: t.workers + (Number(l.worker_count) || 0), ot: t.ot + (Number(l.overtime_hours) || 0) }),
    { workers: 0, ot: 0 }
  );

  return (
    <div className="flex-1 flex flex-col overflow-hidden font-sans">
      <PageHeader
        title="Subcontractors"
        subtitle={siteName ? `Work orders, daily attendance and performance at ${siteName}` : "Work orders, daily attendance and performance, site by site"}
      >
        <div className="flex items-center gap-2 flex-wrap">
          <SitePicker />
          {projectId && activeTab === "work_orders" && (
            <button
              onClick={() => handleOpenCreateWO()}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-white text-xs font-bold rounded-lg hover:bg-primary/95 transition-all cursor-pointer"
            >
              + New Work Order
            </button>
          )}
          {projectId && activeTab === "attendance" && (
            <button
              onClick={openNewAttendance}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-primary text-white text-xs font-bold rounded-lg hover:bg-primary/95 transition-all cursor-pointer"
            >
              + Record Attendance
            </button>
          )}
        </div>
      </PageHeader>

      <div className="px-6 py-2 border-b border-border-custom bg-card shrink-0 overflow-x-auto">
        <SegmentedTabs
          tabs={[
            { id: "work_orders", label: "Work Orders", icon: <Icon name="briefcase" className="w-3.5 h-3.5" /> },
            { id: "attendance", label: "Daily Attendance", icon: <Icon name="calendar" className="w-3.5 h-3.5" /> },
            { id: "performance", label: "Performance", icon: <Icon name="star" className="w-3.5 h-3.5" /> },
          ]}
          activeTab={activeTab}
          onChange={(t) => setActiveTab(t as any)}
        />
      </div>

      <main className="flex-1 flex flex-col h-full overflow-hidden relative">

        {!projectId && (
          <div className="p-8">
            {projectsLoadingState === "loading" ? (
              <div className="text-center text-muted text-xs py-8">Loading your sites...</div>
            ) : (
              <EmptyState
                title={projectsLoadingState === "failed" ? "Could not load your sites" : projects.length ? "Pick the site" : "No sites yet"}
                description={
                  projectsLoadingState === "failed"
                    ? "Check your connection and reload the page."
                    : projects.length
                      ? "Work orders and attendance are kept site by site. Pick the site at the top right."
                      : "Add your first site on the Projects page, then come back here."
                }
              />
            )}
          </div>
        )}

        {/* ── WORK ORDERS TAB ── */}
        {projectId && activeTab === "work_orders" && (
          <div className="flex-1 flex flex-col h-full overflow-hidden">
            {/* Top actions bar */}
            <div className="bg-sidebar border-b border-border-custom px-6 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 shrink-0">
              <div className="relative w-full md:w-80">
                <input
                  type="text"
                  placeholder="Search by subcontractor, order number or work"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="w-full bg-card border border-border-custom rounded-lg pl-9 pr-4 py-2 text-xs text-foreground placeholder:text-muted focus:outline-none focus:border-primary"
                />
                <span className="absolute left-3 top-2.5 text-muted text-sm inline-flex"><Icon name="search" className="w-3.5 h-3.5" /></span>
              </div>
            </div>

            {/* Main table view matching Screenshot 1/2 */}
            <div className="flex-1 overflow-y-auto p-6 bg-elevated/10">
              <div className="bg-card border border-border-custom rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-elevated border-b border-border-custom text-muted text-[10px] uppercase font-bold tracking-wider">
                    <tr>
                      <th className="px-4 py-3">Work Order</th>
                      <th className="px-4 py-3">Subcontractor</th>
                      <th className="px-4 py-3">Work</th>
                      <th className="px-4 py-3 text-right">Order value</th>
                      <th className="px-4 py-3">Billed so far</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-custom/40">
                    {loading ? (
                      <tr>
                        <td colSpan={7} className="p-4">
                          <TableSkeleton rows={5} cols={7} />
                        </td>
                      </tr>
                    ) : filteredWO.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-8">
                          <EmptyState
                            title={searchQuery ? "No work order matches" : `No work orders at ${siteName || "this site"} yet`}
                            description={searchQuery ? "Try another name or number." : "A work order fixes what a subcontractor will do here and at what rate. Their running bills are raised against it."}
                            action={!searchQuery ? { label: "+ New Work Order", onClick: () => handleOpenCreateWO() } : undefined}
                          />
                        </td>
                      </tr>
                    ) : (
                      filteredWO.map(wo => {
                        const live = wo.status !== "cancelled";
                        const left = wo.woValue - wo.billedValue;
                        return (
                        <tr key={wo.id} className="hover:bg-elevated/40 transition-colors align-top">
                          <td className="px-4 py-3">
                            <span className="font-semibold text-foreground block">{wo.woNumber}</span>
                            {wo.woDate && <span className="text-[10px] text-muted">{formatDate(wo.woDate)}</span>}
                          </td>
                          <td className="px-4 py-3 font-semibold text-foreground">{wo.subContractor}</td>
                          <td className="px-4 py-3 text-muted max-w-[16rem]">{woWork(wo) || "—"}</td>
                          <td className="px-4 py-3 text-right font-bold text-foreground whitespace-nowrap">{fmt(wo.woValue)}</td>
                          <td className="px-4 py-3 text-muted">
                            <div className="flex items-center gap-2">
                              <div className="w-16 bg-background h-1.5 rounded-full overflow-hidden border border-border-custom">
                                <div className="bg-primary h-full" style={{ width: `${Math.min(100, Math.max(0, wo.progressPct || 0))}%` }}></div>
                              </div>
                              <span className="whitespace-nowrap">{fmt(wo.billedValue)}</span>
                            </div>
                            {live && left > 0.005 && <span className="block text-[10px] mt-0.5">{fmt(left)} left to bill</span>}
                          </td>
                          <td className="px-4 py-3">
                            <Badge tone={live ? "success" : "danger"} className="font-bold">
                              {live ? (left <= 0.005 && wo.woValue > 0 ? "Fully billed" : "Active") : "Cancelled"}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <button
                                onClick={() => downloadWithAuth(`/billing/work-orders/${wo.id}/pdf`, "work-order.pdf").catch(() => alert("Could not download the PDF. Please try again."))}
                                className="px-2 py-1 rounded border border-border-custom text-[11px] font-semibold text-foreground hover:bg-elevated cursor-pointer"
                                title="Download this work order as a PDF"
                              >
                                PDF
                              </button>
                            {live && (
                              <div className="flex items-center justify-end gap-1">
                                {left > 0.005 && (
                                  <a
                                    href={`/c/${companyId}/d/billing?tab=ra-bills&new=1&sub=${wo.subcontractorId || ""}&wo=${wo.id}`}
                                    className="px-2 py-1 rounded border border-border-custom text-[11px] font-semibold text-foreground hover:bg-elevated whitespace-nowrap"
                                    title="Raise this subcontractor's running bill against this order"
                                  >
                                    Raise bill
                                  </a>
                                )}
                                <button
                                  onClick={() => handleOpenEditWO(wo)}
                                  className="p-1 text-muted hover:text-foreground rounded hover:bg-elevated transition-colors cursor-pointer"
                                  title={wo.billedValue > 0 ? "Billed orders are changed with the clock button" : "Edit work order"}
                                >
                                  <Icon name="pencil" className="w-4 h-4" />
                                </button>
                                <a
                                  href={`/c/${companyId}/d/subcon/work-orders/amendments?project=${projectId}&wo=${wo.id}`}
                                  className="p-1 text-muted hover:text-foreground rounded hover:bg-elevated transition-colors"
                                  title="Change value or terms after billing, and see past changes"
                                >
                                  <Icon name="clock" className="w-4 h-4" />
                                </a>
                                <button
                                  onClick={() => handleCancelWorkOrder(wo.id, wo.woNumber)}
                                  className="p-1 text-muted hover:text-danger rounded hover:bg-elevated transition-colors cursor-pointer"
                                  title="Cancel work order"
                                >
                                  <Icon name="close" className="w-4 h-4" />
                                </button>
                              </div>
                            )}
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

              {/* Subcontractors of the company, with what each has at this site */}
              <div className="mt-6 bg-card border border-border-custom rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-border-custom flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase font-bold tracking-wider text-muted">Subcontractors</span>
                  <button
                    type="button"
                    onClick={openAddSubcontractor}
                    className="px-2.5 py-1 rounded border border-border-custom text-[11px] font-semibold text-foreground hover:bg-elevated cursor-pointer"
                  >
                    + Add subcontractor
                  </button>
                </div>
                {loading ? (
                  <div className="px-4 py-8 text-center text-muted text-xs">Loading subcontractors...</div>
                ) : subcontractors.length === 0 ? (
                  <div className="p-6">
                    <EmptyState
                      title="No subcontractors yet"
                      description="Add the piling, boring or labour contractors you work with. They are shared by all your sites."
                      action={{ label: "+ Add subcontractor", onClick: openAddSubcontractor }}
                    />
                  </div>
                ) : (
                  <ul className="divide-y divide-border-custom/40">
                    {subcontractors.map(p => {
                      const here = ordersBySub[p.id];
                      return (
                      <li key={p.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs flex-wrap">
                        <div className="min-w-0">
                          <span className="font-semibold text-foreground block">{p.name}</span>
                          <span className="text-muted text-[10px]">
                            {[p.gstin ? `GSTIN ${p.gstin}` : "", p.phone || ""].filter(Boolean).join(" · ") || "No GSTIN or phone yet"}
                            {" · "}
                            {here ? `${here.n} ${here.n === 1 ? "work order" : "work orders"} here, ${fmt(here.value)}` : "No work order at this site"}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenCreateWO(p.id)}
                            className="px-2.5 py-1 rounded border border-border-custom text-[11px] font-semibold text-foreground hover:bg-elevated cursor-pointer"
                          >
                            New work order
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditSubcontractor(p)}
                            className="px-2.5 py-1 rounded border border-border-custom text-[11px] font-semibold text-muted hover:text-foreground hover:bg-elevated cursor-pointer inline-flex items-center gap-1"
                          >
                            <Icon name="pencil" className="w-3 h-3" /> Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSubcontractor(p.id)}
                            className="px-2.5 py-1 rounded bg-elevated hover:bg-danger/10 hover:text-danger border border-border-custom text-muted text-[11px] font-medium transition-all cursor-pointer inline-flex items-center gap-1"
                            title="Remove subcontractor"
                          >
                            <Icon name="trash" className="w-3 h-3" /> Remove
                          </button>
                        </div>
                      </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ── DAILY ATTENDANCE TAB ── */}
        {projectId && activeTab === "attendance" && (
          <div className="flex-1 flex flex-col h-full overflow-hidden p-6 space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-3 bg-card border border-border-custom rounded-xl p-4">
              <div className="flex items-center gap-2 flex-wrap">
                <label className="text-xs font-bold text-foreground">Day</label>
                <input
                  type="date"
                  value={attendanceDate}
                  max={todayLocalISO()}
                  onChange={(e) => {
                    const newD = e.target.value;
                    if (!newD) return;
                    setAttendanceDate(newD);
                    fetchAttendance(newD);
                  }}
                  className="bg-background border border-border-custom rounded-lg px-3 py-1.5 text-xs text-foreground focus:outline-none focus:border-primary"
                />
                {[
                  { label: "Previous day", to: dayBefore(attendanceDate) },
                  ...(attendanceDate !== todayLocalISO() ? [{ label: "Today", to: todayLocalISO() }] : []),
                ].map((b) => (
                  <button
                    key={b.label}
                    type="button"
                    onClick={() => { setAttendanceDate(b.to); fetchAttendance(b.to); }}
                    className="px-2.5 py-1.5 bg-elevated hover:bg-card border border-border-custom text-foreground rounded text-xs font-semibold cursor-pointer"
                  >
                    {b.label}
                  </button>
                ))}
              </div>
              <div className="text-xs text-muted">
                {formatDate(attendanceDate)}: <strong className="text-foreground">{attendanceTotals.workers}</strong> {attendanceTotals.workers === 1 ? "worker" : "workers"} in {attendanceLogs.length} {attendanceLogs.length === 1 ? "crew" : "crews"}
                {attendanceTotals.ot > 0 ? `, ${attendanceTotals.ot} OT hours` : ""}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto bg-card border border-border-custom rounded-xl">
              <table className="w-full text-xs text-left">
                <thead className="bg-elevated border-b border-border-custom text-muted text-[10px] uppercase font-bold tracking-wider">
                  <tr>
                    <th className="px-4 py-3">Subcontractor</th>
                    <th className="px-4 py-3">Crew</th>
                    <th className="px-4 py-3 text-right">Workers</th>
                    <th className="px-4 py-3">Shift</th>
                    <th className="px-4 py-3 text-right">OT hours</th>
                    <th className="px-4 py-3 text-right">Allowance</th>
                    <th className="px-4 py-3 text-right">Deduction</th>
                    <th className="px-4 py-3">Notes</th>
                    <th className="px-4 py-3 text-right"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-custom/40">
                  {attendanceLoading ? (
                    <tr>
                      <td colSpan={9} className="p-6 text-center text-muted">
                        Loading attendance...
                      </td>
                    </tr>
                  ) : attendanceLogs.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-8">
                        <EmptyState
                          title={`No attendance for ${formatDate(attendanceDate)}`}
                          description="Record how many of each subcontractor's people worked here. If the same crews were on site the day before, copy them and change what differs."
                          action={{ label: "+ Record Attendance", onClick: openNewAttendance }}
                        />
                        <div className="text-center -mt-2">
                          <button
                            type="button"
                            disabled={copyingDay}
                            onClick={copyPreviousDay}
                            className="px-3 py-1.5 rounded border border-border-custom text-xs font-semibold text-foreground hover:bg-elevated cursor-pointer disabled:opacity-50"
                          >
                            {copyingDay ? "Copying..." : `Copy crews from ${formatDate(dayBefore(attendanceDate))}`}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    attendanceLogs.map((log) => {
                      const subName = subcontractors.find(s => s.id === log.subcontractor_id)?.name || "Subcontractor";
                      return (
                        <tr key={log.id} className="hover:bg-elevated/40 transition-colors">
                          <td className="px-4 py-3 font-semibold text-foreground">{subName}</td>
                          <td className="px-4 py-3">
                            <span className="bg-elevated px-2 py-0.5 rounded text-[10px] font-bold text-foreground">{log.labor_role}</span>
                          </td>
                          <td className="px-4 py-3 text-right font-bold text-foreground">{log.worker_count}</td>
                          <td className="px-4 py-3 text-muted">{shiftLabel(log.shift_multiplier)}</td>
                          <td className="px-4 py-3 text-right text-muted">{log.overtime_hours > 0 ? log.overtime_hours : "—"}</td>
                          <td className="px-4 py-3 text-right text-muted">{log.allowance > 0 ? fmt(Number(log.allowance)) : "—"}</td>
                          <td className="px-4 py-3 text-right text-muted">{log.deduction > 0 ? fmt(Number(log.deduction)) : "—"}</td>
                          <td className="px-4 py-3 text-muted">{log.notes || "—"}</td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => openEditAttendance(log)}
                              className="px-2 py-1 mr-1 bg-elevated hover:bg-card border border-border-custom text-foreground rounded text-[10px] font-semibold cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteAttendance(log.id)}
                              className="px-2 py-1 bg-elevated hover:bg-danger/10 border border-border-custom text-muted hover:text-danger rounded text-[10px] font-semibold cursor-pointer"
                              title="Delete attendance entry"
                            >
                              Delete
                            </button>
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

        {/* ── PERFORMANCE TAB ── */}
        {projectId && activeTab === "performance" && (
          <div className="flex-1 overflow-y-auto p-6">
            <SubconPerformance projectId={projectId} />
          </div>
        )}

        {/* ── Record Attendance Modal ── */}
        {showAttendanceModal && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setShowAttendanceModal(false)}>
            <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-card border border-border-custom rounded-xl w-full max-w-md p-6 relative overflow-hidden" onClick={e => e.stopPropagation()}>
              <div className="flex justify-between items-start pb-3 border-b border-border-custom">
                <div>
                  <h3 className="text-xs font-bold text-foreground uppercase tracking-wider">{editingAttendanceId ? "Edit attendance" : "Record attendance"}</h3>
                  <p className="text-[10px] text-muted mt-0.5">{formatDate(attendanceDate)}{siteName ? `, ${siteName}` : ""}</p>
                </div>
                <button onClick={() => setShowAttendanceModal(false)} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
              </div>

              <form onSubmit={handleCreateAttendance} className="space-y-3 my-4 text-xs">
                <div>
                  <label className="text-[10px] text-muted uppercase font-bold block mb-1">Subcontractor*</label>
                  <select
                    value={attendanceForm.subcontractor_id}
                    onChange={(e) => setAttendanceForm({ ...attendanceForm, subcontractor_id: e.target.value })}
                    required
                    disabled={Boolean(editingAttendanceId)}
                    className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs disabled:opacity-70"
                  >
                    <option value="">Select subcontractor...</option>
                    {subcontractors.map(s => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                  {subcontractors.length === 0 && (
                    <FieldHint text="No subcontractors yet." onAction={openAddSubcontractor} actionLabel="Add a subcontractor" />
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Crew*</label>
                    <input
                      type="text"
                      list="subcon-labour-roles"
                      value={attendanceForm.labor_role}
                      onChange={(e) => setAttendanceForm({ ...attendanceForm, labor_role: e.target.value })}
                      required
                      disabled={Boolean(editingAttendanceId)}
                      placeholder="e.g. Rig helper"
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground text-xs focus:outline-none focus:border-primary disabled:opacity-70"
                    />
                    <datalist id="subcon-labour-roles">
                      {LABOUR_ROLES.map((r) => <option key={r} value={r} />)}
                    </datalist>
                  </div>
                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Workers*</label>
                    <input
                      type="number"
                      min={1}
                      value={attendanceForm.worker_count}
                      onChange={(e) => setAttendanceForm({ ...attendanceForm, worker_count: parseInt(e.target.value) || 1 })}
                      required
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground text-xs focus:outline-none focus:border-primary"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Shift</label>
                    <select
                      value={attendanceForm.shift_multiplier}
                      onChange={(e) => setAttendanceForm({ ...attendanceForm, shift_multiplier: parseFloat(e.target.value) || 1 })}
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground text-xs focus:outline-none focus:border-primary"
                    >
                      {SHIFT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Overtime hours (all workers)</label>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      value={attendanceForm.overtime_hours}
                      onChange={(e) => setAttendanceForm({ ...attendanceForm, overtime_hours: parseFloat(e.target.value) || 0 })}
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground text-xs focus:outline-none focus:border-primary"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Allowance (₹)</label>
                    <input
                      type="number"
                      min="0"
                      value={attendanceForm.allowance}
                      onChange={(e) => setAttendanceForm({ ...attendanceForm, allowance: parseFloat(e.target.value) || 0 })}
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground text-xs focus:outline-none focus:border-primary"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Deduction (₹)</label>
                    <input
                      type="number"
                      min="0"
                      value={attendanceForm.deduction}
                      onChange={(e) => setAttendanceForm({ ...attendanceForm, deduction: parseFloat(e.target.value) || 0 })}
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground text-xs focus:outline-none focus:border-primary"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[10px] text-muted uppercase font-bold block mb-1">Notes</label>
                  <textarea
                    value={attendanceForm.notes}
                    onChange={(e) => setAttendanceForm({ ...attendanceForm, notes: e.target.value })}
                    placeholder="Where they worked, e.g. Pile P-14 to P-20"
                    className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground text-xs focus:outline-none focus:border-primary resize-none h-16"
                  />
                </div>

                <div className="pt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAttendanceModal(false)}
                    className="px-4 py-2 rounded-lg border border-border-custom text-muted hover:text-foreground text-xs font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-primary text-white font-bold rounded-lg text-xs hover:bg-primary/95 transition-all"
                  >
                    {editingAttendanceId ? "Save changes" : "Save attendance"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Sub-Con Workorder Modal */}
        {showWOModal && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={() => setShowWOModal(false)}>
            <div className="bg-card border border-border-custom rounded-xl w-full max-w-2xl p-6 relative shadow-2xl max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
              <div className="flex justify-between items-start border-b border-border-custom pb-3 mb-4">
                <div>
                  <h3 className="text-sm font-bold text-foreground uppercase tracking-wider">
                    {editingWoId ? "Edit work order" : "New work order"}
                  </h3>
                  <div className="flex items-center gap-1 mt-0.5">
                    <span className="text-[11px] text-muted font-sans">
                      {editingWoId ? `${woForm.woNumber}${siteName ? `, ${siteName}` : ""}` : `What the subcontractor will do${siteName ? ` at ${siteName}` : ""}, and at what rate`}
                    </span>
                  </div>
                </div>
                <button onClick={() => setShowWOModal(false)} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
              </div>

              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Order number</label>
                    <input
                      type="text"
                      value={woForm.woNumber}
                      onChange={e => setWoForm({ ...woForm, woNumber: e.target.value })}
                      placeholder="Leave blank for the next number"
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground text-xs focus:outline-none focus:border-primary"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Date*</label>
                    <input type="date" value={woForm.date} onChange={e => setWoForm({ ...woForm, date: e.target.value })} className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground text-xs focus:outline-none focus:border-primary" />
                  </div>

                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Subcontractor*</label>
                    <select
                      value={woForm.partyId}
                      onChange={e => setWoForm({ ...woForm, partyId: e.target.value })}
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                    >
                      <option value="">Select subcontractor…</option>
                      {subcontractors.map(s => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                    {subcontractors.length === 0 ? (
                      <FieldHint text="No subcontractors yet." onAction={openAddSubcontractor} actionLabel="Add a subcontractor" />
                    ) : (
                      <FieldHint text="Not in the list?" onAction={openAddSubcontractor} actionLabel="Add a subcontractor" />
                    )}
                  </div>
                </div>

                {/* Line Items Section */}
                <div className="space-y-3 border-t border-border-custom pt-4">
                  <div className="flex justify-between items-center">
                    <div>
                      <span className="text-[10px] text-muted font-bold uppercase tracking-wider block">Work lines*</span>
                      <span className="text-[11px] text-muted">Tie a line to a BOQ item or task, or just describe it, e.g. Boring 600 mm dia, per rmt.</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setWoForm({
                        ...woForm,
                        items: [...woForm.items, blankLine(defaultRef)]
                      })}
                      className="px-2.5 py-1 bg-primary/10 hover:bg-primary/20 text-primary font-bold rounded text-xs inline-flex items-center gap-1 transition-all cursor-pointer"
                    >
                      <Icon name="add" className="w-3.5 h-3.5" /> Add line
                    </button>
                  </div>

                  <div className="space-y-2.5">
                    {woForm.items.map((item, idx) => (
                      <div key={idx} className="bg-elevated/40 border border-border-custom rounded-lg p-3 space-y-2.5 relative">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] font-bold text-muted uppercase">Line {idx + 1}</span>
                            <div className="flex rounded-md bg-background border border-border-custom p-0.5">
                              {([["none", "Describe it"], ["boq", "BOQ item"], ["task", "Task"]] as [WORef, string][]).map(([ref, label]) => (
                                <button
                                  key={ref}
                                  type="button"
                                  onClick={() => {
                                    const next = [...woForm.items];
                                    next[idx] = { ...next[idx], referenceType: ref, boq_item_id: ref === "boq" ? next[idx].boq_item_id : "", task_id: ref === "task" ? next[idx].task_id : "" };
                                    setWoForm({ ...woForm, items: next });
                                  }}
                                  className={`px-2 py-0.5 text-[10px] font-bold rounded cursor-pointer ${item.referenceType === ref ? "bg-primary text-white" : "text-muted hover:text-foreground"}`}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>
                          {woForm.items.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setWoForm({ ...woForm, items: woForm.items.filter((_, i) => i !== idx) })}
                              className="text-muted hover:text-danger p-1 cursor-pointer"
                              title="Remove Line"
                            >
                              <Icon name="trash" className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>

                        {item.referenceType === "none" ? (
                          <input
                            type="text"
                            value={item.description}
                            placeholder="What the work is, e.g. Boring 600 mm dia pile"
                            onChange={e => {
                              const next = [...woForm.items];
                              next[idx] = { ...next[idx], description: e.target.value };
                              setWoForm({ ...woForm, items: next });
                            }}
                            className="w-full bg-background border border-border-custom rounded px-2.5 py-1.5 text-foreground text-xs focus:outline-none focus:border-primary"
                          />
                        ) : item.referenceType === "boq" ? (
                          <div>
                            <select
                              value={item.boq_item_id || ""}
                              onChange={e => {
                                const bId = e.target.value;
                                const selectedBOQ = boqItems.find(b => b.id === bId);
                                const next = [...woForm.items];
                                next[idx].boq_item_id = bId;
                                if (selectedBOQ) {
                                  next[idx].unit = selectedBOQ.unit || next[idx].unit;
                                  // The BOQ rate is what the client pays. The
                                  // subcontractor's rate is entered by hand, or a
                                  // hurried save prices them at the client rate.
                                  next[idx].rate = 0;
                                  if (!next[idx].quantity || next[idx].quantity === 1) {
                                    next[idx].quantity = Number(selectedBOQ.quantity) || 1;
                                  }
                                }
                                setWoForm({ ...woForm, items: next });
                              }}
                              className="w-full bg-background border border-border-custom rounded px-2.5 py-1.5 text-foreground text-xs focus:outline-none focus:border-primary"
                            >
                              <option value="">Select BOQ item…</option>
                              {boqItems.map((b, n) => (
                                <option key={b.id} value={b.id}>
                                  {n + 1}. {b.section_name ? `${b.section_name} - ` : ""}{shortBoqName(b.item_name)} ({b.unit}) {b.rate ? `• client rate ₹${b.rate}` : ""}
                                </option>
                              ))}
                            </select>
                            {boqItems.length === 0 && (
                              <FieldHint text="This site has no BOQ yet. Use Describe it instead." href={`/c/${companyId}/p/${projectId}/boq`} linkLabel="Go to BOQ" />
                            )}
                          </div>
                        ) : (
                          <div>
                            <select
                              value={item.task_id || ""}
                              onChange={e => {
                                const tId = e.target.value;
                                const next = [...woForm.items];
                                next[idx].task_id = tId;
                                setWoForm({ ...woForm, items: next });
                              }}
                              className="w-full bg-background border border-border-custom rounded px-2.5 py-1.5 text-foreground text-xs focus:outline-none focus:border-primary"
                            >
                              <option value="">Select Planning Task…</option>
                              {tasks.map(t => (
                                <option key={t.id} value={t.id}>
                                  {t.wbs_code ? `${t.wbs_code} - ` : ""}{t.name}
                                </option>
                              ))}
                            </select>
                            {tasks.length === 0 && (
                              <FieldHint text="This site has no schedule tasks yet. Use Describe it instead." href={`/c/${companyId}/d/planning/gantt`} linkLabel="Go to Gantt" />
                            )}
                          </div>
                        )}

                        <div className="grid grid-cols-4 gap-2 items-center">
                          <div>
                            <label className="text-[9px] text-muted uppercase font-bold block mb-0.5">Unit</label>
                            <input
                              type="text"
                              value={item.unit}
                              placeholder="rmt, nos, cum"
                              onChange={e => {
                                const next = [...woForm.items];
                                next[idx] = { ...next[idx], unit: e.target.value };
                                setWoForm({ ...woForm, items: next });
                              }}
                              className="w-full bg-background border border-border-custom rounded px-2 py-1 text-foreground text-xs"
                            />
                          </div>
                          <div>
                            <label className="text-[9px] text-muted uppercase font-bold block mb-0.5">Quantity</label>
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={item.quantity}
                              onChange={e => {
                                const next = [...woForm.items];
                                next[idx].quantity = parseFloat(e.target.value) || 0;
                                setWoForm({ ...woForm, items: next });
                              }}
                              className="w-full bg-background border border-border-custom rounded px-2 py-1 text-foreground text-xs"
                            />
                          </div>
                          <div>
                            <label className="text-[9px] text-muted uppercase font-bold block mb-0.5">Rate (₹{item.unit ? ` per ${item.unit}` : ""})</label>
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={item.rate || ""}
                              placeholder="Subcontract rate"
                              onChange={e => {
                                const next = [...woForm.items];
                                next[idx].rate = parseFloat(e.target.value) || 0;
                                setWoForm({ ...woForm, items: next });
                              }}
                              className="w-full bg-background border border-border-custom rounded px-2 py-1 text-foreground text-xs"
                            />
                          </div>
                          <div>
                            <label className="text-[9px] text-muted uppercase font-bold block mb-0.5">Amount</label>
                            <div className="text-xs font-bold text-foreground py-1">
                              {fmt((Number(item.quantity) || 0) * (Number(item.rate) || 0))}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Running Total Banner */}
                  <div className="p-3 bg-primary/5 border border-primary/20 rounded-lg flex items-center justify-between">
                    <span className="text-xs font-bold text-foreground uppercase tracking-wider">Order value (before GST)</span>
                    <span className="text-sm font-extrabold text-primary">
                      {fmt(woForm.items.reduce((sum, it) => sum + (Number(it.quantity) || 0) * (Number(it.rate) || 0), 0))}
                    </span>
                  </div>
                </div>

                {/* Terms & Conditions */}
                <div className="space-y-1 border-t border-border-custom pt-3">
                  <label className="text-[10px] text-muted uppercase font-bold block">Terms & Conditions</label>
                  <textarea
                    rows={3}
                    value={woForm.terms}
                    onChange={e => setWoForm({ ...woForm, terms: e.target.value })}
                    placeholder="Work order payment terms, milestone release schedule, retention clauses..."
                    className="w-full bg-background border border-border-custom rounded-lg p-2.5 text-foreground text-xs focus:outline-none focus:border-primary"
                  />
                </div>
              </div>

              <div className="mt-5 flex items-center justify-end gap-2 border-t border-border-custom pt-3">
                <button
                  type="button"
                  onClick={() => setShowWOModal(false)}
                  className="px-4 py-2 bg-elevated hover:bg-card border border-border-custom text-muted hover:text-foreground text-xs font-semibold rounded-lg transition-all cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveWorkorder}
                  className="px-5 py-2 bg-primary hover:bg-primary/95 text-white text-xs font-bold rounded-lg transition-all cursor-pointer"
                >
                  {editingWoId ? "Save changes" : "Create work order"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Add Party Drawer (Screenshot 4) */}
        {showAddPartyDrawer && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex justify-end" onClick={() => setShowAddPartyDrawer(false)}>
            <div className="bg-card w-full max-w-md h-full border-l border-border-custom shadow-2xl p-6 flex flex-col justify-between overflow-y-auto" onClick={e => e.stopPropagation()}>
              <div>
                <div className="flex items-center justify-between pb-4 border-b border-border-custom mb-5">
                  <h2 className="text-sm font-bold text-foreground uppercase tracking-wider">{editingSubId ? "Edit subcontractor" : "Add subcontractor"}</h2>
                  <button onClick={() => setShowAddPartyDrawer(false)} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
                </div>

                <div className="space-y-4 text-xs">
                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Subcontractor Name*</label>
                    <input
                      type="text"
                      placeholder="e.g. Shree Piling Works"
                      value={partyForm.name}
                      onChange={e => setPartyForm({ ...partyForm, name: e.target.value })}
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Phone Number</label>
                    <input
                      type="tel"
                      placeholder="Phone number"
                      value={partyForm.phone}
                      onChange={e => setPartyForm({ ...partyForm, phone: e.target.value })}
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Email ID</label>
                    <input
                      type="email"
                      placeholder="email@domain.com"
                      value={partyForm.email}
                      onChange={e => setPartyForm({ ...partyForm, email: e.target.value })}
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">GSTIN</label>
                    <input
                      type="text"
                      placeholder="e.g. 27AAAAA0000A1Z5"
                      value={partyForm.gstin}
                      onChange={e => setPartyForm({ ...partyForm, gstin: e.target.value })}
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary"
                    />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[10px] text-muted uppercase font-bold block mb-1">Bank Name</label>
                      <input
                        type="text"
                        placeholder="e.g. SBI"
                        value={partyForm.bank_name}
                        onChange={e => setPartyForm({ ...partyForm, bank_name: e.target.value })}
                        className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-muted uppercase font-bold block mb-1">IFSC Code</label>
                      <input
                        type="text"
                        placeholder="e.g. SBIN0001234"
                        value={partyForm.ifsc_code}
                        onChange={e => setPartyForm({ ...partyForm, ifsc_code: e.target.value })}
                        className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Account Number</label>
                    <input
                      type="text"
                      placeholder="Bank account number"
                      value={partyForm.account_number}
                      onChange={e => setPartyForm({ ...partyForm, account_number: e.target.value })}
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] text-muted uppercase font-bold block mb-1">Address</label>
                    <textarea
                      placeholder="Office address"
                      value={partyForm.address}
                      onChange={e => setPartyForm({ ...partyForm, address: e.target.value })}
                      className="w-full bg-background border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary"
                      rows={2}
                    />
                  </div>

                </div>
              </div>

              <div className="flex gap-3 mt-8 pt-4 border-t border-border-custom">
                <button
                  onClick={handleSaveParty}
                  className="flex-1 py-2.5 bg-primary text-white font-bold rounded-lg hover:bg-primary/95 text-xs transition-all"
                >
                  {editingSubId ? "Save changes" : "Add subcontractor"}
                </button>
                <button onClick={() => setShowAddPartyDrawer(false)} className="px-4 py-2.5 rounded-lg border border-border-custom text-muted hover:text-foreground hover:border-white/20 text-xs">Cancel</button>
              </div>
            </div>
          </div>
        )}

        {/* Global Toast */}
        {toastMessage && (
          <div className="fixed bottom-6 right-6 bg-card border border-success/30 rounded-lg px-4 py-3 text-xs text-success shadow-lg flex items-center gap-2 z-50 transition-all">
            <span className="inline-flex"><Icon name="bolt" className="w-3.5 h-3.5" /></span>
            <span className="font-semibold">{toastMessage}</span>
          </div>
        )}
      </main>
    </div>
  );
}