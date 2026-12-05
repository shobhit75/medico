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

postgresTest("prevents two concurrent admissions from occupying the same bed and frees it on discharge", async () => {
  const suffix = randomUUID();
  const adminId = randomUUID();
  const wardId = randomUUID();
  const bedId = randomUUID();
  const patientA = randomUUID();
  const patientB = randomUUID();
  const mrnA = `ADMISSION-CI-A-${suffix.slice(0, 8)}`;
  const mrnB = `ADMISSION-CI-B-${suffix.slice(0, 8)}`;
  const subject = `admission-ci-admin-${suffix}`;

  const member: AuthenticatedMember = {
    id: adminId,
    externalSubject: subject,
    displayName: "CI Synthetic Admission Admin",
    email: "admission-admin@example.invalid",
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
      [adminId, subject, "CI Synthetic Admission Admin", "admission-admin@example.invalid"],
    );
    await pool.query(
      "INSERT INTO user_roles(user_id,role_code) VALUES($1,'admin')",
      [adminId],
    );
    await pool.query(
      "INSERT INTO wards(id,code,name,description) VALUES($1,$2,$3,$4)",
      [wardId, `CI-${suffix.slice(0, 8)}`, "CI Synthetic Ward", "Synthetic test ward"],
    );
    await pool.query(
      "INSERT INTO beds(id,ward_id,code,category) VALUES($1,$2,$3,'general')",
      [bedId, wardId, `BED-${suffix.slice(0, 8)}`],
    );
    await pool.query(
      "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,created_by) VALUES($1,$2,$3,'1990-01-01','unknown',$4),($5,$6,$7,'1991-01-01','unknown',$4)",
      [patientA, mrnA, "CI Admission Patient A", adminId, patientB, mrnB, "CI Admission Patient B"],
    );

    const app = createApp({ database: pool, memberMiddleware });
    server = await new Promise<Server>((resolve) => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const createPayload = (patientId: string) => ({
      patient_id: patientId,
      bed_id: bedId,
      diagnosis: "Synthetic admission test",
      notes: "No real patient information",
    });
    const [first, second] = await Promise.all([
      fetch(`${baseUrl}/api/admissions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(createPayload(patientA)),
      }),
      fetch(`${baseUrl}/api/admissions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(createPayload(patientB)),
      }),
    ]);
    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([201, 409]);

    const successfulResponse = first.status === 201 ? first : second;
    const created = await successfulResponse.json() as { id: string; patient_id: string; status: string };
    expect(created.status).toBe("admitted");

    const occupied = await pool.query(
      "SELECT status FROM admissions WHERE bed_id=$1::uuid AND status='admitted'",
      [bedId],
    );
    expect(occupied.rows).toHaveLength(1);

    const discharged = await fetch(`${baseUrl}/api/admissions/${created.id}/discharge`, {
      method: "POST",
    });
    expect(discharged.status).toBe(200);
    const dischargedRecord = await discharged.json() as { status: string; discharged_at: string | null };
    expect(dischargedRecord.status).toBe("discharged");
    expect(dischargedRecord.discharged_at).toBeTruthy();

    const bedList = await fetch(`${baseUrl}/api/beds`);
    expect(bedList.status).toBe(200);
    const beds = await bedList.json() as Array<{ id: string; occupied: boolean }>;
    expect(beds.find((bed) => bed.id === bedId)?.occupied).toBe(false);

    // A discharged bed and patient can be admitted again; the partial
    // uniqueness indexes block concurrent active occupancy, not readmission.
    const readmission = await fetch(`${baseUrl}/api/admissions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(createPayload(patientB)),
    });
    expect(readmission.status).toBe(201);
    const readmitted = await readmission.json() as { id: string; status: string };
    expect(readmitted.status).toBe("admitted");
  } finally {
    await pool.query(
      "DELETE FROM audit_events WHERE entity_type='admission' AND entity_id IN (SELECT id::text FROM admissions WHERE patient_id IN ($1::uuid,$2::uuid))",
      [patientA, patientB],
    );
    await pool.query(
      "DELETE FROM patient_events WHERE patient_id IN ($1::uuid,$2::uuid)",
      [patientA, patientB],
    );
    await pool.query(
      "DELETE FROM admissions WHERE patient_id IN ($1::uuid,$2::uuid)",
      [patientA, patientB],
    );
    await pool.query(
      "DELETE FROM patients WHERE id IN ($1::uuid,$2::uuid)",
      [patientA, patientB],
    );
    await pool.query("DELETE FROM beds WHERE id=$1::uuid", [bedId]);
    await pool.query("DELETE FROM wards WHERE id=$1::uuid", [wardId]);
    await pool.query("DELETE FROM user_roles WHERE user_id=$1::uuid", [adminId]);
    await pool.query("DELETE FROM audit_events WHERE actor_id=$1::uuid", [adminId]);
    await pool.query("DELETE FROM app_users WHERE id=$1::uuid", [adminId]);
  }
});
