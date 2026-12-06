import { randomBytes } from "node:crypto";
import { Router } from "express";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";

import { inTransaction } from "../db/transaction.js";
import {
  patientCreateSchema,
  patientNoteSchema,
  patientStatusSchema,
  patientUpdateSchema,
} from "../modules/patients/schemas.js";
import type { AuthenticatedMember } from "../types/express.js";

interface PatientRow extends QueryResultRow {
  id: string;
  mrn: string;
  full_name: string;
  dob: string;
  sex: "female" | "male" | "other";
  phone: string;
  email: string;
  address: string;
  blood_group: string;
  allergies: string;
  chronic_conditions: string;
  primary_diagnosis: string;
  status: "intake" | "active" | "discharged";
  urgent: boolean;
  assigned_doctor_id: string;
  assigned_doctor_name: string;
  created_by: string;
  created_by_name: string;
  created_at: Date;
  updated_at: Date;
}

interface EventRow extends QueryResultRow {
  id: string;
  patient_id: string;
  patient_name: string;
  type: string;
  content: string;
  author_id: string;
  author_name: string;
  meta: Record<string, unknown>;
  created_at: Date;
}

const PATIENT_SELECT = `
  SELECT
    p.id::text AS id,
    p.mrn,
    p.full_name,
    to_char(p.date_of_birth, 'YYYY-MM-DD') AS dob,
    p.sex,
    p.phone,
    p.email,
    p.address,
    p.blood_group,
    p.allergies,
    p.chronic_conditions,
    p.primary_diagnosis,
    p.status,
    p.urgent,
    COALESCE(assigned.external_subject, '') AS assigned_doctor_id,
    p.assigned_clinician_name AS assigned_doctor_name,
    COALESCE(creator.external_subject, '') AS created_by,
    p.created_by_name,
    p.created_at,
    p.updated_at
  FROM patients AS p
  LEFT JOIN app_users AS assigned ON assigned.id = p.assigned_clinician
  LEFT JOIN app_users AS creator ON creator.id = p.created_by
`;

const STAFF_READ_ROLES = ["admin", "doctor", "nurse", "front_desk"];
const INTAKE_ROLES = ["admin", "doctor", "front_desk"];
const CLINICAL_ROLES = ["admin", "doctor", "nurse"];
const REVIEW_ROLES = ["admin", "doctor"];
const STATUS_LABELS: Record<string, string> = {
  intake: "Intake",
  active: "Active care",
  discharged: "Discharged",
};
const PATIENT_TRANSITIONS: Record<string, string[]> = {
  intake: ["active"],
  active: ["discharged"],
  discharged: ["active"],
};

function hasRole(member: AuthenticatedMember, ...roles: string[]): boolean {
  return roles.some((role) => member.roles.includes(role));
}

function isDoctorScoped(member: AuthenticatedMember): boolean {
  return member.roles.includes("doctor") && !member.roles.includes("admin");
}

function validationDetails(error: z.ZodError) {
  return error.issues.map((issue) => ({
    field: issue.path.join("."),
    message: issue.message,
  }));
}

function sendValidationError(response: import("express").Response, error: z.ZodError) {
  response.status(422).json({
    error: "validation_error",
    details: validationDetails(error),
  });
}

