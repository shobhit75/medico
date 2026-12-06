import { z } from "zod";

const awareDateTime = z
  .string()
  .datetime({ offset: true })
  .refine((value) => new Date(value).getTime() > Date.now(), {
    message: "scheduled_at must be in the future",
  });

export const appointmentCreateSchema = z
  .object({
    patient_id: z.string().uuid(),
    doctor_id: z.string().max(200).default(""),
    scheduled_at: awareDateTime,
    reason: z.string().max(1000).default("").transform((value) => value.trim()),
  })
  .strict();

export const appointmentStatusSchema = z
  .object({
    to_status: z.enum([
      "checked_in",
      "in_consultation",
      "completed",
      "cancelled",
      "no_show",
    ]),
  })
  .strict();

export const appointmentRescheduleSchema = z
  .object({
    scheduled_at: awareDateTime,
  })
  .strict();

export type AppointmentCreateInput = z.infer<typeof appointmentCreateSchema>;
