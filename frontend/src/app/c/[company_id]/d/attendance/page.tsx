"use client";
import { PROJECT_CATEGORIES } from "@/lib/gstStates";
import Badge, { type BadgeTone } from "@/components/ui/Badge";
import { getApiHost, detailToMessage} from "@/lib/api";
import { authHeaders, formatLabel, todayLocalISO, downloadWithAuth } from "@/lib/siteflow";

import React, { useEffect, useState, useCallback, useRef } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { useProject } from "@/context/ProjectContext";
import { usePermissions } from "@/context/PermissionsContext";
import PwaControls from "@/components/pwa/PwaControls";
import Icon, { type IconName } from "@/components/marketing/Icon";
import PageShell from "@/components/layout/PageShell";
import PageHeader from "@/components/PageHeader";
import SegmentedTabs from "@/components/ui/Tabs";
import { EmptyState } from "@/components/ui/EmptyState";
import SitePicker from "@/components/SitePicker";
import FieldHint from "@/components/ui/FieldHint";

const STATUS_TONES: Record<string, BadgeTone> = {
  Present: "success",
  present: "success",
  Absent: "danger",
  absent: "danger",
  "Half Day": "warning",
  half_day: "warning",
  "half day": "warning",
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const formatPayrollMonth = (ym: string | null | undefined): string => {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return "";
  const [y, m] = ym.split("-").map(Number);
  const month = MONTHS[m - 1] || "";
  return month ? ` — ${month} ${y}` : "";
};

const LOCALIZATION: Record<string, any> = {
  English: {
    title: "Attendance",
    subtitle: "Who is on site each day: staff punches and subcontractor crews",
    todayTab: "Today's Attendance",
    payrollTab: "Payroll Runs",
    staffSubTab: "Site Staff",
    contractorSubTab: "Labour Contractor",
    queueTitle: "Mobile Punch Queue",
    gpsActive: "Geofence: Active",
    gpsInactive: "Geofence: Not configured",
    workerLog: "Worker Attendance Log",
    syncStatus: "Backup (5:40 AM, 29 Aug)",
  },
  Hinglish: {
    title: "Attendance aur Payroll",
    subtitle: "GPS Punch-in · Face Se Attendance · Salary Processing",
    todayTab: "Aaj Ki Attendance",
    payrollTab: "Payroll Runs",
    staffSubTab: "Site Staff",
    contractorSubTab: "Labour Contractor",
    queueTitle: "Mobile Punch Queue",
    gpsActive: "Geofence: Chalu Hai",
    gpsInactive: "Geofence: Not configured",
    workerLog: "Worker Attendance Register",
    syncStatus: "Backup (5:40 AM, 29 Aug)",
  },
  Hindi: {
    title: "उपस्थिति और पेरोल",
    subtitle: "जीपीएस पंच-इन · चेहरा पहचान · वेतन प्रसंस्करण",
    todayTab: "आज की उपस्थिति",
    payrollTab: "पेरोल सूची",
    staffSubTab: "साइट स्टाफ",
    contractorSubTab: "श्रम ठेकेदार",
    queueTitle: "मोबाइल पंच कतार",
    gpsActive: "जियोफेंस: सक्रिय",
    gpsInactive: "Geofence: Not configured",
    workerLog: "कर्मचारी उपस्थिति रजिस्टर",
    syncStatus: "बैकअप (5:40 पूर्वाह्न, 29 अगस्त)",
  },
  Tamil: {
    title: "வருகை & ஊதியம்",
    subtitle: "ஜிபிஎஸ் பஞ்ச்-இன் · முக அங்கீகாரம் · சம்பள செயலாக்கம்",
    todayTab: "இன்றைய வருகை",
    payrollTab: "ஊதிய பட்டியல்",
    staffSubTab: "தள ஊழியர்கள்",
    contractorSubTab: "தொழிலாளர் ஒப்பந்தக்காரர்",
    queueTitle: "மொபைல் பஞ்ச் வரிசை",
    gpsActive: "ஜியோஃபென்ஸ்: செயலில் உள்ளது",
    gpsInactive: "Geofence: Not configured",
    workerLog: "தொழிலாளர் வருகை பதிவு",
    syncStatus: "காப்புப்பிரதி (5:40 AM, 29 ஆகஸ்ட்)",
  }
};

function isGeofenceConfigured(settings: any): boolean {
  const loc = settings?.location;
  if (typeof loc !== "string" || !loc.trim()) return false;
  const parts = loc.split(",");
  if (parts.length < 2) return false;
  const lat = parseFloat(parts[0].trim());
  const lng = parseFloat(parts[1].trim());
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  return true;
}

type PunchRecord = {
  id: string;
  mode: "IN" | "OUT";
  time: string;
  location: string;
  lat: string;
  lng: string;
  shift_multiplier: number;
  synced: boolean;
  employee_id: string;
  project_id: string;
};

const PUNCH_QUEUE_KEY = "siteflow-punch-queue";

export default function AttendancePage() {
  const params = useParams();
  const companyId = params?.company_id as string;
  const { activeProjectId, projects, projectsLoadingState } = useProject();
  // Attendance is marked site by site. Only a real site of this company
  // counts as picked; the page used to mark against whichever site was last
  // used, with nothing on screen saying which.
  const activeSite = projects.find((p) => p.id === activeProjectId);
  const projectId = activeSite ? activeProjectId : "";
  const siteName = activeSite ? (activeSite.name || activeSite.project_name || "") : "";
  // Supervisors mark attendance; only payroll roles see the pay runs.
  const { can, loaded: permsLoaded } = usePermissions();
  const seesPayroll = permsLoaded && can("payroll:view");
  const canMark = permsLoaded && can("attendance:edit");
  
  const [tab, setTab] = useState<"today" | "payroll">("today");
  const [subTab, setSubTab] = useState<"staff" | "subcon">("staff");
  const [lang, setLang] = useState<string>("English");
  const [showLanguageDrawer, setShowLanguageDrawer] = useState(false);

  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const showExportMsg = (msg: string) => {
    setExportMsg(msg);
    setTimeout(() => setExportMsg(null), 3500);
  };

  const handleExportPayslips = async () => {
    try {
      const latestRes = await fetch(`${getApiHost()}/apis/v3/hr/payroll/latest/${companyId}`, {
        headers: authHeaders() || {},
      });
      if (!latestRes.ok) {
        showExportMsg("Could not load payroll runs.");
        return;
      }
      const latest = await latestRes.json();
      if (!latest.run_id) {
        showExportMsg("No payroll run to export yet");
        return;
      }
      const res = await fetch(`${getApiHost()}/apis/v3/hr/payroll/${latest.run_id}/payslips/export`, {
        headers: authHeaders() || {},
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showExportMsg(detailToMessage(err.detail, "Export failed"));
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `payslips-${latest.payroll_month || latest.run_id}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showExportMsg("Payslips CSV downloaded");
    } catch (e: any) {
      showExportMsg(e?.message || "Export failed");
    }
  };

  const [date, setDate] = useState(todayLocalISO());
  const [isOnline, setIsOnline] = useState(true);
  useEffect(() => {
    const updateOnline = () => setIsOnline(navigator.onLine);
    updateOnline();
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    return () => {
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
    };
  }, []);
  const [queuedPunches, setQueuedPunches] = useState<PunchRecord[]>([]);
  const [syncMessage, setSyncMessage] = useState("Mobile punch queue ready");
  const [isSyncing, setIsSyncing] = useState(false);

  // Project Settings Modal State
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"details" | "members" | "location">("details");
  const [projectSettings, setProjectSettings] = useState({
    name: "",
    code: "",
    address: "Pune, Pune",
    city: "Pune",
    location: "",
    attendance_radius_meters: 500,
    stage: "Ongoing",
    category: "Residential",
    start_date: todayLocalISO(),
    end_date: "",
    company_branch: "",
    value: 0,
    orientation: "North-Facing",
    dimension: "50x120"
  });

  const fetchProjectSettings = async () => {
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/planning/projects/${projectId}`, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setProjectSettings(data);
      }
    } catch (e) {
      console.error("Failed to load project settings", e);
    }
  };

  const handleSaveSettings = async () => {
    setIsSavingSettings(true);
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/planning/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify(projectSettings)
      });
      if (res.ok) {
        alert("Project settings updated successfully!");
        setIsSettingsModalOpen(false);
      } else {
        alert("Failed to save settings.");
      }
    } catch (e) {
      console.error(e);
      alert("Error saving settings.");
    } finally {
      setIsSavingSettings(false);
    }
  };
  
  // Real database employees + attendance logs
  const [employees, setEmployees] = useState<any[]>([]);
  const [dbLogs, setDbLogs] = useState<any[]>([]);

  // Real subcontractor + payroll + team-member data (no hardcoded demo rows)
  const [subcontractors, setSubcontractors] = useState<any[]>([]);
  const [payrollRun, setPayrollRun] = useState<{ run_id: string | null; payroll_month: string | null }>({ run_id: null, payroll_month: null });
  const [payslips, setPayslips] = useState<any[]>([]);
  const [payrollLoading, setPayrollLoading] = useState(false);
  const [teamMembers, setTeamMembers] = useState<any[]>([]);

  const fetchSubcontractors = useCallback(async () => {
    if (!companyId) return;
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/billing/subcontractors?company_id=${companyId}`, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setSubcontractors(Array.isArray(data) ? data : []);
      } else {
        setSubcontractors([]);
      }
    } catch (e) {
      console.error("Failed to load subcontractors", e);
      setSubcontractors([]);
    }
  }, [companyId]);

  const fetchPayrollCompilation = useCallback(async () => {
    if (!companyId) return;
    setPayrollLoading(true);
    try {
      const latestRes = await fetch(`${getApiHost()}/apis/v3/hr/payroll/latest/${companyId}`, { headers: authHeaders() || {} });
      if (!latestRes.ok) {
        setPayslips([]);
        setPayrollRun({ run_id: null, payroll_month: null });
        return;
      }
      const latest = await latestRes.json();
      setPayrollRun({ run_id: latest.run_id || null, payroll_month: latest.payroll_month || null });
      if (!latest.run_id) {
        setPayslips([]);
        return;
      }
      const paysRes = await fetch(`${getApiHost()}/apis/v3/hr/payroll/${latest.run_id}/payslips`, { headers: authHeaders() || {} });
      if (paysRes.ok) {
        const data = await paysRes.json();
        setPayslips(Array.isArray(data) ? data : []);
      } else {
        setPayslips([]);
      }
    } catch (e) {
      console.error("Failed to load payroll compilation", e);
      setPayslips([]);
    } finally {
      setPayrollLoading(false);
    }
  }, [companyId]);

  const fetchTeamMembers = useCallback(async () => {
    if (!companyId) return;
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/settings/team/${companyId}`, { headers: authHeaders() || {} });
      if (res.ok) {
        const data = await res.json();
        setTeamMembers(Array.isArray(data) ? data : []);
      } else {
        setTeamMembers([]);
      }
    } catch (e) {
      console.error("Failed to load team members", e);
      setTeamMembers([]);
    }
  }, [companyId]);
  
  // Punch inputs
  const [selectedEmpId, setSelectedEmpId] = useState<string>("");
  const [punchMultiplier, setPunchMultiplier] = useState<number>(1.0);
  const [customMultiplierVal, setCustomMultiplierVal] = useState<string>("");
  
  // Subcontractor entry drawer
  const [siteCrews, setSiteCrews] = useState<any[]>([]);
  const [crewsLoadedFor, setCrewsLoadedFor] = useState("");
  
  const strings = LOCALIZATION[lang] || LOCALIZATION.English;
  const geofenceConfigured = isGeofenceConfigured(projectSettings);
  const geofenceBadge = geofenceConfigured ? strings.gpsActive : (strings.gpsInactive || "Geofence: Not configured");

  // Which site and day the list on screen belongs to. Until the one asked for
  // arrives the page says it is loading, never that nobody is there or marked.
  const wanted = `${projectId} ${date}`;
  const wantedRef = useRef(wanted);
  const [staffLoadedFor, setStaffLoadedFor] = useState("");
  const staffLoading = !!projectId && staffLoadedFor !== wanted;

  // Load employees and logs
  const fetchEmpsAndLogs = async () => {
    wantedRef.current = wanted;
    const stale = () => wantedRef.current !== wanted;
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/hr/employees/${projectId}`, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        if (stale()) return;
        setEmployees(data);
        if (data.length > 0 && !selectedEmpId) {
          setSelectedEmpId(data[0].id);
        }
      }
      
      const logRes = await fetch(`${getApiHost()}/apis/v3/hr/attendance/${projectId}/${date}`, { headers: authHeaders() });
      if (logRes.ok) {
        const logs = await logRes.json();
        if (stale()) return;
        setDbLogs(logs);
      }
    } catch (e) {
      console.error("Failed to load employees for punch selection", e);
    } finally {
      if (!stale()) setStaffLoadedFor(wanted);
    }
  };

  useEffect(() => {
    if (projectId) {
      fetchEmpsAndLogs();
    }
  }, [projectId, date]);

  useEffect(() => {
    if (companyId) {
      fetchSubcontractors();
      if (seesPayroll) fetchPayrollCompilation();
    }
  }, [companyId, fetchSubcontractors, fetchPayrollCompilation, seesPayroll]);

  useEffect(() => {
    if (isSettingsModalOpen && settingsTab === "members" && companyId) {
      fetchTeamMembers();
    }
  }, [isSettingsModalOpen, settingsTab, companyId, fetchTeamMembers]);

  useEffect(() => {
    if (projectId) {
      fetchProjectSettings();
    }
  }, [projectId]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const readQueue = () => {
      try {
        const raw = window.localStorage.getItem(PUNCH_QUEUE_KEY);
        if (raw) {
          setQueuedPunches(JSON.parse(raw) as PunchRecord[]);
        }
      } catch (error) {
        console.warn("Unable to restore punch queue", error);
      }
    };

    const handleOnline = () => {
      setIsOnline(true);
      setSyncMessage("Connection restored");
    };

    const handleOffline = () => {
      setIsOnline(false);
      setSyncMessage("Offline mode active");
    };

    readQueue();
    setIsOnline(navigator.onLine);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const persistQueue = (entries: PunchRecord[]) => {
    setQueuedPunches(entries);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(PUNCH_QUEUE_KEY, JSON.stringify(entries));
    }
  };

  const captureLocation = async () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return null;
    return new Promise<{ lat: string; lng: string; label: string } | null>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          resolve({
            lat: position.coords.latitude.toFixed(6),
            lng: position.coords.longitude.toFixed(6),
            label: "GPS coordinates captured",
          });
        },
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 5000 }
      );
    });
  };

  const queuePunch = async (mode: "IN" | "OUT") => {
    // D-V1: a punch is never attributed to a fallback/demo identity. Without an
    // explicitly selected worker there is nothing to record.
    if (!selectedEmpId) {
      alert("Please select a worker first!");
      return;
    }
    const finalEmpId = selectedEmpId;
    const empName = employees.find(e => e.id === finalEmpId)?.name || "Unknown";
    const multiplier = punchMultiplier === 0 ? parseFloat(customMultiplierVal || "") : punchMultiplier;

    const location = await captureLocation();
    if (!location) {
      alert("Location unavailable. Punch not recorded. Enable GPS access and try again.");
      return;
    }
    const punch: PunchRecord = {
      id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      mode,
      time: new Date().toISOString(),
      location: location.label,
      lat: location.lat,
      lng: location.lng,
      shift_multiplier: multiplier,
      employee_id: finalEmpId,
      project_id: projectId,
      synced: navigator.onLine,
    };

    if (!navigator.onLine) {
      const nextQueue = [punch, ...queuedPunches];
      persistQueue(nextQueue);
      setSyncMessage(`${mode === "IN" ? "Punch in" : "Punch out"} queued offline`);
      return;
    }

    try {
      const res = await fetch(`${getApiHost()}/apis/v3/hr/attendance/punch`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          employee_id: finalEmpId,
          project_id: projectId,
          lat: parseFloat(location.lat),
          lng: parseFloat(location.lng),
          punch_type: mode.toLowerCase(),
          shift_multiplier: multiplier,
          notes: `Punch recorded at shift multiplier ${multiplier}.`
        }),
      });
      if (res.ok) {
        setSyncMessage(`${mode === "IN" ? "Punch in" : "Punch out"} recorded for ${empName}!`);
        fetchEmpsAndLogs();
      } else {
        const errorData = await res.json();
        setSyncMessage(`Punch rejected: ${detailToMessage(errorData.detail, "Error")}`);
      }
    } catch (e) {
      setSyncMessage("Server connection lost. Saved offline.");
      const nextQueue = [punch, ...queuedPunches];
      persistQueue(nextQueue);
    }
  };

  const flushQueue = async () => {
    if (queuedPunches.length === 0) {
      setSyncMessage("No queued punches to sync");
      return;
    }
    if (isSyncing) return;
    setIsSyncing(true);
    let synced = 0;
    let failed = 0;
    const remaining: PunchRecord[] = [];
    for (const punch of queuedPunches) {
      if (!punch.employee_id || !punch.project_id) {
        remaining.push(punch);
        failed += 1;
        continue;
      }
      try {
        const res = await fetch(`${getApiHost()}/apis/v3/hr/attendance/punch`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
          body: JSON.stringify({
            employee_id: punch.employee_id,
            project_id: punch.project_id,
            lat: parseFloat(punch.lat),
            lng: parseFloat(punch.lng),
            punch_type: punch.mode.toLowerCase(),
            shift_multiplier: punch.shift_multiplier,
            notes: "Offline queued punch synced",
            captured_at: punch.time,
          }),
        });
        if (res.ok) {
          synced += 1;
        } else {
          await res.json().catch(() => ({}));
          remaining.push({ ...punch, synced: false });
          failed += 1;
        }
      } catch (e) {
        remaining.push({ ...punch, synced: false });
        failed += 1;
      }
    }
    persistQueue(remaining);
    setIsSyncing(false);
    if (synced > 0) {
      fetchEmpsAndLogs();
    }
    if (failed === 0) {
      setSyncMessage(`Synced ${synced} queued punches successfully`);
    } else {
      setSyncMessage(`Synced ${synced} of ${queuedPunches.length}; ${failed} failed and remain queued`);
    }
  };

  // Submit subcontractor attendance
  // Crews are logged on the Subcontractors page; here the supervisor sees
  // who came for the day. There used to be a second crew form here that
  // started every row with a placeholder role and 0 workers.
  useEffect(() => {
    if (!projectId || subTab !== "subcon") return;
    let live = true;
    fetch(`${getApiHost()}/apis/v3/subcon/attendance/${projectId}/${date}`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => { if (live) { setSiteCrews(Array.isArray(d) ? d : []); setCrewsLoadedFor(`${projectId}|${date}`); } })
      .catch(() => { if (live) { setSiteCrews([]); setCrewsLoadedFor(`${projectId}|${date}`); } });
    return () => { live = false; };
  }, [projectId, date, subTab]);
  const crewsLoading = crewsLoadedFor !== `${projectId}|${date}`;
  const subName = (id: string) => subcontractors.find((s) => String(s.company_team_id) === String(id))?.name || "Subcontractor";
  const logCrewsHref = `/c/${companyId}/d/subcon?project=${projectId}&tab=attendance&date=${date}`;

  // One line per person at this site: marked or not. The table used to list
  // only rows already punched, so nobody could see who was still missing.
  const isToday = date === todayLocalISO();
  const dayLabel = isToday ? "today" : new Date(date + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  const logByEmp: Record<string, any> = {};
  dbLogs.forEach((l) => { logByEmp[String(l.employee_id)] = l; });
  const roster: { id: string; name: string; designation: string; log: any | null }[] = [
    ...employees.map((e) => ({ id: String(e.id), name: e.name, designation: e.designation || "", log: logByEmp[String(e.id)] || null })),
    // Someone marked here who is now listed at another site still shows.
    ...dbLogs
      .filter((l) => !employees.some((e) => String(e.id) === String(l.employee_id)))
      .map((l) => ({ id: String(l.employee_id), name: "Staff from another site", designation: "", log: l })),
  ];
  // Mark a day by hand, for when nobody punched. Replaces that day's entry.
  const [markingId, setMarkingId] = useState("");
  const markDay = async (employeeId: string, status: string) => {
    setMarkingId(employeeId);
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/hr/attendance/manual`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({ employee_id: employeeId, project_id: projectId, attendance_date: date, status }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(detailToMessage(err.detail, "Could not save. Please try again."));
      }
      await fetchEmpsAndLogs();
    } catch {
      alert("Could not reach the server. Check your internet and try again.");
    } finally {
      setMarkingId("");
    }
  };
  const markedCount = roster.filter((r) => r.log).length;
  const presentCount = roster.filter((r) => r.log && r.log.status !== "Absent").length;
  const howMarked = (log: any) => {
    if (log.marked_manually) return `By hand${log.marked_by ? `, ${log.marked_by}` : ""}`;
    if (log.location_verified) return "GPS, at site";
    if (log.distance_from_site_m != null) return `GPS, ${Math.round(log.distance_from_site_m)} m from site`;
    return "GPS, site location not set";
  };
  const fmtTime = (t: string | null) => (t ? new Date(t).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "—");

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {exportMsg && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 bg-card border border-border-custom text-foreground text-xs px-4 py-2 rounded-lg shadow-lg">
          {exportMsg}
        </div>
      )}
      <PageHeader
        title={strings.title}
        subtitle={strings.subtitle}
      >
        <div className="flex flex-wrap items-center gap-2">
          <SitePicker />
          {projectId && <span className="inline-flex items-center gap-1.5 text-xs text-muted bg-elevated border border-border-custom px-3 py-1.5 rounded-lg"><Icon name="location_pin" className="w-3.5 h-3.5" />{geofenceBadge}</span>}
          {projectId && <button
            onClick={() => {
              fetchProjectSettings();
              setIsSettingsModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/20 hover:bg-primary/30 border border-border-custom text-primary font-bold text-xs transition-all cursor-pointer"
          >
            <Icon name="settings" className="w-3.5 h-3.5" />Site location
          </button>}
          <button onClick={() => setShowLanguageDrawer(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-input border border-border-custom text-muted hover:text-foreground text-xs font-bold transition-all cursor-pointer">
            <Icon name="globe" className="w-3.5 h-3.5" />Language: <strong className="text-primary">{lang}</strong>
          </button>
        </div>
      </PageHeader>

      {/* ── Attendance sub-navigation (top tabs) ── */}
      <div className="px-6 py-2 border-b border-border-custom bg-card shrink-0 overflow-x-auto">
        <SegmentedTabs
          tabs={[
            { id: "today", label: strings.todayTab, icon: <Icon name="calendar" className="w-3.5 h-3.5" /> },
            ...(seesPayroll ? [{ id: "payroll", label: strings.payrollTab, icon: <Icon name="banknote" className="w-3.5 h-3.5" /> }] : []),
          ]}
          activeTab={tab}
          onChange={(t) => setTab(t as any)}
        />
      </div>

      {/* Main Container */}
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="flex-1 overflow-y-auto">
          <PageShell width="wide">
          {!isOnline && (
            <div className="p-3 bg-warning/10 border border-warning/20 text-warning rounded-md text-xs flex items-center gap-2">
              <Icon name="warning" className="w-4 h-4 shrink-0" /> You are offline. Showing cached data. Some actions may be delayed.
            </div>
          )}
          {tab === "today" && !projectId && (
            projectsLoadingState === "loading" ? (
              <div className="text-center text-muted text-xs py-8">Loading your sites...</div>
            ) : (
              <EmptyState
                title={projectsLoadingState === "failed" ? "Could not load your sites" : projects.length ? "Pick the site" : "No sites yet"}
                description={projectsLoadingState === "failed" ? "Check your connection and reload the page." : "Attendance is marked site by site. Pick the site at the top right."}
              />
            )
          )}
          {tab === "today" && projectId && (
            <>
              {/* Sub tabs and date picker */}
              <div className="flex justify-between items-center border-b border-border-custom pb-1">
                <div className="flex">
                  <button onClick={() => setSubTab("staff")} className={`px-4 py-2 text-xs font-bold transition-all border-b-2 ${subTab === "staff" ? "border-primary text-primary" : "border-transparent text-muted hover:text-foreground"}`}>
                    {strings.staffSubTab}
                  </button>
                  <button onClick={() => setSubTab("subcon")} className={`px-4 py-2 text-xs font-bold transition-all border-b-2 ${subTab === "subcon" ? "border-primary text-primary" : "border-transparent text-muted hover:text-foreground"}`}>
                    {strings.contractorSubTab}
                  </button>
                </div>
                <div className="flex items-center gap-2 pr-2">
                  <button type="button" onClick={() => { const d = new Date(date + "T00:00:00"); d.setDate(d.getDate() - 1); setDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`); }} className="px-2 py-1 rounded border border-border-custom text-[10px] font-bold text-muted hover:text-foreground cursor-pointer">Previous day</button>
                  {!isToday && <button type="button" onClick={() => setDate(todayLocalISO())} className="px-2 py-1 rounded border border-border-custom text-[10px] font-bold text-muted hover:text-foreground cursor-pointer">Today</button>}
                  <input
                    type="date"
                    value={date}
                    max={todayLocalISO()}
                    onChange={(e) => e.target.value && setDate(e.target.value)}
                    className="bg-input border border-border-custom text-foreground rounded-lg px-2.5 py-1 text-xs font-semibold focus:outline-none focus:border-primary text-right"
                  />
                </div>
              </div>

              {subTab === "staff" && (
                <div className="space-y-5">
                  {/* Punch Control Panel */}
                  <div className="bg-card border border-border-custom rounded-lg p-5 space-y-4">
                    <div className="flex flex-col gap-4 md:flex-row md:items-end justify-between">
                      <div className="space-y-3 flex-1">
                        <label className="block text-xs font-bold text-muted">Who is punching</label>
                        <select 
                          value={selectedEmpId} 
                          onChange={(e) => setSelectedEmpId(e.target.value)}
                          className="w-full bg-input border border-border-custom text-foreground rounded-lg p-2 text-xs"
                        >
                          {employees.length === 0 ? (
                            <option>{staffLoading ? "Loading staff…" : `No staff at ${siteName} yet`}</option>
                          ) : (
                            employees.map((emp) => (
                              <option key={emp.id} value={emp.id}>{emp.name} ({(emp.employee_code ?? emp.code) ? (emp.employee_code ?? emp.code) + ", " : ""}{emp.designation || "—"})</option>
                            ))
                          )}
                        </select>
                        {employees.length === 0 && !staffLoading && <FieldHint text="Add staff to this site to punch them in." href={`/c/${companyId}/d/payroll-attendance`} linkLabel="Open Payroll, People" />}
                      </div>
                      
                      {/* Shift Multiplier presets */}
                      <div className="space-y-2">
                        <label className="block text-xs font-bold text-muted">Shift</label>
                        <div className="flex gap-2">
                          {[0.5, 1.0, 2.0].map((val) => (
                            <button
                              key={val}
                              onClick={() => { setPunchMultiplier(val); setCustomMultiplierVal(""); }}
                              className={`px-3 py-1.5 rounded-lg border text-xs font-bold transition-all ${punchMultiplier === val ? "bg-primary text-white border-primary" : "bg-input border-border-custom text-muted hover:text-foreground"}`}
                            >
                              {val === 0.5 ? "Half day" : val === 1.0 ? "Full day" : "Double"}
                            </button>
                          ))}
                          <button
                            onClick={() => setPunchMultiplier(0)}
                            className={`px-3 py-1.5 rounded-lg border text-xs font-bold transition-all ${punchMultiplier === 0 ? "bg-primary text-white border-primary" : "bg-input border-border-custom text-muted hover:text-foreground"}`}
                          >
                            Custom
                          </button>
                        </div>
                      </div>

                      {punchMultiplier === 0 && (
                        <div className="space-y-2">
                          <label className="block text-xs font-bold text-muted">Custom Multiplier</label>
                          <input
                            type="number"
                            step="0.01"
                            value={customMultiplierVal}
                            onChange={(e) => setCustomMultiplierVal(e.target.value)}
                            placeholder="e.g. 0.36"
                            className="bg-input border border-border-custom text-foreground rounded-lg p-2 text-xs w-28"
                          />
                        </div>
                      )}

                    </div>

                    <div className="flex flex-wrap items-center gap-3 border-t border-border-custom pt-4">
                      <button onClick={() => queuePunch("IN")} className="rounded-md bg-primary px-5 py-2.5 text-xs font-bold text-white transition-opacity hover:opacity-90">
                        Clock Punch In
                      </button>
                      <button onClick={() => queuePunch("OUT")} className="rounded-md border border-border-custom bg-elevated px-5 py-2.5 text-xs font-bold text-foreground transition-colors hover:bg-elevated">
                        Clock Punch Out
                      </button>
                      <button onClick={flushQueue} disabled={isSyncing} className="rounded-md border border-secondary/20 bg-secondary/15 px-5 py-2.5 text-xs font-bold text-secondary transition-colors hover:bg-secondary/20 ml-auto disabled:cursor-not-allowed disabled:opacity-50">
                        Sync Offline Queue ({queuedPunches.length})
                      </button>
                    </div>
                    {syncMessage && <div className="text-[10px] text-muted font-sans">{syncMessage}</div>}
                  </div>

                  {/* Roster for the day */}
                  <div className="bg-card border border-border-custom rounded-lg overflow-hidden">
                    <div className="px-5 py-3 border-b border-border-custom flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-xs font-bold text-muted uppercase tracking-wider">{strings.workerLog}, {dayLabel}</h2>
                      {!staffLoading && roster.length > 0 && (
                        <span className="text-[11px] text-muted">{markedCount} of {roster.length} marked · {presentCount} present</span>
                      )}
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-border-custom text-muted">
                            <th className="text-left px-5 py-3 font-semibold">Worker</th>
                            <th className="text-left px-5 py-3 font-semibold">In</th>
                            <th className="text-left px-5 py-3 font-semibold">Out</th>
                            <th className="text-left px-5 py-3 font-semibold">Shift</th>
                            <th className="text-left px-5 py-3 font-semibold">How marked</th>
                            <th className="text-left px-5 py-3 font-semibold">Status</th>
                            {canMark && <th className="text-left px-5 py-3 font-semibold">Mark</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {staffLoading ? (
                            <tr>
                              <td colSpan={canMark ? 7 : 6} className="p-8 text-center text-muted" role="status">Loading staff…</td>
                            </tr>
                          ) : roster.length === 0 ? (
                            <tr>
                              <td colSpan={canMark ? 7 : 6} className="p-8">
                                <EmptyState
                                  title={`No staff at ${siteName} yet`}
                                  description="Staff assigned to this site are listed here each day, marked or not. Subcontractor crews are under Labour Contractor."
                                />
                              </td>
                            </tr>
                          ) : (
                            roster.map((r) => (
                              <tr key={r.id} className="border-b border-border-custom hover:bg-elevated transition-all">
                                <td className="px-5 py-3">
                                  <div className="font-semibold text-foreground">{r.name}</div>
                                  {r.designation && <div className="text-[10px] text-muted">{r.designation}</div>}
                                </td>
                                <td className="px-5 py-3 text-muted font-sans">{r.log ? fmtTime(r.log.punch_in) : "—"}</td>
                                <td className="px-5 py-3 text-muted font-sans">{r.log ? fmtTime(r.log.punch_out) : "—"}</td>
                                <td className="px-5 py-3 text-muted">{r.log ? (Number(r.log.shift_multiplier) === 0.5 ? "Half day" : Number(r.log.shift_multiplier) === 2 ? "Double" : Number(r.log.shift_multiplier || 1) === 1 ? "Full day" : `${r.log.shift_multiplier}x`) : "—"}</td>
                                <td className="px-5 py-3 text-muted">{r.log ? howMarked(r.log) : "—"}</td>
                                <td className="px-5 py-3">
                                  {r.log
                                    ? <Badge tone={STATUS_TONES[r.log.status] || "neutral"}>{formatLabel(r.log.status)}</Badge>
                                    : <Badge tone="neutral">Not marked</Badge>}
                                </td>
                                {canMark && (
                                  <td className="px-5 py-3">
                                    {employees.some((e) => String(e.id) === r.id) && (
                                      <select
                                        aria-label={`Mark ${r.name}`}
                                        value=""
                                        disabled={!!markingId}
                                        onChange={(e) => e.target.value && markDay(r.id, e.target.value)}
                                        className="bg-input border border-border-custom text-foreground rounded-lg p-2 text-xs"
                                      >
                                        <option value="">{markingId === r.id ? "Saving…" : "Mark…"}</option>
                                        <option value="Present">Present</option>
                                        <option value="Half Day">Half Day</option>
                                        <option value="Absent">Absent</option>
                                        <option value="Paid Leave">Paid Leave</option>
                                        <option value="Week Off">Week Off</option>
                                      </select>
                                    )}
                                  </td>
                                )}
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {subTab === "subcon" && (
                <div className="bg-card border border-border-custom rounded-lg overflow-hidden">
                  <div className="px-5 py-3 border-b border-border-custom flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-xs font-bold text-muted uppercase tracking-wider">Subcontractor crews, {dayLabel}</h2>
                      {siteCrews.length > 0 && (
                        <p className="text-[11px] text-muted mt-0.5">
                          {siteCrews.reduce((n, c) => n + Number(c.worker_count || 0), 0)} workers in {siteCrews.length} {siteCrews.length === 1 ? "crew" : "crews"}
                        </p>
                      )}
                    </div>
                    <Link href={logCrewsHref} className="px-3 py-1.5 rounded-md bg-primary text-white text-xs font-bold hover:opacity-90">Log crews for this day</Link>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-border-custom text-muted">
                          <th className="text-left px-5 py-3 font-semibold">Subcontractor</th>
                          <th className="text-left px-5 py-3 font-semibold">Crew</th>
                          <th className="text-right px-5 py-3 font-semibold">Workers</th>
                          <th className="text-left px-5 py-3 font-semibold">Shift</th>
                          <th className="text-right px-5 py-3 font-semibold">Overtime hours</th>
                          <th className="text-left px-5 py-3 font-semibold">Notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {crewsLoading ? (
                          <tr><td colSpan={6} className="py-6 text-center text-muted">Loading crews...</td></tr>
                        ) : siteCrews.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="p-8">
                              <EmptyState
                                title={`No crews logged at ${siteName} for ${dayLabel}`}
                                description={subcontractors.length ? "Log each subcontractor's crew size for the day. You can copy the day before and change only what differs." : "Add your labour subcontractors first, then log their crews here each day."}
                                action={{ label: subcontractors.length ? "Log crews for this day" : "Add a subcontractor", href: subcontractors.length ? logCrewsHref : `/c/${companyId}/d/subcon?project=${projectId}` }}
                              />
                            </td>
                          </tr>
                        ) : (
                          siteCrews.map((c) => (
                            <tr key={c.id} className="border-b border-border-custom">
                              <td className="px-5 py-3 font-semibold text-foreground">{subName(c.subcontractor_id)}</td>
                              <td className="px-5 py-3 text-muted">{c.labor_role}</td>
                              <td className="px-5 py-3 text-right font-bold text-foreground">{c.worker_count}</td>
                              <td className="px-5 py-3 text-muted">{Number(c.shift_multiplier) === 0.5 ? "Half day" : Number(c.shift_multiplier) === 1.5 ? "One and a half" : Number(c.shift_multiplier) === 2 ? "Double" : "Full day"}</td>
                              <td className="px-5 py-3 text-right text-muted">{Number(c.overtime_hours || 0) || "—"}</td>
                              <td className="px-5 py-3 text-muted">{c.notes || "—"}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}

          {tab === "payroll" && (
            <div className="space-y-5">
              {/* Month-end Payroll Compilation */}
              <div className="bg-input border border-border-custom rounded-lg overflow-hidden">
                <div className="px-5 py-3 border-b border-border-custom flex items-center justify-between">
                  <div>
                    <h2 className="text-xs font-bold text-foreground uppercase tracking-wider">Monthly Payroll Compilation{formatPayrollMonth(payrollRun.payroll_month)}</h2>
                    <p className="text-[10px] text-muted mt-0.5">Salary with PF, ESI and TDS deductions. Download a payslip for any employee.</p>
                  </div>
                  <button onClick={handleExportPayslips} className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-primary text-white text-[10px] font-bold rounded-lg hover:bg-primary/90 transition-all"><Icon name="outbox" className="w-3.5 h-3.5" />Export All Payslips</button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead>
                      <tr className="border-b border-border-custom text-muted text-[9px] uppercase tracking-wider">
                        <th className="py-2.5 pl-5 pr-3">Employee</th>
                        <th className="py-2.5 px-3">Designation</th>
                        <th className="py-2.5 px-3 text-right">Gross (₹)</th>
                        <th className="py-2.5 px-3 text-right">PF</th>
                        <th className="py-2.5 px-3 text-right">ESI (0.75%)</th>
                        <th className="py-2.5 px-3 text-right">TDS</th>
                        <th className="py-2.5 px-3 text-right">Net Pay</th>
                        <th className="py-2.5 pr-5 text-center">Payslip</th>
                      </tr>
                    </thead>
                     <tbody className="divide-y divide-border-custom">
                       {payrollLoading ? (
                         <tr>
                           <td colSpan={8} className="py-6 text-center text-muted">Loading payroll compilation...</td>
                         </tr>
                       ) : payslips.length === 0 ? (
                         <tr>
                           <td colSpan={8} className="p-8">
                             <EmptyState
                               title="No payroll run yet for this company"
                               description="Run payroll from the HR module to generate monthly employee payslips."
                               action={{
                                 label: "Go to HR Payroll",
                                 href: `/c/${companyId}/d/hr`,
                               }}
                             />
                           </td>
                         </tr>
                       ) : (
                         payslips.map((emp) => (
                           <tr key={emp.id} className="hover:bg-elevated">
                             <td className="py-3 pl-5 pr-3 font-semibold text-foreground">{emp.employee_name}</td>
                             <td className="py-3 px-3 text-muted">{emp.employee_designation || "—"}</td>
                             <td className="py-3 px-3 text-right font-sans text-foreground">₹{emp.gross_salary.toLocaleString("en-IN")}</td>
                             <td className="py-3 px-3 text-right font-sans text-danger">₹{emp.pf_employee.toLocaleString("en-IN")}</td>
                             <td className="py-3 px-3 text-right font-sans text-danger">₹{emp.esi_employee.toLocaleString("en-IN")}</td>
                             <td className="py-3 px-3 text-right font-sans text-danger">₹{emp.tds.toLocaleString("en-IN")}</td>
                             <td className="py-3 px-3 text-right font-bold font-sans text-success">₹{emp.net_payable.toLocaleString("en-IN")}</td>
                             <td className="py-3 pr-5 text-center">
                               <button
                                 type="button"
                                 disabled={!payrollRun.run_id}
                                 onClick={() =>
                                   downloadWithAuth(`/hr/payroll/${payrollRun.run_id}/payslips/${emp.id}/pdf`, "payslip.pdf")
                                     .catch(() => alert("Could not download the payslip. Check your connection and try again."))
                                 }
                                 className="inline-flex items-center gap-1 px-2.5 py-1 text-[9px] font-bold bg-primary/10 border border-primary/20 text-primary rounded-lg hover:bg-primary/20 transition-all">
                                 <Icon name="description" className="w-3.5 h-3.5" />Download
                               </button>
                             </td>
                           </tr>
                         ))
                       )}
                     </tbody>
                     <tfoot>
                       <tr className="border-t-2 border-border-custom bg-background">
                         <td colSpan={2} className="py-3 pl-5 font-bold text-foreground">TOTAL PAYROLL</td>
                         <td className="py-3 px-3 text-right font-bold font-sans text-foreground">₹{payslips.reduce((s: number, e: any) => s + (e.gross_salary || 0), 0).toLocaleString("en-IN")}</td>
                         <td className="py-3 px-3 text-right font-bold font-sans text-danger">₹{payslips.reduce((s: number, e: any) => s + (e.pf_employee || 0), 0).toLocaleString("en-IN")}</td>
                         <td className="py-3 px-3 text-right font-bold font-sans text-danger">₹{payslips.reduce((s: number, e: any) => s + (e.esi_employee || 0), 0).toLocaleString("en-IN")}</td>
                         <td className="py-3 px-3 text-right font-bold font-sans text-danger">₹{payslips.reduce((s: number, e: any) => s + (e.tds || 0), 0).toLocaleString("en-IN")}</td>
                         <td className="py-3 px-3 text-right font-black font-sans text-success text-sm">₹{payslips.reduce((s: number, e: any) => s + (e.net_payable || 0), 0).toLocaleString("en-IN")}</td>
                         <td />
                       </tr>
                     </tfoot>
                  </table>
                </div>
              </div>
            </div>
          )}

          </PageShell>
        </div>
      </div>

      {/* Language Selection Bottom Drawer Modal */}
      {showLanguageDrawer && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-background border border-border-custom rounded-lg w-full max-w-md shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-border-custom pb-2">
              <h3 className="text-sm font-extrabold text-foreground">Select Regional Language</h3>
              <button onClick={() => setShowLanguageDrawer(false)} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
            </div>
            
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {Object.keys(LOCALIZATION).map((langName) => (
                <button
                  key={langName}
                  onClick={() => { setLang(langName); setShowLanguageDrawer(false); }}
                  className={`inline-flex items-center gap-2 py-3 px-4 border rounded-md text-xs font-bold text-left transition-all ${lang === langName ? "bg-primary/10 border-primary text-primary" : "bg-input border-border-custom text-muted hover:bg-elevated hover:text-foreground"}`}
                >
                  <Icon name="globe" className="w-4 h-4" />{langName}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Project Settings Modal */}
      {isSettingsModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-card border border-border-custom rounded-lg w-full max-w-2xl shadow-2xl overflow-hidden">
            {/* Header */}
            <div className="p-6 border-b border-border-custom flex items-center justify-between bg-elevated">
              <div>
                <h3 className="text-sm font-bold uppercase tracking-wider text-foreground">Project Setting</h3>
                <p className="text-[10px] text-muted mt-0.5">Configure project details, members and geofence parameters</p>
              </div>
              <button
                onClick={() => setIsSettingsModalOpen(false)}
                className="text-muted hover:text-foreground cursor-pointer p-1"
                aria-label="Close modal"
              >
                <Icon name="close" className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Tabs */}
            <div className="px-6 py-2.5 border-b border-border-custom flex items-center gap-1 bg-elevated">
              {(["details", "members", "location"] as const).map((tabKey) => {
                const labels: Record<string, string> = { details: "Project Details", members: "Members", location: "Location Structure" };
                const isActive = settingsTab === tabKey;
                return (
                  <button
                    key={tabKey}
                    type="button"
                    onClick={() => setSettingsTab(tabKey)}
                    className={`text-xs font-semibold px-3 py-1.5 rounded-md cursor-pointer transition-all ${
                      isActive
                        ? "bg-card text-foreground font-semibold"
                        : "text-muted hover:text-foreground hover:bg-card/40 font-medium"
                    }`}
                  >
                    {labels[tabKey]}
                  </button>
                );
              })}
            </div>

            {/* Grid Content */}
            <div className="p-6 max-h-[60vh] overflow-y-auto">
              {settingsTab === "details" && (
                <div className="flex flex-col md:flex-row gap-6">
                  {/* Left Column Avatar */}
                  <div className="flex flex-col items-center md:items-start shrink-0">
                    <div className="h-16 w-16 bg-primary rounded-xl flex items-center justify-center text-white text-lg font-bold">
                      PD
                    </div>
                    <span className="text-[9px] text-muted font-bold uppercase mt-2 block">PROJECT BRAND</span>
                  </div>

                  {/* Form Column */}
                  <div className="flex-1 space-y-4 text-xs">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted uppercase font-bold">Project Code</label>
                        <input
                          type="text"
                          value={projectSettings.code || ""}
                          onChange={(e) => setProjectSettings({ ...projectSettings, code: e.target.value })}
                          className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted uppercase font-bold">Project Name</label>
                        <input
                          type="text"
                          value={projectSettings.name || ""}
                          onChange={(e) => setProjectSettings({ ...projectSettings, name: e.target.value })}
                          className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted uppercase font-bold">Project Stage</label>
                        <select
                          value={projectSettings.stage}
                          onChange={(e) => setProjectSettings({ ...projectSettings, stage: e.target.value })}
                          className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                        >
                          <option value="Ongoing">Ongoing</option>
                          <option value="Planning">Planning</option>
                          <option value="On Hold">On Hold</option>
                          <option value="Completed">Completed</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted uppercase font-bold">Project Category</label>
                        <select
                          value={projectSettings.category}
                          onChange={(e) => setProjectSettings({ ...projectSettings, category: e.target.value })}
                          className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                        >
                          {PROJECT_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                          {projectSettings.category && !(PROJECT_CATEGORIES as readonly string[]).includes(projectSettings.category) && <option value={projectSettings.category}>{projectSettings.category}</option>}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted uppercase font-bold">Start Date</label>
                        <input
                          type="date"
                          value={projectSettings.start_date}
                          onChange={(e) => setProjectSettings({ ...projectSettings, start_date: e.target.value })}
                          className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs font-sans"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted uppercase font-bold">End Date</label>
                        <input
                          type="date"
                          value={projectSettings.end_date}
                          onChange={(e) => setProjectSettings({ ...projectSettings, end_date: e.target.value })}
                          className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs font-sans"
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] text-muted uppercase font-bold">Project Address</label>
                      <textarea
                        value={projectSettings.address}
                        onChange={(e) => setProjectSettings({ ...projectSettings, address: e.target.value })}
                        rows={2}
                        className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs resize-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] text-muted uppercase font-bold">Company Branch</label>
                      <select
                        value={projectSettings.company_branch}
                        onChange={(e) => setProjectSettings({ ...projectSettings, company_branch: e.target.value })}
                        className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                      >
                        <option value="">Select Company Address</option>
                        
                        
                      </select>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted uppercase font-bold">Attendance Radius (meters)</label>
                        <input
                          type="number"
                          value={projectSettings.attendance_radius_meters}
                          onChange={(e) => setProjectSettings({ ...projectSettings, attendance_radius_meters: Number(e.target.value) })}
                          className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted uppercase font-bold">Project Value (₹)</label>
                        <input
                          type="number"
                          value={projectSettings.value}
                          onChange={(e) => setProjectSettings({ ...projectSettings, value: Number(e.target.value) })}
                          className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs font-sans"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted uppercase font-bold">Project Orientation</label>
                        <input
                          type="text"
                          value={projectSettings.orientation}
                          onChange={(e) => setProjectSettings({ ...projectSettings, orientation: e.target.value })}
                          placeholder="e.g. North-Facing"
                          className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] text-muted uppercase font-bold">Project Dimension</label>
                        <input
                          type="text"
                          value={projectSettings.dimension}
                          onChange={(e) => setProjectSettings({ ...projectSettings, dimension: e.target.value })}
                          placeholder="e.g. 50x120"
                          className="w-full bg-input border border-border-custom rounded-lg px-3 py-2 text-foreground focus:outline-none focus:border-primary text-xs"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {settingsTab === "members" && (
                <div className="space-y-4">
                  <div className="flex justify-between items-center">
                    <span className="text-[10px] text-muted font-bold uppercase tracking-wider">Who can mark attendance</span>
                    <Link
                      href={`/c/${companyId}/settings?tab=team`}
                      className="bg-primary hover:bg-primary/95 text-white font-bold text-[10px] px-3 py-1.5 rounded-lg transition-all"
                    >
                      Manage in Settings, Team
                    </Link>
                  </div>
                  <p className="text-[11px] text-muted">
                    Anyone whose role can edit attendance (Supervisor, Site Engineer, Associate HR, Manager, Admin) can mark it.
                    Add people and change roles in Settings, Team.
                  </p>
                   <div className="divide-y divide-border-custom/50 bg-elevated/20 border border-border-custom rounded-xl p-3 text-xs">
                     {teamMembers.length === 0 ? (
                       <EmptyState
                         title="No team members found"
                         description="No team members assigned to this company yet."
                         className="py-4"
                       />
                     ) : (
                       teamMembers.map((m) => (
                         <div key={m.id} className="py-2 flex justify-between">
                           <span className="font-semibold text-foreground">{m.name}</span>
                           <span className="text-muted">{m.role_name || m.priority_type || "—"}</span>
                         </div>
                       ))
                     )}
                   </div>
                </div>
              )}

              {settingsTab === "location" && (
                <div className="space-y-4 text-center py-6">
                  <Icon name="location_pin" className="w-8 h-8 mx-auto text-primary" />
                  <h4 className="text-xs font-bold text-foreground uppercase tracking-wider">Geofence Boundary Map</h4>
                  <p className="text-[10px] text-muted max-w-xs mx-auto leading-relaxed">
                    Geofencing matches GPS punch coordinates to project boundaries within a {projectSettings.attendance_radius_meters}m radius limit.
                  </p>

                  {/* R2-750: this tab used to render a map-looking panel with no
                      way to enter coordinates, while the API had no `location`
                      writer on the path that creates real projects. Every
                      project was null, so the geofence never ran and every punch
                      was stamped GPS-verified without a measurement. */}
                  <div className="text-left max-w-xs mx-auto space-y-1">
                    <label className="block text-[10px] font-bold text-muted uppercase tracking-wider">
                      Site coordinates (latitude, longitude)
                    </label>
                    <input
                      value={projectSettings.location || ""}
                      onChange={(e) => setProjectSettings({ ...projectSettings, location: e.target.value })}
                      placeholder="22.3072,73.1812"
                      className="w-full rounded-md border border-border-custom bg-background px-2 py-1.5 text-xs text-foreground"
                    />
                    <p className="text-[9px] text-muted">
                      Leave empty only if the site has no fixed position. An empty value means
                      punches cannot be measured, so they are recorded as not GPS-verified
                      rather than as verified.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="p-6 border-t border-border-custom flex items-center justify-end gap-3 bg-elevated">
              <button
                onClick={() => setIsSettingsModalOpen(false)}
                className="px-4 py-2 border border-border-custom rounded-lg text-xs font-semibold text-muted hover:text-foreground cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveSettings}
                disabled={isSavingSettings}
                className="px-5 py-2 rounded-lg bg-primary hover:opacity-90 text-xs font-bold text-white transition-all cursor-pointer"
              >
                {isSavingSettings ? "Saving..." : "Save Settings"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}