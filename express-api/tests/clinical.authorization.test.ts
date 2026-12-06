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

describe("Express clinical-record authorization", () => {
  it("scopes doctor prescription lists to assigned patient records", async () => {
    await startApi(doctor, async () => ({ rows: [], rowCount: 0 }));

    const response = await fetch(`${baseUrl}/api/prescriptions`);

    expect(response.status).toBe(200);
    const query = captured.find((entry) => entry.sql.includes("FROM prescriptions AS rx"));
    expect(query?.sql).toContain("p.assigned_clinician = $1::uuid");
    expect(query?.values).toEqual([doctor.id, 500]);
  });

  it("scopes doctor lab-order lists to assigned patient records", async () => {
    await startApi(doctor, async () => ({ rows: [], rowCount: 0 }));

    const response = await fetch(`${baseUrl}/api/lab-orders`);

    expect(response.status).toBe(200);
    const query = captured.find((entry) => entry.sql.includes("FROM lab_orders AS lo"));
    expect(query?.sql).toContain("p.assigned_clinician = $1::uuid");
    expect(query?.values).toEqual([doctor.id, 500]);
  });

  it("denies a nurse prescription write before checking the database", async () => {
    await startApi(nurse, async () => {
      throw new Error("database should not be reached");
    });

    const response = await fetch(`${baseUrl}/api/prescriptions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        items: [{
          medication_name: "Synthetic test",
          dose: "1",
          frequency: "daily",
          duration_days: 1,
          quantity: 1,
        }],
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "prescription_creation_forbidden" });
    expect(captured).toHaveLength(0);
  });

  it("denies front-desk users from creating lab orders", async () => {
    await startApi(frontDesk, async () => {
      throw new Error("database should not be reached");
    });

    const response = await fetch(`${baseUrl}/api/lab-orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patient_id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a",
        test_name: "Synthetic test",
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "lab_order_creation_forbidden" });
    expect(captured).toHaveLength(0);
  });

  it("repeats patient scope on the lab-observation query to protect the results", async () => {
    const orderId = "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a";
    await startApi(doctor, async (sql) => {
      if (sql.includes("FROM lab_orders AS lo") && sql.includes("SELECT lo.id::text AS id")) {
        return { rows: [{ id: orderId }], rowCount: 1 };
      }
      if (sql.includes("FROM lab_observations AS obs")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    });

    const response = await fetch(`${baseUrl}/api/lab-orders/${orderId}/observations`);

    expect(response.status).toBe(200);
    const query = captured.find((entry) => entry.sql.includes("FROM lab_observations AS obs"));
    expect(query?.sql).toContain("AND p.assigned_clinician = $2::uuid");
    expect(query?.values).toEqual([orderId, doctor.id]);
  });
});
