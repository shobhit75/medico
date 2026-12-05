import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiGet, apiPatch, apiPost } from "@/lib/api";
import type { Member, Patient } from "@/lib/types";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";


type Medication = {
  medication_name: string; strength: string; dose: string; route: string; frequency: string;
  duration_days: number; quantity: number; refills: number; instructions: string;
};
type Prescription = {
  id: string; patient_id: string; patient_name: string; diagnosis: string; items: Medication[];
  status: "issued" | "discontinued"; prescriber_name: string; created_at: string;
};
type LabOrder = {
  id: string; patient_id: string; patient_name: string; test_name: string; specimen: string;
  priority: "routine" | "urgent" | "stat"; notes: string;
  status: "ordered" | "collected" | "processing" | "completed" | "cancelled";
  result_summary: string; ordered_by_name: string; created_at: string;
};
type WaitlistEntry = {
  id: string; patient_id: string; patient_name: string; doctor_id: string; doctor_name: string;
  requested_from: string; requested_until: string; priority: "routine" | "urgent";
  status: "waiting" | "contacted" | "booked" | "cancelled"; appointment_id?: string | null;
  notes: string; created_at: string;
};

type Admission = {
  id: string; patient_id: string; patient_name: string; ward: string; bed: string; diagnosis: string;
  status: "admitted" | "discharged"; admitted_by_name: string; admitted_at: string; discharged_at?: string | null;
};
type InvoiceLine = { description: string; quantity: number; unit_price_minor: number };
type Payment = { id: string; amount_minor: number; method: string; reference: string; received_by_name: string; received_at: string };
type Invoice = {
  id: string; patient_id: string; patient_name: string; currency: "INR" | "USD" | "EUR" | "GBP";
  lines: InvoiceLine[]; total_minor: number; amount_paid_minor: number; payments: Payment[];
  status: "draft" | "issued" | "part_paid" | "paid" | "void"; due_date?: string | null; created_at: string;
};

type Tab = "prescriptions" | "diagnostics" | "admissions" | "waitlist" | "billing";
const ROLE_TABS: Record<Tab, string[]> = {
  prescriptions: ["admin", "doctor", "nurse"],
  diagnostics: ["admin", "doctor", "nurse", "lab_technician"],
  admissions: ["admin", "doctor", "nurse"],
  waitlist: ["admin", "doctor", "nurse", "front_desk"],
  billing: ["admin", "front_desk", "billing_officer"],
};
const TAB_LABEL: Record<Tab, string> = {
  prescriptions: "Prescriptions", diagnostics: "Diagnostics", admissions: "Admissions", waitlist: "Waiting list", billing: "Billing",
};
const money = (minor: number, currency: Invoice["currency"]) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(minor / 100);
const field = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const fieldLabel = "grid gap-1.5 text-sm font-medium";

export default function ClinicalOperations() {
  const { data: member } = useQuery({ queryKey: ["me"], queryFn: () => apiGet<Member>("/me"), retry: false });
  const visibleTabs = (Object.keys(ROLE_TABS) as Tab[]).filter((tab) => ROLE_TABS[tab].includes(member?.role ?? ""));
  const [tab, setTab] = useState<Tab>("prescriptions");
  const activeTab = visibleTabs.includes(tab) ? tab : visibleTabs[0];
  const { data: patients } = useQuery({
    queryKey: ["patients", "operations"],
    queryFn: () => apiGet<Patient[]>("/patients"),
    enabled: !!member && ["admin", "doctor", "nurse", "front_desk"].includes(member.role),
    retry: false,
  });

  if (!member) return <p className="text-sm text-muted-foreground">Loading your staff profile…</p>;
  if (!visibleTabs.length) return <div className="rounded-lg border p-6"><h1 className="text-xl font-semibold">Clinical operations</h1><p className="mt-2 text-sm text-muted-foreground">Your role does not have access to prescriptions, diagnostics, admissions or billing.</p></div>;

  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-semibold">Clinical operations</h1><p className="text-sm text-muted-foreground">Medication orders, laboratory workflow, inpatient admissions and financial records.</p></div>
      <div className="flex flex-wrap gap-2 border-b pb-3" role="tablist" aria-label="Clinical operations">
        {visibleTabs.map((item) => (
          <Button key={item} size="sm" variant={activeTab === item ? "default" : "outline"} role="tab" aria-selected={activeTab === item} onClick={() => setTab(item)}>{TAB_LABEL[item]}</Button>
        ))}
      </div>
      {activeTab === "prescriptions" && <PrescriptionsPanel patients={patients ?? []} role={member.role} />}
      {activeTab === "diagnostics" && <DiagnosticsPanel patients={patients ?? []} canOrder={member.role !== "lab_technician"} />}
      {activeTab === "admissions" && <AdmissionsPanel patients={patients ?? []} role={member.role} />}
      {activeTab === "waitlist" && <WaitlistPanel patients={patients ?? []} canCreate={["admin", "doctor", "front_desk"].includes(member.role)} />}
      {activeTab === "billing" && <BillingPanel />}
      <p className="text-xs text-muted-foreground">Clinical records are for authorized staff. Verify medication orders and diagnostic results before acting. Invoice payments are ledger entries only; this application does not process card or UPI transactions.</p>
    </div>
  );
}

