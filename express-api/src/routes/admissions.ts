import { Router } from "express";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";

import { inTransaction } from "../db/transaction.js";
import { admissionCreateSchema } from "../modules/admissions/schemas.js";
import type { AuthenticatedMember } from "../types/express.js";

interface AdmissionRow extends QueryResultRow {
  id: string;
  patient_id: string;
  patient_name: string;
  assigned_clinician: string | null;
  ward_id: string;
  ward: string;
  bed_id: string;
  bed: string;
  bed_category: string;
  diagnosis: string;
  notes: string;
  status: "admitted" | "discharged";
  admitted_at: Date;
  discharged_at: Date | null;
  admitted_by: string;
  admitted_by_name: string;
  discharged_by: string;
  discharged_by_name: string;
}

interface PatientRow extends QueryResultRow {
  id: string;
  full_name: string;
  status: string;
  assigned_clinician: string | null;
}

interface BedRow extends QueryResultRow {
  id: string;
  code: string;
  category: string;
  ward_id: string;
  ward: string;
  ward_code: string;
  active: boolean;
}

interface WardRow extends QueryResultRow {
  id: string;
  code: string;
  name: string;
  description: string;
  active: boolean;
  bed_count: number;
  occupied_beds: number;
  available_beds: number;
}

const CLINICAL_READ_ROLES = ["admin", "doctor", "nurse"];
const ADMIT_ROLES = ["admin", "doctor", "nurse"];
const DISCHARGE_ROLES = ["admin", "doctor"];

const ADMISSION_SELECT = `
  SELECT
    a.id::text AS id,
    a.patient_id::text AS patient_id,
    p.full_name AS patient_name,
    p.assigned_clinician::text AS assigned_clinician,
    w.id::text AS ward_id,
    COALESCE(w.name, a.ward_label, '') AS ward,
    b.id::text AS bed_id,
    COALESCE(b.code, a.bed_label, '') AS bed,
    COALESCE(b.category, 'other') AS bed_category,
    a.diagnosis,
    a.notes,
    a.status,
    a.admitted_at,
    a.discharged_at,
    COALESCE(admitter.external_subject, '') AS admitted_by,
    a.admitted_by_name,
    COALESCE(discharger.external_subject, '') AS discharged_by,
    a.discharged_by_name
  FROM admissions AS a
  JOIN patients AS p ON p.id = a.patient_id
  JOIN beds AS b ON b.id = a.bed_id
  JOIN wards AS w ON w.id = b.ward_id
  LEFT JOIN app_users AS admitter ON admitter.id = a.admitted_by
  LEFT JOIN app_users AS discharger ON discharger.id = a.discharged_by
`;

function publicAdmission(admission: AdmissionRow) {
  const { assigned_clinician: _internalScope, ...record } = admission;
  return record;
}

function hasRole(member: AuthenticatedMember, ...roles: string[]): boolean {
  return roles.some((role) => member.roles.includes(role));
}

function doctorScoped(member: AuthenticatedMember): boolean {
  return member.roles.includes("doctor") && !member.roles.includes("admin");
}

function validationError(response: import("express").Response, error: z.ZodError) {
  response.status(422).json({
    error: "validation_error",
    details: error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    })),
  });
}

async function auditAdmission(
  client: PoolClient,
  member: AuthenticatedMember,
  action: string,
  admissionId: string,
  details: Record<string, unknown>,
) {
  await client.query(
    `
      INSERT INTO audit_events
        (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
      VALUES
        ($1::uuid, $2, 'admission', $3, $4::jsonb, $5, $6)
    `,
    [
      member.id,
      action,
      admissionId,
      JSON.stringify(details),
      member.displayName,
      member.primaryRole,
    ],
  );
}

