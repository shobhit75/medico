import { useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle, CalendarDays, ChevronLeft, Download, FileText, Loader2, Pencil, Plus, Trash2, Upload,
} from "lucide-react";
import { ApiError, apiDelete, apiGet, apiPatch, apiPost, apiPostForm } from "@/lib/api";
import type { Appointment, FileRec, Member, Patient, PatientEvent, PatientUpdateInput, Sex, StaffList } from "@/lib/types";
import {
  APPT_STATUS_LABEL, CATEGORY_LABEL, PATIENT_STATUS_LABEL, PATIENT_TRANSITIONS,
  apptStatusBadge, can, patientStatusBadge,
} from "@/lib/status";
import { ageFrom, fmtDate, fmtDateTime, fmtSize } from "@/lib/format";
import { describe } from "@/components/patients/NewPatientDialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AiPanel } from "@/components/ai/AiPanel";
import { AppointmentDialog } from "@/components/appointments/AppointmentDialog";
import { AppointmentStatusActions } from "@/components/appointments/AppointmentStatusActions";

const SEX_LABEL: Record<string, string> = { female: "Female", male: "Male", other: "Other" };

export default function PatientDetail() {
  const { patientId } = useParams<{ patientId: string }>();
  const [tab, setTab] = useState("overview");
  const [aiFileId, setAiFileId] = useState("");
  const qc = useQueryClient();

  const { data: patient, isLoading, isError } = useQuery({
    queryKey: ["patient", patientId],
    queryFn: () => apiGet<Patient>(`/patients/${patientId}`),
    enabled: !!patientId,
    retry: false,
  });

  const statusMutation = useMutation({
    mutationFn: (to: string) => apiPost<Patient>(`/patients/${patientId}/status`, { to_status: to }),
    onSuccess: (p) => {
      toast.success(`Care status: ${PATIENT_STATUS_LABEL[p.status]}`);
      qc.invalidateQueries({ queryKey: ["patient", patientId] });
      qc.invalidateQueries({ queryKey: ["events", patientId] });
      qc.invalidateQueries({ queryKey: ["patients"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (err) => toast.error(err instanceof ApiError ? describe(err) : "Could not change status"),
  });

  const urgentMutation = useMutation({
    mutationFn: () => apiPatch<Patient>(`/patients/${patientId}`, { urgent: !patient?.urgent }),
    onSuccess: (p) => {
      toast.success(p.urgent ? "Marked urgent" : "Urgency removed");
      qc.invalidateQueries({ queryKey: ["patient", patientId] });
      qc.invalidateQueries({ queryKey: ["patients"] });
    },
    onError: (err) => toast.error(err instanceof ApiError ? describe(err) : "Could not update urgency"),
  });

  if (isLoading) {
    return <div className="space-y-4">{[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-lg bg-muted" />)}</div>;
  }
  if (isError || !patient) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Patient record unavailable</CardTitle>
          <CardDescription>The record could not be loaded. It may not exist, or the connection failed.</CardDescription>
        </CardHeader>
        <CardContent><Button variant="outline" render={<Link to="/patients" />}>Back to patients</Button></CardContent>
      </Card>
    );
  }

  const transitions = PATIENT_TRANSITIONS[patient.status];

  return (
    <div className="space-y-6">
      <div>
        <Link to="/patients" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground" data-testid="back-to-patients-link">
          <ChevronLeft className="h-4 w-4" /> Patients
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{patient.full_name}</h1>
          <span className="font-mono text-sm text-muted-foreground" data-testid="patient-mrn">{patient.mrn}</span>
          <Badge className={`border ${patientStatusBadge(patient.status)}`} data-testid="patient-status-badge">
            {PATIENT_STATUS_LABEL[patient.status]}
          </Badge>
          {patient.urgent && (
            <Badge className="border bg-[#FFE4E6] text-[#9F1239]" data-testid="patient-urgent-badge">
              <AlertTriangle className="h-3 w-3" /> Urgent
            </Badge>
          )}
          <span className="ml-auto flex flex-wrap gap-2">
            <UrgentToggle urgent={patient.urgent} onToggle={() => urgentMutation.mutate()} enabled={!urgentMutation.isPending} />
            {transitions.map((t) => (
              <Button
                key={t.to}
                size="sm"
                variant={t.to === "discharged" ? "secondary" : "default"}
                disabled={statusMutation.isPending}
                onClick={() => statusMutation.mutate(t.to)}
                data-testid={`patient-transition-${t.to}`}
              >
                {statusMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null} {t.label}
              </Button>
            ))}
          </span>
        </div>
        {patient.allergies && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-[#FECDD3] bg-[#FFE4E6] px-3 py-2 text-sm text-[#9F1239]" data-testid="allergy-banner">
            <AlertTriangle className="h-4 w-4 shrink-0" /> Allergies: {patient.allergies}
          </div>
        )}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full justify-start overflow-x-auto" data-testid="patient-tabs">
          <TabsTrigger value="overview" data-testid="tab-overview">Overview</TabsTrigger>
          <TabsTrigger value="timeline" data-testid="tab-timeline">Timeline</TabsTrigger>
          <TabsTrigger value="documents" data-testid="tab-documents">Documents</TabsTrigger>
          <TabsTrigger value="appointments" data-testid="tab-appointments">Appointments</TabsTrigger>
          <TabsTrigger value="ai" data-testid="tab-ai">AI assistant</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-4">
          <OverviewTab patient={patient} />
        </TabsContent>
        <TabsContent value="timeline" className="mt-4">
          <TimelineTab patientId={patient.id} />
        </TabsContent>
        <TabsContent value="documents" className="mt-4">
          <DocumentsTab patientId={patient.id} onExtract={(fid) => { setAiFileId(fid); setTab("ai"); }} />
        </TabsContent>
        <TabsContent value="appointments" className="mt-4">
          <PatientAppointmentsTab patientId={patient.id} />
        </TabsContent>
        <TabsContent value="ai" className="mt-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <AiPanel patientId={patient.id} patientName={patient.full_name} />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function useRole() {
  const { data } = useQuery({ queryKey: ["me"], queryFn: () => apiGet<Member>("/me"), retry: false, staleTime: 60_000 });
  return data?.role;
}

function UrgentToggle({ urgent, onToggle, enabled }: { urgent: boolean; onToggle: () => void; enabled: boolean }) {
  const role = useRole();
  if (!can(role, "patients.urgent")) return null;
  return (
    <Button size="sm" variant="outline" disabled={!enabled} onClick={onToggle} data-testid="patient-urgent-toggle">
      {urgent ? "Remove urgency" : "Mark urgent"}
    </Button>
  );
}

function OverviewTab({ patient }: { patient: Patient }) {
  const role = useRole();
  const [editOpen, setEditOpen] = useState(false);
  const rows: [string, string][] = [
    ["Date of birth", fmtDate(patient.dob)],
    ["Age / Sex", `${ageFrom(patient.dob)} · ${SEX_LABEL[patient.sex]}`],
    ["Blood group", patient.blood_group || "—"],
    ["Phone", patient.phone || "—"],
    ["Email", patient.email || "—"],
    ["Address", patient.address || "—"],
    ["Chronic conditions", patient.chronic_conditions || "—"],
    ["Primary diagnosis", patient.primary_diagnosis || "—"],
    ["Assigned doctor", patient.assigned_doctor_name || "Unassigned"],
    ["Registered", fmtDateTime(patient.created_at)],
    ["Registered by", patient.created_by_name || "—"],
  ];
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <div>
          <CardTitle>Clinical overview</CardTitle>
          <CardDescription>Structured record details.</CardDescription>
        </div>
        {can(role, "patients.edit") === true && (
          <Button size="sm" variant="outline" onClick={() => setEditOpen(true)} data-testid="edit-patient-btn">
            <Pencil className="h-4 w-4" /> Edit details
          </Button>
        )}
      </CardHeader>
      <CardContent>
        <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2" data-testid="patient-overview">
          {rows.map(([k, v]) => (
            <div key={k} className="border-b pb-2">
              <dt className="text-xs tracking-wide text-muted-foreground uppercase">{k}</dt>
              <dd className="mt-0.5 text-sm break-words">{v}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
      <EditPatientDialog patient={patient} open={editOpen} onOpenChange={setEditOpen} />
    </Card>
  );
}

function EditPatientDialog({ patient, open, onOpenChange }: { patient: Patient; open: boolean; onOpenChange: (v: boolean) => void }) {
  const role = useRole();
  const qc = useQueryClient();
  const [form, setForm] = useState({
    phone: patient.phone, email: patient.email, address: patient.address, blood_group: patient.blood_group,
    allergies: patient.allergies, chronic_conditions: patient.chronic_conditions,
    primary_diagnosis: patient.primary_diagnosis, assigned_doctor_id: patient.assigned_doctor_id,
  });
  const { data: staff } = useQuery({ queryKey: ["staff"], queryFn: () => apiGet<StaffList>("/staff"), enabled: open });
  const doctors = (staff?.staff ?? []).filter((s) => s.role === "doctor" || s.role === "admin");

  const mutation = useMutation({
    mutationFn: (body: PatientUpdateInput) => apiPatch<Patient>(`/patients/${patient.id}`, body),
    onSuccess: () => {
      toast.success("Record updated");
      qc.invalidateQueries({ queryKey: ["patient", patient.id] });
      qc.invalidateQueries({ queryKey: ["patients"] });
      onOpenChange(false);
    },
    onError: (err) => toast.error(err instanceof ApiError ? describe(err) : "Could not update record"),
  });

  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="edit-patient-dialog">
        <DialogHeader>
          <DialogTitle>Edit record — {patient.full_name}</DialogTitle>
          <DialogDescription>Update contact and clinical details.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); mutation.mutate(form); }}>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="ep-phone">Phone</Label>
              <Input id="ep-phone" value={form.phone} onChange={(e) => set("phone", e.target.value)} data-testid="edit-phone-input" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="ep-email">Email</Label>
              <Input id="ep-email" type="email" value={form.email} onChange={(e) => set("email", e.target.value)} data-testid="edit-email-input" />
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="ep-address">Address</Label>
            <Input id="ep-address" value={form.address} onChange={(e) => set("address", e.target.value)} data-testid="edit-address-input" />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="ep-blood">Blood group</Label>
              <Input id="ep-blood" value={form.blood_group} onChange={(e) => set("blood_group", e.target.value)} data-testid="edit-blood-input" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="ep-chronic">Chronic conditions</Label>
              <Input id="ep-chronic" value={form.chronic_conditions} onChange={(e) => set("chronic_conditions", e.target.value)} data-testid="edit-chronic-input" />
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="ep-allergies">Allergies</Label>
            <Textarea id="ep-allergies" rows={2} value={form.allergies} onChange={(e) => set("allergies", e.target.value)} data-testid="edit-allergies-input" />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="ep-diagnosis">Primary diagnosis</Label>
            <Input id="ep-diagnosis" value={form.primary_diagnosis} onChange={(e) => set("primary_diagnosis", e.target.value)} data-testid="edit-diagnosis-input" />
          </div>
          {can(role, "patients.doctorAssign") && (
            <div className="grid gap-2">
              <Label>Assigned doctor</Label>
              <Select value={form.assigned_doctor_id} onValueChange={(v: string) => set("assigned_doctor_id", v)}>
                <SelectTrigger data-testid="edit-doctor-select">
                  <SelectValue>{(v: string) => (v ? doctors.find((d) => d.user_id === v)?.name || "Doctor" : "Unassigned")}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">Unassigned</SelectItem>
                  {doctors.map((d) => (
                    <SelectItem key={d.user_id} value={d.user_id}>{d.name || d.email}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="edit-cancel-button">Cancel</Button>
            <Button type="submit" disabled={mutation.isPending} data-testid="edit-submit-button">
              {mutation.isPending ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TimelineTab({ patientId }: { patientId: string }) {
  const role = useRole();
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const { data: events, isLoading, isError } = useQuery({
    queryKey: ["events", patientId],
    queryFn: () => apiGet<PatientEvent[]>(`/patients/${patientId}/events`),
    retry: false,
  });

  const noteMutation = useMutation({
    mutationFn: () => apiPost<PatientEvent>(`/patients/${patientId}/notes`, { content: note.trim() }),
    onSuccess: () => {
      toast.success("Note added to the record");
      setNote("");
      qc.invalidateQueries({ queryKey: ["events", patientId] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (err) => toast.error(err instanceof ApiError ? describe(err) : "Could not add note"),
  });

  return (
    <div className="space-y-4">
      {can(role, "notes.create") && (
        <Card size="sm">
          <CardContent className="flex flex-col gap-2">
            <Label htmlFor="new-note">Add clinical note</Label>
            <Textarea id="new-note" rows={3} placeholder="Observation, vitals, plan…" value={note} onChange={(e) => setNote(e.target.value)} data-testid="note-input" />
            <div className="self-end">
              <Button size="sm" disabled={!note.trim() || noteMutation.isPending} onClick={() => noteMutation.mutate()} data-testid="note-submit-button">
                {noteMutation.isPending ? "Adding…" : "Add note"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Record timeline</CardTitle>
          <CardDescription>Status changes, notes, documents and AI outputs, newest first.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3" data-testid="patient-timeline">
          {isError && <p className="py-6 text-center text-sm text-muted-foreground">Timeline unavailable.</p>}
          {isLoading && <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-lg bg-muted" />)}</div>}
          {events?.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No events yet.</p>}
          {events?.map((ev) => (
            <div key={ev.id} className="rounded-lg border p-3" data-testid="timeline-event">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="text-[11px]">{EVENT_TYPE_LABEL[ev.type] ?? ev.type}</Badge>
                <span className="text-xs text-muted-foreground">{fmtDateTime(ev.created_at)}</span>
                {ev.author_name && <span className="text-xs text-muted-foreground">· {ev.author_name}</span>}
              </div>
              <p className="mt-2 text-sm whitespace-pre-wrap">{ev.content}</p>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

const EVENT_TYPE_LABEL: Record<string, string> = {
  note: "Note",
  status_change: "Status",
  document: "Document",
  ai_summary: "AI summary",
  ai_extract: "AI extraction",
  appointment: "Appointment",
};

function DocumentsTab({ patientId, onExtract }: { patientId: string; onExtract: (fileId: string) => void }) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState("other");
  const [pendingFile, setPendingFile] = useState<File | null>(null);

  const { data: files, isLoading, isError } = useQuery({
    queryKey: ["files", patientId],
    queryFn: () => apiGet<FileRec[]>(`/patients/${patientId}/files`),
    retry: false,
  });

  const upload = useMutation({
    mutationFn: () => {
      const fd = new FormData();
      fd.append("file", pendingFile!);
      fd.append("category", category);
      return apiPostForm<FileRec>(`/patients/${patientId}/files`, fd);
    },
    onSuccess: (rec) => {
      toast.success(`${rec.original_filename} uploaded securely`);
      setPendingFile(null);
      if (fileRef.current) fileRef.current.value = "";
      qc.invalidateQueries({ queryKey: ["files", patientId] });
      qc.invalidateQueries({ queryKey: ["events", patientId] });
    },
    onError: (err) => toast.error(err instanceof ApiError ? describe(err) : "Upload failed"),
  });

  const remove = useMutation({
    mutationFn: (fid: string) => apiDelete<{ status: string }>(`/files/${fid}`),
    onSuccess: () => {
      toast.success("Document removed");
      qc.invalidateQueries({ queryKey: ["files", patientId] });
    },
    onError: (err) => toast.error(err instanceof ApiError ? describe(err) : "Could not remove document"),
  });

  const download = async (fid: string, name: string) => {
    try {
      const res = await fetch(`/api/files/${fid}/download`);
      if (!res.ok) throw new Error("Download failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error("Could not download the document");
    }
  };

  return (
    <div className="space-y-4">
      <Card size="sm">
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="grid gap-1">
            <Label>Category</Label>
            <Select value={category} onValueChange={(v: string) => setCategory(v)}>
              <SelectTrigger className="w-44" data-testid="upload-category-select">
                <SelectValue>{(v: string) => CATEGORY_LABEL[v] ?? v}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {Object.entries(CATEGORY_LABEL).map(([value, label]) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="doc-file">Document (PDF, text, CSV, image · max 20 MB)</Label>
            <Input id="doc-file" ref={fileRef} type="file" accept=".pdf,.txt,.csv,.md,.json,.png,.jpg,.jpeg,.webp" onChange={(e) => setPendingFile(e.target.files?.[0] ?? null)} className="max-w-xs" data-testid="document-upload-input" />
          </div>
          <Button size="sm" disabled={!pendingFile || upload.isPending} onClick={() => upload.mutate()} data-testid="document-upload-button">
            {upload.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Upload
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Documents</CardTitle>
          <CardDescription>Stored encrypted at rest; downloads go through the MediCore backend.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2" data-testid="documents-list">
          {isError && <p className="py-6 text-center text-sm text-muted-foreground">Documents unavailable.</p>}
          {isLoading && <div className="space-y-2">{[0, 1].map((i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-muted" />)}</div>}
          {files?.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No documents uploaded yet.</p>}
          {files?.map((f) => (
            <div key={f.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3 transition-colors duration-150 hover:bg-muted/50" data-testid="document-row">
              <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{f.original_filename}</p>
                <p className="text-xs text-muted-foreground">
                  {CATEGORY_LABEL[f.category]} · {fmtSize(f.size)} · {f.uploaded_by_name || "Staff"} · {fmtDate(f.created_at)}
                </p>
              </div>
              <span className="ml-auto flex gap-1.5">
                <Button size="xs" variant="outline" onClick={() => download(f.id, f.original_filename)} data-testid={`document-download-${f.id}`}>
                  <Download className="h-3.5 w-3.5" /> Download
                </Button>
                <Button size="xs" variant="outline" onClick={() => onExtract(f.id)} data-testid={`document-extract-${f.id}`}>
                  AI extract
                </Button>
                <Button size="xs" variant="ghost" onClick={() => remove.mutate(f.id)} data-testid={`document-delete-${f.id}`}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </span>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function PatientAppointmentsTab({ patientId }: { patientId: string }) {
  const role = useRole();
  const [schedOpen, setSchedOpen] = useState(false);
  const { data: patient } = useQuery({
    queryKey: ["patient", patientId],
    queryFn: () => apiGet<Patient>(`/patients/${patientId}`),
    retry: false,
  });
  const { data: appts, isLoading, isError } = useQuery({
    queryKey: ["appointments", `patient_id=${patientId}`],
    queryFn: () => apiGet<Appointment[]>(`/appointments?patient_id=${patientId}`),
    retry: false,
  });

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <div>
          <CardTitle>Appointments</CardTitle>
          <CardDescription>All scheduled care for this patient.</CardDescription>
        </div>
        {can(role, "appointments.create") && (
          <Button size="sm" onClick={() => setSchedOpen(true)} data-testid="patient-schedule-appointment-btn">
            <Plus className="h-4 w-4" /> Schedule appointment
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-2" data-testid="patient-appointments">
        {isError && <p className="py-6 text-center text-sm text-muted-foreground">Appointments unavailable.</p>}
        {isLoading && <div className="space-y-2">{[0, 1].map((i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-muted" />)}</div>}
        {!isLoading && appts?.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No appointments yet.</p>}
        {appts?.map((a) => (
          <div key={a.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3" data-testid="patient-appointment-row">
            <CalendarDays className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="text-sm font-medium">{fmtDateTime(a.scheduled_at)}</span>
            <span className="text-sm text-muted-foreground">{a.reason || "Consultation"}</span>
            <span className="text-sm text-muted-foreground">· {a.doctor_name || "Unassigned"}</span>
            <Badge className={`border ${apptStatusBadge(a.status)}`}>{APPT_STATUS_LABEL[a.status]}</Badge>
            <span className="ml-auto"><AppointmentStatusActions id={a.id} status={a.status} /></span>
          </div>
        ))}
      </CardContent>
      <AppointmentDialog open={schedOpen} onOpenChange={setSchedOpen} patients={patient ? [patient] : undefined} defaultPatientId={patientId} />
    </Card>
  );
}
