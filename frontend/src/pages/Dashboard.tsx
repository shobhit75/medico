import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import { format } from "date-fns";
import { ArrowRightLeft, CalendarDays, ClipboardList, FileText, HeartPulse, Plus, ScanText, Sparkles } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { apiGet } from "@/lib/api";
import type { DashboardData, EventType, Member } from "@/lib/types";
import { APPT_STATUS_LABEL, ROLE_LABEL, apptStatusBadge, can } from "@/lib/status";
import { fmtDateTime, fmtTime } from "@/lib/format";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AppointmentDialog } from "@/components/appointments/AppointmentDialog";
import { NewPatientDialog } from "@/components/patients/NewPatientDialog";
import { AppointmentStatusActions } from "@/components/appointments/AppointmentStatusActions";

const EVENT_META: Record<EventType, { icon: LucideIcon; cls: string }> = {
  note: { icon: ClipboardList, cls: "bg-[#DBEAFE] text-[#0F52BA]" },
  status_change: { icon: ArrowRightLeft, cls: "bg-[#E0F2FE] text-[#075985]" },
  document: { icon: FileText, cls: "bg-[#FEF3C7] text-[#78350F]" },
  ai_summary: { icon: Sparkles, cls: "bg-[#DCFCE7] text-[#14532D]" },
  ai_extract: { icon: ScanText, cls: "bg-[#DCFCE7] text-[#14532D]" },
  appointment: { icon: CalendarDays, cls: "bg-[#F1F5F9] text-[#475569]" },
  prescription: { icon: FileText, cls: "bg-[#EDE9FE] text-[#5B21B6]" },
  lab_order: { icon: ScanText, cls: "bg-[#E0F2FE] text-[#075985]" },
  admission: { icon: HeartPulse, cls: "bg-[#DCFCE7] text-[#14532D]" },
  discharge: { icon: ArrowRightLeft, cls: "bg-[#DCFCE7] text-[#14532D]" },
  billing: { icon: FileText, cls: "bg-[#FEF3C7] text-[#78350F]" },
};

export default function Dashboard() {
  const [newPatient, setNewPatient] = useState(false);
  const [newAppt, setNewAppt] = useState(false);
  const { data: member } = useQuery({
    queryKey: ["me"],
    queryFn: () => apiGet<Member>("/me"),
    retry: false,
    staleTime: 60_000,
  });
  const { data, isLoading, isError } = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => apiGet<DashboardData>("/dashboard"),
    refetchInterval: 30_000,
    enabled: !!member && !["lab_technician", "billing_officer"].includes(member.role),
  });

  if (member?.role === "lab_technician") {
    return <div className="space-y-4"><h1 className="text-2xl font-semibold">Laboratory workspace</h1><p className="text-sm text-muted-foreground">Review diagnostic work, update collection and processing stages, and record results.</p><Card><CardContent className="flex items-center justify-between gap-3 pt-6"><div><p className="font-medium">Diagnostic work queue</p><p className="text-sm text-muted-foreground">Open the laboratory queue to process existing orders.</p></div><Link to="/clinical" className="inline-flex items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">Open lab queue</Link></CardContent></Card></div>;
  }
  if (member?.role === "billing_officer") {
    return <div className="space-y-4"><h1 className="text-2xl font-semibold">Billing workspace</h1><p className="text-sm text-muted-foreground">Prepare invoices and record payment ledger entries without opening clinical records.</p><Card><CardContent className="flex items-center justify-between gap-3 pt-6"><div><p className="font-medium">Invoices and payments</p><p className="text-sm text-muted-foreground">Use the limited patient lookup for billing work.</p></div><Link to="/clinical" className="inline-flex items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">Open billing</Link></CardContent></Card></div>;
  }

  const stats = [
    { key: "intake", label: "In intake" },
    { key: "active", label: "In active care" },
    { key: "discharged", label: "Discharged" },
    { key: "appointments_today", label: "Appointments today" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">
            {member ? `${ROLE_LABEL[member.role]} workspace` : "Clinical workspace"}
          </h1>
          <p className="text-sm text-muted-foreground">{format(new Date(), "EEEE, d MMMM yyyy")} · Hospital, appointment &amp; patient care</p>
        </div>
        <div className="flex gap-2">
          {can(member?.role, "patients.create") && (
            <Button variant="outline" size="sm" onClick={() => setNewPatient(true)} data-testid="dashboard-new-patient-btn">
              <Plus className="h-4 w-4" /> New patient
            </Button>
          )}
          {can(member?.role, "appointments.create") && (
            <Button size="sm" onClick={() => setNewAppt(true)} data-testid="dashboard-new-appointment-btn">
              <CalendarDays className="h-4 w-4" /> Schedule appointment
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((s, i) => (
          <motion.div key={s.key} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.15, delay: i * 0.05 }}>
            <Card size="sm">
              <CardContent className="pt-0">
                <p className="text-sm text-muted-foreground">{s.label}</p>
                <p className="mt-1 font-mono text-3xl font-semibold tracking-tight" data-testid={`kpi-${s.key.replace("_", "-")}`}>
                  {isError ? "–" : isLoading ? "…" : data?.counts?.[s.key] ?? 0}
                </p>
              </CardContent>
            </Card>
          </motion.div>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Today's schedule</CardTitle>
            <CardDescription>Consultations and reviews for today. Times are shown in your device's local timezone.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2" data-testid="today-schedule">
            {isError && <p className="py-6 text-center text-sm text-muted-foreground">Live schedule unavailable — the workspace shell still works.</p>}
            {!isError && isLoading && <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-muted" />)}</div>}
            {!isError && data && data.today_appointments.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">No appointments today. Schedule one to get started.</p>
            )}
            {data?.today_appointments.map((appt) => (
              <div key={appt.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3 transition-colors duration-150 hover:bg-muted/50" data-testid="today-appointment-row">
                <span className="font-mono text-sm font-medium">{fmtTime(appt.scheduled_at)}</span>
                <Link to={`/patients/${appt.patient_id}`} className="text-sm font-medium hover:underline">
                  {appt.patient_name}
                </Link>
                <span className="text-sm text-muted-foreground">{appt.reason || "Consultation"}</span>
                <span className="text-sm text-muted-foreground">· {appt.doctor_name || "Unassigned"}</span>
                <Badge className={`${apptStatusBadge(appt.status)} border`}>{APPT_STATUS_LABEL[appt.status]}</Badge>
                <span className="ml-auto"><AppointmentStatusActions id={appt.id} status={appt.status} /></span>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
            <CardDescription>Latest updates across all patient records.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3" data-testid="recent-activity">
            {isError && <p className="py-6 text-center text-sm text-muted-foreground">Live activity unavailable.</p>}
            {!isError && isLoading && <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-lg bg-muted" />)}</div>}
            {!isError && data && data.recent_events.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">No activity yet.</p>
            )}
            {data?.recent_events.map((ev) => {
              const meta = EVENT_META[ev.type] ?? EVENT_META.note;
              return (
                <div key={ev.id} className="flex items-start gap-3">
                  <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${meta.cls}`}>
                    <meta.icon className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0">
                    <p className="line-clamp-2 text-sm">{ev.content}</p>
                    <p className="text-xs text-muted-foreground">
                      <Link to={`/patients/${ev.patient_id}`} className="hover:underline">{ev.patient_name}</Link>
                      {" · "}{fmtDateTime(ev.created_at)}
                    </p>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>

      <NewPatientDialog open={newPatient} onOpenChange={setNewPatient} />
      <AppointmentDialog open={newAppt} onOpenChange={setNewAppt} />
    </div>
  );
}
