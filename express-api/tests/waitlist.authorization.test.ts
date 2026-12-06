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
const nurse: AuthenticatedMember = {
  id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840d",
  externalSubject: "clerk-nurse-123",
  displayName: "Nurse Test",
  email: "nurse@example.test",
  active: true,
  roles: ["nurse"],
  primaryRole: "nurse",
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
  const runQuery = async (sql: string, values: unknown[] = []) => {
    captured.push({ sql, values });
    return queryHandler(sql, values);
  };
  const database = {
    query: runQuery,
    connect: async () => ({ query: runQuery, release: () => undefined }),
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

describe("Express wait-list authorization", () => {
  it("scopes a doctor's wait-list query to the assigned clinician and patient caseload", async () => {
    await startApi(doctor, async () => ({ rows: [], rowCount: 0 }));

    const response = await fetch(`${baseUrl}/api/waitlist`);

    expect(response.status).toBe(200);
    const query = captured.find((entry) => entry.sql.includes("FROM appointment_waitlist AS wl"));
    expect(query?.sql).toContain("wl.clinician_id = $1::uuid");
    expect(query?.sql).toContain("p.assigned_clinician = $1::uuid");
    expect(query?.values).toEqual([doctor.id, 500]);
  });

  it("rejects nurses from creating wait-list entries before database access", async () => {
    await startApi(nurse, async () => {
      throw new Error("database should not be reached");
    });

    const response = await fetch(`${baseUrl}/api/waitlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        requested_from: "2099-01-05T10:00:00+05:30",
        requested_until: "2099-01-05T11:00:00+05:30",
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "waitlist_creation_forbidden" });
    expect(captured).toHaveLength(0);
  });

  it("audits doctor probes of wait-list entries outside their schedule", async () => {
    const entryId = "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a";
    await startApi(doctor, async (sql) => {
      if (sql.includes("SELECT id::text AS id FROM appointment_waitlist")) {
        return { rows: [{ id: entryId }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const response = await fetch(`${baseUrl}/api/waitlist/${entryId}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to_status: "contacted" }),
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "waitlist_entry_not_found" });
    const audit = captured.find((entry) => entry.sql.includes("'access_denied'"));
    expect(audit?.values[0]).toBe(doctor.id);
    expect(audit?.values[1]).toBe(entryId);
  });
});
