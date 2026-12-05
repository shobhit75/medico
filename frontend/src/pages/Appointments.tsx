import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiGet, apiPost } from "@/lib/api";
import type { Appointment, AppointmentStatus, Member } from "@/lib/types";
import { APPT_STATUS_LABEL, apptStatusBadge } from "@/lib/status";
import { fmtDateTime } from "@/lib/format";
import { AppointmentDialog } from "@/components/appointments/AppointmentDialog";
import { AppointmentStatusActions } from "@/components/appointments/AppointmentStatusActions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

function localDateTime(value: string) {
  const date = new Date(value);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export default function Appointments() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<AppointmentStatus | "all">("all");
  const [date, setDate] = useState("");
  const [rescheduleId, setRescheduleId] = useState("");
  const [newDate, setNewDate] = useState("");
  const { data: member } = useQuery({ queryKey: ["me"], queryFn: () => apiGet<Member>("/me"), retry: false });
  const params = new URLSearchParams();
  if (status !== "all") params.set("status", status);
  if (date) params.set("date", date);
  const { data, isLoading, isError } = useQuery({
    queryKey: ["appointments", params.toString()],
    queryFn: () => apiGet<Appointment[]>(`/appointments${params.size ? `?${params}` : ""}`),
    retry: false,
  });
  const reschedule = useMutation({
    mutationFn: () => apiPost<Appointment>(`/appointments/${rescheduleId}/reschedule`, { scheduled_at: new Date(newDate).toISOString() }),
    onSuccess: () => {
      toast.success("Appointment rescheduled");
      setRescheduleId("");
      setNewDate("");
      qc.invalidateQueries({ queryKey: ["appointments"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not reschedule appointment"),
  });

  const canSchedule = ["admin", "doctor", "front_desk"].includes(member?.role ?? "");
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Appointments</h1>
          <p className="text-sm text-muted-foreground">Schedule, check in, reschedule and track consultations.</p>
        </div>
        {canSchedule && <Button onClick={() => setOpen(true)}>New appointment</Button>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Input type="date" className="w-48" aria-label="Filter appointments by date" value={date} onChange={(e) => setDate(e.target.value)} />
        <select className="h-9 rounded-md border bg-background px-3 text-sm" value={status} onChange={(e) => setStatus(e.target.value as AppointmentStatus | "all")} aria-label="Filter appointments by status">
          <option value="all">All statuses</option>
          {Object.entries(APPT_STATUS_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <Button variant="outline" size="sm" onClick={() => { setDate(""); setStatus("all"); }}>Clear filters</Button>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Schedule</CardTitle>
          <CardDescription>{isError ? "Appointment service unavailable." : isLoading ? "Loading appointments…" : `${data?.length ?? 0} appointment(s)`}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {isError && <p className="text-sm text-destructive">Could not load appointments. Check the backend and your access.</p>}
          {!isLoading && !isError && !data?.length && <p className="py-8 text-center text-sm text-muted-foreground">No appointments match these filters.</p>}
          {data?.map((a) => (
            <div key={a.id} className="rounded-lg border p-3" data-testid="appointment-row">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-48">
                  <p className="font-medium">{fmtDateTime(a.scheduled_at)}</p>
                  <Link className="text-sm text-primary hover:underline" to={`/patients/${a.patient_id}`}>{a.patient_name}</Link>
                </div>
                <div className="min-w-40 flex-1">
                  <p className="text-sm">{a.reason || "Consultation"}</p>
                  <p className="text-xs text-muted-foreground">{a.doctor_name || "Clinician unassigned"}</p>
                </div>
                <Badge className={`border ${apptStatusBadge(a.status)}`}>{APPT_STATUS_LABEL[a.status]}</Badge>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <AppointmentStatusActions id={a.id} status={a.status} />
                  {canSchedule && ["scheduled", "checked_in"].includes(a.status) && (
                    <Button size="xs" variant="outline" onClick={() => { setRescheduleId(a.id); setNewDate(localDateTime(a.scheduled_at)); }}>Reschedule</Button>
                  )}
                </div>
              </div>
              {rescheduleId === a.id && (
                <form className="mt-3 flex flex-wrap items-end gap-2 border-t pt-3" onSubmit={(e) => { e.preventDefault(); reschedule.mutate(); }}>
                  <label className="grid gap-1 text-xs text-muted-foreground">New local date & time
                    <Input type="datetime-local" required min={localDateTime(new Date().toISOString())} value={newDate} onChange={(e) => setNewDate(e.target.value)} />
                  </label>
                  <Button size="sm" type="submit" disabled={!newDate || reschedule.isPending}>{reschedule.isPending ? "Saving…" : "Save time"}</Button>
                  <Button size="sm" type="button" variant="ghost" onClick={() => setRescheduleId("")}>Cancel</Button>
                </form>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
      <AppointmentDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}
