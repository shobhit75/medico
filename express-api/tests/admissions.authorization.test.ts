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

describe("Express admission authorization", () => {
  it("scopes a doctor's admission history to assigned patients", async () => {
    await startApi(doctor, async () => ({ rows: [], rowCount: 0 }));

    const response = await fetch(`${baseUrl}/api/admissions`);

    expect(response.status).toBe(200);
    const query = captured.find((entry) => entry.sql.includes("FROM admissions AS a"));
    expect(query?.sql).toContain("p.assigned_clinician = $1::uuid");
    expect(query?.values).toEqual([doctor.id, 500]);
  });

  it("denies front-desk staff from admitting patients before database access", async () => {
    await startApi(frontDesk, async () => {
      throw new Error("database should not be reached");
    });

    const response = await fetch(`${baseUrl}/api/admissions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        bed_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840b",
        diagnosis: "Synthetic admission test",
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "admission_creation_forbidden" });
    expect(captured).toHaveLength(0);
  });

  it("does not expose patient identities when listing bed occupancy", async () => {
    await startApi(doctor, async () => ({
      rows: [{
        id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840b",
        code: "BED-01",
        category: "general",
        active: true,
        ward_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840c",
        ward: "Synthetic Ward",
        occupied: true,
      }],
      rowCount: 1,
    }));

    const response = await fetch(`${baseUrl}/api/beds`);

    expect(response.status).toBe(200);
    const beds = await response.json() as Array<Record<string, unknown>>;
    expect(beds[0]).toMatchObject({ code: "BED-01", occupied: true });
    expect(beds[0]).not.toHaveProperty("patient_id");
    expect(beds[0]).not.toHaveProperty("patient_name");
  });
});
