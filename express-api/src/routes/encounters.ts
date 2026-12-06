import { Router } from "express";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";

import { inTransaction } from "../db/transaction.js";
import type { AuthenticatedMember } from "../types/express.js";

interface EncounterRow extends QueryResultRow {
  id: string;
  patient_id: string;
  patient_name: string;
  appointment_id: string | null;
  clinician_id: string;
  clinician_name: string;
  started_at: Date;
  ended_at: Date | null;
  clinical_summary: string;
}

const READ_ROLES = ["admin", "doctor", "nurse"];
const WRITE_ROLES = ["admin", "doctor"];

const summarySchema = z
  .object({
    clinical_summary: z.string().trim().max(20_000),
  })
  .strict();

const ENCOUNTER_SELECT = `
  SELECT
    e.id::text AS id,
    e.patient_id::text AS patient_id,
    p.full_name AS patient_name,
    e.appointment_id::text AS appointment_id,
    e.clinician_id::text AS clinician_id,
    COALESCE(clinician.display_name, '') AS clinician_name,
    e.started_at,
    e.ended_at,
    e.clinical_summary
  FROM encounters AS e
  JOIN patients AS p ON p.id = e.patient_id
  LEFT JOIN app_users AS clinician ON clinician.id = e.clinician_id
`;

function hasRole(member: AuthenticatedMember, ...roles: string[]): boolean {
  return roles.some((role) => member.roles.includes(role));
}

function doctorScoped(member: AuthenticatedMember): boolean {
  return member.roles.includes("doctor") && !member.roles.includes("admin");
}

async function auditDenied(
  database: Pool,
  member: AuthenticatedMember,
  encounterId: string,
  attemptedAction: string,
) {
  if (!doctorScoped(member)) return;

  const exists = await database.query<{ id: string } & QueryResultRow>(
    "SELECT id::text AS id FROM encounters WHERE id=$1::uuid",
    [encounterId],
  );
  if (!exists.rows[0]) return;

  await database.query(
    `
      INSERT INTO audit_events
        (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
      VALUES
        ($1::uuid, 'access_denied', 'encounter', $2, $3::jsonb, $4, 'doctor')
    `,
    [
      member.id,
      encounterId,
      JSON.stringify({
        reason: "encounter_not_assigned_to_authenticated_clinician",
        attempted_action: attemptedAction,
      }),
      member.displayName,
    ],
  );
}

async function lockEncounter(
  client: PoolClient,
  encounterId: string,
  member: AuthenticatedMember,
): Promise<EncounterRow | null> {
  const scope = doctorScoped(member)
    ? "AND e.clinician_id = $2::uuid AND p.assigned_clinician = $2::uuid"
    : "";
  const values = doctorScoped(member) ? [encounterId, member.id] : [encounterId];
  const result = await client.query<EncounterRow>(
    `${ENCOUNTER_SELECT}
     WHERE e.id = $1::uuid ${scope}
     FOR UPDATE OF e, p`,
    values,
  );
  return result.rows[0] ?? null;
}

async function appendAudit(
  client: PoolClient,
  member: AuthenticatedMember,
  action: string,
  encounterId: string,
  details: Record<string, unknown>,
) {
  await client.query(
    `
      INSERT INTO audit_events
        (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
      VALUES
        ($1::uuid, $2, 'encounter', $3, $4::jsonb, $5, $6)
    `,
    [
      member.id,
      action,
      encounterId,
      JSON.stringify(details),
      member.displayName,
      member.primaryRole,
    ],
  );
}

