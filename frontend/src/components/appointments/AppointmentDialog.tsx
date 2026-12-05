import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import type { Appointment, NewAppointmentInput, Patient, StaffList } from "@/lib/types";
import { describe } from "@/components/patients/NewPatientDialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function AppointmentDialog({
  open,
  onOpenChange,
  patients,
  defaultPatientId,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  patients?: Patient[];
  defaultPatientId?: string;
}) {
  const qc = useQueryClient();
  const [patientId, setPatientId] = useState(defaultPatientId ?? "");
  const [doctorId, setDoctorId] = useState("");
  const [when, setWhen] = useState("");
  const [reason, setReason] = useState("");

  const { data: staff } = useQuery({ queryKey: ["staff"], queryFn: () => apiGet<StaffList>("/staff"), enabled: open });
  const { data: patientList } = useQuery({
    queryKey: ["patients", ""],
    queryFn: () => apiGet<Patient[]>("/patients"),
    enabled: open && !patients,
  });
  const list = patients ?? patientList ?? [];
  const doctors = (staff?.staff ?? []).filter((s) => s.role === "doctor" || s.role === "admin");
  const selectedPatient = list.find((p) => p.id === patientId);

  const mutation = useMutation({
    mutationFn: (body: NewAppointmentInput) => apiPost<Appointment>("/appointments", body),
    onSuccess: (appt) => {
      toast.success(
        selectedPatient?.email
          ? `Appointment scheduled — confirmation email sent to ${selectedPatient.email}`
          : "Appointment scheduled",
      );
      qc.invalidateQueries({ queryKey: ["appointments"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["events", appt.patient_id] });
      onOpenChange(false);
      setWhen("");
      setReason("");
    },
    onError: (err) => toast.error(err instanceof ApiError ? describe(err) : "Could not schedule appointment"),
  });

  const canSubmit = patientId && when && !mutation.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="appointment-dialog">
        <DialogHeader>
          <DialogTitle>Schedule appointment</DialogTitle>
          <DialogDescription>The patient receives a confirmation email from MediCore.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSubmit) return;
            mutation.mutate({ patient_id: patientId, doctor_id: doctorId, scheduled_at: when, reason: reason.trim() });
          }}
        >
          <div className="grid gap-2">
            <Label>Patient *</Label>
            <Select value={patientId} onValueChange={(v: string) => setPatientId(v)} disabled={!!defaultPatientId}>
              <SelectTrigger data-testid="appointment-patient-select">
                <SelectValue>{(v: string) => list.find((p) => p.id === v)?.full_name || "Choose patient"}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {list.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.full_name} ({p.mrn})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label>Doctor</Label>
            <Select value={doctorId} onValueChange={(v: string) => setDoctorId(v)}>
              <SelectTrigger data-testid="appointment-doctor-select">
                <SelectValue>{(v: string) => (v ? doctors.find((d) => d.user_id === v)?.name || "Doctor" : "Assign later")}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">Assign later</SelectItem>
                {doctors.map((d) => (
                  <SelectItem key={d.user_id} value={d.user_id}>{d.name || d.email}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="appt-when">Date &amp; time (UTC) *</Label>
            <Input id="appt-when" type="datetime-local" required value={when} onChange={(e) => setWhen(e.target.value)} data-testid="appointment-when-input" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="appt-reason">Reason</Label>
            <Input id="appt-reason" placeholder="Consultation, review, dressing…" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="appointment-reason-input" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="appointment-cancel-button">Cancel</Button>
            <Button type="submit" disabled={!canSubmit} data-testid="appointment-submit-button">
              {mutation.isPending ? "Scheduling…" : "Schedule appointment"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
