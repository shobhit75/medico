// Hand-written mirrors of the Pydantic models in backend/models/ — nothing infers across the
// HTTP boundary, so keep this file in sync with the Python models in the same edit.

export type PatientStatus = "intake" | "active" | "discharged";
export type AppointmentStatus =
  | "scheduled"
  | "checked_in"
  | "in_consultation"
  | "completed"
  | "cancelled"
  | "no_show";
export type StaffRole = "admin" | "doctor" | "nurse" | "front_desk";
export type DocumentCategory = "lab_report" | "prescription" | "imaging" | "consent" | "other";
export type EventType = "note" | "status_change" | "document" | "ai_summary" | "ai_extract" | "appointment";
export type Sex = "female" | "male" | "other";

export interface Member {
  user_id: string;
  name: string;
  email: string;
  role: StaffRole;
  env: string;
}

export interface StaffMember {
  user_id: string;
  name: string;
  email: string;
  role: StaffRole;
}

export interface StaffList {
  staff: StaffMember[];
}

export interface UsersList {
  roles: string[];
  users: (StaffMember & { created_at?: string })[];
}

export interface Patient {
  id: string;
  mrn: string;
  full_name: string;
  dob: string;
  sex: Sex;
  phone: string;
  email: string;
  address: string;
  blood_group: string;
  allergies: string;
  chronic_conditions: string;
  primary_diagnosis: string;
  status: PatientStatus;
  urgent: boolean;
  assigned_doctor_id: string;
  assigned_doctor_name: string;
  created_by: string;
  created_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface NewPatientInput {
  full_name: string;
  dob: string;
  sex: Sex;
  phone?: string;
  email?: string;
  address?: string;
  blood_group?: string;
  allergies?: string;
  chronic_conditions?: string;
  primary_diagnosis?: string;
  assigned_doctor_id?: string;
}

export interface PatientUpdateInput {
  phone?: string;
  email?: string;
  address?: string;
  blood_group?: string;
  allergies?: string;
  chronic_conditions?: string;
  primary_diagnosis?: string;
  urgent?: boolean;
  assigned_doctor_id?: string;
}

export interface PatientEvent {
  id: string;
  patient_id: string;
  patient_name: string;
  type: EventType;
  content: string;
  author_id: string;
  author_name: string;
  meta: Record<string, unknown>;
  created_at: string;
}

export interface Appointment {
  id: string;
  patient_id: string;
  patient_name: string;
  doctor_id: string;
  doctor_name: string;
  scheduled_at: string;
  reason: string;
  status: AppointmentStatus;
  created_by: string;
  created_by_name: string;
  created_at: string;
}

export interface NewAppointmentInput {
  patient_id: string;
  doctor_id?: string;
  scheduled_at: string;
  reason?: string;
}

export interface FileRec {
  id: string;
  patient_id: string;
  patient_name: string;
  category: DocumentCategory;
  storage_path: string;
  original_filename: string;
  content_type: string;
  size: number;
  is_deleted: boolean;
  uploaded_by: string;
  uploaded_by_name: string;
  created_at: string;
}

export interface AiMessage {
  id: string;
  patient_id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

export interface DashboardData {
  counts: Record<string, number>;
  today_appointments: Appointment[];
  recent_events: PatientEvent[];
}
