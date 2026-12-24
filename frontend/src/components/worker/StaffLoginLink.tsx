"use client";

import React, { useCallback, useEffect, useState } from "react";
import { readErrorDetail } from "@/lib/api";
import { authHeaders, getApi } from "@/lib/siteflow";

type Login = {
  user_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  employee_id: string | null;
  employee_name: string | null;
};

/** In a staff record: which worker login belongs to this person. Saves at once. */
export default function StaffLoginLink({ companyId, employeeId }: { companyId: string; employeeId: string }) {
  const [logins, setLogins] = useState<Login[] | null>(null);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await fetch(getApi(`/self-service/${companyId}/logins`), { headers: authHeaders() });
      if (!res.ok) throw new Error(await readErrorDetail(res));
      setLogins(await res.json());
    } catch (e) {
      setError((e as Error).message || "Could not load the worker logins.");
    }
  }, [companyId]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async (userId: string | null) => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(getApi(`/self-service/${companyId}/logins/${employeeId}`), {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: userId }),
      });
      if (!res.ok) throw new Error(await readErrorDetail(res));
      setPick("");
      await load();
    } catch (e) {
      setError((e as Error).message || "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  const mine = logins?.find((l) => l.employee_id === employeeId);
  const free = (logins || []).filter((l) => !l.employee_id);

  return (
    <div className="space-y-2 rounded-lg border border-border-custom p-3">
      <p className="text-[10px] text-muted uppercase font-bold">Own login for attendance and leave</p>
      {logins === null ? (
        !error && <p className="text-muted">Loading…</p>
      ) : mine ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-foreground">Linked to {mine.name}{mine.email || mine.phone ? ` (${mine.email || mine.phone})` : ""}</p>
          <button type="button" disabled={busy} onClick={() => save(null)} className="font-bold text-danger disabled:opacity-50 cursor-pointer">
            {busy ? "Saving…" : "Unlink"}
          </button>
        </div>
      ) : (
        <>
          {free.length > 0 && (
            <div className="flex gap-2">
              <select
                aria-label="Worker login"
                value={pick}
                onChange={(e) => setPick(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-border-custom bg-background px-3 py-2 text-foreground focus:outline-none focus:border-primary"
              >
                <option value="">Choose a login</option>
                {free.map((l) => (
                  <option key={l.user_id} value={l.user_id}>{l.name}{l.email || l.phone ? ` (${l.email || l.phone})` : ""}</option>
                ))}
              </select>
              <button type="button" disabled={!pick || busy} onClick={() => save(pick)} className="rounded-lg bg-primary px-4 py-2 font-bold text-white disabled:opacity-50 cursor-pointer">
                {busy ? "Saving…" : "Link"}
              </button>
            </div>
          )}
          <p className="text-muted">
            To let this person punch in and ask for leave from their own phone, first invite them in Settings, Team with the role Worker. Then choose their login here. They will see only their own page.
          </p>
        </>
      )}
      {error && <p role="alert" className="text-danger">{error}</p>}
    </div>
  );
}
