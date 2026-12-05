import type { AppointmentStatus, PatientStatus, StaffRole } from "@/lib/types";

export const PATIENT_STATUS_LABEL: Record<PatientStatus, string> = {
  intake: "Intake",
  active: "Active care",
  discharged: "Discharged",
};

export const APPT_STATUS_LABEL: Record<AppointmentStatus, string> = {
  scheduled: "Scheduled",
  checked_in: "Checked in",
  in_consultation: "In consultation",
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "No show",
};

export const ROLE_LABEL: Record<StaffRole, string> = {
  admin: "Administrator",
  doctor: "Doctor",
  nurse: "Nurse",
  front_desk: "Front desk",
  lab_technician: "Laboratory technician",
  billing_officer: "Billing officer",
};

export const CATEGORY_LABEL: Record<string, string> = {
  lab_report: "Lab report",
  prescription: "Prescription",
  imaging: "Imaging",
  consent: "Consent",
  other: "Other",
};

// Severity badges from the design system (bg / text pairs, AA+ contrast).
const BADGE: Record<string, string> = {
  blue: "bg-[#E0F2FE] text-[#075985] border-[#BAE6FD]",
  amber: "bg-[#FEF3C7] text-[#78350F] border-[#FDE68A]",
  green: "bg-[#DCFCE7] text-[#14532D] border-[#BBF7D0]",
  red: "bg-[#FFE4E6] text-[#9F1239] border-[#FECDD3]",
  cobalt: "bg-[#DBEAFE] text-[#0F52BA] border-[#BFDBFE]",
  gray: "bg-[#F1F5F9] text-[#475569] border-[#E2E8F0]",
};

export function patientStatusBadge(status: PatientStatus): string {
  if (status === "intake") return BADGE.blue;
  if (status === "active") return BADGE.amber;
  return BADGE.green;
}

export function apptStatusBadge(status: AppointmentStatus): string {
  if (status === "scheduled") return BADGE.blue;
  if (status === "checked_in") return BADGE.amber;
  if (status === "in_consultation") return BADGE.cobalt;
  if (status === "completed") return BADGE.green;
  return BADGE.gray;
}

// Role → allowed actions (mirrors the server; the server always decides).
const PERMS: Record<string, StaffRole[]> = {
  "patients.create": ["admin", "doctor", "front_desk"],
  "patients.edit": ["admin", "doctor", "nurse"],
  "patients.doctorAssign": ["admin", "doctor"],
  "patients.urgent": ["admin", "doctor", "nurse"],
  "patients.status": ["admin", "doctor"],
  "notes.create": ["admin", "doctor", "nurse"],
  "appointments.create": ["admin", "doctor", "front_desk"],
  "appointments.checkin": ["admin", "doctor", "nurse", "front_desk"],
  "appointments.status": ["admin", "doctor"],
  "ai.use": ["admin", "doctor", "nurse"],
  "users.manage": ["admin"],
  "diagnostics.process": ["admin", "doctor", "nurse", "lab_technician"],
  "billing.manage": ["admin", "front_desk", "billing_officer"],
};

export function can(role: StaffRole | undefined | null, perm: string): boolean {
  if (!role) return false;
  return (PERMS[perm] ?? []).includes(role);
}

export interface ApptAction {
  to: AppointmentStatus;
  label: string;
}

export function apptNextActions(status: AppointmentStatus, role: StaffRole | undefined | null): ApptAction[] {
  const all: Record<AppointmentStatus, ApptAction[]> = {
    scheduled: [
      { to: "checked_in", label: "Check in" },
      { to: "cancelled", label: "Cancel" },
      { to: "no_show", label: "No show" },
    ],
    checked_in: [
      { to: "in_consultation", label: "Start consultation" },
      { to: "cancelled", label: "Cancel" },
    ],
    in_consultation: [{ to: "completed", label: "Complete" }],
    completed: [],
    cancelled: [],
    no_show: [],
  };
  return (all[status] ?? []).filter((a) =>
    a.to === "checked_in" ? can(role, "appointments.checkin") : can(role, "appointments.status"),
  );
}

export const PATIENT_TRANSITIONS: Record<PatientStatus, { to: PatientStatus; label: string }[]> = {
  intake: [{ to: "active", label: "Begin active care" }],
  active: [{ to: "discharged", label: "Discharge patient" }],
  discharged: [{ to: "active", label: "Re-admit to care" }],
};
