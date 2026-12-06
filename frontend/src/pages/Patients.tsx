import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Download, Plus } from "lucide-react";
import { apiDownload, apiGet } from "@/lib/api";
import { toast } from "sonner";
import type { Patient, PatientStatus } from "@/lib/types";
import { PATIENT_STATUS_LABEL, patientStatusBadge } from "@/lib/status";
import { ageFrom, fmtDate } from "@/lib/format";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NewPatientDialog } from "@/components/patients/NewPatientDialog";
import { cn } from "@/lib/utils";

const FILTERS: { value: PatientStatus | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "intake", label: "Intake" },
  { value: "active", label: "Active care" },
  { value: "discharged", label: "Discharged" },
];

export default function Patients() {
  const [searchParams] = useSearchParams();
  const [q, setQ] = useState(searchParams.get("q") ?? "");
  const [debouncedQ, setDebouncedQ] = useState(searchParams.get("q") ?? "");
  const [status, setStatus] = useState<PatientStatus | "all">("all");
  const [urgentOnly, setUrgentOnly] = useState(false);
  const [newPatient, setNewPatient] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  const params = new URLSearchParams();
  if (debouncedQ.trim()) params.set("q", debouncedQ.trim());
  if (status !== "all") params.set("status", status);
  if (urgentOnly) params.set("urgent", "true");
  const qs = params.toString();

  const { data: patients, isLoading, isError } = useQuery({
    queryKey: ["patients", qs],
    queryFn: () => apiGet<Patient[]>(`/patients${qs ? `?${qs}` : ""}`),
    retry: false,
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Patients</h1>
          <p className="text-sm text-muted-foreground">Search, filter and open patient records.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            data-testid="patients-export-excel-btn"
            onClick={() => {
              const exportParams = new URLSearchParams();
              if (debouncedQ.trim()) exportParams.set("q", debouncedQ.trim());
              if (status !== "all") exportParams.set("status", status);
              if (urgentOnly) exportParams.set("urgent", "true");
              const exportQuery = exportParams.toString();
              apiDownload(
                `/patients/export.xlsx${exportQuery ? `?${exportQuery}` : ""}`,
                "medicore-patients.xlsx",
              )
                .then(() => toast.success("Patient Excel download started"))
                .catch((err) => toast.error(err instanceof Error ? err.message : "Excel export failed"));
            }}
          >
            <Download className="h-4 w-4" /> Export Excel
          </Button>
          <Button size="sm" onClick={() => setNewPatient(true)} data-testid="patients-new-patient-btn">
            <Plus className="h-4 w-4" /> New patient
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Filter by name or MRN…"
          className="max-w-xs"
          aria-label="Filter patients"
          data-testid="patient-filter-input"
        />
        {FILTERS.map((f) => (
          <Button
            key={f.value}
            size="xs"
            variant={status === f.value ? "default" : "outline"}
            onClick={() => setStatus(f.value)}
            data-testid={`patient-status-chip-${f.value}`}
          >
            {f.label}
          </Button>
        ))}
        <Button
          size="xs"
          variant={urgentOnly ? "destructive" : "outline"}
          onClick={() => setUrgentOnly((v) => !v)}
          data-testid="patient-urgent-chip"
        >
          <AlertTriangle className="h-3.5 w-3.5" /> Urgent
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Patient registry</CardTitle>
          <CardDescription>{isError ? "Live data unavailable." : isLoading ? "Loading…" : `${patients?.length ?? 0} record(s)`}</CardDescription>
        </CardHeader>
        <CardContent>
          <Table data-testid="patients-table">
            <TableHeader>
              <TableRow>
                <TableHead>Patient</TableHead>
                <TableHead>MRN</TableHead>
                <TableHead>Age / Sex</TableHead>
                <TableHead>Primary diagnosis</TableHead>
                <TableHead>Doctor</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Registered</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {patients?.map((p) => (
                <TableRow key={p.id} className="transition-colors duration-150 hover:bg-muted/50">
                  <TableCell>
                    <Link to={`/patients/${p.id}`} className="font-medium hover:underline" data-testid={`patient-link-${p.mrn}`}>
                      {p.full_name}
                      {p.urgent && <Badge className="ml-2 border bg-[#FFE4E6] text-[#9F1239]"><AlertTriangle className="h-3 w-3" /> Urgent</Badge>}
                    </Link>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{p.mrn}</TableCell>
                  <TableCell>{ageFrom(p.dob)} · {p.sex}</TableCell>
                  <TableCell className="max-w-56 truncate">{p.primary_diagnosis || "—"}</TableCell>
                  <TableCell>{p.assigned_doctor_name || "Unassigned"}</TableCell>
                  <TableCell>
                    <Badge className={cn("border", patientStatusBadge(p.status))} data-testid={`patient-status-${p.mrn}`}>
                      {PATIENT_STATUS_LABEL[p.status]}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">{fmtDate(p.created_at)}</TableCell>
                </TableRow>
              ))}
              {!isLoading && !isError && patients?.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="py-10 text-center text-sm text-muted-foreground">
                    No patients match these filters.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <NewPatientDialog open={newPatient} onOpenChange={setNewPatient} />
    </div>
  );
}