async function auditAdmissionScopeDenial(
  database: Pool,
  member: AuthenticatedMember,
  admissionId: string,
  attemptedAction: string,
) {
  if (!doctorScoped(member)) return;
  const exists = await database.query<{ id: string } & QueryResultRow>(
    "SELECT id::text AS id FROM admissions WHERE id=$1::uuid",
    [admissionId],
  );
  if (!exists.rows[0]) return;

  await database.query(
    `
      INSERT INTO audit_events
        (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
      VALUES
        ($1::uuid, 'access_denied', 'admission', $2, $3::jsonb, $4, 'doctor')
    `,
    [
      member.id,
      admissionId,
      JSON.stringify({
        reason: "admission_not_assigned_to_authenticated_clinician",
        attempted_action: attemptedAction,
      }),
      member.displayName,
    ],
  );
}

async function lockPatient(
  client: PoolClient,
  patientId: string,
  member: AuthenticatedMember,
): Promise<PatientRow | null> {
  const result = await client.query<PatientRow>(
    `
      SELECT id::text AS id, full_name, status,
             assigned_clinician::text AS assigned_clinician
      FROM patients
      WHERE id=$1::uuid
      ${doctorScoped(member) ? "AND assigned_clinician=$2::uuid" : ""}
      FOR UPDATE
    `,
    doctorScoped(member) ? [patientId, member.id] : [patientId],
  );
  return result.rows[0] ?? null;
}

async function insertAdmissionEvent(
  client: PoolClient,
  member: AuthenticatedMember,
  patientId: string,
  eventContent: string,
  meta: Record<string, unknown>,
  assignedClinician: string | null,
) {
  await client.query(
    `
      INSERT INTO patient_events
        (patient_id, event_type, content, author_id, author_name, meta)
      VALUES
        ($1::uuid, 'admission', $2, $3::uuid, $4, $5::jsonb)
    `,
    [patientId, eventContent, member.id, member.displayName, JSON.stringify(meta)],
  );
  if (assignedClinician && assignedClinician !== member.id) {
    await client.query(
      `
        INSERT INTO user_notifications (user_id, kind, title, message, link)
        VALUES ($1::uuid, 'admission', 'Admission record updated',
          'An admission update was added to an assigned patient record.', $2)
      `,
      [assignedClinician, `/patients/${patientId}`],
    );
  }
}

function isAdmissionUniquenessViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  const value = error as { code?: string; constraint?: string };
  return value.code === "23505" && [
    "admissions_one_active_patient_uq",
    "admissions_one_active_bed_uq",
  ].includes(value.constraint ?? "");
}

