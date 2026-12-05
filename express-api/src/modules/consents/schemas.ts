import { z } from "zod";

export const consentScopeSchema = z.enum([
  "treatment",
  "records",
  "interoperability",
  "analytics",
  "notifications",
]);
export const consentSourceSchema = z.enum(["paper", "portal", "verbal", "other"]);

export const consentCreateSchema = z
  .object({
    scope: consentScopeSchema,
    granted: z.boolean(),
    source: consentSourceSchema,
    reference_code: z.string().max(100).default(""),
    valid_until: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine(
    (value) => value.valid_until == null || new Date(value.valid_until).getTime() > Date.now(),
    { path: ["valid_until"], message: "valid_until must be in the future" },
  );

export type ConsentScope = z.infer<typeof consentScopeSchema>;