type PatientOption = Pick<Patient, "id" | "full_name" | "mrn">;

function PatientPicker({ patients, value, onChange }: { patients: PatientOption[]; value: string; onChange: (v: string) => void }) {
  return (
    <label className={fieldLabel}>Patient *
      <select required className={field} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Select patient</option>
        {patients.map((p) => <option key={p.id} value={p.id}>{p.full_name} · {p.mrn}</option>)}
      </select>
    </label>
  );
}

function PrescriptionsPanel({ patients, role }: { patients: Patient[]; role: string }) {
  const qc = useQueryClient();
  const canPrescribe = role === "admin" || role === "doctor";
  const [patientId, setPatientId] = useState("");
  const [diagnosis, setDiagnosis] = useState("");
  const [med, setMed] = useState({ medication_name: "", strength: "", dose: "", route: "oral", frequency: "Once daily", duration_days: 7, quantity: 7, refills: 0, instructions: "" });
  const { data, isLoading, isError } = useQuery({ queryKey: ["prescriptions"], queryFn: () => apiGet<Prescription[]>("/prescriptions"), retry: false });
  const create = useMutation({
    mutationFn: () => apiPost<Prescription>("/prescriptions", { patient_id: patientId, diagnosis, items: [med] }),
    onSuccess: () => { toast.success("Prescription issued"); setMed({ medication_name: "", strength: "", dose: "", route: "oral", frequency: "Once daily", duration_days: 7, quantity: 7, refills: 0, instructions: "" }); setDiagnosis(""); qc.invalidateQueries({ queryKey: ["prescriptions"] }); },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not issue prescription"),
  });
  const discontinue = useMutation({
    mutationFn: (id: string) => apiPost<Prescription>(`/prescriptions/${id}/discontinue`),
    onSuccess: () => { toast.success("Prescription discontinued"); qc.invalidateQueries({ queryKey: ["prescriptions"] }); },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not discontinue prescription"),
  });
  return (
    <div className="space-y-4">
      {canPrescribe && <Card><CardHeader><CardTitle>Issue prescription</CardTitle><CardDescription>Only doctors and administrators can issue or discontinue prescriptions.</CardDescription></CardHeader>
        <CardContent><form className="grid gap-3 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <PatientPicker patients={patients} value={patientId} onChange={setPatientId} />
          <label className={fieldLabel}>Diagnosis / indication<input className={field} value={diagnosis} maxLength={500} onChange={(e) => setDiagnosis(e.target.value)} /></label>
          <label className={fieldLabel}>Medication name *<input required className={field} value={med.medication_name} onChange={(e) => setMed({ ...med, medication_name: e.target.value })} /></label>
          <label className={fieldLabel}>Strength<input className={field} value={med.strength} onChange={(e) => setMed({ ...med, strength: e.target.value })} /></label>
          <label className={fieldLabel}>Dose *<input required className={field} value={med.dose} onChange={(e) => setMed({ ...med, dose: e.target.value })} /></label>
          <label className={fieldLabel}>Route<select className={field} value={med.route} onChange={(e) => setMed({ ...med, route: e.target.value })}><option value="oral">Oral</option><option value="topical">Topical</option><option value="inhaled">Inhaled</option><option value="intravenous">Intravenous</option><option value="intramuscular">Intramuscular</option><option value="subcutaneous">Subcutaneous</option><option value="other">Other</option></select></label>
          <label className={fieldLabel}>Frequency *<input required className={field} value={med.frequency} onChange={(e) => setMed({ ...med, frequency: e.target.value })} /></label>
          <label className={fieldLabel}>Duration (days) *<input required type="number" min="1" max="365" className={field} value={med.duration_days} onChange={(e) => setMed({ ...med, duration_days: Number(e.target.value) })} /></label>
          <label className={fieldLabel}>Quantity *<input required type="number" min="1" max="10000" className={field} value={med.quantity} onChange={(e) => setMed({ ...med, quantity: Number(e.target.value) })} /></label>
          <label className={fieldLabel}>Refills<input type="number" min="0" max="12" className={field} value={med.refills} onChange={(e) => setMed({ ...med, refills: Number(e.target.value) })} /></label>
          <label className={`${fieldLabel} md:col-span-2`}>Instructions<textarea className="min-h-20 rounded-md border bg-background p-3 text-sm" value={med.instructions} onChange={(e) => setMed({ ...med, instructions: e.target.value })} /></label>
          <div className="md:col-span-2"><Button type="submit" disabled={!patientId || !med.medication_name || !med.dose || !med.frequency || create.isPending}>{create.isPending ? "Issuing…" : "Issue prescription"}</Button></div>
        </form></CardContent></Card>}
      <Card><CardHeader><CardTitle>Prescription history</CardTitle><CardDescription>{isError ? "Could not load prescriptions." : isLoading ? "Loading…" : `${data?.length ?? 0} prescription(s)`}</CardDescription></CardHeader>
        <CardContent className="space-y-3">{data?.map((rx) => <div key={rx.id} className="rounded-lg border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-medium">{rx.patient_name}</p><p className="text-xs text-muted-foreground">{rx.diagnosis || "No indication recorded"} · {new Date(rx.created_at).toLocaleString()}</p></div><Badge variant="outline">{rx.status}</Badge></div>
          <ul className="mt-2 space-y-1 text-sm">{rx.items.map((item, i) => <li key={i}>{item.medication_name} {item.strength} — {item.dose}, {item.route}, {item.frequency}, {item.duration_days} day(s), qty {item.quantity}</li>)}</ul>
          <div className="mt-2 flex items-center justify-between"><p className="text-xs text-muted-foreground">Prescribed by {rx.prescriber_name || "Clinician"}</p>{canPrescribe && rx.status === "issued" && <Button size="xs" variant="outline" disabled={discontinue.isPending} onClick={() => { if (window.confirm("Discontinue this prescription?")) discontinue.mutate(rx.id); }}>Discontinue</Button>}</div>
        </div>)}
        {!isLoading && !isError && !data?.length && <p className="py-6 text-center text-sm text-muted-foreground">No prescriptions recorded.</p>}
        </CardContent></Card>
    </div>
  );
}

