import { lazy, Suspense, type ComponentType } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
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

export default function App() {
  return (
    <Routes>
      <Route path="/sign-in/*" element={<div className="grid min-h-svh place-items-center"><SignIn /></div>} />
      <Route path="/sign-up/*" element={<div className="grid min-h-svh place-items-center"><SignUp /></div>} />
      <Route element={<><Show when="signed-in"><AppLayout /></Show><Show when="signed-out"><RedirectToSignIn /></Show></>}>
        <Route index element={<Page component={Dashboard} />} />
        <Route path="patients" element={<Page component={Patients} />} />
        <Route path="patients/:patientId" element={<Page component={PatientDetail} />} />
        <Route path="appointments" element={<Page component={Appointments} />} />
        <Route path="documents" element={<Page component={Documents} />} />
        <Route path="clinical" element={<Page component={ClinicalOperations} />} />
        <Route path="resources" element={<Page component={HospitalResources} />} />
        <Route path="reports" element={<Page component={Reports} />} />
        <Route path="audit" element={<Page component={AuditLogs} />} />
        <Route path="notifications" element={<Page component={Notifications} />} />
        <Route path="users" element={<Page component={Staff} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
