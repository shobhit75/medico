import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { RequestHandler } from "express";
import type { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";

import type { AuthenticatedMember } from "../src/types/express.js";

process.env.DATABASE_URL ??= "postgresql://unit:unit@127.0.0.1:1/unused";

const { createApp } = await import("../src/app.js");

const frontDesk: AuthenticatedMember = {
  id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840c",
  externalSubject: "clerk-frontdesk-123",
  displayName: "Front Desk Test",
  email: "frontdesk@example.test",
  active: true,
  roles: ["front_desk"],
  primaryRole: "front_desk",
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

describe("Express billing authorization", () => {
  it("allows front-desk staff to list invoices", async () => {
    await startApi(frontDesk, async () => ({ rows: [], rowCount: 0 }));

    const response = await fetch(`${baseUrl}/api/invoices`);

    expect(response.status).toBe(200);
    expect(captured.some((entry) => entry.sql.includes("FROM invoices AS i"))).toBe(true);
  });

  it("denies nurses from the billing invoice registry before database access", async () => {
    await startApi(nurse, async () => {
      throw new Error("database should not be reached");
    });

    const response = await fetch(`${baseUrl}/api/invoices`);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "invoice_registry_forbidden" });
    expect(captured).toHaveLength(0);
  });

  it("rejects payment payloads containing card data before opening a database transaction", async () => {
    await startApi(frontDesk, async () => {
      throw new Error("database should not be reached");
    });

    const response = await fetch(
      `${baseUrl}/api/invoices/f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a/payments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount_minor: 1000,
          method: "card_terminal",
          reference: "4111111111111111",
          idempotency_key: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840b",
        }),
      },
    );

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "validation_error" });
    expect(captured).toHaveLength(0);
  });

  it("audits patient lookup without storing the search term", async () => {
    await startApi(frontDesk, async (sql) => {
      if (sql.includes("FROM patients") && sql.includes("position(lower($1)")) {
        return { rows: [{ id: "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a", mrn: "MC-SYNTHETIC", full_name: "Synthetic Patient" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    const response = await fetch(`${baseUrl}/api/billing/patients?q=synthetic`);

    expect(response.status).toBe(200);
    const audit = captured.find((entry) => entry.sql.includes("'patient_registry'"));
    expect(audit?.sql).not.toContain("synthetic");
    expect(JSON.parse(String(audit?.values[1]))).toEqual({
      query_length: 9,
      result_count: 1,
    });
  });
});
