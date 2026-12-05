import { describe, expect, it } from "vitest";
import { defaultHomePathForRole } from "./roleRoutes";

describe("defaultHomePathForRole", () => {
  it.each(["admin", "doctor", "nurse", "front_desk"] as const)(
    "opens the clinical dashboard for %s",
    (role) => {
      expect(defaultHomePathForRole(role)).toBe("/");
    },
  );

  it.each(["lab_technician", "billing_officer"] as const)(
    "opens role-scoped clinical operations for %s",
    (role) => {
      expect(defaultHomePathForRole(role)).toBe("/clinical");
    },
  );
});