export function createEncountersRouter(database: Pool): Router {
  const router = Router();

  router.get("/", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...READ_ROLES)) {
      response.status(403).json({ error: "encounter_registry_forbidden" });
      return;
    }

    const values: unknown[] = [];
    const conditions: string[] = [];
    if (typeof request.query.patient_id === "string") {
      const patientId = z.string().uuid().safeParse(request.query.patient_id);
      if (!patientId.success) {
        response.status(422).json({ error: "invalid_patient_id" });
        return;
      }
      values.push(patientId.data);
      conditions.push(`e.patient_id = $${values.length}::uuid`);
    }
    if (request.query.status === "open") conditions.push("e.ended_at IS NULL");
    if (request.query.status === "closed") conditions.push("e.ended_at IS NOT NULL");
    if (doctorScoped(member)) {
      values.push(member.id);
      conditions.push(
        `e.clinician_id = $${values.length}::uuid AND p.assigned_clinician = $${values.length}::uuid`,
      );
    }

    const rawLimit = Number(request.query.limit ?? 500);
    const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 500) : 500;
    values.push(limit);

    const result = await database.query<EncounterRow>(
      `
        ${ENCOUNTER_SELECT}
        ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
        ORDER BY e.started_at DESC, e.id
        LIMIT $${values.length}
      `,
      values,
    );
    response.json(result.rows);
  });

  router.get("/:encounterId", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...READ_ROLES)) {
      response.status(403).json({ error: "encounter_record_forbidden" });
      return;
    }

    const idCheck = z.string().uuid().safeParse(request.params.encounterId);
    if (!idCheck.success) {
      response.status(404).json({ error: "encounter_not_found" });
      return;
    }

    const values = doctorScoped(member)
      ? [idCheck.data, member.id]
      : [idCheck.data];
    const result = await database.query<EncounterRow>(
      `
        ${ENCOUNTER_SELECT}
        WHERE e.id = $1::uuid
        ${doctorScoped(member) ? "AND e.clinician_id = $2::uuid AND p.assigned_clinician = $2::uuid" : ""}
      `,
      values,
    );
    const encounter = result.rows[0];
    if (!encounter) {
      await auditDenied(database, member, idCheck.data, "read");
      response.status(404).json({ error: "encounter_not_found" });
      return;
    }
    response.json(encounter);
  });

  router.patch("/:encounterId/summary", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...WRITE_ROLES)) {
      response.status(403).json({ error: "encounter_summary_update_forbidden" });
      return;
    }

    const idCheck = z.string().uuid().safeParse(request.params.encounterId);
    if (!idCheck.success) {
      response.status(404).json({ error: "encounter_not_found" });
      return;
    }
    const parsed = summarySchema.safeParse(request.body);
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

    const outcome = await inTransaction(database, async (client) => {
      const encounter = await lockEncounter(client, idCheck.data, member);
      if (!encounter) return { notFound: true as const, conflict: false, record: null };
      if (encounter.ended_at) {
        return { notFound: false as const, conflict: true as const, record: null };
      }

      await client.query(
        "UPDATE encounters SET clinical_summary=$2 WHERE id=$1::uuid AND ended_at IS NULL",
        [idCheck.data, parsed.data.clinical_summary],
      );
      await client.query(
        `
          INSERT INTO patient_events
            (patient_id, event_type, content, author_id, author_name, meta)
          VALUES
            ($1::uuid, 'appointment', $2, $3::uuid, $4, $5::jsonb)
        `,
        [
          encounter.patient_id,
          "Consultation summary updated",
          member.id,
          member.displayName,
          JSON.stringify({ encounter_id: idCheck.data }),
        ],
      );
      await appendAudit(client, member, "update_summary", idCheck.data, {
        patient_id: encounter.patient_id,
        summary_length: parsed.data.clinical_summary.length,
      });

      const result = await client.query<EncounterRow>(
        `${ENCOUNTER_SELECT} WHERE e.id=$1::uuid`,
        [idCheck.data],
      );
      return {
        notFound: false as const,
        conflict: false as const,
        record: result.rows[0] ?? null,
      };
    });

    if (outcome.notFound) {
      await auditDenied(database, member, idCheck.data, "update_summary");
      response.status(404).json({ error: "encounter_not_found" });
      return;
    }
    if (outcome.conflict) {
      response.status(409).json({ error: "encounter_already_completed" });
      return;
    }
    if (!outcome.record) {
      response.status(500).json({ error: "encounter_update_failed" });
      return;
    }
    response.json(outcome.record);
  });

  return router;
}
