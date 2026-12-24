"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Badge, { type BadgeTone } from "@/components/ui/Badge";
import { readErrorDetail } from "@/lib/api";
import { authHeaders, formatDate, getApi, resolveCompanyId, todayLocalISO } from "@/lib/siteflow";

type Punch = {
  day: string;
  status: string;
  punch_in: string | null;
  punch_out: string | null;
  hours_worked: number | null;
  at_site: boolean;
  distance_from_site_m: number | null;
  marked_by_site_team: boolean;
};
type Leave = {
  id: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  days_count: number;
  status: string;
  reason: string | null;
};
type Page = {
  company_name: string;
  linked: boolean;
  message: string | null;
  name: string | null;
  designation: string | null;
  site_name: string | null;
  can_punch: "in" | "out" | null;
  today: Punch | null;
  month: string;
  attendance: Punch[];
  leaves: Leave[];
  leave_balances: { leave_type: string; entitled: number; used: number; left: number }[];
};

const LEAVE_TONE: Record<string, BadgeTone> = { Approved: "success", Pending: "warning", Rejected: "danger" };
const LEAVE_WORDS: Record<string, string> = { Pending: "Waiting for approval" };
const NO_SERVER = "Could not reach SiteFlow. Check your internet and try again.";

const clock = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "";

const statusTone = (status: string): BadgeTone =>
  status === "Present" ? "success" : status === "Absent" ? "danger" : status.startsWith("Present") ? "warning" : "info";

const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};

const whereAmI = () =>
  new Promise<{ lat: number; lng: number }>((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("This phone cannot share its location, so you cannot punch from here. Ask your supervisor to mark you."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      (e) =>
        reject(
          new Error(
            e.code === e.PERMISSION_DENIED
              ? "Location is blocked. Allow location for this site in your phone's settings, then try again."
              : "Could not find your location. Turn on GPS, step into the open and try again."
          )
        ),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
    );
  });

const logOut = () => {
  fetch(getApi("/auth/logout"), { method: "POST", headers: authHeaders(), keepalive: true }).catch(() => {});
  ["access_token", "company_id", "user_id", "user_name", "creator_name", "company_name", "company_name_for", "last_project_id"].forEach(
    (k) => localStorage.removeItem(k)
  );
  window.location.href = "/login";
};

const card = "rounded-xl border border-border-custom bg-card p-4";
const field = "mt-1 w-full rounded-lg border border-border-custom bg-background px-3 py-3 text-base text-foreground focus:outline-none focus:border-primary";