function DiagnosticsPanel({ patients, canOrder }: { patients: Patient[]; canOrder: boolean }) {
  const qc = useQueryClient();
  const [patientId, setPatientId] = useState("");
  const [testName, setTestName] = useState("");
  const [specimen, setSpecimen] = useState("");
  const [priority, setPriority] = useState("routine");
  const [notes, setNotes] = useState("");
  const [results, setResults] = useState<Record<string, string>>({});
  const { data, isLoading, isError } = useQuery({ queryKey: ["lab-orders"], queryFn: () => apiGet<LabOrder[]>("/lab-orders"), retry: false });
  const create = useMutation({
    mutationFn: () => apiPost<LabOrder>("/lab-orders", { patient_id: patientId, test_name: testName, specimen, priority, notes }),
    onSuccess: () => { toast.success("Lab order created"); setTestName(""); setSpecimen(""); setNotes(""); qc.invalidateQueries({ queryKey: ["lab-orders"] }); },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not create lab order"),
  });
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, string> }) => apiPatch<LabOrder>(`/lab-orders/${id}`, body),
    onSuccess: () => { toast.success("Lab order updated"); qc.invalidateQueries({ queryKey: ["lab-orders"] }); },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not update lab order"),
  });
  const next: Record<LabOrder["status"], string | null> = { ordered: "collected", collected: "processing", processing: "completed", completed: null, cancelled: null };
  return (
    <div className="space-y-4">
      {canOrder && <Card><CardHeader><CardTitle>Order diagnostic test</CardTitle><CardDescription>Record the test, specimen and urgency. Results must be entered and reviewed by qualified staff.</CardDescription></CardHeader>
        <CardContent><form className="grid gap-3 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <PatientPicker patients={patients} value={patientId} onChange={setPatientId} />
          <label className={fieldLabel}>Test name *<input required className={field} value={testName} onChange={(e) => setTestName(e.target.value)} /></label>
          <label className={fieldLabel}>Specimen<input className={field} value={specimen} onChange={(e) => setSpecimen(e.target.value)} /></label>
          <label className={fieldLabel}>Priority<select className={field} value={priority} onChange={(e) => setPriority(e.target.value)}><option value="routine">Routine</option><option value="urgent">Urgent</option><option value="stat">STAT</option></select></label>
          <label className={`${fieldLabel} md:col-span-2`}>Clinical notes<textarea className="min-h-16 rounded-md border bg-background p-3 text-sm" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          <div className="md:col-span-2"><Button type="submit" disabled={!patientId || !testName || create.isPending}>Create lab order</Button></div>
        </form></CardContent></Card>}
      <Card><CardHeader><CardTitle>Diagnostic workflow</CardTitle><CardDescription>{isError ? "Could not load lab orders." : isLoading ? "Loading…" : `${data?.length ?? 0} order(s)`}</CardDescription></CardHeader>
        <CardContent className="space-y-3">{data?.map((order) => <div key={order.id} className="rounded-lg border p-3">
          <div className="flex flex-wrap justify-between gap-2"><div><p className="font-medium">{order.test_name} · {order.patient_name}</p><p className="text-xs text-muted-foreground">{order.specimen || "Specimen not specified"} · {order.priority.toUpperCase()} · {new Date(order.created_at).toLocaleString()}</p></div><Badge variant="outline">{order.status}</Badge></div>
          {order.notes && <p className="mt-2 text-sm text-muted-foreground">{order.notes}</p>}
          {order.result_summary && <p className="mt-2 whitespace-pre-wrap rounded bg-muted p-2 text-sm">{order.result_summary}</p>}
          <div className="mt-3 flex flex-wrap gap-2"><textarea aria-label={`Result for ${order.test_name}`} className="min-h-16 min-w-64 flex-1 rounded-md border bg-background p-2 text-sm" placeholder="Result summary (no file attachments)" value={results[order.id] ?? order.result_summary} onChange={(e) => setResults({ ...results, [order.id]: e.target.value })} />
            <div className="flex flex-col gap-2"><Button size="xs" variant="outline" disabled={!results[order.id]?.trim() || update.isPending} onClick={() => update.mutate({ id: order.id, body: { result_summary: results[order.id] } })}>Save result</Button>
              {next[order.status] && <Button size="xs" disabled={update.isPending} onClick={() => update.mutate({ id: order.id, body: { status: next[order.status]! } })}>Mark {next[order.status]}</Button>}
              {["ordered", "collected"].includes(order.status) && <Button size="xs" variant="ghost" onClick={() => update.mutate({ id: order.id, body: { status: "cancelled" } })}>Cancel order</Button>}
            </div></div>
        </div>)}
        {!isLoading && !isError && !data?.length && <p className="py-6 text-center text-sm text-muted-foreground">No diagnostic orders.</p>}
        </CardContent></Card>
    </div>
  );
}

