import ProjectPlanPage from "./gantt/page";

// Shows the plan here instead of redirecting to /gantt: the redirect left the
// screen blank for many seconds, and dropped ?project= on the way.
export default function PlanningPage() {
  return <ProjectPlanPage />;
}
