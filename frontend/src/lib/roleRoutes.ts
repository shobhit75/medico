import type { StaffRole } from "./types";

export const DASHBOARD_ROLES: StaffRole[] = [
  "admin",
  "doctor",
  "nurse",
  "front_desk",
];

export type HomePath = "/" | "/clinical";

export function defaultHomePathForRole(role: StaffRole): HomePath {
  return DASHBOARD_ROLES.includes(role) ? "/" : "/clinical";
}
