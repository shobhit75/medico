import { describe, expect, it } from "vitest";

import {
  waitlistCreateSchema,
  waitlistStatusSchema,
} from "../src/modules/waitlist/schemas.js";

describe("waitlistCreateSchema", () => {
  it("accepts an offset-aware future request window", () => {
    const result = waitlistCreateSchema.safeParse({
      patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
      requested_from: "2099-01-05T10:00:00+05:30",
      requested_until: "2099-01-05T11:00:00+05:30",
      priority: "urgent",
      notes: "  Call if a slot opens  ",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.priority).toBe("urgent");
      expect(result.data.notes).toBe("Call if a slot opens");
      expect(result.data.doctor_id).toBe("");
    }
  });

  it("rejects naive timestamps and reversed request windows", () => {
    expect(
      waitlistCreateSchema.safeParse({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        requested_from: "2099-01-05T10:00:00",
        requested_until: "2099-01-05T11:00:00Z",
      }).success,
    ).toBe(false);

    expect(
      waitlistCreateSchema.safeParse({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        requested_from: "2099-01-05T11:00:00Z",
        requested_until: "2099-01-05T10:00:00Z",
      }).success,
    ).toBe(false);
  });
});

describe("waitlistStatusSchema", () => {
  it("requires a matching appointment reference for booking", () => {
    expect(waitlistStatusSchema.safeParse({ to_status: "booked" }).success).toBe(false);
    expect(
      waitlistStatusSchema.safeParse({
        to_status: "booked",
        appointment_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
      }).success,
    ).toBe(true);
  });

  it("rejects appointment references on non-booking transitions", () => {
    expect(
      waitlistStatusSchema.safeParse({
        to_status: "contacted",
        appointment_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
      }).success,
    ).toBe(false);
  });
});
