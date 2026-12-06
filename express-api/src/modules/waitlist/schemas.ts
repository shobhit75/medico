import { z } from "zod";

const awareDateTime = z.string().datetime({ offset: true });

export const waitlistCreateSchema = z
  .object({
    patient_id: z.string().uuid(),
    doctor_id: z.string().max(200).default(""),
    requested_from: awareDateTime,
    requested_until: awareDateTime,
    priority: z.enum(["routine", "urgent"]).default("routine"),
    notes: z.string().max(1000).default("").transform((value) => value.trim()),
  })
  .strict()
  .refine(
    (value) => new Date(value.requested_until).getTime() >= new Date(value.requested_from).getTime(),
    { path: ["requested_until"], message: "requested_until must be at or after requested_from" },
  )
  .refine(
    (value) => new Date(value.requested_until).getTime() > Date.now(),
    { path: ["requested_until"], message: "requested_until must be in the future" },
  );

export const waitlistStatusSchema = z
  .object({
    to_status: z.enum(["waiting", "contacted", "booked", "cancelled"]),
    appointment_id: z.string().uuid().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.to_status === "booked" && !value.appointment_id) {
      context.addIssue({
        code: "custom",
        path: ["appointment_id"],
        message: "appointment_id is required when booking a wait-list entry",
      });
    }
    if (value.to_status !== "booked" && value.appointment_id) {
      context.addIssue({
        code: "custom",
        path: ["appointment_id"],
        message: "appointment_id is only valid when booking an entry",
      });
    }
  });

export type WaitlistCreateInput = z.infer<typeof waitlistCreateSchema>;
