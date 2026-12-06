import { Router } from "express";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";

import { inTransaction } from "../db/transaction.js";
import {
  appointmentCreateSchema,
  appointmentRescheduleSchema,
  appointmentStatusSchema,
} from "../modules/appointments/schemas.js";
import type { AuthenticatedMember } from "../types/express.js";

type AppointmentStatus =
  | "scheduled"
  | "checked_in"
  | "in_consultation"
  | "completed"
  | "cancelled"
  | "no_show";

interface AppointmentRow extends QueryResultRow {
  id: string;
  patient_id: string;
  patient_name: string;
  doctor_id: string;
  doctor_name: string;
  scheduled_at: Date;
  reason: string;
  status: AppointmentStatus;
  created_by: string;
  created_by_name: string;
  created_at: Date;
}

interface ClinicianRow extends QueryResultRow {
  id: string;
  name: string;
}

interface PatientRow extends QueryResultRow {
  id: string;
  full_name: string;
  status: string;
  assigned_clinician: string | null;
}

interface AvailabilityRow extends QueryResultRow {
  weekday: number;
  start_time: string;
  end_time: string;
  slot_minutes: number;
}

const READ_ROLES = ["admin", "doctor", "nurse", "front_desk"];
const INTAKE_ROLES = ["admin", "doctor", "front_desk"];
const CONSULT_ROLES = ["admin", "doctor"];
const CHECKIN_ROLES = ["admin", "doctor", "nurse", "front_desk"];
const ACTIVE_STATUSES: AppointmentStatus[] = ["scheduled", "checked_in", "in_consultation"];

const TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  scheduled: ["checked_in", "cancelled", "no_show"],
  checked_in: ["in_consultation", "cancelled"],
  in_consultation: ["completed"],
  completed: [],
  cancelled: [],
  no_show: [],
};

const LABELS: Record<AppointmentStatus, string> = {
  scheduled: "Scheduled",
  checked_in: "Checked in",
  in_consultation: "In consultation",
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "No show",
};

const APPOINTMENT_SELECT = `
  SELECT
    a.id::text AS id,
    a.patient_id::text AS patient_id,
    p.full_name AS patient_name,
    COALESCE(clinician.external_subject, '') AS doctor_id,
    COALESCE(clinician.display_name, '') AS doctor_name,
    a.starts_at AS scheduled_at,
    a.reason,
    a.status,
    COALESCE(creator.external_subject, '') AS created_by,
    a.created_by_name,
    a.created_at
  FROM appointments AS a
  JOIN patients AS p ON p.id = a.patient_id
  LEFT JOIN clinicians ON clinicians.user_id = a.clinician_id
  LEFT JOIN app_users AS clinician ON clinician.id = a.clinician_id
  LEFT JOIN app_users AS creator ON creator.id = a.created_by
`;

function hasRole(member: AuthenticatedMember, ...roles: string[]): boolean {
  return roles.some((role) => member.roles.includes(role));
}

function doctorScoped(member: AuthenticatedMember): boolean {
  return member.roles.includes("doctor") && !member.roles.includes("admin");
}

function isDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function localDateTimeToUtc(
  year: number,
  month: number,
  day: number,
  timeZone: string,
): Date {
  const target = Date.UTC(year, month - 1, day);
  let guess = target;
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  // Resolve the requested local midnight to its UTC instant. Iteration also
  // handles zones whose UTC offset changes across daylight-saving boundaries.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(guess)).map((part) => [part.type, part.value]),
    );
    const representedAsUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
    const delta = target - representedAsUtc;
    if (delta === 0) break;
    guess += delta;
  }
  return new Date(guess);
}

function dayBounds(dateValue: string, timeZone: string): { start: Date; end: Date } {
  const [year, month, day] = dateValue.split("-").map(Number);
  const start = localDateTimeToUtc(year!, month!, day!, timeZone);
  const next = new Date(Date.UTC(year!, month! - 1, day! + 1));
  const end = localDateTimeToUtc(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    timeZone,
  );
  return { start, end };
}

