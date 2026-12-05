import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiDelete, apiGet, apiPost, apiPut } from "@/lib/api";
import type { Member, StaffList, StaffRole } from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Department = { id: string; name: string; code: string; description: string; active: boolean };
type Ward = { id: string; name: string; department_id: string; department_name: string; description: string; active: boolean };
type Bed = { id: string; ward_id: string; ward_name: string; code: string; category: string; active: boolean };
type Availability = {
  id: string; doctor_id: string; doctor_name: string; weekday: number;
  start_time: string; end_time: string; slot_minutes: number; active: boolean;
};

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const CATEGORIES = ["general", "private", "icu", "isolation", "maternity", "pediatric", "other"];
const inputClass = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const labelClass = "grid gap-1.5 text-sm font-medium";

export default function HospitalResources() {
  const qc = useQueryClient();
  const { data: member } = useQuery({ queryKey: ["me"], queryFn: () => apiGet<Member>("/me"), retry: false });
  const isAdmin = member?.role === "admin";
  const canEditSchedule = member?.role === "admin" || member?.role === "doctor";
  const { data: departments, isLoading: departmentsLoading } = useQuery({
    queryKey: ["departments"], queryFn: () => apiGet<Department[]>("/departments"), retry: false,
  });
  const { data: wards, isLoading: wardsLoading } = useQuery({
    queryKey: ["wards"], queryFn: () => apiGet<Ward[]>("/wards"), retry: false,
  });
  const { data: beds, isLoading: bedsLoading } = useQuery({
    queryKey: ["beds"], queryFn: () => apiGet<Bed[]>("/beds"), retry: false,
  });
  const { data: staff } = useQuery({
    queryKey: ["staff"], queryFn: () => apiGet<StaffList>("/staff"), enabled: isAdmin, retry: false,
  });
  const { data: schedules, isLoading: schedulesLoading } = useQuery({
    queryKey: ["doctor-availability"],
    queryFn: () => apiGet<Availability[]>("/doctor-availability"),
    enabled: !!member,
    retry: false,
  });
  const [deptName, setDeptName] = useState("");
  const [deptCode, setDeptCode] = useState("");
  const [deptDescription, setDeptDescription] = useState("");
  const [wardName, setWardName] = useState("");
  const [wardDept, setWardDept] = useState("");
  const [wardDescription, setWardDescription] = useState("");
  const [bedWard, setBedWard] = useState("");
  const [bedCode, setBedCode] = useState("");
  const [bedCategory, setBedCategory] = useState("general");
  const [scheduleDoctor, setScheduleDoctor] = useState("");
  const [weekday, setWeekday] = useState("0");
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [slot, setSlot] = useState("30");

  const doctors = useMemo(
    () => (staff?.staff ?? []).filter((person) => person.role === "doctor"),
    [staff],
  );
  const selectedWard = wards?.find((ward) => ward.id === bedWard);

  const createDepartment = useMutation({
    mutationFn: () => apiPost<Department>("/departments", {
      name: deptName.trim(), code: deptCode.trim().toUpperCase(), description: deptDescription.trim(),
    }),
    onSuccess: () => {
      toast.success("Department created");
      setDeptName(""); setDeptCode(""); setDeptDescription("");
      qc.invalidateQueries({ queryKey: ["departments"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not create department"),
  });
  const createWard = useMutation({
    mutationFn: () => apiPost<Ward>("/wards", {
      name: wardName.trim(), department_id: wardDept, description: wardDescription.trim(),
    }),
    onSuccess: () => {
      toast.success("Ward created");
      setWardName(""); setWardDept(""); setWardDescription("");
      qc.invalidateQueries({ queryKey: ["wards"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not create ward"),
  });
  const createBed = useMutation({
    mutationFn: () => apiPost<Bed>(`/wards/${bedWard}/beds`, { code: bedCode.trim().toUpperCase(), category: bedCategory }),
    onSuccess: () => {
      toast.success("Bed added to ward");
      setBedCode("");
      qc.invalidateQueries({ queryKey: ["beds"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not add bed"),
  });
  const saveSchedule = useMutation({
    mutationFn: () => apiPut<Availability>("/doctor-availability", {
      doctor_id: isAdmin ? scheduleDoctor : member?.user_id,
      weekday: Number(weekday), start_time: start, end_time: end, slot_minutes: Number(slot), active: true,
    }),
    onSuccess: () => {
      toast.success("Clinician availability saved");
      qc.invalidateQueries({ queryKey: ["doctor-availability"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not save availability"),
  });
  const removeSchedule = useMutation({
    mutationFn: (id: string) => apiDelete<{ status: string }>(`/doctor-availability/${id}`),
    onSuccess: () => {
      toast.success("Schedule day deactivated");
      qc.invalidateQueries({ queryKey: ["doctor-availability"] });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Could not deactivate schedule"),
  });

  if (!member) return <p className="text-sm text-muted-foreground">Loading your staff profile…</p>;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Hospital resources</h1>
        <p className="text-sm text-muted-foreground">Manage departments, inpatient locations, beds and clinician working hours.</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Departments</CardTitle>
          <CardDescription>{departmentsLoading ? "Loading…" : `${departments?.length ?? 0} active department(s)`}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {departments?.map((department) => (
            <div key={department.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3">
              <div className="min-w-0 flex-1"><p className="font-medium">{department.name}</p><p className="text-xs text-muted-foreground">{department.code}{department.description ? ` · ${department.description}` : ""}</p></div>
              <Badge variant="outline">Active</Badge>
            </div>
          ))}
          {isAdmin && (
            <form className="grid gap-3 border-t pt-4 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); createDepartment.mutate(); }}>
              <label className={labelClass}>Department name *<Input value={deptName} onChange={(e) => setDeptName(e.target.value)} required maxLength={100} placeholder="Cardiology" /></label>
              <label className={labelClass}>Code *<Input value={deptCode} onChange={(e) => setDeptCode(e.target.value)} required maxLength={12} placeholder="CARD" /></label>
              <label className={labelClass}>Description<Input value={deptDescription} onChange={(e) => setDeptDescription(e.target.value)} maxLength={1000} placeholder="Optional" /></label>
              <div className="md:col-span-3"><Button type="submit" size="sm" disabled={createDepartment.isPending || !deptName.trim() || !deptCode.trim()}>Add department</Button></div>
            </form>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Wards & beds</CardTitle>
          <CardDescription>{wardsLoading || bedsLoading ? "Loading…" : `${wards?.length ?? 0} ward(s), ${beds?.length ?? 0} registered bed(s)`}. Active beds can be selected during patient admission.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-2">
            {wards?.map((ward) => (
              <div key={ward.id} className="rounded-md border p-3">
                <p className="font-medium">{ward.name}</p>
                <p className="text-xs text-muted-foreground">{ward.department_name || "No department"} · {(beds ?? []).filter((bed) => bed.ward_id === ward.id).length} beds</p>
                <div className="mt-2 flex flex-wrap gap-1">{beds?.filter((bed) => bed.ward_id === ward.id).map((bed) => <Badge key={bed.id} variant="secondary">{bed.code} · {bed.category}</Badge>)}</div>
              </div>
            ))}
            {!wards?.length && <p className="text-sm text-muted-foreground">No wards configured yet.</p>}
          </div>
          {isAdmin && (
            <div className="grid gap-4 border-t pt-4 lg:grid-cols-2">
              <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); createWard.mutate(); }}>
                <p className="text-sm font-semibold">Create ward</p>
                <label className={labelClass}>Ward name *<Input value={wardName} onChange={(e) => setWardName(e.target.value)} required maxLength={100} placeholder="General Ward A" /></label>
                <label className={labelClass}>Department
                  <select className={inputClass} value={wardDept} onChange={(e) => setWardDept(e.target.value)}><option value="">No department</option>{departments?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
                </label>
                <label className={labelClass}>Description<Input value={wardDescription} onChange={(e) => setWardDescription(e.target.value)} maxLength={1000} /></label>
                <Button size="sm" type="submit" disabled={!wardName.trim() || createWard.isPending}>Create ward</Button>
              </form>
              <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); createBed.mutate(); }}>
                <p className="text-sm font-semibold">Register bed</p>
                <label className={labelClass}>Ward *
                  <select className={inputClass} required value={bedWard} onChange={(e) => setBedWard(e.target.value)}><option value="">Select ward</option>{wards?.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
                </label>
                <label className={labelClass}>Bed code *<Input value={bedCode} onChange={(e) => setBedCode(e.target.value)} required maxLength={30} placeholder="A-101" /></label>
                <label className={labelClass}>Category
                  <select className={inputClass} value={bedCategory} onChange={(e) => setBedCategory(e.target.value)}>{CATEGORIES.map((category) => <option key={category} value={category}>{category.replace("_", " ")}</option>)}</select>
                </label>
                <p className="text-xs text-muted-foreground">{selectedWard ? `Adding a bed to ${selectedWard.name}.` : "Choose a ward to register the bed."}</p>
                <Button size="sm" type="submit" disabled={!bedWard || !bedCode.trim() || createBed.isPending}>Register bed</Button>
              </form>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Doctor availability</CardTitle>
          <CardDescription>Appointments are checked against these weekly hours, including configured slot length. Times use the hospital timezone ({Intl.DateTimeFormat().resolvedOptions().timeZone} on this device; server uses APP_TZ).</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {schedules?.map((schedule) => (
            <div key={schedule.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3">
              <div className="min-w-0 flex-1"><p className="font-medium">{schedule.doctor_name || schedule.doctor_id}</p><p className="text-sm text-muted-foreground">{WEEKDAYS[schedule.weekday]} · {schedule.start_time}–{schedule.end_time} · {schedule.slot_minutes}-minute slots</p></div>
              <Badge variant="outline">Active</Badge>
              {canEditSchedule && (isAdmin || schedule.doctor_id === member.user_id) && <Button size="xs" variant="ghost" disabled={removeSchedule.isPending} onClick={() => removeSchedule.mutate(schedule.id)}>Deactivate</Button>}
            </div>
          ))}
          {schedulesLoading && <p className="text-sm text-muted-foreground">Loading availability…</p>}
          {!schedulesLoading && !schedules?.length && <p className="text-sm text-muted-foreground">No doctor schedules configured. Until schedules are added, doctors retain the default 30-minute conflict check.</p>}
          {canEditSchedule && (
            <form className="grid gap-3 border-t pt-4 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); saveSchedule.mutate(); }}>
              <p className="text-sm font-semibold md:col-span-3">Set weekly working hours</p>
              {isAdmin && <label className={labelClass}>Doctor *
                <select className={inputClass} required value={scheduleDoctor} onChange={(e) => setScheduleDoctor(e.target.value)}><option value="">Choose doctor</option>{doctors.map((doctor) => <option key={doctor.user_id} value={doctor.user_id}>{doctor.name || doctor.email}</option>)}</select>
              </label>}
              <label className={labelClass}>Weekday
                <select className={inputClass} value={weekday} onChange={(e) => setWeekday(e.target.value)}>{WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}</select>
              </label>
              <label className={labelClass}>Start time<Input type="time" required value={start} onChange={(e) => setStart(e.target.value)} /></label>
              <label className={labelClass}>End time<Input type="time" required value={end} onChange={(e) => setEnd(e.target.value)} /></label>
              <label className={labelClass}>Slot length
                <select className={inputClass} value={slot} onChange={(e) => setSlot(e.target.value)}>{[15, 20, 30, 60, 90, 120].map((minute) => <option key={minute} value={minute}>{minute} minutes</option>)}</select>
              </label>
              <div className="md:col-span-3"><Button size="sm" type="submit" disabled={saveSchedule.isPending || (isAdmin && !scheduleDoctor) || start >= end}>Save weekly hours</Button></div>
            </form>
          )}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">Only administrators can change master departments, wards and beds. Doctors can manage only their own weekly working hours; administrators can manage any doctor schedule.</p>
    </div>
  );
}
