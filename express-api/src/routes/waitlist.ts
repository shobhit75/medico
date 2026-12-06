import { Router } from "express";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";

import { inTransaction } from "../db/transaction.js";
import {
  waitlistCreateSchema,
  waitlistStatusSchema,
} from "../modules/waitlist/schemas.js";
import type { AuthenticatedMember } from "../types/express.js";

type WaitlistStatus = "waiting" | "contacted" | "booked" | "cancelled";

interface WaitlistRow extends QueryResultRow {
  id: string;
  patient_id: string;
  patient_name: string;
  doctor_id: string;
  clinician_id: string | null;
  doctor_name: string;
  requested_from: Date;
  requested_until: Date;
  priority: "routine" | "urgent";
  priority_rank: number;
  status: WaitlistStatus;
  appointment_id: string | null;
  notes: string;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

interface PatientRow extends QueryResultRow {
  id: string;
  full_name: string;
  status: string;
  assigned_clinician: string | null;
}

interface ClinicianRow extends QueryResultRow {
  id: string;
  name: string;
}

interface AppointmentRow extends QueryResultRow {
  id: string;
  patient_id: string;
  clinician_id: string | null;
  status: string;
  starts_at: Date;
}

const READ_ROLES = ["admin", "doctor", "nurse", "front_desk"];
const CREATE_ROLES = ["admin", "doctor", "front_desk"];

const TRANSITIONS: Record<WaitlistStatus, WaitlistStatus[]> = {
  waiting: ["contacted", "cancelled"],
  contacted: ["waiting", "booked", "cancelled"],
  booked: [],
  cancelled: [],
};

const WAITLIST_SELECT = `
  SELECT
    wl.id::text AS id,
    wl.patient_id::text AS patient_id,
    p.full_name AS patient_name,
    COALESCE(clinician.external_subject, '') AS doctor_id,
    wl.clinician_id::text AS clinician_id,
    wl.doctor_name,
    wl.requested_from,
    wl.requested_until,
    wl.priority,
    CASE WHEN wl.priority = 'urgent' THEN 2 ELSE 1 END AS priority_rank,
    wl.status,
    wl.appointment_id::text AS appointment_id,
    wl.notes,
    COALESCE(creator.external_subject, '') AS created_by,
    wl.created_at,
    wl.updated_at
  FROM appointment_waitlist AS wl
  JOIN patients AS p ON p.id = wl.patient_id
  LEFT JOIN app_users AS clinician ON clinician.id = wl.clinician_id
  LEFT JOIN app_users AS creator ON creator.id = wl.created_by
`;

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

async function resolveDoctor(database: Pool, externalSubject: string): Promise<ClinicianRow | null> {
  const result = await database.query<ClinicianRow>(
    `
      SELECT u.id::text AS id, u.display_name AS name
      FROM app_users AS u
      JOIN user_roles AS ur ON ur.user_id = u.id
      JOIN clinicians AS c ON c.user_id = u.id
      WHERE u.external_subject = $1
        AND u.active = TRUE
        AND c.active = TRUE
        AND ur.role_code = 'doctor'
      LIMIT 1
    `,
    [externalSubject],
  );
  return result.rows[0] ?? null;
}

async function auditWaitlistScopeDenial(
  database: Pool,
  member: AuthenticatedMember,
  entryId: string,
  attemptedAction: string,
): Promise<void> {
  if (!doctorScoped(member)) return;
  const exists = await database.query<{ id: string }>(
    "SELECT id::text AS id FROM appointment_waitlist WHERE id = $1::uuid",
    [entryId],
  );
  if (!exists.rows[0]) return;

  await database.query(
    `
      INSERT INTO audit_events
        (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
      VALUES
        ($1::uuid, 'access_denied', 'appointment_waitlist', $2, $3::jsonb, $4, 'doctor')
    `,
    [
      member.id,
      entryId,
      JSON.stringify({
        reason: "waitlist_entry_not_assigned_to_authenticated_clinician",
        attempted_action: attemptedAction,
      }),
      member.displayName,
    ],
  );
}

async function selectWaitlistEntry(
  client: PoolClient,
  entryId: string,
  member: AuthenticatedMember,
  lock = false,
): Promise<WaitlistRow | null> {
  const scope = doctorScoped(member)
    ? "AND wl.clinician_id = $2::uuid AND p.assigned_clinician = $2::uuid"
    : "";
  const values = doctorScoped(member) ? [entryId, member.id] : [entryId];

  const result = await client.query<WaitlistRow>(
    `${WAITLIST_SELECT}
     WHERE wl.id = $1::uuid ${scope}
     ${lock ? "FOR UPDATE OF wl, p" : ""}`,
    values,
  );
  return result.rows[0] ?? null;
}

async function auditWaitlistAction(
  client: PoolClient,
  member: AuthenticatedMember,
  action: string,
  entryId: string,
  details: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `
      INSERT INTO audit_events
        (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
      VALUES
        ($1::uuid, $2, 'appointment_waitlist', $3, $4::jsonb, $5, $6)
    `,
    [
      member.id,
      action,
      entryId,
      JSON.stringify(details),
      member.displayName,
      member.primaryRole,
    ],
  );
}

