import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import type { NewPatientInput, Patient, Sex, StaffList } from "@/lib/types";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const SEX_LABEL: Record<string, string> = { female: "Female", male: "Male", other: "Other" };

const EMPTY = {
  full_name: "",
  dob: "",
  sex: "female" as Sex,
  phone: "",
  email: "",
  address: "",
  blood_group: "",
  allergies: "",
  chronic_conditions: "",
  primary_diagnosis: "",
  assigned_doctor_id: "",
};

export function NewPatientDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ ...EMPTY });

  const { data: staff } = useQuery({
    queryKey: ["staff"],
    queryFn: () => apiGet<StaffList>("/staff"),
    enabled: open,
  });
  const doctors = (staff?.staff ?? []).filter((s) => s.role === "doctor" || s.role === "admin");

  const mutation = useMutation({
    mutationFn: (body: NewPatientInput) => apiPost<Patient>("/patients", body),
    onSuccess: (patient) => {
      toast.success(`Patient ${patient.full_name} registered (${patient.mrn})`);
      qc.invalidateQueries({ queryKey: ["patients"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
      setForm({ ...EMPTY });
      onOpenChange(false);
    },
    onError: (err) =>
      toast.error(err instanceof ApiError ? `Could not register patient: ${describe(err)}` : "Could not register patient"),
  });

  const set = (key: keyof typeof EMPTY, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const canSubmit = form.full_name.trim() && form.dob && !mutation.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" data-testid="new-patient-dialog">
        <DialogHeader>
          <DialogTitle>Register patient — intake</DialogTitle>
          <DialogDescription>Create a new patient record. A medical record number is assigned automatically.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSubmit) return;
            mutation.mutate({ ...form, full_name: form.full_name.trim() });
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="np-name">Full name *</Label>
            <Input id="np-name" required value={form.full_name} onChange={(e) => set("full_name", e.target.value)} data-testid="new-patient-name-input" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="np-dob">Date of birth *</Label>
            <Input id="np-dob" type="date" required value={form.dob} onChange={(e) => set("dob", e.target.value)} data-testid="new-patient-dob-input" />
          </div>
          <div className="grid gap-2">
            <Label>Sex *</Label>
            <Select value={form.sex} onValueChange={(v: string) => set("sex", v)}>
              <SelectTrigger data-testid="new-patient-sex-select"><SelectValue>{(v: string) => SEX_LABEL[v]}</SelectValue></SelectTrigger>
              <SelectContent>
                {Object.entries(SEX_LABEL).map(([value, label]) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="np-blood">Blood group</Label>
            <Input id="np-blood" placeholder="O+" value={form.blood_group} onChange={(e) => set("blood_group", e.target.value)} data-testid="new-patient-blood-input" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="np-phone">Phone</Label>
            <Input id="np-phone" value={form.phone} onChange={(e) => set("phone", e.target.value)} data-testid="new-patient-phone-input" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="np-email">Email (for notifications)</Label>
            <Input id="np-email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} data-testid="new-patient-email-input" />
          </div>
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="np-address">Address</Label>
            <Input id="np-address" value={form.address} onChange={(e) => set("address", e.target.value)} data-testid="new-patient-address-input" />
          </div>
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="np-allergies">Allergies</Label>
            <Textarea id="np-allergies" rows={2} placeholder="Drug, food or material allergies" value={form.allergies} onChange={(e) => set("allergies", e.target.value)} data-testid="new-patient-allergies-input" />
          </div>
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="np-chronic">Chronic conditions</Label>
            <Input id="np-chronic" value={form.chronic_conditions} onChange={(e) => set("chronic_conditions", e.target.value)} data-testid="new-patient-chronic-input" />
          </div>
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="np-diagnosis">Presenting problem / primary diagnosis</Label>
            <Input id="np-diagnosis" value={form.primary_diagnosis} onChange={(e) => set("primary_diagnosis", e.target.value)} data-testid="new-patient-diagnosis-input" />
          </div>
          <div className="grid gap-2 sm:col-span-2">
            <Label>Assign doctor</Label>
            <Select value={form.assigned_doctor_id} onValueChange={(v: string) => set("assigned_doctor_id", v)}>
              <SelectTrigger data-testid="new-patient-doctor-select">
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
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="new-patient-cancel-button">Cancel</Button>
            <Button type="submit" disabled={!canSubmit} data-testid="new-patient-submit-button">
              {mutation.isPending ? "Registering…" : "Register patient"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function describe(err: ApiError): string {
  const detail = (err.body as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail;
  return `request failed with ${err.status}`;
}
