import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { RequestHandler } from "express";
import type { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";

import type { AuthenticatedMember } from "../src/types/express.js";

process.env.DATABASE_URL ??= "postgresql://unit:unit@127.0.0.1:1/unused";

const { createApp } = await import("../src/app.js");

const patientId = "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a";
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

describe("Express patient resource authorization", () => {
  it("serves the OpenAPI contract and Swagger UI without requiring a staff token", async () => {
    await startApi(frontDesk, async () => ({ rows: [], rowCount: 0 }));

    const specResponse = await fetch(`${baseUrl}/openapi.json`);
    expect(specResponse.status).toBe(200);
    const spec = await specResponse.json() as { openapi?: string; paths?: Record<string, unknown> };
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths?.["/api/patients"]).toBeDefined();
    expect(spec.paths?.["/api/appointments"]).toBeDefined();
    expect(spec.paths?.["/api/waitlist"]).toBeDefined();
    expect(spec.paths?.["/api/prescriptions"]).toBeDefined();
    expect(spec.paths?.["/api/lab-orders"]).toBeDefined();
    expect(spec.paths?.["/api/encounters"]).toBeDefined();
    expect(spec.paths?.["/api/admissions"]).toBeDefined();
    expect(spec.paths?.["/api/wards"]).toBeDefined();
    expect(spec.paths?.["/api/beds"]).toBeDefined();
    expect(spec.paths?.["/api/invoices"]).toBeDefined();
    expect(spec.paths?.["/api/billing/patients"]).toBeDefined();
    expect(spec.paths?.["/api/patients/{patientId}/consents"]).toBeDefined();
    expect(spec.paths?.["/fhir/R4/Patient/{patientId}/$everything"]).toBeDefined();

    const docsResponse = await fetch(`${baseUrl}/docs/`);
    expect(docsResponse.status).toBe(200);
  });

  it("scopes doctor patient lists to the authenticated clinician UUID", async () => {
    await startApi(doctor, async () => ({ rows: [], rowCount: 0 }));

    const response = await fetch(`${baseUrl}/api/patients`);

    expect(response.status).toBe(200);
    const query = captured.find((entry) => entry.sql.includes("FROM patients AS p"));
    expect(query?.sql).toContain("p.assigned_clinician = $1::uuid");
    expect(query?.values).toEqual([doctor.id, 500]);
  });

  it("returns 404 when a doctor requests an unassigned patient", async () => {
    await startApi(doctor, async () => ({ rows: [], rowCount: 0 }));

    const response = await fetch(`${baseUrl}/api/patients/${patientId}`);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "patient_not_found" });
    const query = captured.find((entry) => entry.sql.includes("WHERE p.id = $1::uuid"));
    expect(query?.sql).toContain("AND p.assigned_clinician = $2::uuid");
    expect(query?.values).toEqual([patientId, doctor.id]);
  });

  it("audits an out-of-caseload patient probe while returning an opaque 404", async () => {
    const patientId = "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a";
    await startApi(doctor, async (sql) => {
      if (sql.includes("SELECT id::text AS id FROM patients")) {
        return { rows: [{ id: patientId }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const response = await fetch(`${baseUrl}/api/patients/${patientId}`);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "patient_not_found" });
    const audit = captured.find((entry) => entry.sql.includes("'access_denied'"));
    expect(audit?.values[0]).toBe(doctor.id);
    expect(audit?.values[1]).toBe(patientId);
    expect(JSON.parse(String(audit?.values[2]))).toEqual({
      reason: "patient_not_assigned_to_authenticated_clinician",
      attempted_action: "read",
    });
  });

  it("repeats doctor scope in the timeline data query to close the authorization race", async () => {
    await startApi(doctor, async (sql) => {
      if (sql.includes("FROM patients") && sql.includes("SELECT id::text AS id")) {
        return { rows: [{ id: patientId }], rowCount: 1 };
      }
      if (sql.includes("FROM patient_events AS e")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    });

    const response = await fetch(`${baseUrl}/api/patients/${patientId}/events`);

    expect(response.status).toBe(200);
    const eventQuery = captured.find((entry) => entry.sql.includes("FROM patient_events AS e"));
    expect(eventQuery?.sql).toContain("AND p.assigned_clinician = $2::uuid");
    expect(eventQuery?.values).toEqual([patientId, doctor.id]);
  });

  it("rejects front-desk users from writing clinical notes before database access", async () => {
    await startApi(frontDesk, async () => {
      throw new Error("database should not be reached");
    });

    const response = await fetch(`${baseUrl}/api/patients/${patientId}/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Synthetic note" }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "clinical_note_forbidden" });
    expect(captured).toHaveLength(0);
  });
});
