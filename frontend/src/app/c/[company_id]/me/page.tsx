"use client";

import WorkerHome from "@/components/worker/WorkerHome";

// Worker logins get this page on its own from WorkerGate. Other staff whose
// login is linked to a staff record can open it inside the console.
export default function MyPage() {
  return <WorkerHome embedded />;
}