function localScheduleParts(value: Date, timeZone: string): {
  weekday: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(value).map((part) => [part.type, part.value]),
  );
  const weekdays: Record<string, number> = {
    Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6,
  };
  const weekday = weekdays[parts.weekday ?? ""];
  if (weekday === undefined) throw new Error("Unable to resolve local weekday");
  return {
    weekday,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

async function resolveClinician(
  database: Pool | PoolClient,
  externalSubject: string,
): Promise<ClinicianRow | null> {
  const result = await database.query<ClinicianRow>(
    `
      SELECT u.id::text AS id, u.display_name AS name
      FROM app_users AS u
      JOIN clinicians AS c ON c.user_id = u.id
      JOIN user_roles AS ur ON ur.user_id = u.id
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

async function validateClinicianSlot(
  database: Pool | PoolClient,
  clinicianId: string | null,
  startsAt: Date,
): Promise<number> {
  if (!clinicianId) return 30;

  const availability = await database.query<AvailabilityRow>(
    `
      SELECT weekday, start_time::text, end_time::text, slot_minutes
      FROM doctor_availability
      WHERE clinician_id = $1::uuid AND active = TRUE
      ORDER BY weekday
    `,
    [clinicianId],
  );

  // No rules means the existing legacy policy: a default 30-minute booking.
  if (availability.rows.length === 0) return 30;

  const timeZone = process.env.APP_TZ ?? "Asia/Kolkata";
  const local = localScheduleParts(startsAt, timeZone);
  const rule = availability.rows.find((entry) => entry.weekday === local.weekday);
  if (!rule) {
    throw Object.assign(new Error("Clinician is not available on this weekday"), {
      statusCode: 409,
    });
  }

  const openingParts = rule.start_time.slice(0, 5).split(":").map(Number);
  const closingParts = rule.end_time.slice(0, 5).split(":").map(Number);
  const opening = openingParts[0]! * 60 + openingParts[1]!;
  const closing = closingParts[0]! * 60 + closingParts[1]!;
  const startMinute = local.hour * 60 + local.minute;
  const slotMinutes = Number(rule.slot_minutes);

  if (
    local.second !== 0 ||
    startMinute < opening ||
    startMinute + slotMinutes > closing ||
    (startMinute - opening) % slotMinutes !== 0
  ) {
    throw Object.assign(
      new Error("Appointment is outside the clinician's working hours or slot boundary"),
      { statusCode: 409 },
    );
  }

  return slotMinutes;
}

async function selectAppointment(
  client: PoolClient,
  appointmentId: string,
  member: AuthenticatedMember,
  lock = false,
  attemptedAction = "read",
): Promise<AppointmentRow | null> {
  const doctorScope = doctorScoped(member)
    ? "AND a.clinician_id = $2::uuid AND p.assigned_clinician = $2::uuid"
    : "";
  const values = doctorScoped(member) ? [appointmentId, member.id] : [appointmentId];

  const result = await client.query<AppointmentRow>(
    `${APPOINTMENT_SELECT}
     WHERE a.id = $1::uuid ${doctorScope}
     ${lock ? "FOR UPDATE OF a, p" : ""}`,
    values,
  );
  const appointment = result.rows[0] ?? null;

  if (!appointment && doctorScoped(member)) {
    const exists = await client.query<{ id: string } & QueryResultRow>(
      "SELECT id::text AS id FROM appointments WHERE id = $1::uuid",
      [appointmentId],
    );
    if (exists.rows[0]) {
      await client.query(
        `
          INSERT INTO audit_events
            (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
          VALUES
            ($1::uuid, 'access_denied', 'appointment', $2, $3::jsonb, $4, 'doctor')
        `,
        [
          member.id,
          appointmentId,
          JSON.stringify({
            reason: "appointment_not_assigned_to_authenticated_clinician",
            attempted_action: attemptedAction,
          }),
          member.displayName,
        ],
      );
    }
  }

  return appointment;
}

async function insertAudit(
  client: PoolClient,
  member: AuthenticatedMember,
  action: string,
  entityType: "appointment" | "encounter",
  entityId: string,
  details: Record<string, unknown>,
) {
  await client.query(
    `
      INSERT INTO audit_events
        (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
      VALUES
        ($1::uuid, $2, $3, $4, $5::jsonb, $6, $7)
    `,
    [
      member.id,
      action,
      entityType,
      entityId,
      JSON.stringify(details),
      member.displayName,
      member.primaryRole,
    ],
  );
}

async function insertTimelineEvent(
  client: PoolClient,
  member: AuthenticatedMember,
  patientId: string,
  content: string,
  meta: Record<string, unknown>,
) {
  await client.query(
    `
      INSERT INTO patient_events
        (patient_id, event_type, content, author_id, author_name, meta)
      VALUES
        ($1::uuid, 'appointment', $2, $3::uuid, $4, $5::jsonb)
    `,
    [patientId, content, member.id, member.displayName, JSON.stringify(meta)],
  );
}

function isExclusionViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: string }).code === "23P01";
}

export function createAppointmentsRouter(database: Pool): Router {
  const router = Router();

  router.get("/", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...READ_ROLES)) {
      response.status(403).json({ error: "appointment_registry_forbidden" });
      return;
    }

    const values: unknown[] = [];
    const conditions: string[] = [];
    const patientId = typeof request.query.patient_id === "string"
      ? request.query.patient_id
      : "";
    if (patientId) {
      const parsed = z.string().uuid().safeParse(patientId);
      if (!parsed.success) {
        response.status(422).json({ error: "invalid_patient_id" });
        return;
      }
      values.push(parsed.data);
      conditions.push(`a.patient_id = $${values.length}::uuid`);
    }

    const requestedDoctor = typeof request.query.doctor_id === "string"
      ? request.query.doctor_id
      : "";
    if (requestedDoctor && !doctorScoped(member)) {
      values.push(requestedDoctor);
      conditions.push(`clinician.external_subject = $${values.length}`);
    }

    const status = typeof request.query.status === "string" ? request.query.status : "";
    if (Object.hasOwn(LABELS, status)) {
      values.push(status);
      conditions.push(`a.status = $${values.length}`);
    }

    if (typeof request.query.date === "string") {
      if (!isDateOnly(request.query.date)) {
        response.status(422).json({ error: "date_must_be_YYYY_MM_DD" });
        return;
      }
      const bounds = dayBounds(request.query.date, process.env.APP_TZ ?? "Asia/Kolkata");
      values.push(bounds.start, bounds.end);
      conditions.push(`a.starts_at >= $${values.length - 1} AND a.starts_at < $${values.length}`);
    }

    if (doctorScoped(member)) {
      values.push(member.id);
      conditions.push(
        `a.clinician_id = $${values.length}::uuid AND p.assigned_clinician = $${values.length}::uuid`,
      );
    }

    const rawLimit = Number(request.query.limit ?? 500);
    const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 500) : 500;
    values.push(limit);

    const result = await database.query<AppointmentRow>(
      `${APPOINTMENT_SELECT}
       ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
       ORDER BY a.starts_at ASC, a.id
       LIMIT $${values.length}`,
      values,
    );
    response.json(result.rows);
  });

  router.post("/", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...INTAKE_ROLES)) {
      response.status(403).json({ error: "appointment_creation_forbidden" });
      return;
    }

    const parsed = appointmentCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(422).json({
        error: "validation_error",
        details: parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      });
      return;
    }

    const input = parsed.data;
    const patientResult = await database.query<PatientRow>(
      `
        SELECT id::text AS id, full_name, status, assigned_clinician::text AS assigned_clinician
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
      response.status(409).json({ error: "cannot_schedule_discharged_patient" });
      return;
    }

    let doctorSubject = input.doctor_id;
    if (doctorScoped(member)) {
      if (doctorSubject && doctorSubject !== member.externalSubject) {
        response.status(403).json({ error: "doctors_can_only_book_their_own_appointments" });
        return;
      }
      doctorSubject = member.externalSubject;
    }

    let clinician: ClinicianRow | null = null;
    if (doctorSubject) {
      clinician = await resolveClinician(database, doctorSubject);
      if (!clinician) {
        response.status(422).json({ error: "selected_clinician_not_active" });
        return;
      }
    }

    const startsAt = new Date(input.scheduled_at);
    let slotMinutes: number;
    try {
      slotMinutes = await validateClinicianSlot(database, clinician?.id ?? null, startsAt);
    } catch (error) {
      const statusCode = typeof error === "object" && error !== null && "statusCode" in error
        ? Number((error as { statusCode: number }).statusCode)
        : 500;
      response.status(statusCode).json({
        error: statusCode === 409 ? "clinician_unavailable" : "schedule_validation_failed",
      });
      return;
    }

    const endsAt = new Date(startsAt.getTime() + slotMinutes * 60_000);
    try {
      const appointment = await inTransaction(database, async (client) => {
        const lockedPatientResult = await client.query<PatientRow>(
          `
            SELECT id::text AS id, full_name, status,
                   assigned_clinician::text AS assigned_clinician
            FROM patients
            WHERE id = $1::uuid
            ${doctorScoped(member) ? "AND assigned_clinician = $2::uuid" : ""}
            FOR UPDATE
          `,
          doctorScoped(member) ? [patient.id, member.id] : [patient.id],
        );
        const lockedPatient = lockedPatientResult.rows[0];
        if (!lockedPatient) {
          throw Object.assign(new Error("Patient not found"), { statusCode: 404 });
        }
        if (lockedPatient.status === "discharged") {
          throw Object.assign(new Error("Patient is discharged"), { statusCode: 409 });
        }

        const inserted = await client.query<{ id: string } & QueryResultRow>(
          `
            INSERT INTO appointments
              (patient_id, clinician_id, starts_at, ends_at, reason, status, created_by, created_by_name)
            VALUES
              ($1::uuid, $2::uuid, $3::timestamptz, $4::timestamptz, $5, 'scheduled', $6::uuid, $7)
            RETURNING id::text AS id
          `,
          [
            lockedPatient.id,
            clinician?.id ?? null,
            startsAt,
            endsAt,
            input.reason,
            member.id,
            member.displayName,
          ],
        );
        const appointmentId = inserted.rows[0]?.id;
        if (!appointmentId) throw new Error("Appointment insert returned no identifier");

        await client.query(
          `
            UPDATE appointment_status_history
            SET changed_by = $2::uuid
            WHERE id = (
              SELECT max(id) FROM appointment_status_history
              WHERE appointment_id = $1::uuid
            )
          `,
          [appointmentId, member.id],
        );

        await insertTimelineEvent(
          client,
          member,
          lockedPatient.id,
          `Appointment scheduled for ${startsAt.toISOString()}`,
          { appointment_id: appointmentId },
        );
        await insertAudit(client, member, "schedule", "appointment", appointmentId, {
          patient_id: lockedPatient.id,
          clinician_id: clinician?.id ?? null,
          starts_at: startsAt.toISOString(),
          ends_at: endsAt.toISOString(),
        });

        if (clinician && clinician.id !== member.id) {
          await client.query(
            `
              INSERT INTO user_notifications (user_id, kind, title, message, link)
              VALUES ($1::uuid, 'appointment', 'Appointment scheduled',
                'A new consultation was added to your schedule.', $2)
            `,
            [clinician.id, `/patients/${lockedPatient.id}`],
          );
        }

        return selectAppointment(client, appointmentId, member);
      });

      if (!appointment) {
        response.status(500).json({ error: "appointment_creation_failed" });
        return;
      }
      response.status(201).json(appointment);
    } catch (error) {
      if (isExclusionViolation(error)) {
        response.status(409).json({ error: "clinician_already_booked_for_interval" });
        return;
      }
      if (typeof error === "object" && error !== null && "statusCode" in error) {
        const statusCode = Number((error as { statusCode: number }).statusCode);
        if (statusCode === 404) {
          response.status(404).json({ error: "patient_not_found" });
          return;
        }
        if (statusCode === 409) {
          response.status(409).json({ error: "cannot_schedule_discharged_patient" });
          return;
        }
      }
      throw error;
    }
  });

  router.post("/:appointmentId/status", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...READ_ROLES)) {
      response.status(403).json({ error: "appointment_access_forbidden" });
      return;
    }

    const idCheck = z.string().uuid().safeParse(request.params.appointmentId);
    if (!idCheck.success) {
      response.status(404).json({ error: "appointment_not_found" });
      return;
    }
    const parsed = appointmentStatusSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(422).json({
        error: "validation_error",
        details: parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      });
      return;
    }

    const target = parsed.data.to_status as AppointmentStatus;
    const allowedRoles = target === "checked_in" ? CHECKIN_ROLES : CONSULT_ROLES;
    if (!hasRole(member, ...allowedRoles)) {
      response.status(403).json({ error: "appointment_transition_forbidden" });
      return;
    }

    const result = await inTransaction(database, async (client) => {
      const existing = await selectAppointment(client, idCheck.data, member, true, "status_change");
      if (!existing) return null;
      if (!TRANSITIONS[existing.status].includes(target)) {
        return { conflict: true as const, appointment: null };
      }

      let encounterId: string | null = null;
      if (target === "in_consultation" || target === "completed") {
        const encounterContext = await client.query<{
          clinician_id: string | null;
          starts_at: Date;
        } & QueryResultRow>(
          "SELECT clinician_id::text AS clinician_id, starts_at FROM appointments WHERE id = $1::uuid FOR UPDATE",
          [idCheck.data],
        );
        const context = encounterContext.rows[0];
        if (!context) return { conflict: true as const, appointment: null };
        if (target === "in_consultation") {
          if (!context.clinician_id) {
            return { conflict: true as const, appointment: null };
          }
          const created = await client.query<{ id: string } & QueryResultRow>(
            `
              INSERT INTO encounters
                (patient_id, appointment_id, clinician_id, started_at, clinical_summary)
              VALUES
                ($1::uuid, $2::uuid, $3::uuid, now(), '')
              ON CONFLICT (appointment_id) DO NOTHING
              RETURNING id::text AS id
            `,
            [existing.patient_id, idCheck.data, context.clinician_id],
          );
          if (created.rows[0]) {
            encounterId = created.rows[0].id;
          } else {
            const already = await client.query<{ id: string } & QueryResultRow>(
              "SELECT id::text AS id FROM encounters WHERE appointment_id = $1::uuid AND ended_at IS NULL",
              [idCheck.data],
            );
            encounterId = already.rows[0]?.id ?? null;
            if (!encounterId) {
              return { conflict: true as const, appointment: null };
            }
          }
        } else {
          const closed = await client.query<{ id: string } & QueryResultRow>(
            `
              UPDATE encounters
              SET ended_at = now()
              WHERE appointment_id = $1::uuid AND ended_at IS NULL
              RETURNING id::text AS id
            `,
            [idCheck.data],
          );
          if (!closed.rows[0]) {
            return { conflict: true as const, appointment: null };
          }
          encounterId = closed.rows[0].id;
        }
      }

      await client.query(
        "UPDATE appointments SET status = $2 WHERE id = $1::uuid AND status = $3",
        [idCheck.data, target, existing.status],
      );
      await client.query(
        `
          UPDATE appointment_status_history
          SET changed_by = $2::uuid
          WHERE id = (
            SELECT max(id) FROM appointment_status_history
            WHERE appointment_id = $1::uuid
          )
        `,
        [idCheck.data, member.id],
      );

      await insertTimelineEvent(
        client,
        member,
        existing.patient_id,
        `Appointment ${LABELS[target].toLowerCase()}`,
        {
          appointment_id: idCheck.data,
          from_status: existing.status,
          to_status: target,
        },
      );
      await insertAudit(client, member, target, "appointment", idCheck.data, {
        from_status: existing.status,
        to_status: target,
        ...(encounterId ? { encounter_id: encounterId } : {}),
      });
      if (target === "in_consultation" && encounterId) {
        await insertTimelineEvent(
          client,
          member,
          existing.patient_id,
          "Consultation encounter started",
          { appointment_id: idCheck.data, encounter_id: encounterId },
        );
        await insertAudit(client, member, "start", "encounter", encounterId, {
          patient_id: existing.patient_id,
          appointment_id: idCheck.data,
        });
      }
      if (target === "completed" && encounterId) {
        await insertTimelineEvent(
          client,
          member,
          existing.patient_id,
          "Consultation encounter completed",
          { appointment_id: idCheck.data, encounter_id: encounterId },
        );
        await insertAudit(client, member, "complete", "encounter", encounterId, {
          patient_id: existing.patient_id,
          appointment_id: idCheck.data,
        });
      }

      return {
        conflict: false as const,
        appointment: await selectAppointment(client, idCheck.data, member),
      };
    });

    if (!result) {
      response.status(404).json({ error: "appointment_not_found" });
      return;
    }
    if (result.conflict) {
      response.status(409).json({ error: "invalid_or_concurrent_appointment_transition" });
      return;
    }
    response.json(result.appointment);
  });

  router.post("/:appointmentId/reschedule", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...INTAKE_ROLES)) {
      response.status(403).json({ error: "appointment_reschedule_forbidden" });
      return;
    }

    const idCheck = z.string().uuid().safeParse(request.params.appointmentId);
    if (!idCheck.success) {
      response.status(404).json({ error: "appointment_not_found" });
      return;
    }
    const parsed = appointmentRescheduleSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(422).json({
        error: "validation_error",
        details: parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      });
      return;
    }

    const startsAt = new Date(parsed.data.scheduled_at);
    try {
      const result = await inTransaction(database, async (client) => {
        const existing = await selectAppointment(client, idCheck.data, member, true, "reschedule");
        if (!existing) return null;
        if (["completed", "cancelled", "no_show"].includes(existing.status)) {
          return { conflict: true as const, appointment: null };
        }
        if (existing.scheduled_at.getTime() === startsAt.getTime()) {
          return { conflict: false as const, appointment: existing };
        }

        const clinician = existing.doctor_id
          ? await resolveClinician(client, existing.doctor_id)
          : null;
        if (existing.doctor_id && !clinician) {
          return { conflict: true as const, appointment: null };
        }

        const slotMinutes = await validateClinicianSlot(
          client,
          clinician?.id ?? null,
          startsAt,
        );
        // The current weekly availability rule defines the slot length for
        // the newly selected date; re-evaluate the duration on reschedule.
        const endsAt = new Date(startsAt.getTime() + slotMinutes * 60_000);
        await client.query(
          "UPDATE appointments SET starts_at=$2::timestamptz, ends_at=$3::timestamptz WHERE id=$1::uuid",
          [idCheck.data, startsAt, endsAt],
        );
        await insertTimelineEvent(
          client,
          member,
          existing.patient_id,
          `Appointment rescheduled to ${startsAt.toISOString()}`,
          { appointment_id: idCheck.data },
        );
        await insertAudit(client, member, "reschedule", "appointment", idCheck.data, {
          old_starts_at: existing.scheduled_at.toISOString(),
          new_starts_at: startsAt.toISOString(),
        });
        return {
          conflict: false as const,
          appointment: await selectAppointment(client, idCheck.data, member),
        };
      });

      if (!result) {
        response.status(404).json({ error: "appointment_not_found" });
        return;
      }
      if (result.conflict) {
        response.status(409).json({ error: "appointment_not_reschedulable_or_slot_invalid" });
        return;
      }
      response.json(result.appointment);
    } catch (error) {
      if (isExclusionViolation(error)) {
        response.status(409).json({ error: "clinician_already_booked_for_interval" });
        return;
      }
      if (
        typeof error === "object" &&
        error !== null &&
        "statusCode" in error &&
        Number((error as { statusCode: number }).statusCode) === 409
      ) {
        response.status(409).json({ error: "clinician_unavailable" });
        return;
      }
      throw error;
    }
  });

  return router;
}