export default function WorkerHome({ embedded = false }: { embedded?: boolean }) {
  const slug = useParams().company_id as string;
  const [page, setPage] = useState<Page | null>(null);
  const [month, setMonth] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [showForm, setShowForm] = useState(false);
  const emptyForm = { leave_type: "Casual", start_date: todayLocalISO(), end_date: todayLocalISO(), half_day: false, reason: "" };
  const [form, setForm] = useState(emptyForm);

  const url = useCallback(
    async (path: string) => getApi(`/self-service/${await resolveCompanyId(slug)}${path}`),
    [slug]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(await url(`/me${month ? `?month=${month}` : ""}`), { headers: authHeaders() });
      if (res.status === 401) {
        logOut();
        return;
      }
      if (!res.ok) throw new Error(await readErrorDetail(res));
      setPage(await res.json());
    } catch (e) {
      setError(e instanceof TypeError ? NO_SERVER : (e as Error).message || NO_SERVER);
    } finally {
      setLoading(false);
    }
  }, [url, month]);

  useEffect(() => {
    load();
  }, [load]);

  // Sends one action, shows what happened, and reloads the page's data.
  const send = async (what: string, path: string, makeBody: () => Promise<unknown>, done: (saved: Punch) => string) => {
    setBusy(what);
    setNote(null);
    try {
      const body = await makeBody();
      const res = await fetch(await url(path), {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await readErrorDetail(res));
      setNote({ ok: true, text: done(await res.json()) });
      await load();
      return true;
    } catch (e) {
      setNote({ ok: false, text: e instanceof TypeError ? NO_SERVER : (e as Error).message || NO_SERVER });
      return false;
    } finally {
      setBusy("");
    }
  };

  const punch = (type: "in" | "out") =>
    send("punch", "/punch", async () => ({ punch_type: type, ...(await whereAmI()) }), (p: Punch) => {
      const said = `Punched ${type} at ${clock(type === "in" ? p.punch_in : p.punch_out)}.`;
      if (type === "out" || p.at_site) return said;
      return p.distance_from_site_m != null
        ? `${said} You were ${Math.round(p.distance_from_site_m)} metres from the site, so it is marked as off site.`
        : `${said} Your site's location is not set in SiteFlow, so it is marked as off site.`;
    });

  const apply = async (e: React.FormEvent) => {
    e.preventDefault();
    const sent = await send(
      "leave",
      "/leaves",
      async () => ({ ...form, end_date: form.half_day ? form.start_date : form.end_date }),
      () => "Leave request sent. You will see the answer here."
    );
    if (sent) {
      setShowForm(false);
      setForm(emptyForm);
    }
  };

  const today = page?.today;
  const thisMonth = todayLocalISO().slice(0, 7);
  const shownMonth = month || page?.month || thisMonth;

  let todayLine = "You have not punched in today.";
  if (today?.punch_in && today.punch_out) todayLine = `In at ${clock(today.punch_in)}, out at ${clock(today.punch_out)}.`;
  else if (today?.punch_in) todayLine = `You are at work. In at ${clock(today.punch_in)}.`;
  else if (today) todayLine = `Marked ${today.status} by your site team.`;

  return (
    <div className={`${embedded ? "flex-1" : "h-screen"} overflow-y-auto bg-background text-foreground font-sans`}>
      <div className="mx-auto max-w-md space-y-4 p-4 pb-12">
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-xs text-muted">{page?.company_name || "SiteFlow"}</p>
            <h1 className="truncate text-xl font-bold">{page?.name || "My attendance"}</h1>
            {page?.linked && (
              <p className="text-sm text-muted">{[page.designation, page.site_name].filter(Boolean).join(", ")}</p>
            )}
          </div>
          {!embedded && (
            <button type="button" onClick={logOut} className="shrink-0 rounded-lg border border-border-custom px-3 py-2 text-sm font-semibold cursor-pointer">
              Log out
            </button>
          )}
        </header>

        {note && (
          <p role="status" className={`rounded-lg border p-3 text-sm ${note.ok ? "border-success/20 bg-success/10 text-success" : "border-danger/20 bg-danger/10 text-danger"}`}>
            {note.text}
          </p>
        )}

        {error && (
          <div role="alert" className={`${card} space-y-3`}>
            <p className="text-sm text-danger">{error}</p>
            <button type="button" onClick={load} className="rounded-lg bg-primary px-4 py-2 text-sm font-bold text-white cursor-pointer">Try again</button>
          </div>
        )}

        {!page && loading && <p role="status" className={`${card} text-sm text-muted`}>Loading your attendance…</p>}

        {page?.message && <p className={`${card} text-sm`}>{page.message}</p>}

        {page?.linked && (
          <>
            <section className={`${card} space-y-4 text-center`}>
              <div>
                <p className="text-sm text-muted">Today, {formatDate(new Date())}</p>
                <p className="mt-1 text-base font-semibold">{todayLine}</p>
              </div>
              {page.can_punch && (
                <button
                  type="button"
                  onClick={() => punch(page.can_punch!)}
                  disabled={!!busy || loading}
                  className={`w-full rounded-xl py-6 text-xl font-bold text-white disabled:opacity-60 cursor-pointer ${page.can_punch === "in" ? "bg-success" : "bg-danger"}`}
                >
                  {busy === "punch" ? "Finding your location…" : page.can_punch === "in" ? "Punch in" : "Punch out"}
                </button>
              )}
              {page.can_punch && <p className="text-xs text-muted">Your phone will ask to share its location. It is saved with this punch only.</p>}
            </section>

            <section className={`${card} space-y-3`}>
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold">My leave</h2>
                <button type="button" onClick={() => setShowForm(!showForm)} className="rounded-lg border border-primary/30 px-3 py-2 text-sm font-semibold text-primary cursor-pointer">
                  {showForm ? "Cancel" : "Apply for leave"}
                </button>
              </div>

              {page.leave_balances.length > 0 && (
                <div className="grid grid-cols-3 gap-2 text-center">
                  {page.leave_balances.map((b) => (
                    <div key={b.leave_type} className="rounded-lg bg-elevated p-2">
                      <p className="text-lg font-bold">{b.left}</p>
                      <p className="text-xs text-muted">{b.leave_type} left</p>
                    </div>
                  ))}
                </div>
              )}

              {showForm && (
                <form onSubmit={apply} className="space-y-3 text-sm">
                  <label className="block">
                    Type of leave
                    <select value={form.leave_type} onChange={(e) => setForm({ ...form, leave_type: e.target.value })} className={field}>
                      <option value="Casual">Casual leave</option>
                      <option value="Sick">Sick leave</option>
                      <option value="Earned">Earned leave</option>
                      <option value="Unpaid">Unpaid leave</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" className="h-5 w-5" checked={form.half_day} onChange={(e) => setForm({ ...form, half_day: e.target.checked })} />
                    Half day only
                  </label>
                  <label className="block">
                    {form.half_day ? "Date" : "First day"}
                    <input
                      type="date"
                      required
                      value={form.start_date}
                      onChange={(e) => {
                        const start = e.target.value;
                        setForm({ ...form, start_date: start, end_date: form.end_date < start ? start : form.end_date });
                      }}
                      className={field}
                    />
                  </label>
                  {!form.half_day && (
                    <label className="block">
                      Last day
                      <input type="date" required min={form.start_date} value={form.end_date} onChange={(e) => setForm({ ...form, end_date: e.target.value })} className={field} />
                    </label>
                  )}
                  <label className="block">
                    Reason (optional)
                    <textarea rows={2} maxLength={1000} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} className={field} />
                  </label>
                  <button type="submit" disabled={!!busy} className="w-full rounded-lg bg-primary py-3 text-base font-bold text-white disabled:opacity-60 cursor-pointer">
                    {busy === "leave" ? "Sending…" : "Send request"}
                  </button>
                </form>
              )}

              {page.leaves.length === 0 ? (
                <p className="text-sm text-muted">You have not asked for any leave yet.</p>
              ) : (
                <ul className="divide-y divide-border-custom">
                  {page.leaves.map((l) => (
                    <li key={l.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                      <div>
                        <p className="font-semibold">
                          {formatDate(l.start_date)}
                          {l.end_date !== l.start_date && ` to ${formatDate(l.end_date)}`}
                        </p>
                        <p className="text-xs text-muted">{l.leave_type}, {l.days_count} {l.days_count === 1 ? "day" : "days"}</p>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <Badge tone={LEAVE_TONE[l.status] || "neutral"}>{LEAVE_WORDS[l.status] || l.status}</Badge>
                        {l.status === "Pending" && (
                          <button
                            type="button"
                            disabled={!!busy}
                            onClick={() => send(l.id, `/leaves/${l.id}/withdraw`, async () => ({}), () => "Leave request withdrawn.")}
                            className="py-1 text-xs font-semibold text-danger underline disabled:opacity-60 cursor-pointer"
                          >
                            {busy === l.id ? "Withdrawing…" : "Withdraw"}
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className={`${card} space-y-3`}>
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold">My attendance</h2>
                <div className="flex items-center gap-1 text-sm">
                  <button type="button" aria-label="Previous month" onClick={() => setMonth(shiftMonth(shownMonth, -1))} className="px-3 py-2 font-bold cursor-pointer">‹</button>
                  <span>{new Date(`${shownMonth}-01T00:00:00`).toLocaleDateString("en-IN", { month: "short", year: "numeric" })}</span>
                  <button type="button" aria-label="Next month" disabled={shownMonth >= thisMonth} onClick={() => setMonth(shiftMonth(shownMonth, 1))} className="px-3 py-2 font-bold disabled:opacity-30 cursor-pointer">›</button>
                </div>
              </div>
              {page.month !== shownMonth ? (
                <p role="status" className="text-sm text-muted">{loading ? "Loading…" : "This month could not be loaded."}</p>
              ) : page.attendance.length === 0 ? (
                <p className="text-sm text-muted">No attendance recorded in this month.</p>
              ) : (
                <ul className="divide-y divide-border-custom">
                  {page.attendance.map((a, i) => (
                    <li key={`${a.day}-${i}`} className="flex items-center justify-between gap-3 py-3 text-sm">
                      <div>
                        <p className="font-semibold">{formatDate(a.day)}</p>
                        <p className="text-xs text-muted">
                          {a.punch_in
                            ? `${clock(a.punch_in)} to ${clock(a.punch_out) || "not punched out"}${a.hours_worked != null ? `, ${a.hours_worked} hours` : ""}`
                            : "Marked by your site team"}
                        </p>
                      </div>
                      <Badge tone={statusTone(a.status)}>{a.status}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
