import { z } from "zod";

const invoiceLineSchema = z
  .object({
    description: z.string().trim().min(2).max(200),
    quantity: z.number().int().min(1).max(10_000),
    unit_price_minor: z.number().int().min(0).max(100_000_000),
  })
  .strict();

export const invoiceCreateSchema = z
  .object({
    patient_id: z.string().uuid(),
    currency: z.enum(["INR", "USD", "EUR", "GBP"]).default("INR"),
    lines: z.array(invoiceLineSchema).min(1).max(50),
    due_date: z.string().date().nullable().optional(),
    notes: z.string().max(2000).default(""),
  })
  .strict()
  .refine(
    (value) => value.lines.reduce((total, line) => total + line.quantity * line.unit_price_minor, 0) <= 1_000_000_000,
    { path: ["lines"], message: "Invoice total exceeds the allowed limit" },
  );

const safePaymentReference = z
  .string()
  .max(120)
  .default("")
  .transform((value) => value.trim())
  .refine((value) => {
    const digits = value.replace(/\D/g, "");
    return digits.length < 13 || digits.length > 19;
  }, "Do not store payment card numbers")
  .refine(
    (value) => !/\b(cvv|cvc|security code|card number|pan)\b/i.test(value),
    "Card security data must never be stored in MediCore",
  );

export const paymentCreateSchema = z
  .object({
    amount_minor: z.number().int().min(1).max(100_000_000),
    method: z.enum(["cash", "card_terminal", "upi", "bank_transfer", "insurance"]),
    reference: safePaymentReference,
    idempotency_key: z.string().uuid(),
  })
  .strict();

export type InvoiceCreateInput = z.infer<typeof invoiceCreateSchema>;
export type PaymentCreateInput = z.infer<typeof paymentCreateSchema>;
