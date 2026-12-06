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

describe("Express patient consent authorization", () => {
  it("scopes doctor consent history to assigned patients", async () => {
    const patientId = "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a";
    await startApi(doctor, async (sql) => {
      if (sql.includes("FROM patients") && sql.includes("assigned_clinician")) {
        return { rows: [{ id: patientId }], rowCount: 1 };
      }
      if (sql.includes("FROM patient_consents AS c")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    });

    const response = await fetch(`${baseUrl}/api/patients/${patientId}/consents`);

    expect(response.status).toBe(200);
    const query = captured.find((entry) => entry.sql.includes("FROM patients"));
    expect(query?.sql).toContain("assigned_clinician=$2::uuid");
    expect(query?.values).toEqual([patientId, doctor.id]);
  });

  it("rejects an unsupported consent scope with 404", async () => {
    await startApi(frontDesk, async () => ({ rows: [], rowCount: 0 }));

    const response = await fetch(
      `${baseUrl}/api/patients/f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a/consents/marketing/revoke`,
      { method: "POST" },
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "active_consent_not_found" });
    expect(captured).toHaveLength(0);
  });
});
