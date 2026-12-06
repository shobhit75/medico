import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { RequestHandler } from "express";
import { afterAll, expect, it } from "vitest";

import type { AuthenticatedMember } from "../src/types/express.js";

const configuredDatabaseUrl = process.env.DATABASE_URL;
process.env.DATABASE_URL ??= "postgresql://unit:unit@127.0.0.1:1/unused";

const [{ createApp }, { pool }] = await Promise.all([
  import("../src/app.js"),
  import("../src/db/pool.js"),
]);

const postgresTest = configuredDatabaseUrl ? it : it.skip;
let server: Server | undefined;

afterAll(async () => {
  if (server) {
    const current = server;
    server = undefined;
    await new Promise<void>((resolve, reject) => {
      current.close((error) => (error ? reject(error) : resolve()));
    });
  }
  await pool.end();
});

postgresTest("FHIR export follows the latest interoperability grant and revocation", async () => {
  const suffix = randomUUID();
  const adminId = randomUUID();
  const patientId = randomUUID();
  const mrn = `FHIR-CI-${suffix.slice(0, 12)}`;
  const subject = `fhir-ci-admin-${suffix}`;

  const member: AuthenticatedMember = {
    id: adminId,
    externalSubject: subject,
    displayName: "CI Synthetic Interoperability Admin",
    email: "fhir-admin@example.invalid",
    active: true,
    roles: ["admin"],
    primaryRole: "admin",
  };
  const memberMiddleware: RequestHandler = (request, _response, next) => {
    request.member = member;
    next();
  };

  try {
    await pool.query(
      "INSERT INTO app_users(id,external_subject,display_name,email) VALUES($1,$2,$3,$4)",
      [adminId, subject, "CI Synthetic Interoperability Admin", "fhir-admin@example.invalid"],
    );
    await pool.query(
      "INSERT INTO user_roles(user_id,role_code) VALUES($1,'admin')",
      [adminId],
    );
    await pool.query(
      `
        INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,email,created_by)
        VALUES($1,$2,'CI Synthetic FHIR Patient','1990-01-01','unknown','fhir-patient@example.invalid',$3)
      `,
      [patientId, mrn, adminId],
    );

    const app = createApp({ database: pool, memberMiddleware });
    server = await new Promise<Server>((resolve) => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const grant = await fetch(`${baseUrl}/api/patients/${patientId}/consents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: "interoperability",
        granted: true,
        source: "portal",
        reference_code: "CI-SYNTHETIC-CONSENT",
      }),
    });
    expect(grant.status).toBe(201);
    expect((await grant.json() as { granted: boolean; scope: string })).toMatchObject({
      granted: true,
      scope: "interoperability",
    });

    const allowedExport = await fetch(`${baseUrl}/fhir/R4/Patient/${patientId}`);
    expect(allowedExport.status).toBe(200);
    const fhirPatient = await allowedExport.json() as { resourceType: string; id: string };
    expect(fhirPatient).toMatchObject({ resourceType: "Patient", id: patientId });

    const revoke = await fetch(
      `${baseUrl}/api/patients/${patientId}/consents/interoperability/revoke`,
      { method: "POST" },
    );
    expect(revoke.status).toBe(201);
    const revokedConsent = await revoke.json() as { granted: boolean; revoked_at: string | null };
    expect(revokedConsent.granted).toBe(false);
    expect(revokedConsent.revoked_at).toBeTruthy();

    const deniedExport = await fetch(`${baseUrl}/fhir/R4/Patient/${patientId}`);
    expect(deniedExport.status).toBe(403);
    const outcome = await deniedExport.json() as { resourceType: string };
    expect(outcome.resourceType).toBe("OperationOutcome");

    const history = await pool.query(
      "SELECT purpose, granted FROM patient_consents WHERE patient_id=$1::uuid ORDER BY valid_from,id",
      [patientId],
    );
    expect(history.rows).toHaveLength(2);
    expect(history.rows.map((row) => row.granted)).toEqual([true, false]);
    const deniedAudit = await pool.query(
      "SELECT count(*)::int AS count FROM audit_events WHERE entity_type='patient' AND entity_id=$1 AND action='fhir_export_denied'",
      [patientId],
    );
    expect(deniedAudit.rows[0]?.count).toBe(1);
  } finally {
    await pool.query(
      "DELETE FROM audit_events WHERE entity_id=$1 AND entity_type IN ('consent','patient')",
      [patientId],
    );
    await pool.query("DELETE FROM patient_events WHERE patient_id=$1::uuid", [patientId]);
    await pool.query("DELETE FROM patient_consents WHERE patient_id=$1::uuid", [patientId]);
    await pool.query("DELETE FROM patients WHERE id=$1::uuid", [patientId]);
    await pool.query("DELETE FROM user_roles WHERE user_id=$1::uuid", [adminId]);
    await pool.query("DELETE FROM audit_events WHERE actor_id=$1::uuid", [adminId]);
    await pool.query("DELETE FROM app_users WHERE id=$1::uuid", [adminId]);
  }
});