export function createWaitlistRouter(database: Pool): Router {
  const router = Router();

  router.get("/", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...READ_ROLES)) {
      response.status(403).json({ error: "waitlist_registry_forbidden" });
      return;
    }

    const values: unknown[] = [];
    const conditions: string[] = [];
    const status = typeof request.query.status === "string" ? request.query.status : "";

    if (["waiting", "contacted", "booked", "cancelled"].includes(status)) {
      values.push(status);
      conditions.push(`wl.status = $${values.length}`);
    }
    if (doctorScoped(member)) {
      values.push(member.id);
      conditions.push(
        `wl.clinician_id = $${values.length}::uuid AND p.assigned_clinician = $${values.length}::uuid`,
      );
    }

    const rawLimit = Number(request.query.limit ?? 500);
    const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 500) : 500;
    values.push(limit);

    const result = await database.query<WaitlistRow>(
      `${WAITLIST_SELECT}
       ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
       ORDER BY CASE WHEN wl.priority = 'urgent' THEN 0 ELSE 1 END,
                wl.created_at ASC, wl.id
       LIMIT $${values.length}`,
      values,
    );
    response.json(result.rows);
  });

  router.post("/", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...CREATE_ROLES)) {
      response.status(403).json({ error: "waitlist_creation_forbidden" });
      return;
    }

    const parsed = waitlistCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      validationError(response, parsed.error);
      return;
    }

    const input = parsed.data;
    let doctorSubject = input.doctor_id;
    if (doctorScoped(member)) {
      if (doctorSubject && doctorSubject !== member.externalSubject) {
        response.status(403).json({ error: "doctors_can_only_manage_their_own_waitlist" });
        return;
      }
      doctorSubject = member.externalSubject;
    }

    const patientResult = await database.query<PatientRow>(
      `
        SELECT id::text AS id, full_name, status,
               assigned_clinician::text AS assigned_clinician
        FROM patients
        WHERE id = $1::uuid
        ${doctorScoped(member) ? "AND assigned_clinician = $2::uuid" : ""}
      `,
      doctorScoped(member) ? [input.patient_id, member.id] : [input.patient_id],
    );
    const patient = patientResult.rows[0];
    if (!patient) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    if (patient.status === "discharged") {
      response.status(409).json({ error: "cannot_waitlist_discharged_patient" });
      return;
    }

    let clinician: ClinicianRow | null = null;
    if (doctorSubject) {
      clinician = await resolveDoctor(database, doctorSubject);
      if (!clinician) {
        response.status(422).json({ error: "selected_clinician_not_active_doctor" });
        return;
      }
    }

    const result = await inTransaction(database, async (client) => {
      const lockedPatient = await client.query<PatientRow>(
        `
          SELECT id::text AS id, full_name, status,
                 assigned_clinician::text AS assigned_clinician
          FROM patients
          WHERE id = $1::uuid
          ${doctorScoped(member) ? "AND assigned_clinician = $2::uuid" : ""}
          FOR UPDATE
        `,
        doctorScoped(member) ? [input.patient_id, member.id] : [input.patient_id],
      );
      const currentPatient = lockedPatient.rows[0];
      if (!currentPatient) {
        return { notFound: true as const, discharged: false as const, entry: null };
      }
      if (currentPatient.status === "discharged") {
        return { notFound: false as const, discharged: true as const, entry: null };
      }

      const inserted = await client.query<{ id: string } & QueryResultRow>(
        `
          INSERT INTO appointment_waitlist (
            patient_id, clinician_id, requested_from, requested_until,
            priority, status, notes, created_by, doctor_name
          )
          VALUES (
            $1::uuid, $2::uuid, $3::timestamptz, $4::timestamptz,
            $5, 'waiting', $6, $7::uuid, $8
          )
          RETURNING id::text AS id
        `,
        [
          currentPatient.id,
          clinician?.id ?? null,
          new Date(input.requested_from),
          new Date(input.requested_until),
          input.priority,
          input.notes,
          member.id,
          clinician?.name ?? "",
        ],
      );
      const entryId = inserted.rows[0]?.id;
      if (!entryId) throw new Error("Wait-list insert returned no identifier");

      await auditWaitlistAction(client, member, "waitlist_create", entryId, {
        patient_id: currentPatient.id,
        clinician_id: clinician?.id ?? null,
        priority: input.priority,
      });
      if (clinician && clinician.id !== member.id) {
        await client.query(
          `
            INSERT INTO user_notifications (user_id, kind, title, message, link)
            VALUES ($1::uuid, 'waitlist', 'Patient added to wait-list',
              'A patient is waiting for an appointment slot.', $2)
          `,
          [clinician.id, `/patients/${currentPatient.id}`],
        );
      }

      const entry = await selectWaitlistEntry(client, entryId, member);
      return { notFound: false as const, discharged: false as const, entry };
    });

    if (result.notFound) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    if (result.discharged) {
      response.status(409).json({ error: "cannot_waitlist_discharged_patient" });
      return;
    }
    if (!result.entry) {
      response.status(500).json({ error: "waitlist_creation_failed" });
      return;
    }
    response.status(201).json(result.entry);
  });

  router.post("/:entryId/status", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...READ_ROLES)) {
      response.status(403).json({ error: "waitlist_transition_forbidden" });
      return;
    }

    const idCheck = z.string().uuid().safeParse(request.params.entryId);
    if (!idCheck.success) {
      response.status(404).json({ error: "waitlist_entry_not_found" });
      return;
    }
    const parsed = waitlistStatusSchema.safeParse(request.body);
    if (!parsed.success) {
      validationError(response, parsed.error);
      return;
    }

    const target = parsed.data.to_status as WaitlistStatus;
    const outcome = await inTransaction(database, async (client) => {
      const existing = await selectWaitlistEntry(client, idCheck.data, member, true);
      if (!existing) return { notFound: true as const, conflict: false, entry: null };
      if (!TRANSITIONS[existing.status].includes(target)) {
        return { notFound: false as const, conflict: true as const, entry: null };
      }

      let appointmentId: string | null = null;
      if (target === "booked") {
        appointmentId = parsed.data.appointment_id ?? null;
        if (!appointmentId) {
          return { notFound: false as const, conflict: true as const, entry: null };
        }
        const appt = await client.query<AppointmentRow>(
          `
            SELECT id::text AS id, patient_id::text AS patient_id,
                   clinician_id::text AS clinician_id, status, starts_at
            FROM appointments
            WHERE id = $1::uuid
            FOR UPDATE
          `,
          [appointmentId],
        );
        const appointment = appt.rows[0];
        if (
          !appointment ||
          appointment.patient_id !== existing.patient_id ||
          appointment.status !== "scheduled" ||
          new Date(appointment.starts_at).getTime() <= Date.now() ||
          (existing.clinician_id && appointment.clinician_id !== existing.clinician_id)
        ) {
          return { notFound: false as const, conflict: true as const, entry: null };
        }
      }

      await client.query(
        `
          UPDATE appointment_waitlist
          SET status = $2,
              appointment_id = $3::uuid,
              updated_at = now()
          WHERE id = $1::uuid AND status = $4
        `,
        [
          idCheck.data,
          target,
          target === "booked" ? appointmentId : null,
          existing.status,
        ],
      );

      await auditWaitlistAction(client, member, `waitlist_${target}`, idCheck.data, {
        from_status: existing.status,
        to_status: target,
        appointment_id: appointmentId,
      });

      return {
        notFound: false as const,
        conflict: false as const,
        entry: await selectWaitlistEntry(client, idCheck.data, member),
      };
    }).catch((error: unknown) => {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        "constraint" in error &&
        (error as { code?: string }).code === "23505" &&
        (error as { constraint?: string }).constraint === "appointment_waitlist_appointment_id_uq"
      ) {
        return { notFound: false as const, conflict: true as const, entry: null };
      }
      throw error;
    });

    if (outcome.notFound) {
      await auditWaitlistScopeDenial(database, member, idCheck.data, "status_change");
      response.status(404).json({ error: "waitlist_entry_not_found" });
      return;
    }
    if (outcome.conflict) {
      response.status(409).json({ error: "invalid_waitlist_transition_or_appointment_reference" });
      return;
    }
    if (!outcome.entry) {
      response.status(404).json({ error: "waitlist_entry_not_found" });
      return;
    }
    response.json(outcome.entry);
  });

  return router;
}
