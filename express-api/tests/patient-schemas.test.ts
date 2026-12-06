import { describe, expect, it } from "vitest";

import {
  patientCreateSchema,
  patientNoteSchema,
  patientStatusSchema,
  patientUpdateSchema,
} from "../src/modules/patients/schemas.js";

describe("patientCreateSchema", () => {
  it("accepts a valid patient intake payload", () => {
    const parsed = patientCreateSchema.safeParse({
      full_name: "Asha Rao",
      dob: "1990-04-12",
      sex: "female",
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.status).toBeUndefined();
      expect(parsed.data.phone).toBe("");
      expect(parsed.data.assigned_doctor_id).toBe("");
    }
  });

  it("rejects impossible dates and unsupported sex values", () => {
    expect(
      patientCreateSchema.safeParse({
        full_name: "Asha Rao",
        dob: "1990-02-31",
        sex: "female",
      }).success,
    ).toBe(false);

    expect(
      patientCreateSchema.safeParse({
        full_name: "Asha Rao",
        dob: "1990-02-28",
        sex: "unknown",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown fields rather than silently accepting them", () => {
    expect(
      patientCreateSchema.safeParse({
        full_name: "Asha Rao",
        dob: "1990-02-28",
        sex: "female",
        admin: true,
      }).success,
    ).toBe(false);
  });
});

describe("patientUpdateSchema", () => {
  it("rejects empty updates", () => {
    expect(patientUpdateSchema.safeParse({}).success).toBe(false);
  });

  it("accepts only the defined mutable patient fields", () => {
    const parsed = patientUpdateSchema.safeParse({
      phone: "+91 99999 00000",
      urgent: true,
    });

    expect(parsed.success).toBe(true);
  });
});

describe("patient workflow request schemas", () => {
  it("accepts only the supported care status destinations", () => {
    expect(patientStatusSchema.safeParse({ to_status: "active" }).success).toBe(true);
    expect(patientStatusSchema.safeParse({ to_status: "intake" }).success).toBe(false);
  });

  it("trims notes and rejects blank content", () => {
    expect(patientNoteSchema.parse({ content: "  Follow-up required  " }).content)
      .toBe("Follow-up required");
    expect(patientNoteSchema.safeParse({ content: "   " }).success).toBe(false);
  });
});
