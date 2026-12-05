import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { apiGet } from "@/lib/api";
import type { Member } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type Report = {
  period: { start: string; end_exclusive: string };
  patients: Record<string, number>;
  appointments: Record<string, number>;
  laboratory: Record<string, number>;
  admissions: { active: number; discharged_in_range: number };
  billing?: Record<string, { invoiced_minor: number; paid_minor: number; outstanding_minor: number; invoice_count: number }>;
  resource_utilization: { active_beds: number; occupied_beds: number; active_doctor_schedules: number };
};

const number = (value: number) => new Intl.NumberFormat("en-IN").format(value);
const currency = (minor: number, code: string) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: code }).format(minor / 100);
const label = (key: string) => key.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());

function downloadCsv(report: Report) {
  const rows: string[][] = [
    ["MediCore operational report"],
    ["Start", report.period.start],
    ["End (exclusive)", report.period.end_exclusive],
    [],
    ["Patient status", "Count"],
    ...Object.entries(report.patients).map(([key, value]) => [label(key), String(value)]),
    [],
    ["Appointment status", "Count"],
    ...Object.entries(report.appointments).map(([key, value]) => [label(key), String(value)]),
    [],
    ["Laboratory status", "Count"],
    ...Object.entries(report.laboratory).map(([key, value]) => [label(key), String(value)]),
    [],
    ["Admission metric", "Count"],
    ["Currently admitted", String(report.admissions.active)],
    ["Discharged in period", String(report.admissions.discharged_in_range)],
    [],
    ["Resources", "Count"],
    ["Active beds", String(report.resource_utilization.active_beds)],
    ["Occupied beds", String(report.resource_utilization.occupied_beds)],
    ["Active doctor schedules", String(report.resource_utilization.active_doctor_schedules)],
  ];
  if (report.billing) {
    rows.push([], ["Billing currency", "Invoices", "Invoiced minor units", "Paid minor units", "Outstanding minor units"]);
    for (const [code, item] of Object.entries(report.billing)) {
      rows.push([code, String(item.invoice_count), String(item.invoiced_minor), String(item.paid_minor), String(item.outstanding_minor)]);
    }
  }
  const csv = rows.map((row) => row.map((cell) => `"${String(cell ?? "").replaceAll('"', '""')}"`).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = "medicore-report.csv"; a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function MetricCard({ title, value, description }: { title: string; value: string | number; description?: string }) {
  return <Card><CardContent className="pt-5"><p className="text-sm text-muted-foreground">{title}</p><p className="mt-1 font-mono text-2xl font-semibold">{value}</p>{description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}</CardContent></Card>;
}
function Breakdown({ title, rows }: { title: string; rows: Record<string, number> }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent className="space-y-3">
    {Object.entries(rows).length ? Object.entries(rows).map(([key, value]) => <div key={key} className="flex items-center justify-between gap-3 text-sm"><span className="text-muted-foreground">{label(key)}</span><b className="font-mono">{number(value)}</b></div>) : <p className="text-sm text-muted-foreground">No activity in this period.</p>}
  </CardContent></Card>;
}

export default function Reports() {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const { data: member } = useQuery({ queryKey: ["me"], queryFn: () => apiGet<Member>("/me"), retry: false });
  const params = new URLSearchParams();
  if (start) params.set("start", start);
  if (end) params.set("end", end);
  const query = params.toString();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["reports", query],
    queryFn: () => apiGet<Report>(`/reports/summary${query ? `?${query}` : ""}`),
    enabled: !!member,
    retry: false,
  });
  return <div className="space-y-6">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">Reports & analytics</h1><p className="text-sm text-muted-foreground">Operational activity, care volume and resource utilization.</p></div>
      <Button variant="outline" size="sm" disabled={!data} onClick={() => data && downloadCsv(data)}><Download className="mr-1 h-4 w-4" />Export CSV</Button>
    </div>
    <Card><CardContent className="flex flex-wrap items-end gap-3 pt-5">
      <label className="grid gap-1 text-sm">Start date<Input type="date" value={start} max={end || undefined} onChange={(e) => setStart(e.target.value)} /></label>
      <label className="grid gap-1 text-sm">End date<Input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} /></label>
      <Button variant="outline" size="sm" onClick={() => { setStart(""); setEnd(""); }}>Current month</Button>
      <Button size="sm" onClick={() => void refetch()} disabled={isLoading}>Refresh report</Button>
      {data && <p className="ml-auto text-xs text-muted-foreground">Range: {new Date(data.period.start).toLocaleDateString()} – {new Date(data.period.end_exclusive).toLocaleDateString()} (end exclusive)</p>}
    </CardContent></Card>
    {isError && <p role="alert" className="text-sm text-destructive">Could not load reports. Check your role and backend availability.</p>}
    {isLoading && <p className="text-sm text-muted-foreground">Calculating report…</p>}
    {data && <>
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="Patients in intake" value={number(data.patients.intake ?? 0)} />
        <MetricCard title="Patients in active care" value={number(data.patients.active ?? 0)} />
        <MetricCard title="Discharged patients" value={number(data.patients.discharged ?? 0)} />
        <MetricCard title="Currently admitted" value={number(data.admissions.active)} />
      </section>
      <section className="grid gap-4 lg:grid-cols-3">
        <Breakdown title="Appointments" rows={data.appointments} />
        <Breakdown title="Laboratory workflow" rows={data.laboratory} />
        <Card><CardHeader><CardTitle>Admissions & resources</CardTitle><CardDescription>Current snapshot plus selected-period discharges.</CardDescription></CardHeader><CardContent className="space-y-3 text-sm">
          <div className="flex justify-between"><span className="text-muted-foreground">Discharged in period</span><b>{number(data.admissions.discharged_in_range)}</b></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Active beds</span><b>{number(data.resource_utilization.active_beds)}</b></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Occupied beds</span><b>{number(data.resource_utilization.occupied_beds)}</b></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Active doctor schedules</span><b>{number(data.resource_utilization.active_doctor_schedules)}</b></div>
        </CardContent></Card>
      </section>
      {data.billing && <Card><CardHeader><CardTitle>Billing summary</CardTitle><CardDescription>Reported separately by currency; no cross-currency totals are combined.</CardDescription></CardHeader><CardContent className="grid gap-3 md:grid-cols-2">
        {Object.entries(data.billing).map(([code, item]) => <div key={code} className="rounded-lg border p-4">
          <p className="font-semibold">{code} · {item.invoice_count} invoice(s)</p>
          <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
            <div><p className="text-muted-foreground">Invoiced</p><p className="mt-1 font-mono font-semibold">{currency(item.invoiced_minor, code)}</p></div>
            <div><p className="text-muted-foreground">Collected</p><p className="mt-1 font-mono font-semibold">{currency(item.paid_minor, code)}</p></div>
            <div><p className="text-muted-foreground">Outstanding</p><p className="mt-1 font-mono font-semibold">{currency(item.outstanding_minor, code)}</p></div>
          </div>
        </div>)}
      </CardContent></Card>}
    </>}
    <p className="text-xs text-muted-foreground">Reports reflect records currently in MediCore. They are not statutory financial statements or audited clinical quality measures.</p>
  </div>;
}