function mrn(): string {
  return `MC-${new Date().getUTCFullYear()}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

async function resolveClinician(
  database: Pool,
  externalSubject: string,
): Promise<{ id: string; name: string } | null> {
  const result = await database.query<{ id: string; name: string }>(
    `
      SELECT u.id::text AS id, u.display_name AS name
      FROM app_users AS u
      JOIN user_roles AS ur ON ur.user_id = u.id
      JOIN clinicians AS c ON c.user_id = u.id
      WHERE u.external_subject = $1
        AND u.active = TRUE
        AND c.active = TRUE
        AND ur.role_code IN ('doctor', 'admin')
      LIMIT 1
    `,
    [externalSubject],
  );
  return result.rows[0] ?? null;
}

async function getPatient(
  client: PoolClient,
  patientId: string,
  member: AuthenticatedMember,
  lock = false,
): Promise<PatientRow | null> {
  const scopeSql = isDoctorScoped(member)
    ? "AND p.assigned_clinician = $2::uuid"
    : "";
  const values = isDoctorScoped(member) ? [patientId, member.id] : [patientId];
  const result = await client.query<PatientRow>(
    `${PATIENT_SELECT}
     WHERE p.id = $1::uuid ${scopeSql}
     ${lock ? "FOR UPDATE OF p" : ""}`,
    values,
  );
  return result.rows[0] ?? null;
}

async function auditPatientScopeDenial(
  database: Pool,
  member: AuthenticatedMember,
  patientId: string,
  attemptedAction: string,
): Promise<void> {
  if (!isDoctorScoped(member)) return;

  // Do not disclose patient existence to the caller. The separate existence
  // check only decides whether an access-denied audit record should be written.
  const exists = await database.query<{ id: string }>(
    "SELECT id::text AS id FROM patients WHERE id = $1::uuid",
    [patientId],
  );
  if (!exists.rows[0]) return;

  await database.query(
    `
      INSERT INTO audit_events
        (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
      VALUES
        ($1::uuid, 'access_denied', 'patient', $2, $3::jsonb, $4, 'doctor')
    `,
    [
      member.id,
      patientId,
      JSON.stringify({
        reason: "patient_not_assigned_to_authenticated_clinician",
        attempted_action: attemptedAction,
      }),
      member.displayName,
    ],
  );
}

export function createPatientsRouter(database: Pool): Router {
  const router = Router();

  router.get("/", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...STAFF_READ_ROLES)) {
      response.status(403).json({ error: "patient_registry_forbidden" });
      return;
    }

    const values: unknown[] = [];
    const conditions: string[] = [];

    if (isDoctorScoped(member)) {
      values.push(member.id);
      conditions.push(`p.assigned_clinician = $${values.length}::uuid`);
    }

    const q = typeof request.query.q === "string" ? request.query.q.trim() : "";
    if (q) {
      values.push(`%${q.slice(0, 120)}%`);
      conditions.push(`(p.full_name ILIKE $${values.length} OR p.mrn ILIKE $${values.length})`);
    }

    const status = typeof request.query.status === "string" ? request.query.status : "";
    if (["intake", "active", "discharged"].includes(status)) {
      values.push(status);
      conditions.push(`p.status = $${values.length}`);
    }

    if (request.query.urgent === "true" || request.query.urgent === "false") {
      values.push(request.query.urgent === "true");
      conditions.push(`p.urgent = $${values.length}`);
    }

    const rawLimit = Number(request.query.limit ?? 500);
    const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 500) : 500;
    values.push(limit);

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const result = await database.query<PatientRow>(
      `${PATIENT_SELECT}
       ${where}
       ORDER BY p.created_at DESC, p.id
       LIMIT $${values.length}`,
      values,
    );

    response.json(result.rows);
  });

  router.post("/", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...INTAKE_ROLES)) {
      response.status(403).json({ error: "patient_registration_forbidden" });
      return;
    }

    const parsed = patientCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      sendValidationError(response, parsed.error);
      return;
    }

    const input = parsed.data;
    let doctorSubject = input.assigned_doctor_id;
    if (isDoctorScoped(member)) {
      if (doctorSubject && doctorSubject !== member.externalSubject) {
        response.status(403).json({ error: "doctors_can_only_assign_themselves" });
        return;
      }
      doctorSubject = member.externalSubject;
    }

    let clinician: { id: string; name: string } | null = null;
    if (doctorSubject) {
      clinician = await resolveClinician(database, doctorSubject);
      if (!clinician) {
        response.status(422).json({ error: "assigned_clinician_not_active" });
        return;
      }
    }

    const newMrn = mrn();
    const patient = await inTransaction(database, async (client) => {
      const inserted = await client.query<{ id: string }>(
        `
          INSERT INTO patients (
            mrn, full_name, date_of_birth, sex, phone, email, status,
            assigned_clinician, created_by, address, blood_group, allergies,
            chronic_conditions, primary_diagnosis, urgent,
            assigned_clinician_name, created_by_name
          )
          VALUES (
            $1, $2, $3::date, $4, $5, $6, 'intake',
            $7::uuid, $8::uuid, $9, $10, $11, $12, $13, FALSE, $14, $15
          )
          RETURNING id::text AS id
        `,
        [
          newMrn,
          input.full_name,
          input.dob,
          input.sex,
          input.phone,
          input.email,
          clinician?.id ?? null,
          member.id,
          input.address,
          input.blood_group,
          input.allergies,
          input.chronic_conditions,
          input.primary_diagnosis,
          clinician?.name ?? "",
          member.displayName,
        ],
      );

      const patientId = inserted.rows[0]?.id;
      if (!patientId) {
        throw new Error("Patient insert returned no identifier");
      }

      await client.query(
        `
          INSERT INTO patient_events
            (patient_id, event_type, content, author_id, author_name, meta)
          VALUES
            ($1::uuid, 'status_change', $2, $3::uuid, $4, $5::jsonb)
        `,
        [
          patientId,
          `Patient registered - intake started (${newMrn})`,
          member.id,
          member.displayName,
          JSON.stringify({ to_status: "intake" }),
        ],
      );

      await client.query(
        `
          INSERT INTO audit_events
            (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
          VALUES
            ($1::uuid, 'register', 'patient', $2, $3::jsonb, $4, $5)
        `,
        [
          member.id,
          patientId,
          JSON.stringify({ status: "intake" }),
          member.displayName,
          member.primaryRole,
        ],
      );

      return getPatient(client, patientId, member);
    });

    if (!patient) {
      response.status(500).json({ error: "patient_registration_failed" });
      return;
    }
    response.status(201).json(patient);
  });

  router.get("/:patientId", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...STAFF_READ_ROLES)) {
      response.status(403).json({ error: "patient_record_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.patientId);
    if (!idCheck.success) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }

    const result = await database.query<PatientRow>(
      `${PATIENT_SELECT}
       WHERE p.id = $1::uuid
       ${isDoctorScoped(member) ? "AND p.assigned_clinician = $2::uuid" : ""}`,
      isDoctorScoped(member) ? [idCheck.data, member.id] : [idCheck.data],
    );
    const patient = result.rows[0];
    if (!patient) {
      await auditPatientScopeDenial(database, member, idCheck.data, "read");
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    response.json(patient);
  });

  router.patch("/:patientId", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...STAFF_READ_ROLES)) {
      response.status(403).json({ error: "patient_update_forbidden" });
      return;
    }

    const idCheck = z.string().uuid().safeParse(request.params.patientId);
    if (!idCheck.success) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    const parsed = patientUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      sendValidationError(response, parsed.error);
      return;
    }

    const input = parsed.data;
    if (input.urgent !== undefined && input.urgent !== null && !hasRole(member, ...CLINICAL_ROLES)) {
      response.status(403).json({ error: "urgency_update_requires_clinical_role" });
      return;
    }
    if (input.assigned_doctor_id !== undefined && input.assigned_doctor_id !== null) {
      if (!hasRole(member, ...REVIEW_ROLES)) {
        response.status(403).json({ error: "clinician_assignment_forbidden" });
        return;
      }
      if (isDoctorScoped(member) && input.assigned_doctor_id !== member.externalSubject) {
        response.status(403).json({ error: "doctors_can_only_assign_themselves" });
        return;
      }
    }

    const updates = Object.entries(input).filter(([, value]) => value !== undefined && value !== null);
    if (updates.length === 0) {
      response.status(422).json({ error: "no_update_fields" });
      return;
    }

    let clinician: { id: string; name: string } | null = null;
    const assignment = input.assigned_doctor_id;
    if (assignment !== undefined && assignment !== null && assignment !== "") {
      clinician = await resolveClinician(database, assignment);
      if (!clinician) {
        response.status(422).json({ error: "assigned_clinician_not_active" });
        return;
      }
    }

    const patient = await inTransaction(database, async (client) => {
      const existing = await getPatient(client, idCheck.data, member, true);
      if (!existing) return null;

      const columnMap: Record<string, string> = {
        phone: "phone",
        email: "email",
        address: "address",
        blood_group: "blood_group",
        allergies: "allergies",
        chronic_conditions: "chronic_conditions",
        primary_diagnosis: "primary_diagnosis",
        urgent: "urgent",
      };
      const values: unknown[] = [idCheck.data];
      const assignments: string[] = [];
      const changedFields: string[] = [];

      for (const [field, value] of updates) {
        if (field === "assigned_doctor_id") {
          values.push(clinician?.id ?? null);
          assignments.push(`assigned_clinician = $${values.length}::uuid`);
          values.push(clinician?.name ?? "");
          assignments.push(`assigned_clinician_name = $${values.length}`);
          changedFields.push("assigned_doctor_id");
          continue;
        }
        const column = columnMap[field];
        if (!column) continue;
        values.push(value);
        assignments.push(`${column} = $${values.length}`);
        changedFields.push(field);
      }

      if (assignments.length === 0) return existing;

      await client.query(
        `UPDATE patients SET ${assignments.join(", ")}, updated_at = now() WHERE id = $1::uuid`,
        values,
      );

      await client.query(
        `
          INSERT INTO audit_events
            (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
          VALUES
            ($1::uuid, 'update', 'patient', $2, $3::jsonb, $4, $5)
        `,
        [
          member.id,
          idCheck.data,
          JSON.stringify({ changed_fields: changedFields.sort() }),
          member.displayName,
          member.primaryRole,
        ],
      );

      return getPatient(client, idCheck.data, member);
    });

    if (!patient) {
      await auditPatientScopeDenial(database, member, idCheck.data, "update");
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    response.json(patient);
  });

  router.post("/:patientId/status", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...REVIEW_ROLES)) {
      response.status(403).json({ error: "patient_status_change_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.patientId);
    if (!idCheck.success) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    const parsed = patientStatusSchema.safeParse(request.body);
    if (!parsed.success) {
      sendValidationError(response, parsed.error);
      return;
    }

    const patient = await inTransaction(database, async (client) => {
      const existing = await getPatient(client, idCheck.data, member, true);
      if (!existing) return null;

      const allowed = PATIENT_TRANSITIONS[existing.status] ?? [];
      if (!allowed.includes(parsed.data.to_status)) {
        return { conflict: true as const, patient: null };
      }

      const updated = await client.query(
        `
          UPDATE patients
          SET status = $2, updated_at = now()
          WHERE id = $1::uuid AND status = $3
        `,
        [idCheck.data, parsed.data.to_status, existing.status],
      );
      if (updated.rowCount !== 1) {
        return { conflict: true as const, patient: null };
      }

      await client.query(
        `
          INSERT INTO patient_events
            (patient_id, event_type, content, author_id, author_name, meta)
          VALUES
            ($1::uuid, 'status_change', $2, $3::uuid, $4, $5::jsonb)
        `,
        [
          idCheck.data,
          `Care status changed: ${STATUS_LABELS[existing.status]} -> ${STATUS_LABELS[parsed.data.to_status]}`,
          member.id,
          member.displayName,
          JSON.stringify({
            from_status: existing.status,
            to_status: parsed.data.to_status,
          }),
        ],
      );

      await client.query(
        `
          INSERT INTO audit_events
            (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
          VALUES
            ($1::uuid, 'status_change', 'patient', $2, $3::jsonb, $4, $5)
        `,
        [
          member.id,
          idCheck.data,
          JSON.stringify({
            from_status: existing.status,
            to_status: parsed.data.to_status,
          }),
          member.displayName,
          member.primaryRole,
        ],
      );

      return { conflict: false as const, patient: await getPatient(client, idCheck.data, member) };
    });

    if (!patient) {
      await auditPatientScopeDenial(database, member, idCheck.data, "status_change");
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    if (patient.conflict) {
      response.status(409).json({ error: "invalid_or_concurrent_status_transition" });
      return;
    }
    response.json(patient.patient);
  });

  router.post("/:patientId/notes", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...CLINICAL_ROLES)) {
      response.status(403).json({ error: "clinical_note_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.patientId);
    if (!idCheck.success) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    const parsed = patientNoteSchema.safeParse(request.body);
    if (!parsed.success) {
      sendValidationError(response, parsed.error);
      return;
    }

    const event = await inTransaction(database, async (client) => {
      const patient = await getPatient(client, idCheck.data, member, true);
      if (!patient) return null;

      await client.query(
        "UPDATE patients SET updated_at = now() WHERE id = $1::uuid",
        [idCheck.data],
      );
      const inserted = await client.query<EventRow>(
        `
          INSERT INTO patient_events
            (patient_id, event_type, content, author_id, author_name)
          VALUES
            ($1::uuid, 'note', $2, $3::uuid, $4)
          RETURNING
            id::text AS id, patient_id::text AS patient_id,
            'note'::text AS type, content, author_name,
            meta, created_at, $5::text AS patient_name,
            $6::text AS author_id
        `,
        [idCheck.data, parsed.data.content, member.id, member.displayName, patient.full_name, member.externalSubject],
      );

      await client.query(
        `
          INSERT INTO audit_events
            (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
          VALUES
            ($1::uuid, 'add_note', 'patient', $2, $3::jsonb, $4, $5)
        `,
        [
          member.id,
          idCheck.data,
          JSON.stringify({ event_id: inserted.rows[0]?.id }),
          member.displayName,
          member.primaryRole,
        ],
      );

      return inserted.rows[0];
    });

    if (!event) {
      await auditPatientScopeDenial(database, member, idCheck.data, "add_note");
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    response.status(201).json(event);
  });

  router.get("/:patientId/events", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...STAFF_READ_ROLES)) {
      response.status(403).json({ error: "patient_timeline_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.patientId);
    if (!idCheck.success) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }

    const patient = await database.query<{ id: string }>(
      `
        SELECT id::text AS id
        FROM patients
        WHERE id = $1::uuid
        ${isDoctorScoped(member) ? "AND assigned_clinician = $2::uuid" : ""}
      `,
      isDoctorScoped(member) ? [idCheck.data, member.id] : [idCheck.data],
    );
    if (!patient.rows[0]) {
      await auditPatientScopeDenial(database, member, idCheck.data, "read_timeline");
      response.status(404).json({ error: "patient_not_found" });
      return;
    }

    const eventValues = isDoctorScoped(member)
      ? [idCheck.data, member.id]
      : [idCheck.data];
    const events = await database.query<EventRow>(
      `
        SELECT
          e.id::text AS id,
          e.patient_id::text AS patient_id,
          p.full_name AS patient_name,
          e.event_type AS type,
          e.content,
          COALESCE(author.external_subject, '') AS author_id,
          e.author_name,
          e.meta,
          e.created_at
        FROM patient_events AS e
        JOIN patients AS p ON p.id = e.patient_id
        LEFT JOIN app_users AS author ON author.id = e.author_id
        WHERE e.patient_id = $1::uuid
          ${isDoctorScoped(member) ? "AND p.assigned_clinician = $2::uuid" : ""}
        ORDER BY e.created_at DESC
        LIMIT 500
      `,
      eventValues,
    );
    response.json(events.rows);
  });

  return router;
}
