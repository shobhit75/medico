import { Navigate, Route, Routes } from "react-router-dom";
import { Show, SignIn, SignUp, RedirectToSignIn } from "@clerk/react";
import AppLayout from "@/components/layout/AppLayout";
import Dashboard from "@/pages/Dashboard";
import Patients from "@/pages/Patients";
import PatientDetail from "@/pages/PatientDetail";
import Appointments from "@/pages/Appointments";
import Documents from "@/pages/Documents";
import Staff from "@/pages/Staff";
import ClinicalOperations from "@/pages/ClinicalOperations";
import HospitalResources from "@/pages/HospitalResources";
import Reports from "@/pages/Reports";
import AuditLogs from "@/pages/AuditLogs";
import Notifications from "@/pages/Notifications";

export default function App() {
  return (
    <Routes>
      <Route path="/sign-in/*" element={<div className="grid min-h-svh place-items-center"><SignIn /></div>} />
      <Route path="/sign-up/*" element={<div className="grid min-h-svh place-items-center"><SignUp /></div>} />
      <Route element={<><Show when="signed-in"><AppLayout /></Show><Show when="signed-out"><RedirectToSignIn /></Show></>}>
        <Route index element={<Dashboard />} />
        <Route path="patients" element={<Patients />} />
        <Route path="patients/:patientId" element={<PatientDetail />} />
        <Route path="appointments" element={<Appointments />} />
        <Route path="documents" element={<Documents />} />
        <Route path="clinical" element={<ClinicalOperations />} />
        <Route path="resources" element={<HospitalResources />} />
        <Route path="reports" element={<Reports />} />
        <Route path="audit" element={<AuditLogs />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="users" element={<Staff />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
