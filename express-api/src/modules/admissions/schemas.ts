import { z } from "zod";

export const admissionCreateSchema = z
  .object({
    patient_id: z.string().uuid(),
    bed_id: z.string().uuid(),
    diagnosis: z.string().trim().min(2).max(500),
    notes: z.string().max(2000).default(""),
  })
  .strict();

