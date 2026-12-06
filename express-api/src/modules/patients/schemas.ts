import { z } from "zod";

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "dob must use YYYY-MM-DD")
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
  }, "dob must be a valid calendar date");

export const patientCreateSchema = z
  .object({
    full_name: z.string().trim().min(2).max(160),
    dob: dateOnly,
    sex: z.enum(["female", "male", "other"]),
    phone: z.string().max(40).default(""),
    email: z.string().email().max(254).or(z.literal("")).default(""),
    address: z.string().max(500).default(""),
    blood_group: z.string().max(5).default(""),
    allergies: z.string().max(2000).default(""),
    chronic_conditions: z.string().max(2000).default(""),
    primary_diagnosis: z.string().max(1000).default(""),
    assigned_doctor_id: z.string().max(200).default(""),
  })
  .strict();

export const patientUpdateSchema = z
  .object({
    phone: z.string().max(40).nullable().optional(),
    email: z.string().email().max(254).or(z.literal("")).nullable().optional(),
    address: z.string().max(500).nullable().optional(),
    blood_group: z.string().max(5).nullable().optional(),
    allergies: z.string().max(2000).nullable().optional(),
    chronic_conditions: z.string().max(2000).nullable().optional(),
    primary_diagnosis: z.string().max(1000).nullable().optional(),
    urgent: z.boolean().nullable().optional(),
    assigned_doctor_id: z.string().max(200).nullable().optional(),
  })
  .strict()
  .refine(
    (value) => Object.values(value).some((entry) => entry !== undefined && entry !== null),
    "at least one field must be provided",
  );

export const patientStatusSchema = z
  .object({
    to_status: z.enum(["active", "discharged"]),
  })
  .strict();

export const patientNoteSchema = z
  .object({
    content: z.string().trim().min(1).max(10_000),
  })
  .strict();

export type PatientCreateInput = z.infer<typeof patientCreateSchema>;
export type PatientUpdateInput = z.infer<typeof patientUpdateSchema>;
