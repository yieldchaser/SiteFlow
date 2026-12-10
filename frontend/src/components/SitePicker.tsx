"use client";
import { useProject } from "@/context/ProjectContext";

/**
 * Picks the site a page works on. Bills, orders and stock are kept site by
 * site; without this a company page showed one site's records with nothing
 * saying which site they were.
 */
export default function SitePicker({ includeOffice = false }: { includeOffice?: boolean }) {
  const { activeProjectId, setActiveProjectId, projects } = useProject();
  const sites = includeOffice ? projects : projects.filter((p) => !p.is_office);
  const list = sites.length ? sites : projects;
  const value = list.some((p) => p.id === activeProjectId) ? activeProjectId : "";
  if (!projects.length) return null;
  return (
    <select
      value={value}
      onChange={(e) => setActiveProjectId(e.target.value)}
      aria-label="Site"
      title="Site"
      className="bg-input border border-border-custom rounded-md px-2 py-1.5 text-xs font-semibold text-foreground max-w-[14rem]"
    >
      {!value && <option value="">Pick the site</option>}
      {list.map((p) => (
        <option key={p.id} value={p.id}>{p.project_name || p.name}</option>
      ))}
    </select>
  );
}