type WardOption = { id: string; name: string; department_name: string; active: boolean };
type BedOption = { id: string; ward_id: string; code: string; category: string; active: boolean; occupied: boolean };

function AdmissionsPanel({ patients, role }: { patients: Patient[]; role: string }) {
  const qc = useQueryClient();
  const [patientId, setPatientId] = useState("");
  const [ward, setWard] = useState("");
  const [wardId, setWardId] = useState("");
  const [bed, setBed] = useState("");
  const [diagnosis, setDiagnosis] = useState("");
  const [notes, setNotes] = useState("");
  const { data: wards } = useQuery({ queryKey: ["wards"], queryFn: () => apiGet<WardOption[]>("/wards"), retry: false });
  const { data: beds } = useQuery({
    queryKey: ["beds", wardId],
    queryFn: () => apiGet<BedOption[]>(`/beds?ward_id=${encodeURIComponent(wardId)}`),
    enabled: !!wardId,
    retry: false,
  });
  const { data, isLoading, isError } = useQuery({ queryKey: ["admissions"], queryFn: () => apiGet<Admission[]>("/admissions"), retry: false });
  const create = useMutation({
    mutationFn: () => apiPost<Admission>("/admissions", { patient_id: patientId, ward, bed, diagnosis, notes }),
    onSuccess: () => {
      toast.success("Patient admitted");
      setPatientId(""); setWard(""); setWardId(""); setBed(""); setDiagnosis(""); setNotes("");
      qc.invalidateQueries({ queryKey: ["admissions"] }); qc.invalidateQueries({ queryKey: ["patients"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Admission failed"),
  });
  const discharge = useMutation({
    mutationFn: (id: string) => apiPost<Admission>(`/admissions/${id}/discharge`),
    onSuccess: () => {
      toast.success("Patient discharged");
      qc.invalidateQueries({ queryKey: ["admissions"] }); qc.invalidateQueries({ queryKey: ["patients"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Discharge failed"),
  });
  const directoryConfigured = !!wards?.length;
  return (
    <div className="space-y-4">
      <Card><CardHeader><CardTitle>Admit patient</CardTitle><CardDescription>When the hospital ward and bed directory is configured, only registered active beds can be assigned.</CardDescription></CardHeader>
        <CardContent><form className="grid gap-3 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <PatientPicker patients={patients.filter((p) => p.status !== "discharged")} value={patientId} onChange={setPatientId} />
          {directoryConfigured ? <>
            <label className={fieldLabel}>Ward *
              <select required className={field} value={wardId} onChange={(e) => {
                const selected = wards?.find((item) => item.id === e.target.value);
                setWardId(e.target.value); setWard(selected?.name ?? ""); setBed("");
              }}>
                <option value="">Select active ward</option>{wards?.map((item) => <option key={item.id} value={item.id}>{item.name}{item.department_name ? ` · ${item.department_name}` : ""}</option>)}
              </select>
            </label>
            <label className={fieldLabel}>Bed *
              <select required className={field} value={bed} disabled={!wardId || !beds?.some((item) => !item.occupied)} onChange={(e) => setBed(e.target.value)}>
                <option value="">Select registered bed</option>{beds?.filter((item) => !item.occupied).map((item) => <option key={item.id} value={item.code}>{item.code} · {item.category}</option>)}
              </select>
            </label>
          </> : <>
            <label className={fieldLabel}>Ward *<input required className={field} value={ward} onChange={(e) => setWard(e.target.value)} /></label>
            <label className={fieldLabel}>Bed *<input required className={field} value={bed} onChange={(e) => setBed(e.target.value)} /></label>
          </>}
          <label className={fieldLabel}>Admission diagnosis *<input required className={field} value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} /></label>
          <label className={`${fieldLabel} md:col-span-2`}>Notes<textarea className="min-h-16 rounded-md border bg-background p-3 text-sm" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          <div className="md:col-span-2"><Button type="submit" disabled={!patientId || !ward || !bed || !diagnosis || create.isPending}>Admit patient</Button></div>
        </form></CardContent></Card>
      <Card><CardHeader><CardTitle>Current admissions</CardTitle><CardDescription>{isError ? "Could not load admissions." : isLoading ? "Loading…" : `${data?.length ?? 0} active admission(s)`}</CardDescription></CardHeader>
        <CardContent className="space-y-2">{data?.map((admission) => <div key={admission.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
          <div className="min-w-40 flex-1"><p className="font-medium">{admission.patient_name}</p><p className="text-xs text-muted-foreground">{admission.ward} · Bed {admission.bed} · {admission.diagnosis}</p></div><Badge variant="outline">{admission.status}</Badge>
          {(role === "admin" || role === "doctor") && admission.status === "admitted" && <Button size="xs" variant="outline" disabled={discharge.isPending} onClick={() => { if (window.confirm(`Discharge ${admission.patient_name}?`)) discharge.mutate(admission.id); }}>Discharge</Button>}
        </div>)}
        {!isLoading && !isError && !data?.length && <p className="py-6 text-center text-sm text-muted-foreground">No active admissions.</p>}
        </CardContent></Card>
    </div>
  );
}

function WaitlistPanel({ patients, canCreate }: { patients: Patient[]; canCreate: boolean }) {
  const qc = useQueryClient();
  const [patientId, setPatientId] = useState("");
  const [requestedFrom, setRequestedFrom] = useState("");
  const [requestedUntil, setRequestedUntil] = useState("");
  const [priority, setPriority] = useState<"routine" | "urgent">("routine");
  const [notes, setNotes] = useState("");
  const [selectedAppointments, setSelectedAppointments] = useState<Record<string, string>>({});
  const { data: entries, isLoading, isError } = useQuery({
    queryKey: ["waitlist"],
    queryFn: () => apiGet<WaitlistEntry[]>("/waitlist"),
    retry: false,
  });
  const { data: appointments = [] } = useQuery({
    queryKey: ["appointments", "waitlist"],
    queryFn: () => apiGet<import("@/lib/types").Appointment[]>("/appointments"),
    enabled: !!entries?.some((entry) => entry.status === "contacted"),
    retry: false,
  });
  const create = useMutation({
    mutationFn: () => apiPost<WaitlistEntry>("/waitlist", {
      patient_id: patientId,
      requested_from: new Date(requestedFrom).toISOString(),
      requested_until: new Date(requestedUntil).toISOString(),
      priority,
      notes,
    }),
    onSuccess: () => {
      toast.success("Patient added to the waiting list");
      setPatientId(""); setRequestedFrom(""); setRequestedUntil(""); setNotes(""); setPriority("routine");
      qc.invalidateQueries({ queryKey: ["waitlist"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not add patient to waiting list"),
  });
  const transition = useMutation({
    mutationFn: ({ id, to_status, appointment_id }: { id: string; to_status: WaitlistEntry["status"]; appointment_id?: string }) =>
      apiPost<WaitlistEntry>(`/waitlist/${id}/status`, { to_status, appointment_id }),
    onSuccess: () => { toast.success("Waiting-list status updated"); qc.invalidateQueries({ queryKey: ["waitlist"] }); qc.invalidateQueries({ queryKey: ["appointments"] }); },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not update waiting-list status"),
  });
  const candidates = (patient: string) => appointments.filter((a) => a.patient_id === patient && !["cancelled", "no_show"].includes(a.status));
  return (
    <div className="space-y-4">
      {canCreate && <Card><CardHeader><CardTitle>Add to waiting list</CardTitle><CardDescription>Use the browser's local time; the API stores the request window as UTC timestamps.</CardDescription></CardHeader>
        <CardContent><form className="grid gap-3 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <div className="md:col-span-2"><PatientPicker patients={patients} value={patientId} onChange={setPatientId} /></div>
          <label className={fieldLabel}>Requested from *<input required type="datetime-local" className={field} value={requestedFrom} onChange={(e) => setRequestedFrom(e.target.value)} /></label>
          <label className={fieldLabel}>Requested until *<input required type="datetime-local" className={field} value={requestedUntil} min={requestedFrom || undefined} onChange={(e) => setRequestedUntil(e.target.value)} /></label>
          <label className={fieldLabel}>Priority<select className={field} value={priority} onChange={(e) => setPriority(e.target.value as "routine" | "urgent")}><option value="routine">Routine</option><option value="urgent">Urgent</option></select></label>
          <label className={fieldLabel}>Notes<input className={field} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          <div className="md:col-span-2"><Button type="submit" disabled={!patientId || !requestedFrom || !requestedUntil || new Date(requestedUntil) < new Date(requestedFrom) || create.isPending}>Add to waiting list</Button></div>
        </form></CardContent></Card>}
      <Card><CardHeader><CardTitle>Waiting-list queue</CardTitle><CardDescription>{isError ? "Could not load the queue." : isLoading ? "Loading…" : `${entries?.length ?? 0} entry/entries`}</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          {entries?.map((entry) => <div key={entry.id} className="rounded-lg border p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div><p className="font-medium">{entry.patient_name}</p><p className="text-xs text-muted-foreground">{new Date(entry.requested_from).toLocaleString()} – {new Date(entry.requested_until).toLocaleString()}</p><p className="text-xs text-muted-foreground">{entry.doctor_name ? `Clinician: ${entry.doctor_name} · ` : ""}{entry.notes || "No additional notes"}</p></div>
              <div className="flex gap-2"><Badge variant={entry.priority === "urgent" ? "destructive" : "outline"}>{entry.priority}</Badge><Badge variant="outline">{entry.status}</Badge></div>
            </div>
            {entry.status === "waiting" && <div className="mt-3 flex flex-wrap gap-2"><Button size="xs" onClick={() => transition.mutate({ id: entry.id, to_status: "contacted" })} disabled={transition.isPending}>Mark contacted</Button><Button size="xs" variant="outline" onClick={() => transition.mutate({ id: entry.id, to_status: "cancelled" })} disabled={transition.isPending}>Cancel</Button></div>}
            {entry.status === "contacted" && <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className={fieldLabel}>Matching appointment<select className={field} value={selectedAppointments[entry.id] ?? ""} onChange={(e) => setSelectedAppointments((old) => ({ ...old, [entry.id]: e.target.value }))}>
                <option value="">Select an appointment</option>
                {candidates(entry.patient_id).map((appointment) => <option key={appointment.id} value={appointment.id}>{new Date(appointment.scheduled_at).toLocaleString()} · {appointment.doctor_name || "Unassigned clinician"} · {appointment.status}</option>)}
              </select></label>
              <Button size="xs" disabled={!selectedAppointments[entry.id] || transition.isPending} onClick={() => transition.mutate({ id: entry.id, to_status: "booked", appointment_id: selectedAppointments[entry.id] })}>Mark booked</Button>
              <Button size="xs" variant="outline" onClick={() => transition.mutate({ id: entry.id, to_status: "waiting" })} disabled={transition.isPending}>Reopen</Button>
              <Button size="xs" variant="outline" onClick={() => transition.mutate({ id: entry.id, to_status: "cancelled" })} disabled={transition.isPending}>Cancel</Button>
            </div>}
          </div>)}
          {!isLoading && !isError && !entries?.length && <p className="py-6 text-center text-sm text-muted-foreground">No patients are currently waiting.</p>}
        </CardContent></Card>
    </div>
  );
}

function BillingPanel() {
  const qc = useQueryClient();
  const [patientId, setPatientId] = useState("");
  const [patientSearch, setPatientSearch] = useState("");
  const { data: patientOptions = [] } = useQuery({
    queryKey: ["billing-patient-lookup", patientSearch],
    queryFn: () => apiGet<PatientOption[]>(`/billing/patients?q=${encodeURIComponent(patientSearch)}`),
    enabled: patientSearch.trim().length >= 2,
    retry: false,
  });
  const [description, setDescription] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [unitPrice, setUnitPrice] = useState("");
  const [currency, setCurrency] = useState<Invoice["currency"]>("INR");
  const [payments, setPayments] = useState<Record<string, string>>({});
  const { data, isLoading, isError } = useQuery({ queryKey: ["invoices"], queryFn: () => apiGet<Invoice[]>("/invoices"), retry: false });
  const create = useMutation({
    mutationFn: () => apiPost<Invoice>("/invoices", { patient_id: patientId, currency, lines: [{ description, quantity, unit_price_minor: Math.round(Number(unitPrice) * 100) }] }),
    onSuccess: () => { toast.success("Invoice drafted"); setDescription(""); setUnitPrice(""); setQuantity(1); qc.invalidateQueries({ queryKey: ["invoices"] }); },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not create invoice"),
  });
  const issue = useMutation({
    mutationFn: (id: string) => apiPost<Invoice>(`/invoices/${id}/issue`),
    onSuccess: () => { toast.success("Invoice issued"); qc.invalidateQueries({ queryKey: ["invoices"] }); },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not issue invoice"),
  });
  const pay = useMutation({
    mutationFn: ({ id, amount }: { id: string; amount: number }) => apiPost<Invoice>(`/invoices/${id}/payments`, { amount_minor: Math.round(amount * 100), method: "upi", reference: "" }),
    onSuccess: () => { toast.success("Payment entry recorded"); qc.invalidateQueries({ queryKey: ["invoices"] }); },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not record payment"),
  });
  return (
    <div className="space-y-4">
      <Card><CardHeader><CardTitle>Create invoice</CardTitle><CardDescription>Amounts are entered in the selected currency's major unit and stored as integer minor units.</CardDescription></CardHeader>
        <CardContent><form className="grid gap-3 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <label className={fieldLabel}>Find patient *<input className={field} value={patientSearch} minLength={2} maxLength={80} onChange={(e) => { setPatientSearch(e.target.value); setPatientId(""); }} placeholder="Search name or MRN" /></label>
          <label className={fieldLabel}>Patient record<select required className={field} value={patientId} onChange={(e) => setPatientId(e.target.value)}>
            <option value="">Choose matching patient</option>
            {patientOptions.map((p) => <option key={p.id} value={p.id}>{p.full_name} · {p.mrn}</option>)}
          </select></label>
          <label className={fieldLabel}>Currency<select className={field} value={currency} onChange={(e) => setCurrency(e.target.value as Invoice["currency"])}><option value="INR">INR — Indian rupee</option><option value="USD">USD — US dollar</option><option value="EUR">EUR — Euro</option><option value="GBP">GBP — Pound sterling</option></select></label>
          <label className={fieldLabel}>Line item *<input required className={field} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
          <label className={fieldLabel}>Quantity *<input required type="number" min="1" max="10000" className={field} value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} /></label>
          <label className={fieldLabel}>Unit price ({currency}) *<input required type="number" min="0" step="0.01" className={field} value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} /></label>
          <div className="md:col-span-2"><Button type="submit" disabled={!patientId || !description || unitPrice === "" || Number(unitPrice) < 0 || create.isPending}>Create draft invoice</Button></div>
        </form></CardContent></Card>
      <Card><CardHeader><CardTitle>Invoices & payment ledger</CardTitle><CardDescription>{isError ? "Could not load invoices." : isLoading ? "Loading…" : `${data?.length ?? 0} invoice(s)`}</CardDescription></CardHeader>
        <CardContent className="space-y-3">{data?.map((invoice) => {
          const due = invoice.total_minor - invoice.amount_paid_minor;
          return <div key={invoice.id} className="rounded-lg border p-3">
            <div className="flex flex-wrap justify-between gap-2"><div><p className="font-medium">{invoice.patient_name}</p><p className="text-xs text-muted-foreground">{invoice.lines.map((line) => `${line.description} × ${line.quantity}`).join(", ")}</p></div><Badge variant="outline">{invoice.status}</Badge></div>
            <div className="mt-2 flex flex-wrap gap-4 text-sm"><span>Total: <b>{money(invoice.total_minor, invoice.currency)}</b></span><span>Paid: {money(invoice.amount_paid_minor, invoice.currency)}</span><span>Due: <b>{money(due, invoice.currency)}</b></span></div>
            {invoice.status === "draft" && <Button className="mt-3" size="xs" onClick={() => issue.mutate(invoice.id)} disabled={issue.isPending}>Issue invoice</Button>}
            {["issued", "part_paid"].includes(invoice.status) && <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); const amount = Number(payments[invoice.id]); if (amount > 0 && amount <= due / 100) pay.mutate({ id: invoice.id, amount }); }}>
              <label className={fieldLabel}>Record payment ({invoice.currency})<input className={field} required type="number" step="0.01" min="0.01" max={(due / 100).toFixed(2)} value={payments[invoice.id] ?? ""} onChange={(e) => setPayments({ ...payments, [invoice.id]: e.target.value })} /></label>
              <Button size="sm" type="submit" disabled={!payments[invoice.id] || Number(payments[invoice.id]) <= 0 || Number(payments[invoice.id]) > due / 100 || pay.isPending}>Record UPI payment</Button>
            </form>}
            {invoice.payments.length > 0 && <div className="mt-2 border-t pt-2 text-xs text-muted-foreground">{invoice.payments.map((payment) => <p key={payment.id}>{money(payment.amount_minor, invoice.currency)} · {payment.method} · {new Date(payment.received_at).toLocaleString()}</p>)}</div>}
          </div>;
        })}
        {!isLoading && !isError && !data?.length && <p className="py-6 text-center text-sm text-muted-foreground">No invoices created.</p>}
        </CardContent></Card>
    </div>
  );
}
