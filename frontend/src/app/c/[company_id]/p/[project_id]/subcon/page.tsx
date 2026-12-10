import { redirect } from "next/navigation";

interface PageProps {
  params: Promise<{
    company_id: string;
    project_id: string;
  }> | {
    company_id: string;
    project_id: string;
  };
}

// The site's Subcon tab opens the Subcontractors page on this site. A second,
// older copy of that page lived here: it had no attendance or performance,
// and fell back to a demo site when none was given.
export default async function LegacyRedirect({ params }: PageProps) {
  const resolvedParams = await (params instanceof Promise ? params : Promise.resolve(params));
  redirect(`/c/${resolvedParams.company_id}/d/subcon?project=${resolvedParams.project_id}`);
}
