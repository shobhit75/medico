import { describe, expect, it } from "vitest";

import {
  appointmentCreateSchema,
  appointmentRescheduleSchema,
  appointmentStatusSchema,
} from "../src/modules/appointments/schemas.js";

describe("appointmentCreateSchema", () => {
  it("requires an offset-aware future appointment time", () => {
    const parsed = appointmentCreateSchema.safeParse({
      patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
      doctor_id: "clerk-doctor-123",
      scheduled_at: "2099-01-01T10:00:00+05:30",
      reason: "  Follow-up  ",
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.reason).toBe("Follow-up");

    expect(
      appointmentCreateSchema.safeParse({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        scheduled_at: "2099-01-01T10:00:00",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown fields and malformed patient identifiers", () => {
    expect(
      appointmentCreateSchema.safeParse({
        patient_id: "not-a-uuid",
        scheduled_at: "2099-01-01T10:00:00Z",
      }).success,
    ).toBe(false);

    expect(
      appointmentCreateSchema.safeParse({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        scheduled_at: "2099-01-01T10:00:00Z",
        status: "completed",
      }).success,
    ).toBe(false);
  });
});

describe("appointment workflow schemas", () => {
  it("allows only known lifecycle transitions as targets", () => {
    expect(
      appointmentStatusSchema.safeParse({ to_status: "checked_in" }).success,
    ).toBe(true);
    expect(
      appointmentStatusSchema.safeParse({ to_status: "scheduled" }).success,
    ).toBe(false);
  });

  it("requires a timezone-aware future reschedule time", () => {
    expect(
      appointmentRescheduleSchema.safeParse({
        scheduled_at: "2099-01-01T11:00:00+05:30",
      }).success,
    ).toBe(true);
    expect(
      appointmentRescheduleSchema.safeParse({
        scheduled_at: "2099-01-01T11:00:00",
      }).success,
    ).toBe(false);
  });
});
