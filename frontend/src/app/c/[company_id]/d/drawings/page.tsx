"use client";
import Badge, { type BadgeTone } from "@/components/ui/Badge";

import React, { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { useProject } from "@/context/ProjectContext";
import { useParams } from "next/navigation";
import { getApiHost, readErrorDetail, detailToMessage} from "@/lib/api";
import { authHeaders, formatDate } from "@/lib/siteflow";
import Icon, { type IconName } from "@/components/marketing/Icon";

import PageShell from "@/components/layout/PageShell";
import PageHeader from "@/components/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import AuthImage, { apiFileUrl } from "@/components/ui/AuthImage";

type PinCategory = "RFI" | "Clash" | "Observation" | "Approval";
// pending: waiting for a decision. current: the approved sheet site works from.
// superseded: approved earlier, replaced by a later approval. rejected: refused.
type RevStatus = "pending" | "current" | "superseded" | "rejected";
type SheetKind = "image" | "pdf" | "other";

interface RFIPin {
  id: string;
  seq: number;
  x: number;
  y: number;
  category: PinCategory;
  comment: string;
  // Team member who dropped the pin; the name is looked up when shown.
  userId: string | null;
  date: string;
  resolved: boolean;
}

interface Revision {
  id: string;
  version: string;
  fileUrl: string;
  fileName: string;
  fileType: string;
  status: RevStatus;
  approvalStatus: string;
  comments: string;
  date: string;
  pins: RFIPin[];
  approvedById?: string | null;
}

interface Drawing {
  id: string;
  name: string;
  category: string;
  createdAt: string;
  revisions: Revision[];
}

const PIN_META: Record<PinCategory, { bg: string; text: string; ring: string; label: string }> = {
  RFI:         { bg: "bg-warning",   text: "text-black",  ring: "ring-warning/40",   label: "RFI" },
  Clash:       { bg: "bg-danger",     text: "text-white",  ring: "ring-danger/40",     label: "Clash" },
  Observation: { bg: "bg-info",    text: "text-white",  ring: "ring-info/40",    label: "Obs" },
  Approval:    { bg: "bg-success", text: "text-white",  ring: "ring-success/40", label: "Appr" },
};

const REV_META: Record<RevStatus, { label: string; badge: string; dot: string; iconName?: IconName }> = {
  current:    { label: "Current",    badge: "bg-success/10 border-success/20 text-success", dot: "bg-success", iconName: "check" },
  pending:    { label: "Pending",    badge: "bg-info/10 border-info/20 text-info", dot: "bg-info", iconName: "schedule" },
  superseded: { label: "Superseded", badge: "bg-elevated/30 border-border-custom/20 text-muted",         dot: "bg-elevated",   iconName: "schedule" },
  rejected:   { label: "Rejected",   badge: "bg-danger/10 border-danger/20 text-danger", dot: "bg-danger", iconName: "close" },
};

const MAX_UPLOAD_MB = 50;

const revStatusOf = (r: any): RevStatus => {
  if (r.approval_status === "approved") return r.superseded_at ? "superseded" : "current";
  return r.approval_status === "rejected" ? "rejected" : "pending";
};

const mapRevision = (r: any): Revision => ({
  id: r.id,
  version: r.version_code,
  fileUrl: r.file_url,
  fileName: r.file_name || "",
  fileType: r.file_type || "",
  status: revStatusOf(r),
  approvalStatus: r.approval_status || "pending",
  comments: r.comments || "",
  date: r.created_at || "",
  // Pins come oldest first; number them in that order (they all
  // showed "#0" after a reload) and keep the kind the API stored.
  pins: (r.pins || []).map((p: any, i: number) => ({
    id: p.id,
    seq: i + 1,
    x: p.x_coordinate,
    y: p.y_coordinate,
    category: (["RFI", "Clash", "Observation", "Approval"].includes(p.category) ? p.category : "Observation") as PinCategory,
    comment: p.comment,
    userId: p.created_by || null,
    date: p.created_at || "",
    resolved: p.resolved === true,
  })),
  approvedById: r.approved_by || null,
});

// The API sends revisions newest first.
const mapDrawing = (d: any): Drawing => ({
  id: d.id,
  name: d.name,
  category: d.category,
  createdAt: d.created_at || "",
  revisions: (d.revisions || []).map(mapRevision),
});

const defaultRevOf = (d: Drawing) => d.revisions.find((r) => r.status === "current") ?? d.revisions[0];

// A browser can draw pictures and PDFs. CAD files and archives must be downloaded.
const sheetKind = (rev: Revision): SheetKind => {
  const type = rev.fileType.toLowerCase();
  const name = (rev.fileName || rev.fileUrl).toLowerCase();
  if (type.startsWith("image/")) return "image";
  if (type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (type) return "other";
  return /\.(dwg|dxf|zip|rar|7z|docx?|xlsx?|txt|csv)$/.test(name) ? "other" : "image";
};

const fetchSheet = async (url: string): Promise<Blob> => {
  const isApi = url.startsWith("/apis/") || url.startsWith(`${getApiHost()}/apis/`);
  const res = await fetch(isApi ? apiFileUrl(url) : url, isApi ? { headers: authHeaders() } : undefined);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
};

/** A PDF sheet. It needs the login token, so it is fetched and shown from a local copy. */
function PdfSheet({ url, title }: { url: string; title: string }) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let made = "";
    fetchSheet(url)
      .then((blob) => {
        if (cancelled) return;
        made = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
        setSrc(made);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [url]);
  if (src) return <iframe src={src} title={title} className="absolute inset-0 w-full h-full bg-white" />;
  return (
    <div className="absolute inset-0 flex items-center justify-center text-xs text-white/70">
      {failed ? "Could not load this sheet. Try downloading it." : "Loading sheet..."}
    </div>
  );
}

export default function DrawingsPage() {
  const { company_id } = useParams();
  const companyId = (company_id as string) || "demo";
  const { activeProjectId } = useProject();
  const projectId = activeProjectId;
  // Project the page last loaded for; until it matches, show Loading rather than empty.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const drawingsLoading = loadedFor !== projectId;

  const tab = "drawings" as const;
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [activeDrawingId, setActiveDrawingId] = useState<string>("");
  const [activeRevId, setActiveRevId] = useState<string>("");
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [filterCat, setFilterCat] = useState<string>("All");
  const [imgLoaded, setImgLoaded] = useState(false);
  const [isOffline, setIsOffline] = useState(false);

  const [backingUpId, setBackingUpId] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState("");
  const [toastIsError, setToastIsError] = useState(false);

  // Add pin modal
  const [showPinModal, setShowPinModal] = useState(false);
  const [tempXY, setTempXY] = useState({ x: 0, y: 0 });
  const [newPinComment, setNewPinComment] = useState("");
  const [newPinCat, setNewPinCat] = useState<PinCategory>("RFI");
  const [newPinTaggedUserId, setNewPinTaggedUserId] = useState("");
  const [teamMembers, setTeamMembers] = useState<Array<{ id: string; name: string }>>([]);
  const memberName = (id?: string | null) => (id ? teamMembers.find((t) => t.id === id)?.name || "" : "");

  // Add revision modal
  const [showRevModal, setShowRevModal] = useState(false);
  // "drawing" starts a separate drawing; "revision" adds a sheet to the open one.
  const [uploadMode, setUploadMode] = useState<"drawing" | "revision">("drawing");
  const [publishing, setPublishing] = useState(false);
  const [busyRevId, setBusyRevId] = useState<string | null>(null);
  const [placingPin, setPlacingPin] = useState(false);
  const [newRevCode, setNewRevCode] = useState("");
  const [newRevComment, setNewRevComment] = useState("");
  const [newRevFile, setNewRevFile] = useState<File | null>(null);
  const [newDrawingName, setNewDrawingName] = useState("");
  const [newDrawingCategory, setNewDrawingCategory] = useState("2D Layout");

  const canvasRef = useRef<HTMLDivElement>(null);
  // The project on screen now, so a slow answer for an earlier one is dropped.
  const projectRef = useRef(projectId);
  useEffect(() => {
    projectRef.current = projectId;
  }, [projectId]);

  const fetchDrawings = async (keepDrawingId = "") => {
    if (!projectId) return;
    const stale = () => projectRef.current !== projectId;
    try {
      const apiHost = getApiHost();
      if (companyId) {
        fetch(`${apiHost}/apis/v3/crm/team-members/${companyId}`, { headers: authHeaders() })
          .then(r => r.ok ? r.json() : [])
          .then(data => setTeamMembers(data.map((m: any) => ({ id: m.id, name: m.name }))))
          .catch(() => {});
      }
      const res = await fetch(`${apiHost}/apis/v3/drawings?project_id=${projectId}`, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        if (stale()) return;
        const mapped: Drawing[] = data.map(mapDrawing);
        setDrawings(mapped);
        // Keep what is open if it still exists, otherwise open the first drawing.
        const open = mapped.find((d) => d.id === keepDrawingId) ?? mapped[0];
        setActiveDrawingId(open?.id ?? "");
        setActiveRevId((prev) => (open?.revisions.some((r) => r.id === prev) ? prev : (open && defaultRevOf(open)?.id) ?? ""));
        setIsOffline(false);
      } else {
        throw new Error(`HTTP ${res.status}`);
      }
    } catch (err) {
      console.error("Failed to fetch drawings from server", err);
      if (!stale()) setIsOffline(true);
    } finally {
      if (!stale()) setLoadedFor(projectId);
    }
  };

  useEffect(() => {
    // Nothing of the previous project may stay open: a sheet published here
    // would have been filed under that project's drawing.
    setDrawings([]);
    setActiveDrawingId("");
    setActiveRevId("");
    setSelectedPinId(null);
    setPlacingPin(false);
    setShowRevModal(false);
    fetchDrawings();
  }, [projectId]);

  const activeDrawing = drawings.find(d => d.id === activeDrawingId);
  const activeRev = activeDrawing?.revisions.find(r => r.id === activeRevId);
  const currentRev = activeDrawing?.revisions.find(r => r.status === "current");
  const registerActiveRev = currentRev ?? activeDrawing?.revisions[0];
  const isEditable = activeRev?.status === "current";
  const activeKind: SheetKind = activeRev ? sheetKind(activeRev) : "image";
  // A PDF needs its own clicks for scrolling, so pins there are placed on request.
  const canClickPin = isEditable && (activeKind !== "pdf" || placingPin);

  const visiblePins = (activeRev?.pins ?? []).filter(p => filterCat === "All" || p.category === filterCat);
  const openCount = (activeRev?.pins ?? []).filter(p => !p.resolved).length;

  const getNextRevCode = () => {
    if (!activeDrawing) return "V1";
    const nums = activeDrawing.revisions.map((r) => parseInt(r.version.replace(/\D/g, "")) || 0);
    return `V${Math.max(0, ...nums) + 1}`;
  };

  const openUpload = (mode: "drawing" | "revision") => {
    setUploadMode(mode);
    setNewRevCode(mode === "revision" ? getNextRevCode() : "V1");
    setNewRevComment("");
    setNewRevFile(null);
    setNewDrawingName("");
    setNewDrawingCategory("2D Layout");
    setShowRevModal(true);
  };

  const showToast = (message: string, isError = false) => {
    setToastIsError(isError);
    setToastMessage(message);
    setTimeout(() => setToastMessage(""), isError ? 6000 : 3500);
  };

  const handleSelectDrawing = (id: string) => {
    const d = drawings.find(x => x.id === id);
    if (!d) return;
    setActiveDrawingId(id);
    setActiveRevId(defaultRevOf(d)?.id ?? "");
    setSelectedPinId(null);
    setPlacingPin(false);
    setImgLoaded(false);
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!canvasRef.current || !canClickPin) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    const y = ((e.clientY - rect.top) / rect.height) * 100;
    setTempXY({ x, y });
    setPlacingPin(false);
    setNewPinComment("");
    setNewPinCat("RFI");
    setShowPinModal(true);
  };

  const handleAddPin = async () => {
    if (!newPinComment.trim() || !activeRev) return;
    const nextSeq = (activeRev.pins.reduce((m, p) => Math.max(m, p.seq), 0)) + 1;

    try {
      const apiHost = getApiHost();
      // R2-435: created_by is derived server-side from the authenticated
      // caller, so the body carries geometry, text, and optional tagged user.
      const res = await fetch(`${apiHost}/apis/v3/drawings/revisions/${activeRev.id}/pins`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({
          x_coordinate: tempXY.x,
          y_coordinate: tempXY.y,
          comment: newPinComment,
          tagged_user_id: newPinTaggedUserId || null,
          category: newPinCat,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const saved = await res.json();
      const pinData = {
        id: saved.id, seq: nextSeq,
        x: tempXY.x, y: tempXY.y,
        category: (saved.category || newPinCat) as PinCategory, comment: newPinComment,
        userId: saved.created_by || null, date: saved.created_at || new Date().toISOString(),
        resolved: false,
      };
      setDrawings(prev => prev.map(d => d.id !== activeDrawingId ? d : {
        ...d,
        revisions: d.revisions.map(r => r.id !== activeRevId ? r : { ...r, pins: [...r.pins, pinData] })
      }));
      setShowPinModal(false);
      setNewPinTaggedUserId("");
    } catch (err) {
      console.error("Failed to save pin", err);
      alert("Failed to save pin. Your change was not saved.");
    }
  };

  const handleToggleResolved = async (pinId: string) => {
    const pin = activeRev?.pins.find(p => p.id === pinId);
    if (!pin) return;
    const next = !pin.resolved;
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/apis/v3/drawings/pins/${pinId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({ resolved: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDrawings(prev => prev.map(d => d.id !== activeDrawingId ? d : {
        ...d,
        revisions: d.revisions.map(r => r.id !== activeRevId ? r : {
          ...r, pins: r.pins.map(p => p.id === pinId ? { ...p, resolved: next } : p)
        })
      }));
    } catch (err) {
      console.error("Failed to update pin resolution", err);
      alert("Failed to update pin. Your change was not saved.");
    }
  };

  const fileIdOf = (url: string) => (url.match(/\/files\/file\/([0-9a-fA-F-]{36})/) || [])[1] || "";
  const handleBackupFileToDrive = async (fileId: string, busyKey: string, fileType: "project" | "company" = "project") => {
    if (!companyId) return;
    if (!fileId) {
      setToastIsError(true);
      setToastMessage("This revision has no stored sheet to back up.");
      setTimeout(() => setToastMessage(""), 4000);
      return;
    }
    setBackingUpId(busyKey);
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/integrations/google-drive/companies/${companyId}/backup-file/${fileId}?file_type=${fileType}`, {
        method: "POST",
        headers: authHeaders(),
      });
      if (res.ok) {
        setToastIsError(false);
        setToastMessage("Backed up to Google Drive.");
        setTimeout(() => setToastMessage(""), 3500);
      } else {
        const err = await readErrorDetail(res);
        setToastIsError(true);
        setToastMessage(err || "Could not back up to Google Drive. Check that Google Drive is connected in Settings.");
        setTimeout(() => setToastMessage(""), 5000);
      }
    } catch (e) {
      console.error("Backup to Google Drive error", e);
      setToastIsError(true);
      setToastMessage("Could not back up to Google Drive. Check your connection.");
      setTimeout(() => setToastMessage(""), 5000);
    } finally {
      setBackingUpId(null);
    }
  };

  const handlePublishRevision = async () => {
    const isNew = uploadMode === "drawing";
    const targetId = activeDrawing?.id;
    if (publishing || !newRevCode.trim() || !newRevFile || !projectId) return;
    if (isNew ? !newDrawingName.trim() : !targetId) return;
    if (newRevFile.size > MAX_UPLOAD_MB * 1024 * 1024) {
      alert(`This file is ${(newRevFile.size / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_UPLOAD_MB} MB.`);
      return;
    }
    const code = newRevCode.trim().toUpperCase();
    // Say so before uploading a large file only to have it refused.
    if (!isNew && activeDrawing?.revisions.some((r) => r.version.toUpperCase() === code)) {
      alert(`${code} already exists for this drawing. Use a different version code.`);
      return;
    }

    setPublishing(true);
    try {
      const apiHost = getApiHost();
      // R2-464: upload the actual sheet first, so the revision the server
      // stores points at its own file instead of reusing an older revision's.
      const fd = new FormData();
      fd.append("project_id", String(projectId));
      fd.append("file", newRevFile);
      const upRes = await fetch(`${apiHost}/apis/v3/files/upload`, {
        method: "POST",
        headers: authHeaders() || {},
        body: fd,
      });
      if (!upRes.ok) {
        const err = await upRes.json().catch(() => ({}));
        alert(`Failed to upload drawing file: ${detailToMessage(err.detail, `HTTP ${upRes.status}`)}`);
        return;
      }
      const up = await upRes.json();
      const sheet = {
        version_code: code,
        file_url: `/apis/v3/files/file/${up.id}`,
        comments: newRevComment.trim() || null,
      };

      // Creating a drawing stores this file as its first revision. Posting the
      // same file again as a revision is refused, which failed every first upload.
      const res = await fetch(isNew ? `${apiHost}/apis/v3/drawings` : `${apiHost}/apis/v3/drawings/${targetId}/revisions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify(isNew
          ? { project_id: projectId, name: newDrawingName.trim(), category: newDrawingCategory, ...sheet }
          : sheet),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        alert(`Failed to publish ${isNew ? "drawing" : "revision"}: ${detailToMessage(err.detail, `HTTP ${res.status}`)}`);
        return;
      }

      // R2-464 + R2-465: mirror what the server stored, never a local guess.
      const saved = await res.json();
      if (projectRef.current !== projectId) return;
      if (isNew) {
        const drawing = mapDrawing(saved);
        setDrawings(prev => [...prev, drawing]);
        setActiveDrawingId(drawing.id);
        setActiveRevId(defaultRevOf(drawing)?.id ?? "");
      } else {
        // A pending upload does not dethrone the approved sheet; superseding
        // happens server-side when the new revision is approved (R2-365).
        const rev = mapRevision(saved);
        setDrawings(prev => prev.map(d => d.id !== targetId ? d : { ...d, revisions: [rev, ...d.revisions] }));
        setActiveRevId(rev.id);
      }
      setSelectedPinId(null);
      setPlacingPin(false);
      setImgLoaded(false);
      setShowRevModal(false);
      showToast(isNew ? "Drawing uploaded. It is pending approval." : `${code} uploaded. It is pending approval.`);
    } catch (e) {
      console.error("Failed to publish drawing", e);
      alert("Could not reach the server. Check the drawings list before trying again.");
    } finally {
      setPublishing(false);
    }
  };

  const handleDecision = async (rev: Revision, decision: "approved" | "rejected") => {
    // An approval is final, so ask first.
    if (decision === "approved" && !window.confirm(`Approve ${rev.version}? It becomes the current sheet. An approval cannot be undone; a later revision can replace it.`)) return;
    if (decision === "rejected" && !window.confirm(`Reject ${rev.version}?`)) return;
    setBusyRevId(rev.id);
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/drawings/revisions/${rev.id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(authHeaders() || {}) },
        body: JSON.stringify({ approval_status: decision }),
      });
      if (!res.ok) {
        showToast((await readErrorDetail(res)) || "Could not save the decision.", true);
        return;
      }
      showToast(decision === "approved" ? `${rev.version} is now the current sheet.` : `${rev.version} rejected.`);
      // Approving one sheet supersedes another, so read both back.
      await fetchDrawings(activeDrawingId);
    } catch (err) {
      console.error("Drawing decision error:", err);
      showToast("Could not reach the server. The decision was not saved.", true);
    } finally {
      setBusyRevId(null);
    }
  };

  const handleDownload = async (rev: Revision) => {
    try {
      const url = URL.createObjectURL(await fetchSheet(rev.fileUrl));
      const a = document.createElement("a");
      a.href = url;
      a.download = rev.fileName || `${activeDrawing?.name || "drawing"}-${rev.version}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      console.error("Drawing download error", e);
      showToast("Could not download this sheet.", true);
    }
  };

  const handleDeleteDrawing = async () => {
    if (!activeDrawing) return;
    const n = activeDrawing.revisions.length;
    const pins = activeDrawing.revisions.reduce((sum, r) => sum + r.pins.length, 0);
    if (!window.confirm(`Delete "${activeDrawing.name}" (created ${formatDate(activeDrawing.createdAt)}) with its ${n} ${n === 1 ? "revision" : "revisions"} and ${pins} ${pins === 1 ? "pin" : "pins"}? This cannot be undone.`)) return;
    try {
      const res = await fetch(`${getApiHost()}/apis/v3/drawings/${activeDrawing.id}`, { method: "DELETE", headers: authHeaders() });
      if (!res.ok) {
        showToast((await readErrorDetail(res)) || "Could not delete this drawing.", true);
        return;
      }
      setSelectedPinId(null);
      setImgLoaded(false);
      showToast("Drawing deleted.");
      await fetchDrawings();
    } catch (e) {
      console.error("Drawing delete error", e);
      showToast("Could not reach the server. The drawing was not deleted.", true);
    }
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <PageHeader
        title="Blueprint & RFI System"
        subtitle="Versioned drawings · Revision locking · RFI pin overlay"
      >
        {/* The project's documents live in its Files tab. This page used to
            carry its own "Project Files" tab that always said no files were
            found, whatever had been uploaded. */}
        {projectId && (
          <Link
            href={`/c/${companyId}/p/${projectId}/files`}
            className="px-3.5 py-1.5 bg-elevated text-muted text-xs font-bold rounded-lg border border-border-custom hover:text-foreground transition-all inline-flex items-center gap-1.5"
          >
            <Icon name="folder" className="w-3.5 h-3.5" />
            Project files
          </Link>
        )}
        {projectId && activeDrawing && (
          <button onClick={() => openUpload("revision")}
            className="px-3.5 py-1.5 bg-elevated text-foreground text-xs font-bold rounded-lg border border-border-custom hover:opacity-90 transition-all cursor-pointer inline-flex items-center gap-1.5">
            <Icon name="arrow_up" className="w-3.5 h-3.5" />
            Upload New Revision
          </button>
        )}
        {projectId && (
          <button onClick={() => openUpload("drawing")}
            className="px-3.5 py-1.5 bg-primary text-white text-xs font-bold rounded-lg hover:opacity-90 transition-all cursor-pointer inline-flex items-center gap-1.5">
            <Icon name="add" className="w-3.5 h-3.5" />
            New Drawing
          </button>
        )}
      </PageHeader>

      {toastMessage && (
        <div className={`mx-6 mt-4 p-3 border text-xs rounded-lg font-semibold flex items-center justify-between ${toastIsError ? "bg-danger/10 border-danger/20 text-danger" : "bg-success/10 border-success/20 text-success"}`}>
          <span>{toastMessage}</span>
          <button onClick={() => setToastMessage("")}><Icon name="close" className="w-4 h-4" /></button>
        </div>
      )}

      {isOffline && (
        <div className="fixed top-4 right-4 z-50 p-4 bg-warning/10 border border-warning/20 text-warning rounded-lg text-xs max-w-md">
          Could not load drawings from the server. Retry once the connection is restored.
        </div>
      )}

      {/* ── Main ── */}
      <div className="flex-1 overflow-y-auto">
        <PageShell width="wide">

        {/* Content */}
        <div className={tab === "drawings" && activeDrawing ? "h-[calc(100vh-11rem)] min-h-[480px] overflow-hidden" : "flex-1 overflow-hidden"}>
          {/* ── DRAWINGS TAB ── */}
          {tab === "drawings" && activeDrawing && (
            <div className="flex h-full">
              {/* Canvas column */}
              <div className="flex-1 flex flex-col p-4 gap-3 min-w-0 overflow-hidden">
                {/* Drawing header bar */}
                <div className="flex items-center justify-between bg-input border border-border-custom rounded-md px-4 py-2.5 text-xs shrink-0">
                  <div>
                    {drawings.length > 1 ? (
                      <select
                        value={activeDrawing.id}
                        onChange={(e) => handleSelectDrawing(e.target.value)}
                        aria-label="Choose drawing"
                        className="font-bold text-foreground text-sm bg-transparent border-0 p-0 pr-6 focus:outline-none cursor-pointer max-w-full"
                      >
                        {drawings.map((d) => (
                          <option key={d.id} value={d.id} className="bg-card">
                            {/* Two drawings can share a name; the date tells them apart. */}
                            {drawings.filter((o) => o.name === d.name).length > 1
                              ? `${d.name} (${new Date(d.createdAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })})`
                              : d.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="font-bold text-foreground text-sm">{activeDrawing.name}</div>
                    )}
                    <div className="text-[10px] text-muted mt-0.5">{activeDrawing.category} · Active: {registerActiveRev?.version ?? "—"} · {registerActiveRev?.date ? formatDate(registerActiveRev.date) : "—"} · {registerActiveRev?.approvalStatus === "approved" ? "Approved" : registerActiveRev?.approvalStatus === "rejected" ? "Rejected" : "Pending"}</div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {openCount > 0 && (
                      <Badge tone="warning" className="font-bold whitespace-nowrap">{openCount} Open {openCount === 1 ? "Item" : "Items"}</Badge>
                    )}
                    {activeKind === "pdf" && isEditable && (
                      <button onClick={() => setPlacingPin((v) => !v)}
                        className="px-2 py-0.5 text-[10px] font-bold rounded border border-border-custom text-foreground hover:bg-elevated cursor-pointer">
                        {placingPin ? "Cancel pin" : "Add pin"}
                      </button>
                    )}
                    <button onClick={handleDeleteDrawing} title="Delete drawing" aria-label="Delete drawing"
                      className="p-1 text-muted hover:text-danger cursor-pointer">
                      <Icon name="trash" className="w-3.5 h-3.5" />
                    </button>
                    {/* Filter pills */}
                    <div className="flex flex-wrap gap-1">
                      {["All", "RFI", "Clash", "Observation", "Approval"].map(cat => (
                        <button key={cat} onClick={() => setFilterCat(cat)}
                          className={`px-2 py-0.5 text-[9px] font-bold rounded transition-all ${filterCat === cat ? "bg-primary text-white" : "bg-white/5 text-muted hover:text-foreground"}`}>
                          {cat}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Canvas */}
                <div ref={canvasRef} onClick={handleCanvasClick}
                  className={`flex-1 relative rounded-md border border-border-custom bg-black overflow-hidden min-h-0 ${canClickPin ? "cursor-crosshair" : "cursor-default"}`}>
                  {/* Drawing image */}
                  {activeRev?.fileUrl && activeKind === "image" && (
                    // Sheets are stored as API paths that need the login token; a
                    // plain <img> asked the website for them and showed nothing.
                    <AuthImage key={activeRev.id} src={activeRev.fileUrl} alt={activeDrawing.name}
                      onLoad={() => setImgLoaded(true)}
                      className={`absolute inset-0 w-full h-full object-contain transition-opacity duration-500 ${imgLoaded ? "opacity-100" : "opacity-0"}`} />
                  )}

                  {activeRev?.fileUrl && activeKind === "pdf" && (
                    <PdfSheet key={activeRev.id} url={activeRev.fileUrl} title={activeDrawing.name} />
                  )}
                  {activeKind === "pdf" && placingPin && (
                    <div className="absolute inset-0 z-10 bg-primary/10 cursor-crosshair" />
                  )}
                  {activeRev && activeKind === "other" && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-white">
                      <Icon name="blueprint" className="w-10 h-10 opacity-60" />
                      <div className="text-sm font-bold break-all">{activeRev.fileName || activeDrawing.name}</div>
                      <div className="text-xs text-white/70 max-w-sm">
                        This type of file cannot be shown in the browser. Download it to open in AutoCAD, or upload a PDF or image to view it here.
                      </div>
                      <button onClick={(e) => { e.stopPropagation(); handleDownload(activeRev); }}
                        className="relative z-10 px-4 py-2 bg-primary text-white text-xs font-bold rounded-md hover:opacity-90 cursor-pointer">
                        Download file
                      </button>
                    </div>
                  )}

                  {/* Blueprint grid overlay */}
                  {activeKind !== "pdf" && <div className="absolute inset-0 pointer-events-none"
                    style={{ backgroundImage: "linear-gradient(var(--border-custom) 1px, transparent 1px), linear-gradient(90deg, var(--border-custom) 1px, transparent 1px)", backgroundSize: "40px 40px" }} />}

                  {/* SUPERSEDED / REJECTED watermark */}
                  {activeRev && (activeRev.status === "superseded" || activeRev.status === "rejected") && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none">
                      <div className={`text-5xl font-black uppercase tracking-[0.5em] rotate-[-28deg] ${activeRev.status === "rejected" ? "text-danger/30" : "text-muted/15"}`}>
                        {REV_META[activeRev.status].label}
                      </div>
                    </div>
                  )}


                  {/* Hint */}
                  {canClickPin && visiblePins.length === 0 && (
                    <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-[10px] text-muted bg-black/70 backdrop-blur-sm px-3 py-1.5 rounded-full pointer-events-none whitespace-nowrap">
                      Click on drawing to drop an RFI / Clash / Observation pin
                    </div>
                  )}
                  {activeRev && !isEditable && (
                    <div className="absolute top-3 left-3 text-[10px] text-muted bg-black/60 px-2.5 py-1 rounded-full pointer-events-none">
                      {activeRev.version} ({REV_META[activeRev.status].label}): {activeRev.status === "pending" ? "approve it to add pins" : "pins go on the current sheet"}
                    </div>
                  )}

                  {/* RFI Pins */}
                  {visiblePins.map(pin => {
                    const m = PIN_META[pin.category];
                    const isActive = selectedPinId === pin.id;
                    return (
                      <button key={pin.id}
                        onClick={e => { e.stopPropagation(); setSelectedPinId(isActive ? null : pin.id); }}
                        title={`${pin.category} #${pin.seq}: ${pin.comment}`}
                        className={`absolute z-10 flex items-center justify-center font-extrabold text-[11px] rounded-full border-2 border-white shadow-xl transition-all transform -translate-x-1/2 -translate-y-1/2 ${m.bg} ${m.text} ${isActive ? `w-10 h-10 ring-4 ${m.ring} scale-110` : "w-6 h-6"} ${pin.resolved ? "opacity-30" : ""}`}
                        style={{ left: `${pin.x}%`, top: `${pin.y}%` }}>
                        {pin.seq}
                      </button>
                    );
                  })}
                </div>

                {/* Selected pin detail */}
                {selectedPinId && (() => {
                  const pin = activeRev?.pins.find(p => p.id === selectedPinId);
                  if (!pin) return null;
                  const m = PIN_META[pin.category];
                  return (
                    <div className="shrink-0 bg-input border border-border-custom rounded-md p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Badge tone={pin.category === "RFI" ? "warning" : pin.category === "Clash" ? "danger" : pin.category === "Observation" ? "info" : "success"} className="font-bold">{pin.category} #{pin.seq}</Badge>
                          {pin.resolved && <span className="text-[9px] text-success font-bold bg-success/10 px-1.5 py-0.5 rounded inline-flex items-center gap-1"><Icon name="check" className="w-3 h-3" /> Resolved</span>}
                        </div>
                        <div className="flex items-center gap-2">
                          <button onClick={() => handleToggleResolved(pin.id)}
                            className={`text-[10px] px-2.5 py-1 font-bold rounded-lg border transition-all inline-flex items-center gap-1 cursor-pointer ${pin.resolved ? "bg-elevated/30 border-border-custom/20 text-muted hover:border-border-custom" : "bg-success/10 border-success/20 text-success hover:bg-success/10"}`}>
                            {pin.resolved ? "Re-open" : <><Icon name="check" className="w-3 h-3" /> Mark Resolved</>}
                          </button>
                          <button onClick={() => setSelectedPinId(null)} className="text-muted hover:text-foreground p-1 cursor-pointer"><Icon name="close" className="w-4 h-4" /></button>
                        </div>
                      </div>
                      <p className="text-foreground leading-relaxed">{pin.comment}</p>
                      <div className="text-[10px] text-muted">Logged by {memberName(pin.userId) || "a team member"} · {formatDate(pin.date)}</div>
                    </div>
                  );
                })()}
              </div>

              {/* ── Revision History Panel ── */}
              <div className="w-72 shrink-0 border-l border-border-custom bg-card flex flex-col overflow-hidden">
                <div className="px-4 py-3 border-b border-border-custom">
                  <div className="text-[10px] font-bold text-muted uppercase tracking-wider">Revision History</div>
                  <div className="text-[9px] text-muted mt-0.5">{activeDrawing.revisions.length} revisions · Click to compare</div>
                </div>

                <div className="flex-1 overflow-y-auto p-3 space-y-0">
                  {activeDrawing.revisions.map((rev, idx) => {
                    const m = REV_META[rev.status];
                    const isActive = rev.id === activeRevId;
                    const revOpenPins = rev.pins.filter(p => !p.resolved).length;
                    return (
                      <div key={rev.id} className="relative pl-6">
                        {idx < activeDrawing.revisions.length - 1 && (
                          <div className="absolute left-[9px] top-5 bottom-0 w-px bg-white/5" />
                        )}
                        <div className={`absolute left-1.5 top-3.5 h-3 w-3 rounded-full border-2 transition-all ${isActive ? "bg-primary border-primary" : `${m.dot} border-border-custom`}`} />
                        <div className={`mb-2 rounded-md p-3 border transition-all ${isActive ? "bg-elevated text-foreground font-semibold border-border-custom" : "border-transparent hover:bg-elevated"}`}>
                          <button onClick={() => { if (rev.id === activeRevId) return; setActiveRevId(rev.id); setSelectedPinId(null); setPlacingPin(false); setImgLoaded(false); }} className="w-full text-left">
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-xs font-extrabold text-foreground">{rev.version}</span>
                              <span className={`text-[8px] px-1.5 py-0.5 rounded border font-bold inline-flex items-center gap-1 ${m.badge}`}>
                                {m.iconName && <Icon name={m.iconName} className="w-2.5 h-2.5" />} {m.label}
                              </span>
                            </div>
                            <div className="text-[10px] text-muted line-clamp-2">{rev.comments}</div>
                            <div className="text-[9px] text-muted mt-1">{formatDate(rev.date)} · {rev.approvalStatus === "approved" ? "Approved" : rev.approvalStatus === "rejected" ? "Rejected" : "Pending"}</div>
                            {rev.pins.length > 0 && (
                              <div className="flex items-center gap-2 mt-1 text-[9px]">
                                <span className="text-muted">{rev.pins.length} {rev.pins.length === 1 ? "pin" : "pins"}</span>
                                {revOpenPins > 0 && <span className="text-warning font-bold">{revOpenPins} open</span>}
                              </div>
                            )}
                            {rev.approvedById && memberName(rev.approvedById) && <div className="text-[9px] text-success mt-0.5">Approved by {memberName(rev.approvedById)}</div>}
                          </button>
                          {/* Approve / Reject. This was one "Lock" button, which
                              quietly approved the sheet while saying it was locked. */}
                          {rev.status !== "current" && (
                            <div className="mt-2 flex gap-1.5">
                              <button onClick={() => handleDecision(rev, "approved")} disabled={busyRevId === rev.id}
                                className="flex-1 text-[9px] font-bold px-2 py-1 rounded border border-success/20 bg-success/10 text-success inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50">
                                <Icon name="check" className="w-3 h-3" /> {rev.status === "superseded" ? "Make current again" : "Approve"}
                              </button>
                              {rev.status === "pending" && (
                                <button onClick={() => handleDecision(rev, "rejected")} disabled={busyRevId === rev.id}
                                  className="flex-1 text-[9px] font-bold px-2 py-1 rounded border border-danger/20 bg-danger/10 text-danger inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50">
                                  <Icon name="close" className="w-3 h-3" /> Reject
                                </button>
                              )}
                            </div>
                          )}
                          <button type="button" onClick={() => handleDownload(rev)}
                            className="mt-1.5 w-full text-[9px] font-bold px-2 py-1 rounded border border-border-custom bg-elevated/30 hover:bg-card text-foreground transition-all flex items-center justify-center gap-1.5 cursor-pointer">
                            <Icon name="arrow_down" className="w-3 h-3 text-primary" />
                            Download
                          </button>
                          {/* Backup to Google Drive */}
                          <button
                            type="button"
                            // The backup copies the stored sheet, so it needs the
                            // file's id; it used to send the revision id, which
                            // the backup could never find.
                            onClick={() => handleBackupFileToDrive(fileIdOf(rev.fileUrl), rev.id)}
                            disabled={backingUpId === rev.id}
                            className="mt-1.5 w-full text-[9px] font-bold px-2 py-1 rounded border border-border-custom bg-elevated/30 hover:bg-card text-foreground transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                            title="Backup drawing revision to company Google Drive"
                          >
                            <Icon name="cloud_drive" className="w-3 h-3 text-primary" />
                            {backingUpId === rev.id ? "Backing up..." : "Backup to Drive"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Open items quick list */}
                {activeRev && activeRev.pins.filter(p => !p.resolved).length > 0 && (
                  <div className="border-t border-border-custom p-3">
                    <div className="text-[9px] font-bold text-muted uppercase tracking-wider mb-2">Open Items</div>
                    <div className="space-y-1.5 max-h-40 overflow-y-auto">
                      {activeRev.pins.filter(p => !p.resolved).map(pin => {
                        const m = PIN_META[pin.category];
                        return (
                          <button key={pin.id} onClick={() => setSelectedPinId(pin.id)}
                            className="w-full text-left p-2 rounded-lg bg-input hover:bg-elevated border border-border-custom transition-all">
                            <div className="flex items-center gap-1.5 mb-0.5">
                              <Badge tone={pin.category === "RFI" ? "warning" : pin.category === "Clash" ? "danger" : pin.category === "Observation" ? "info" : "success"} className="font-bold">{pin.category} #{pin.seq}</Badge>
                            </div>
                            <p className="text-[10px] text-muted line-clamp-1">{pin.comment}</p>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "drawings" && !activeDrawing && drawingsLoading && (
            <div className="flex-1 flex items-center justify-center p-8 text-muted text-sm">Loading drawings...</div>
          )}

          {tab === "drawings" && !activeDrawing && !drawingsLoading && (
            <div className="flex-1 flex items-center justify-center p-8">
              <EmptyState
                title="No drawings found"
                description="Upload architectural, structural, and MEP blueprint sheets for this project."
                action={{ label: "New Drawing", onClick: () => openUpload("drawing") }}
              />
            </div>
          )}

        </div>
        </PageShell>
      </div>

      {/* ── Add RFI Pin Modal ── */}
      {showPinModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-background border border-border-custom rounded-lg w-full max-w-sm shadow-2xl p-5 space-y-4 text-xs">
            <div className="flex justify-between items-start border-b border-border-custom pb-3">
              <div>
                <div className="text-sm font-extrabold text-foreground">Drop Pin on Drawing</div>
                <div className="text-[10px] text-muted mt-0.5">Position: {tempXY.x.toFixed(1)}% × {tempXY.y.toFixed(1)}%</div>
              </div>
              <button onClick={() => setShowPinModal(false)} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
            </div>
            <div>
              <div className="text-muted mb-1.5">Pin Category</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                {(["RFI", "Clash", "Observation", "Approval"] as PinCategory[]).map(cat => {
                  const m = PIN_META[cat];
                  return (
                    <button key={cat} onClick={() => setNewPinCat(cat)}
                      className={`py-2 px-3 rounded-lg font-bold text-[10px] border transition-all ${newPinCat === cat ? `${m.bg} ${m.text} border-white/20` : "bg-white/5 text-muted border-border-custom hover:text-foreground"}`}>
                      {cat}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <div className="text-muted mb-1">Description / Query</div>
              <textarea rows={3} autoFocus value={newPinComment} onChange={e => setNewPinComment(e.target.value)}
                className="w-full bg-input border border-border-custom rounded-lg p-2.5 text-foreground resize-none text-xs"
                placeholder="Describe the issue, clash, or observation clearly..." />
            </div>
            <div>
              <div className="text-muted mb-1">Assign / Tag Team Member (Optional)</div>
              <select
                value={newPinTaggedUserId}
                onChange={e => setNewPinTaggedUserId(e.target.value)}
                className="w-full bg-input border border-border-custom rounded-lg p-2 text-foreground text-xs"
              >
                <option value="">Unassigned / General Observation</option>
                {teamMembers.map(t => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </div>
            <div className="flex gap-2 justify-end border-t border-border-custom pt-3">
              <button onClick={() => setShowPinModal(false)} className="px-4 py-2 bg-elevated text-muted hover:text-foreground rounded-md text-xs">Cancel</button>
              <button onClick={handleAddPin} disabled={!newPinComment.trim()}
                className="px-5 py-2 bg-primary text-white font-bold rounded-md text-xs hover:opacity-90 disabled:opacity-40 transition-all">
                Place Pin
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Upload Revision Modal ── */}
      {showRevModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-background border border-border-custom rounded-lg w-full max-w-md shadow-2xl p-5 space-y-4 text-xs">
            <div className="flex justify-between items-start border-b border-border-custom pb-3">
              <div>
                <div className="text-sm font-extrabold text-foreground">{uploadMode === "drawing" ? "New Drawing" : "Upload New Revision"}</div>
                <div className="text-[10px] text-muted mt-0.5">{uploadMode === "revision" ? `${activeDrawing?.name ?? ""}: issued as Pending; approving it supersedes the current sheet` : "Adds a separate drawing to this project"}</div>
              </div>
              <button disabled={publishing} onClick={() => setShowRevModal(false)} className="text-muted hover:text-foreground cursor-pointer"><Icon name="close" className="w-5 h-5" /></button>
            </div>
            {/* State transition preview */}
            {uploadMode === "revision" && activeDrawing && (
            <div className="bg-input border border-border-custom rounded-md p-3 space-y-1.5">
              <div className="text-[9px] uppercase tracking-wider text-muted mb-2">What will happen</div>
              {activeDrawing?.revisions.slice(0, 3).map(r => (
                <div key={r.id} className="flex items-center gap-2 text-[10px]">
                  <span className="text-muted font-bold w-6 shrink-0">{r.version}</span>
                  <Icon name="arrow_forward" className="w-3 h-3 text-muted" />
                  <span className={`px-1.5 py-0.5 rounded text-[8px] font-bold border ${r.status === "current" ? "bg-warning/10 border-warning/20 text-warning" : REV_META[r.status].badge}`}>
                    {r.status === "current" ? "Superseded on approval" : REV_META[r.status].label}
                  </span>
                </div>
              ))}
              <div className="flex items-center gap-2 text-[10px] border-t border-border-custom pt-1.5">
                <span className="text-foreground font-bold w-6 shrink-0">{newRevCode}</span>
                <Icon name="arrow_forward" className="w-3 h-3 text-muted" />
                <span className="px-1.5 py-0.5 rounded text-[8px] font-bold border bg-info/10 border-info/20 text-info">Pending approval</span>
              </div>
            </div>
            )}
            {uploadMode === "drawing" && (
              <div className="space-y-3">
                <div>
                  <div className="text-muted mb-1">Drawing Name</div>
                  <input type="text" value={newDrawingName} onChange={e => setNewDrawingName(e.target.value)}
                    className="w-full bg-input border border-border-custom rounded-lg p-2.5 text-foreground font-sans font-bold" />
                </div>
                <div>
                  <div className="text-muted mb-1">Category</div>
                  <select value={newDrawingCategory} onChange={e => setNewDrawingCategory(e.target.value)}
                    className="w-full bg-input border border-border-custom rounded-lg p-2.5 text-foreground font-sans">
                    {["2D Layout", "3D Layout", "Production File"].map(c => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}
            <div>
              <div className="text-muted mb-1">Drawing File</div>
              <input type="file" onChange={e => setNewRevFile(e.target.files?.[0] ?? null)}
                className="w-full bg-input border border-border-custom rounded-lg p-2.5 text-foreground text-xs file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:bg-primary/10 file:text-primary file:text-xs file:font-bold" />
              {!newRevFile && (
                <div className="text-[10px] text-muted mt-1">Required, up to {MAX_UPLOAD_MB} MB. PDFs and images can be viewed here; DWG files can be stored and downloaded.</div>
              )}
            </div>
            <div>
              <div className="text-muted mb-1">Version Code</div>
              <input type="text" maxLength={20} placeholder="V1" value={newRevCode} onChange={e => setNewRevCode(e.target.value)}
                className="w-full bg-input border border-border-custom rounded-lg p-2.5 text-foreground font-sans font-bold" />
            </div>
            <div>
              <div className="text-muted mb-1">Release Notes</div>
              <textarea rows={3} value={newRevComment} onChange={e => setNewRevComment(e.target.value)}
                className="w-full bg-input border border-border-custom rounded-lg p-2.5 text-foreground resize-none"
                placeholder="Incorporated RFI comments, updated column grid..." />
            </div>
            <div className="flex gap-2 justify-end border-t border-border-custom pt-3">
              <button disabled={publishing} onClick={() => setShowRevModal(false)} className="px-4 py-2 bg-elevated text-muted hover:text-foreground rounded-md">Cancel</button>
              <button onClick={handlePublishRevision} disabled={publishing || !newRevCode.trim() || !newRevFile || (uploadMode === "drawing" && !newDrawingName.trim())}
                className="px-5 py-2 bg-primary text-white font-bold rounded-md hover:opacity-90 disabled:opacity-40 transition-all">
                {publishing ? "Uploading..." : `Publish ${newRevCode}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}