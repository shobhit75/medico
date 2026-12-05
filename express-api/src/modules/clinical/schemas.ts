import { z } from "zod";

export const medicationItemSchema = z
  .object({
    medication_name: z.string().trim().min(1).max(120),
    strength: z.string().max(80).default(""),
    dose: z.string().trim().min(1).max(80),
    route: z.enum([
      "oral",
      "topical",
      "inhaled",
      "intravenous",
      "intramuscular",
      "subcutaneous",
      "other",
    ]).default("oral"),
    frequency: z.string().trim().min(1).max(100),
    duration_days: z.number().int().min(1).max(365),
    quantity: z.number().int().min(1).max(10_000),
    refills: z.number().int().min(0).max(12).default(0),
    instructions: z.string().max(1000).default(""),
  })
  .strict();

export const prescriptionCreateSchema = z
  .object({
    patient_id: z.string().uuid(),
    diagnosis: z.string().max(500).default(""),
    items: z.array(medicationItemSchema).min(1).max(30),
  })
  .strict();

export const labOrderCreateSchema = z
  .object({
    patient_id: z.string().uuid(),
    test_name: z.string().trim().min(2).max(160),
    specimen: z.string().max(100).default(""),
    priority: z.enum(["routine", "urgent", "stat"]).default("routine"),
    notes: z.string().max(1000).default(""),
  })
  .strict();

export const labOrderStatusSchema = z
  .object({
    status: z.enum(["ordered", "collected", "processing", "completed", "cancelled"]),
  })
  .strict();

const observationSchema = z
  .object({
    code: z.string().max(80).default(""),
    display: z.string().trim().min(1).max(160),
    value_numeric: z.number().finite().nullable().optional(),
    value_text: z.string().max(4000).nullable().optional(),
    unit_code: z.string().max(32).default(""),
    reference_low: z.number().finite().nullable().optional(),
    reference_high: z.number().finite().nullable().optional(),
    observed_at: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.value_numeric !== undefined && value.value_numeric !== null ||
      Boolean(value.value_text?.trim()),
    { message: "Provide a numeric or text result value" },
  )
  .refine(
    (value) =>
      value.reference_low === undefined ||
      value.reference_low === null ||
      value.reference_high === undefined ||
      value.reference_high === null ||
      value.reference_low <= value.reference_high,
    { path: ["reference_high"], message: "reference_high must not be below reference_low" },
  )
  .refine(
    (value) =>
      value.value_numeric === undefined ||
      value.value_numeric === null ||
      value.unit_code.trim().length > 0,
    { path: ["unit_code"], message: "A unit code is required for numeric results" },
  );

export const labObservationsCreateSchema = z
  .object({
    observations: z.array(observationSchema).min(1).max(100),
    complete: z.boolean().default(false),
  })
  .strict();

export type PrescriptionCreateInput = z.infer<typeof prescriptionCreateSchema>;
export type LabOrderCreateInput = z.infer<typeof labOrderCreateSchema>;