export function createAdmissionsRouter(database: Pool): Router {
  const router = Router();

  router.get("/wards", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...CLINICAL_READ_ROLES)) {
      response.status(403).json({ error: "ward_registry_forbidden" });
      return;
    }
    const result = await database.query<WardRow>(
      `
        SELECT
          w.id::text AS id,
          w.code,
          w.name,
          w.description,
          w.active,
          count(b.id)::int AS bed_count,
          count(b.id) FILTER (WHERE active_admission.id IS NOT NULL)::int AS occupied_beds,
          (count(b.id) - count(b.id) FILTER (WHERE active_admission.id IS NOT NULL))::int AS available_beds
        FROM wards AS w
        LEFT JOIN beds AS b ON b.ward_id = w.id AND b.active = TRUE
        LEFT JOIN LATERAL (
          SELECT a.id
          FROM admissions AS a
          WHERE a.bed_id = b.id AND a.status = 'admitted'
          LIMIT 1
        ) AS active_admission ON TRUE
        WHERE w.active = TRUE
        GROUP BY w.id
        ORDER BY w.name, w.code
      `,
    );
    response.json(result.rows);
  });

  router.get("/beds", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...CLINICAL_READ_ROLES)) {
      response.status(403).json({ error: "bed_registry_forbidden" });
      return;
    }
    const values: unknown[] = [];
    let wardFilter = "";
    if (typeof request.query.ward_id === "string") {
      const parsed = z.string().uuid().safeParse(request.query.ward_id);
      if (!parsed.success) {
        response.status(422).json({ error: "invalid_ward_id" });
        return;
      }
      values.push(parsed.data);
      wardFilter = "AND w.id = $1::uuid";
    }
    const result = await database.query(
      `
        SELECT
          b.id::text AS id,
          b.code,
          b.category,
          b.active,
          w.id::text AS ward_id,
          w.name AS ward,
          EXISTS (
            SELECT 1 FROM admissions AS a
            WHERE a.bed_id = b.id AND a.status = 'admitted'
          ) AS occupied
        FROM beds AS b
        JOIN wards AS w ON w.id = b.ward_id
        WHERE b.active = TRUE AND w.active = TRUE ${wardFilter}
        ORDER BY w.name, b.code
      `,
      values,
    );
    response.json(result.rows);
  });

  router.get("/admissions", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...CLINICAL_READ_ROLES)) {
      response.status(403).json({ error: "admission_registry_forbidden" });
      return;
    }

    const values: unknown[] = [];
    const conditions: string[] = [];
    if (request.query.status === "admitted" || request.query.status === "discharged") {
      values.push(request.query.status);
      conditions.push(`a.status = $${values.length}`);
    }
    if (typeof request.query.patient_id === "string") {
      const parsed = z.string().uuid().safeParse(request.query.patient_id);
      if (!parsed.success) {
        response.status(422).json({ error: "invalid_patient_id" });
        return;
      }
      values.push(parsed.data);
      conditions.push(`a.patient_id = $${values.length}::uuid`);
    }
    if (doctorScoped(member)) {
      values.push(member.id);
      conditions.push(`p.assigned_clinician = $${values.length}::uuid`);
    }
    const limit = Math.min(Math.max(Number(request.query.limit ?? 500), 1), 500);
    values.push(limit);

    const result = await database.query<AdmissionRow>(
      `
        ${ADMISSION_SELECT}
        ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
        ORDER BY a.admitted_at DESC, a.id
        LIMIT $${values.length}
      `,
      values,
    );
    response.json(result.rows.map(publicAdmission));
  });

  router.post("/admissions", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...ADMIT_ROLES)) {
      response.status(403).json({ error: "admission_creation_forbidden" });
      return;
    }
    const parsed = admissionCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      validationError(response, parsed.error);
      return;
    }

    try {
      const outcome = await inTransaction(database, async (client) => {
        const patient = await lockPatient(client, parsed.data.patient_id, member);
        if (!patient) return { notFound: true as const, conflict: false, admission: null, reason: "patient" };
        const bedResult = await client.query<BedRow>(
          `
            SELECT b.id::text AS id, b.code, b.category,
                   w.id::text AS ward_id, w.name AS ward,
                   w.code AS ward_code, b.active
            FROM beds AS b
            JOIN wards AS w ON w.id = b.ward_id
            WHERE b.id = $1::uuid AND b.active = TRUE AND w.active = TRUE
            FOR UPDATE OF b, w
          `,
          [parsed.data.bed_id],
        );
        const bed = bedResult.rows[0];
        if (!bed) {
          return { notFound: true as const, conflict: false, admission: null, reason: "bed" };
        }

        const inserted = await client.query<{ id: string } & QueryResultRow>(
          `
            INSERT INTO admissions (
              patient_id, bed_id, diagnosis, notes, status,
              admitted_by, admitted_by_name, ward_label, bed_label
            )
            VALUES (
              $1::uuid, $2::uuid, $3, $4, 'admitted',
              $5::uuid, $6, $7, $8
            )
            RETURNING id::text AS id
          `,
          [
            patient.id,
            bed.id,
            parsed.data.diagnosis,
            parsed.data.notes,
            member.id,
            member.displayName,
            bed.ward,
            bed.code,
          ],
        );
        const admissionId = inserted.rows[0]?.id;
        if (!admissionId) throw new Error("Admission insert returned no identifier");

        await client.query(
          "UPDATE patients SET status='active', updated_at=now() WHERE id=$1::uuid",
          [patient.id],
        );
        await insertAdmissionEvent(
          client,
          member,
          patient.id,
          `Admitted to ${bed.ward}, bed ${bed.code}`,
          { admission_id: admissionId, ward_id: bed.ward_id, bed_id: bed.id },
          patient.assigned_clinician,
        );
        await auditAdmission(client, member, "admit", admissionId, {
          patient_id: patient.id,
          ward_id: bed.ward_id,
          bed_id: bed.id,
        });

        const result = await client.query<AdmissionRow>(
          `${ADMISSION_SELECT} WHERE a.id=$1::uuid`,
          [admissionId],
        );
        return { notFound: false as const, conflict: false as const, admission: result.rows[0] ?? null, reason: "" };
      });

      if (outcome.notFound) {
        response.status(404).json({ error: outcome.reason === "bed" ? "active_bed_not_found" : "patient_not_found" });
        return;
      }
      if (outcome.conflict) {
        response.status(409).json({ error: "patient_or_bed_already_has_active_admission" });
        return;
      }
      if (!outcome.admission) {
        response.status(500).json({ error: "admission_creation_failed" });
        return;
      }
      response.status(201).json(publicAdmission(outcome.admission));
    } catch (error) {
      if (isAdmissionUniquenessViolation(error)) {
        response.status(409).json({ error: "patient_or_bed_already_has_active_admission" });
        return;
      }
      throw error;
    }
  });

  router.post("/admissions/:admissionId/discharge", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...DISCHARGE_ROLES)) {
      response.status(403).json({ error: "admission_discharge_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.admissionId);
    if (!idCheck.success) {
      response.status(404).json({ error: "active_admission_not_found" });
      return;
    }

    const outcome = await inTransaction(database, async (client) => {
      const values = doctorScoped(member)
        ? [idCheck.data, member.id]
        : [idCheck.data];
      const existing = await client.query<AdmissionRow>(
        `
          ${ADMISSION_SELECT}
          WHERE a.id = $1::uuid AND a.status = 'admitted'
          ${doctorScoped(member) ? "AND p.assigned_clinician = $2::uuid" : ""}
          FOR UPDATE OF a, p, b
        `,
        values,
      );
      const admission = existing.rows[0];
      if (!admission) return { notFound: true as const, record: null, patientId: null, assignedClinician: null };

      await client.query(
        `
          UPDATE admissions
          SET status='discharged',
              discharged_at=now(),
              discharged_by=$2::uuid,
              discharged_by_name=$3
          WHERE id=$1::uuid AND status='admitted'
        `,
        [idCheck.data, member.id, member.displayName],
      );
      await client.query(
        "UPDATE patients SET status='discharged', updated_at=now() WHERE id=$1::uuid",
        [admission.patient_id],
      );
      await insertAdmissionEvent(
        client,
        member,
        admission.patient_id,
        `Discharged from ${admission.ward}, bed ${admission.bed}`,
        { admission_id: idCheck.data, ward_id: admission.ward_id, bed_id: admission.bed_id },
        admission.assigned_clinician,
      );
      await auditAdmission(client, member, "discharge", idCheck.data, {
        patient_id: admission.patient_id,
        ward_id: admission.ward_id,
        bed_id: admission.bed_id,
      });

      const result = await client.query<AdmissionRow>(
        `${ADMISSION_SELECT} WHERE a.id=$1::uuid`,
        [idCheck.data],
      );
      return {
        notFound: false as const,
        record: result.rows[0] ?? null,
        patientId: admission.patient_id,
        assignedClinician: admission.assigned_clinician,
      };
    });

    if (outcome.notFound) {
      await auditAdmissionScopeDenial(database, member, idCheck.data, "discharge");
      response.status(404).json({ error: "active_admission_not_found" });
      return;
    }
    if (!outcome.record) {
      response.status(500).json({ error: "admission_discharge_failed" });
      return;
    }
    response.json(publicAdmission(outcome.record));
  });

  return router;
}
