import { describe, expect, it } from "vitest";
import { can, ROLE_LABEL } from "./status";
import { DASHBOARD_ROLES, defaultHomePathForRole } from "./roleRoutes";
import type { StaffRole } from "./types";

const ALL_ROLES: StaffRole[] = [
  "admin",
  "doctor",
  "nurse",
  "front_desk",
  "lab_technician",
  "billing_officer",
];

describe("six-role access matrix", () => {
  it("has a display label and a deterministic landing route for every role", () => {
    for (const role of ALL_ROLES) {
      expect(ROLE_LABEL[role]).toBeTruthy();
      expect(["/", "/clinical"]).toContain(defaultHomePathForRole(role));
    }
    expect(DASHBOARD_ROLES).toEqual(["admin", "doctor", "nurse", "front_desk"]);
    expect(defaultHomePathForRole("lab_technician")).toBe("/clinical");
    expect(defaultHomePathForRole("billing_officer")).toBe("/clinical");
  });

  it("keeps laboratory privileges separate from billing and patient workflows", () => {
    expect(can("lab_technician", "diagnostics.process")).toBe(true);
    expect(can("lab_technician", "billing.manage")).toBe(false);
    expect(can("lab_technician", "patients.create")).toBe(false);
    expect(can("lab_technician", "patients.edit")).toBe(false);
    expect(can("lab_technician", "appointments.create")).toBe(false);
    expect(can("lab_technician", "ai.use")).toBe(false);
  });

  it("keeps billing privileges separate from clinical and diagnostic workflows", () => {
    expect(can("billing_officer", "billing.manage")).toBe(true);
    expect(can("billing_officer", "diagnostics.process")).toBe(false);
    expect(can("billing_officer", "patients.create")).toBe(false);
    expect(can("billing_officer", "patients.edit")).toBe(false);
    expect(can("billing_officer", "appointments.create")).toBe(false);
    expect(can("billing_officer", "ai.use")).toBe(false);
  });

  it("preserves the intended capabilities of the other four staff roles", () => {
    expect(can("admin", "patients.create")).toBe(true);
    expect(can("admin", "billing.manage")).toBe(true);
    expect(can("doctor", "diagnostics.process")).toBe(true);
    expect(can("nurse", "appointments.checkin")).toBe(true);
    expect(can("front_desk", "appointments.create")).toBe(true);
    expect(can("front_desk", "billing.manage")).toBe(true);
  });

  it("defaults unknown or absent permissions to deny", () => {
    expect(can(null, "patients.create")).toBe(false);
    expect(can("billing_officer", "unknown.permission")).toBe(false);
  });
});
