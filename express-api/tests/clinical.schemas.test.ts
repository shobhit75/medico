import { describe, expect, it } from "vitest";

import {
  labObservationsCreateSchema,
  labOrderCreateSchema,
  prescriptionCreateSchema,
} from "../src/modules/clinical/schemas.js";

describe("prescriptionCreateSchema", () => {
  it("accepts a bounded synthetic prescription with one medication item", () => {
    const parsed = prescriptionCreateSchema.safeParse({
      patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
      diagnosis: "Synthetic training record",
      items: [{
        medication_name: "Example medication",
        strength: "10 mg",
        dose: "1 tablet",
        route: "oral",
        frequency: "once daily",
        duration_days: 7,
        quantity: 7,
        instructions: "Synthetic instruction",
      }],
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.items[0]?.refills).toBe(0);
      expect(parsed.data.items[0]?.strength).toBe("10 mg");
    }
  });

  it("rejects unsafe field sizes and invalid quantity bounds", () => {
    expect(
      prescriptionCreateSchema.safeParse({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        items: [{
          medication_name: "Example",
          dose: "1",
          frequency: "daily",
          duration_days: 366,
          quantity: 1,
        }],
      }).success,
    ).toBe(false);
  });
});

describe("labOrderCreateSchema", () => {
  it("accepts a valid synthetic diagnostic request", () => {
    expect(
      labOrderCreateSchema.safeParse({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        test_name: "Complete blood count",
        priority: "routine",
      }).success,
    ).toBe(true);
  });

  it("rejects missing test names and unknown fields", () => {
    expect(
      labOrderCreateSchema.safeParse({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        test_name: " ",
        is_diagnosis: true,
      }).success,
    ).toBe(false);
  });
});

describe("structured lab observations", () => {
  it("requires a unit for numeric results and supports text results", () => {
    expect(
      labObservationsCreateSchema.safeParse({
        observations: [{
          display: "Synthetic glucose",
          value_numeric: 5.5,
          unit_code: "mmol/L",
          reference_low: 3.9,
          reference_high: 6.1,
        }],
      }).success,
    ).toBe(true);

    expect(
      labObservationsCreateSchema.safeParse({
        observations: [{
          display: "Qualitative result",
          value_text: "negative",
        }],
      }).success,
    ).toBe(true);

    expect(
      labObservationsCreateSchema.safeParse({
        observations: [{
          display: "Synthetic glucose",
          value_numeric: 5.5,
        }],
      }).success,
    ).toBe(false);
  });

  it("rejects reversed reference bounds and non-finite values", () => {
    expect(
      labObservationsCreateSchema.safeParse({
        observations: [{
          display: "Synthetic glucose",
          value_numeric: 5.5,
          unit_code: "mmol/L",
          reference_low: 6.1,
          reference_high: 3.9,
        }],
      }).success,
    ).toBe(false);

    expect(
      labObservationsCreateSchema.safeParse({
        observations: [{
          display: "Synthetic glucose",
          value_numeric: Number.NaN,
          unit_code: "mmol/L",
        }],
      }).success,
    ).toBe(false);
  });
});
