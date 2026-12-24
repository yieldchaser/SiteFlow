"use client";

import React, { useEffect, useState } from "react";
import { useParams, usePathname, useRouter } from "next/navigation";
import { usePermissions } from "@/context/PermissionsContext";
import { isSelfOnly } from "@/lib/rbac";
import WorkerHome from "@/components/worker/WorkerHome";

const cacheKey = (companyId: string) =>
  `login_kind_${companyId}_${localStorage.getItem("user_id") || ""}`;

/**
 * Decides, before anything else in the console mounts, whether this login is a
 * worker's. A worker gets their own page and nothing around it. The server
 * refuses them everywhere else; this keeps them from seeing a console of errors.
 *
 * The last answer is remembered per company and login, so staff do not wait for
 * the check on every page load.
 */
export default function WorkerGate({ children }: { children: React.ReactNode }) {
  const { permissions, priorityType, loaded, failed } = usePermissions();
  const companyId = (useParams().company_id as string) || "";
  const pathname = usePathname() || "";
  const router = useRouter();
  const [remembered, setRemembered] = useState<string | null>(null);

  const known = loaded && !failed;
  const worker = known ? isSelfOnly(permissions, priorityType) : remembered === "worker";

  useEffect(() => {
    setRemembered(localStorage.getItem(cacheKey(companyId)));
  }, [companyId]);

  useEffect(() => {
    if (known) localStorage.setItem(cacheKey(companyId), worker ? "worker" : "staff");
  }, [known, worker, companyId]);

  const home = `/c/${companyId}/me`;
  useEffect(() => {
    if (worker && pathname !== home) router.replace(home);
  }, [worker, pathname, home, router]);

  if (worker) return <WorkerHome />;
  if (!loaded && remembered !== "staff") {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-background text-sm text-muted font-sans" role="status">
        Loading…
      </div>
    );
  }
  return <>{children}</>;
}
