import { lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api";
import type { Member, StaffRole } from "@/lib/types";
import { defaultHomePathForRole } from "@/lib/roleRoutes";
import { Show, SignIn, SignUp, RedirectToSignIn } from "@clerk/react";
import AppLayout from "@/components/layout/AppLayout";

const Dashboard = lazy(() => import("@/pages/Dashboard"));
const Patients = lazy(() => import("@/pages/Patients"));
const PatientDetail = lazy(() => import("@/pages/PatientDetail"));
const Appointments = lazy(() => import("@/pages/Appointments"));
const Documents = lazy(() => import("@/pages/Documents"));
const Staff = lazy(() => import("@/pages/Staff"));
const ClinicalOperations = lazy(() => import("@/pages/ClinicalOperations"));
const HospitalResources = lazy(() => import("@/pages/HospitalResources"));
const Reports = lazy(() => import("@/pages/Reports"));
const AuditLogs = lazy(() => import("@/pages/AuditLogs"));
const Notifications = lazy(() => import("@/pages/Notifications"));

function Page({ component: Component }: { component: ComponentType }) {
  return (
    <Suspense fallback={<div className="grid min-h-48 place-items-center text-sm text-muted-foreground">Loading workspace…</div>}>
      <Component />
    </Suspense>
  );
}

const ALL_ROLES: StaffRole[] = ["admin", "doctor", "nurse", "front_desk", "lab_technician", "billing_officer"];
const PATIENT_ROLES: StaffRole[] = ["admin", "doctor", "nurse", "front_desk"];
const CLINICAL_ROLES: StaffRole[] = ["admin", "doctor", "nurse"];
const REPORT_ROLES: StaffRole[] = ["admin", "doctor", "nurse", "front_desk"];
function HomeRoute() {
  const { data: member, isPending, isError } = useQuery({
    queryKey: ["me"],
    queryFn: () => apiGet<Member>("/me"),
    retry: false,
    staleTime: 60_000,
  });

  if (isPending) {
    return <div className="grid min-h-48 place-items-center text-sm text-muted-foreground">Verifying workspace access…</div>;
  }
  if (isError || !member) {
    return <div role="alert" className="rounded-lg border p-4 text-sm text-muted-foreground">
      MediCore could not verify your staff role. Refresh the page or sign in again.
    </div>;
  }
  const homePath = defaultHomePathForRole(member.role);
  if (homePath !== "/") {
    return <Navigate to={homePath} replace />;
  }
  return <Page component={Dashboard} />;
}

function RoleGuard({ roles, children }: { roles: StaffRole[]; children: ReactNode }) {
  const location = useLocation();
  const { data: member, isPending, isError } = useQuery({
    queryKey: ["me"],
    queryFn: () => apiGet<Member>("/me"),
    retry: false,
    staleTime: 60_000,
  });

  if (isPending) {
    return <div className="grid min-h-48 place-items-center text-sm text-muted-foreground">Verifying workspace access…</div>;
  }
  if (isError || !member) {
    return <div role="alert" className="rounded-lg border p-4 text-sm text-muted-foreground">
      MediCore could not verify your staff role. Refresh the page or sign in again.
    </div>;
  }
  if (!roles.includes(member.role)) {
    return <Navigate to="/" replace state={{ deniedPath: location.pathname }} />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/sign-in/*" element={<div className="grid min-h-svh place-items-center"><SignIn /></div>} />
      <Route path="/sign-up/*" element={<div className="grid min-h-svh place-items-center"><SignUp /></div>} />
      <Route element={<><Show when="signed-in"><AppLayout /></Show><Show when="signed-out"><RedirectToSignIn /></Show></>}>
        <Route index element={<HomeRoute />} />
        <Route path="patients" element={<RoleGuard roles={PATIENT_ROLES}><Page component={Patients} /></RoleGuard>} />
        <Route path="patients/:patientId" element={<RoleGuard roles={PATIENT_ROLES}><Page component={PatientDetail} /></RoleGuard>} />
        <Route path="appointments" element={<RoleGuard roles={PATIENT_ROLES}><Page component={Appointments} /></RoleGuard>} />
        <Route path="documents" element={<RoleGuard roles={PATIENT_ROLES}><Page component={Documents} /></RoleGuard>} />
        <Route path="clinical" element={<RoleGuard roles={ALL_ROLES}><Page component={ClinicalOperations} /></RoleGuard>} />
        <Route path="resources" element={<RoleGuard roles={CLINICAL_ROLES}><Page component={HospitalResources} /></RoleGuard>} />
        <Route path="reports" element={<RoleGuard roles={REPORT_ROLES}><Page component={Reports} /></RoleGuard>} />
        <Route path="audit" element={<RoleGuard roles={["admin"]}><Page component={AuditLogs} /></RoleGuard>} />
        <Route path="notifications" element={<Page component={Notifications} />} />
        <Route path="users" element={<RoleGuard roles={["admin"]}><Page component={Staff} /></RoleGuard>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
