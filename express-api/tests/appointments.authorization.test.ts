import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { RequestHandler } from "express";
import type { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";

import type { AuthenticatedMember } from "../src/types/express.js";

process.env.DATABASE_URL ??= "postgresql://unit:unit@127.0.0.1:1/unused";

const { createApp } = await import("../src/app.js");

const doctor: AuthenticatedMember = {
  id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840b",
  externalSubject: "clerk-doctor-123",
  displayName: "Dr Test",
  email: "doctor@example.test",
  active: true,
  roles: ["doctor"],
  primaryRole: "doctor",
};
const frontDesk: AuthenticatedMember = {
  id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840c",
  externalSubject: "clerk-frontdesk-123",
  displayName: "Front Desk Test",
  email: "frontdesk@example.test",
  active: true,
  roles: ["front_desk"],
  primaryRole: "front_desk",
};

interface CapturedQuery {
  sql: string;
  values: unknown[];
}

let server: Server | undefined;
let baseUrl = "";
let captured: CapturedQuery[] = [];

async function startApi(
  member: AuthenticatedMember,
  queryHandler: (sql: string, values: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }>,
) {
  captured = [];
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      captured.push({ sql, values });
      return queryHandler(sql, values);
    },
  } as unknown as Pool;

  const memberMiddleware: RequestHandler = (request, _response, next) => {
    request.member = member;
    next();
  };

  const app = createApp({ database, memberMiddleware });
  server = await new Promise<Server>((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
}

async function stopApi() {
  if (!server) return;
  const current = server;
  server = undefined;
  await new Promise<void>((resolve, reject) => {
    current.close((error) => (error ? reject(error) : resolve()));
  });
}

afterEach(async () => {
  await stopApi();
});

describe("Express appointment authorization", () => {
  it("scopes a doctor's appointment list to their clinician and patient assignment", async () => {
    await startApi(doctor, async () => ({ rows: [], rowCount: 0 }));

    const response = await fetch(`${baseUrl}/api/appointments`);

    expect(response.status).toBe(200);
    const query = captured.find((entry) => entry.sql.includes("FROM appointments AS a"));
    expect(query?.sql).toContain("a.clinician_id = $1::uuid");
    expect(query?.sql).toContain("p.assigned_clinician = $1::uuid");
    expect(query?.values).toEqual([doctor.id, 500]);
  });

  it("does not allow front-desk staff to start or complete consultations", async () => {
    await startApi(frontDesk, async () => {
      throw new Error("database should not be reached");
    });

    const response = await fetch(
      `${baseUrl}/api/appointments/7f4d4d8b-5a1b-4e56-9a44-850b868fb9e0/status`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to_status: "in_consultation" }),
      },
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "appointment_transition_forbidden" });
    expect(captured).toHaveLength(0);
  });

  it("does not let a doctor book another clinician's schedule", async () => {
    const patientId = "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a";
    await startApi(doctor, async (sql) => {
      if (sql.includes("FROM patients")) {
        return {
          rows: [{
            id: patientId,
            full_name: "Synthetic Patient",
            status: "active",
            assigned_clinician: doctor.id,
          }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const response = await fetch(`${baseUrl}/api/appointments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patient_id: patientId,
        doctor_id: "clerk-other-doctor",
        scheduled_at: "2099-01-01T10:00:00+05:30",
        reason: "Synthetic test appointment",
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "doctors_can_only_book_their_own_appointments",
    });
  });
});
