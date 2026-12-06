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

postgresTest("uses the PostgreSQL exclusion constraint for concurrent overlapping Express bookings", async () => {
  const suffix = randomUUID();
  const adminId = randomUUID();
  const doctorId = randomUUID();
  const patientId = randomUUID();
  const mrn = `EXPRESS-CI-${suffix.slice(0, 12)}`;
  const adminSubject = `express-ci-admin-${suffix}`;
  const doctorSubject = `express-ci-doctor-${suffix}`;

  const member: AuthenticatedMember = {
    id: adminId,
    externalSubject: adminSubject,
    displayName: "CI Synthetic Admin",
    email: "express-admin@example.invalid",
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
      "INSERT INTO app_users(id,external_subject,display_name,email) VALUES($1,$2,$3,$4),($5,$6,$7,$8)",
      [
        adminId, adminSubject, "CI Synthetic Admin", "express-admin@example.invalid",
        doctorId, doctorSubject, "CI Synthetic Doctor", "express-doctor@example.invalid",
      ],
    );
    await pool.query(
      "INSERT INTO user_roles(user_id,role_code) VALUES($1,'admin'),($2,'doctor')",
      [adminId, doctorId],
    );
    await pool.query("INSERT INTO clinicians(user_id) VALUES($1)", [doctorId]);
    await pool.query(
      `
        INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,status,assigned_clinician,created_by)
        VALUES($1,$2,'CI Synthetic Appointment Patient','1990-01-01','unknown','active',$3,$4)
      `,
      [patientId, mrn, doctorId, adminId],
    );

    const app = createApp({ database: pool, memberMiddleware });
    server = await new Promise<Server>((resolve) => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const commonPayload = {
      patient_id: patientId,
      doctor_id: doctorSubject,
      reason: "Synthetic concurrency regression",
    };
    const [first, second] = await Promise.all([
      fetch(`${baseUrl}/api/appointments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...commonPayload,
          scheduled_at: "2099-01-05T10:00:00+05:30",
        }),
      }),
      fetch(`${baseUrl}/api/appointments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...commonPayload,
          scheduled_at: "2099-01-05T10:15:00+05:30",
        }),
      }),
    ]);

    const statuses = [first.status, second.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const successResponse = first.status === 201 ? first : second;
    const created = await successResponse.json() as { id: string; status: string };
    expect(created.id).toBeTruthy();
    expect(created.status).toBe("scheduled");

    const history = await pool.query(
      `
        SELECT from_status, to_status, changed_by
        FROM appointment_status_history
        WHERE appointment_id = $1::uuid
        ORDER BY id
      `,
      [created.id],
    );
    expect(history.rows).toHaveLength(1);
    expect(history.rows[0]).toMatchObject({
      from_status: null,
      to_status: "scheduled",
      changed_by: adminId,
    });

    const checkedIn = await fetch(`${baseUrl}/api/appointments/${created.id}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to_status: "checked_in" }),
    });
    expect(checkedIn.status).toBe(200);

    const consultation = await fetch(`${baseUrl}/api/appointments/${created.id}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to_status: "in_consultation" }),
    });
    expect(consultation.status).toBe(200);

    const encounterBeforeCompletion = await pool.query(
      "SELECT id::text AS id, patient_id::text AS patient_id, appointment_id::text AS appointment_id, clinician_id::text AS clinician_id, ended_at FROM encounters WHERE appointment_id=$1::uuid",
      [created.id],
    );
    expect(encounterBeforeCompletion.rows).toHaveLength(1);
    const encounter = encounterBeforeCompletion.rows[0];
    expect(encounter).toMatchObject({
      patient_id: patientId,
      appointment_id: created.id,
      clinician_id: doctorId,
      ended_at: null,
    });

    const completed = await fetch(`${baseUrl}/api/appointments/${created.id}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to_status: "completed" }),
    });
    expect(completed.status).toBe(200);

    const encounterAfterCompletion = await pool.query(
      "SELECT ended_at FROM encounters WHERE id=$1::uuid",
      [encounter.id],
    );
    expect(encounterAfterCompletion.rows[0]?.ended_at).toBeTruthy();
  } finally {
    await pool.query("DELETE FROM user_notifications WHERE user_id = $1::uuid", [doctorId]);
    await pool.query(
      "DELETE FROM audit_events WHERE entity_type IN ('appointment','encounter') AND (entity_id IN (SELECT id::text FROM appointments WHERE patient_id = $1::uuid) OR entity_id IN (SELECT id::text FROM encounters WHERE patient_id = $1::uuid))",
      [patientId],
    );
    await pool.query("DELETE FROM encounters WHERE patient_id = $1::uuid", [patientId]);
    await pool.query(
      "DELETE FROM appointment_status_history WHERE appointment_id IN (SELECT id FROM appointments WHERE patient_id = $1::uuid)",
      [patientId],
    );
    await pool.query("DELETE FROM appointments WHERE patient_id = $1::uuid", [patientId]);
    await pool.query("DELETE FROM patient_events WHERE patient_id = $1::uuid", [patientId]);
    await pool.query("DELETE FROM patients WHERE id = $1::uuid", [patientId]);
    await pool.query("DELETE FROM clinicians WHERE user_id = $1::uuid", [doctorId]);
    await pool.query(
      "DELETE FROM user_roles WHERE user_id IN ($1::uuid, $2::uuid)",
      [doctorId, adminId],
    );
    await pool.query(
      "DELETE FROM audit_events WHERE actor_id IN ($1::uuid, $2::uuid)",
      [doctorId, adminId],
    );
    await pool.query(
      "DELETE FROM app_users WHERE id IN ($1::uuid, $2::uuid)",
      [doctorId, adminId],
    );
  }
});
