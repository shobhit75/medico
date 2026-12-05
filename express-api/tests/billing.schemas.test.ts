import { describe, expect, it } from "vitest";

import {
  invoiceCreateSchema,
  paymentCreateSchema,
} from "../src/modules/billing/schemas.js";

describe("invoiceCreateSchema", () => {
  it("accepts a bounded draft invoice and defaults INR", () => {
    const parsed = invoiceCreateSchema.safeParse({
      patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
      lines: [{
        description: "Consultation charge",
        quantity: 2,
        unit_price_minor: 15000,
      }],
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.currency).toBe("INR");
      expect(parsed.data.notes).toBe("");
    }
  });

  it("rejects empty line arrays and totals above the server limit", () => {
    expect(
      invoiceCreateSchema.safeParse({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        lines: [],
      }).success,
    ).toBe(false);

    expect(
      invoiceCreateSchema.safeParse({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        lines: [{
          description: "Large service line",
          quantity: 10000,
          unit_price_minor: 100000,
        }],
      }).success,
    ).toBe(false);
  });
});

describe("paymentCreateSchema", () => {
  it("requires positive integer minor units and a UUID idempotency key", () => {
    expect(
      paymentCreateSchema.safeParse({
        amount_minor: 1000,
        method: "upi",
        reference: "provider-receipt-123",
        idempotency_key: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
      }).success,
    ).toBe(true);

    expect(
      paymentCreateSchema.safeParse({
        amount_minor: 0,
        method: "upi",
        idempotency_key: "not-a-uuid",
      }).success,
    ).toBe(false);
  });

  it("rejects card numbers and card security data in the reference field", () => {
    const base = {
      amount_minor: 1000,
      method: "card_terminal",
      idempotency_key: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
    };
    expect(paymentCreateSchema.safeParse({
      ...base,
      reference: "4111111111111111",
    }).success).toBe(false);

    expect(paymentCreateSchema.safeParse({
      ...base,
      reference: "cvv 123",
    }).success).toBe(false);
  });
});
