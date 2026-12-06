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
const patientId = "f09c1dc2-6a8b-4f59-99a5-89f9c3ab840a";

let server: Server | undefined;
let baseUrl = "";
let calls: Array<{ sql: string; values: unknown[] }> = [];

async function startApi(consentGranted: boolean) {
  calls = [];
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      if (sql.includes("FROM patients AS p")) {
        return {
          rows: [{
            id: patientId,
            mrn: "MC-SYNTHETIC",
            full_name: "Synthetic Patient",
            date_of_birth: "1990-01-01",
            sex: "unknown",
            phone: "",
            email: "synthetic@example.invalid",
            address: "",
            status: "active",
          }],
          rowCount: 1,
        };
      }
      if (sql.includes("FROM patient_consents")) {
        return {
          rows: consentGranted
            ? [{ granted: true, revoked_at: null, valid_until: null }]
            : [{ granted: false, revoked_at: new Date(), valid_until: null }],
          rowCount: 1,
        };
      }
      if (sql.includes("FROM appointments AS a")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM encounters AS e")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM lab_observations AS obs")) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 1 };
    },
  } as unknown as Pool;
  const memberMiddleware: RequestHandler = (request, _response, next) => {
    request.member = doctor;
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

describe("FHIR interoperability consent gate", () => {
  it("returns an OperationOutcome and audits export when interoperability consent is absent", async () => {
    await startApi(false);

    const response = await fetch(`${baseUrl}/fhir/R4/Patient/${patientId}`);

    expect(response.status).toBe(403);
    const outcome = await response.json() as { resourceType: string; issue: Array<{ code: string }> };
    expect(outcome.resourceType).toBe("OperationOutcome");
    expect(outcome.issue[0]?.code).toBe("forbidden");
    expect(calls.some((call) =>
      call.sql.includes("INSERT INTO audit_events") && call.values[1] === "fhir_export_denied",
    )).toBe(true);
  });

  it("returns a FHIR Patient resource only when current interoperability consent exists", async () => {
    await startApi(true);

    const response = await fetch(`${baseUrl}/fhir/R4/Patient/${patientId}`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/fhir+json");
    const patient = await response.json() as {
      resourceType: string;
      id: string;
      gender: string;
      identifier: Array<{ value: string }>;
    };
    expect(patient).toMatchObject({
      resourceType: "Patient",
      id: patientId,
      gender: "unknown",
    });
    expect(patient.identifier[0]?.value).toBe("MC-SYNTHETIC");
  });

  it("builds a FHIR searchset bundle with the supported relational resource types", async () => {
    await startApi(true);

    const response = await fetch(`${baseUrl}/fhir/R4/Patient/${patientId}/$everything`);

    expect(response.status).toBe(200);
    const bundle = await response.json() as {
      resourceType: string;
      type: string;
      entry: Array<{ resource: { resourceType: string } }>;
    };
    expect(bundle.resourceType).toBe("Bundle");
    expect(bundle.type).toBe("searchset");
    expect(bundle.entry.map((entry) => entry.resource.resourceType)).toEqual(["Patient"]);
  });
});
