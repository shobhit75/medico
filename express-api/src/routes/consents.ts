import { Router } from "express";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";

import { inTransaction } from "../db/transaction.js";
import {
  consentCreateSchema,
  consentScopeSchema,
  type ConsentScope,
} from "../modules/consents/schemas.js";
import type { AuthenticatedMember } from "../types/express.js";

interface PatientRow extends QueryResultRow {
  id: string;
  full_name: string;
  assigned_clinician: string | null;
}

interface ConsentRow extends QueryResultRow {
  id: string;
  patient_id: string;
  scope: ConsentScope;
  granted: boolean;
  source: string;
  reference_code: string;
  recorded_by: string;
  recorded_by_name: string;
  recorded_at: Date;
  valid_until: Date | null;
  revoked_at: Date | null;
}

const READ_ROLES = ["admin", "doctor", "nurse", "front_desk"];
const WRITE_ROLES = ["admin", "doctor", "nurse", "front_desk"];

function hasRole(member: AuthenticatedMember, ...roles: string[]): boolean {
  return roles.some((role) => member.roles.includes(role));
}

function doctorScoped(member: AuthenticatedMember): boolean {
  return member.roles.includes("doctor") && !member.roles.includes("admin");
}

async function lockPatient(
  client: PoolClient,
  patientId: string,
  member: AuthenticatedMember,
): Promise<PatientRow | null> {
  const result = await client.query<PatientRow>(
    `
      SELECT id::text AS id, full_name, assigned_clinician::text AS assigned_clinician
      FROM patients
      WHERE id=$1::uuid
      ${doctorScoped(member) ? "AND assigned_clinician=$2::uuid" : ""}
      FOR UPDATE
    `,
    doctorScoped(member) ? [patientId, member.id] : [patientId],
  );
  return result.rows[0] ?? null;
}

async function auditConsent(
  client: PoolClient,
  member: AuthenticatedMember,
  action: string,
  consentId: string,
  patientId: string,
  details: Record<string, unknown>,
) {
  await client.query(
    `
      INSERT INTO audit_events
        (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
      VALUES
        ($1::uuid, $2, 'consent', $3, $4::jsonb, $5, $6)
    `,
    [
      member.id,
      action,
      consentId,
      JSON.stringify({ patient_id: patientId, ...details }),
      member.displayName,
      member.primaryRole,
    ],
  );
}

async function consentScopeDenied(
  database: Pool,
  member: AuthenticatedMember,
  patientId: string,
  attemptedAction: string,
) {
  if (!doctorScoped(member)) return;
  const exists = await database.query<{ id: string } & QueryResultRow>(
    "SELECT id::text AS id FROM patients WHERE id=$1::uuid",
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
        resource: "consent",
      }),
      member.displayName,
    ],
  );
}

export function createConsentsRouter(database: Pool): Router {
  const router = Router();

  router.get("/patients/:patientId/consents", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...READ_ROLES)) {
      response.status(403).json({ error: "consent_read_forbidden" });
      return;
    }
    const patientCheck = z.string().uuid().safeParse(request.params.patientId);
    if (!patientCheck.success) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }

    const patient = await database.query<{ id: string } & QueryResultRow>(
      `
        SELECT id::text AS id FROM patients
        WHERE id=$1::uuid
        ${doctorScoped(member) ? "AND assigned_clinician=$2::uuid" : ""}
      `,
      doctorScoped(member) ? [patientCheck.data, member.id] : [patientCheck.data],
    );
    if (!patient.rows[0]) {
      await consentScopeDenied(database, member, patientCheck.data, "read_consents");
      response.status(404).json({ error: "patient_not_found" });
      return;
    }

    const result = await database.query<ConsentRow>(
      `
        SELECT
          c.id::text AS id,
          c.patient_id::text AS patient_id,
          c.purpose AS scope,
          c.granted,
          c.source,
          c.reference_code,
          COALESCE(actor.external_subject, '') AS recorded_by,
          c.recorded_by_name,
          c.valid_from AS recorded_at,
          c.valid_until,
          c.revoked_at
        FROM patient_consents AS c
        LEFT JOIN app_users AS actor ON actor.id = c.recorded_by
        WHERE c.patient_id=$1::uuid
        ORDER BY c.valid_from DESC, c.id DESC
        LIMIT 500
      `,
      [patientCheck.data],
    );
    response.json(result.rows);
  });

  router.post("/patients/:patientId/consents", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...WRITE_ROLES)) {
      response.status(403).json({ error: "consent_recording_forbidden" });
      return;
    }
    const patientCheck = z.string().uuid().safeParse(request.params.patientId);
    if (!patientCheck.success) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    const parsed = consentCreateSchema.safeParse(request.body);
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

    const consent = await inTransaction(database, async (client) => {
      const patient = await lockPatient(client, patientCheck.data, member);
      if (!patient) return null;

      const inserted = await client.query<{ id: string } & QueryResultRow>(
        `
          INSERT INTO patient_consents (
            patient_id, purpose, granted, source, reference_code,
            recorded_by, recorded_by_name, valid_from, valid_until
          )
          VALUES ($1::uuid, $2, $3, $4, $5, $6::uuid, $7, now(), $8::timestamptz)
          RETURNING id::text AS id
        `,
        [
          patient.id,
          parsed.data.scope,
          parsed.data.granted,
          parsed.data.source,
          parsed.data.reference_code,
          member.id,
          member.displayName,
          parsed.data.valid_until ? new Date(parsed.data.valid_until) : null,
        ],
      );
      const consentId = inserted.rows[0]?.id;
      if (!consentId) throw new Error("Consent insert returned no identifier");

      await client.query(
        `
          INSERT INTO patient_events
            (patient_id, event_type, content, author_id, author_name, meta)
          VALUES
            ($1::uuid, 'consent', $2, $3::uuid, $4, $5::jsonb)
        `,
        [
          patient.id,
          `Consent recorded: ${parsed.data.scope} (${parsed.data.granted ? "granted" : "not granted"})`,
          member.id,
          member.displayName,
          JSON.stringify({ consent_id: consentId, scope: parsed.data.scope, granted: parsed.data.granted }),
        ],
      );
      await auditConsent(client, member, "record", consentId, patient.id, {
        scope: parsed.data.scope,
        granted: parsed.data.granted,
        source: parsed.data.source,
      });

      const result = await client.query<ConsentRow>(
        `
          SELECT
            c.id::text AS id, c.patient_id::text AS patient_id,
            c.purpose AS scope, c.granted, c.source, c.reference_code,
            COALESCE(actor.external_subject, '') AS recorded_by,
            c.recorded_by_name, c.valid_from AS recorded_at,
            c.valid_until, c.revoked_at
          FROM patient_consents AS c
          LEFT JOIN app_users AS actor ON actor.id = c.recorded_by
          WHERE c.id=$1::uuid
        `,
        [consentId],
      );
      return result.rows[0] ?? null;
    });

    if (!consent) {
      await consentScopeDenied(database, member, patientCheck.data, "record_consent");
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    response.status(201).json(consent);
  });

  router.post("/patients/:patientId/consents/:scope/revoke", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...WRITE_ROLES)) {
      response.status(403).json({ error: "consent_revocation_forbidden" });
      return;
    }
    const patientCheck = z.string().uuid().safeParse(request.params.patientId);
    const scopeCheck = consentScopeSchema.safeParse(request.params.scope);
    if (!patientCheck.success || !scopeCheck.success) {
      response.status(404).json({ error: "active_consent_not_found" });
      return;
    }

    const outcome = await inTransaction(database, async (client) => {
      const patient = await lockPatient(client, patientCheck.data, member);
      if (!patient) return { notFound: true as const, conflict: false, consent: null };

      const current = await client.query<{ id: string; granted: boolean; revoked_at: Date | null; valid_until: Date | null } & QueryResultRow>(
        `
          SELECT id::text AS id, granted, revoked_at, valid_until
          FROM patient_consents
          WHERE patient_id=$1::uuid AND purpose=$2
          ORDER BY valid_from DESC, id DESC
          LIMIT 1
          FOR UPDATE
        `,
        [patient.id, scopeCheck.data],
      );
      const prior = current.rows[0];
      if (
        !prior ||
        !prior.granted ||
        prior.revoked_at ||
        (prior.valid_until && prior.valid_until.getTime() <= Date.now())
      ) {
        return { notFound: false as const, conflict: true as const, consent: null };
      }

      const inserted = await client.query<{ id: string } & QueryResultRow>(
        `
          INSERT INTO patient_consents (
            patient_id, purpose, granted, source, reference_code,
            recorded_by, recorded_by_name, valid_from, revoked_at
          )
          VALUES ($1::uuid, $2, FALSE, 'other', 'withdrawn', $3::uuid, $4, now(), now())
          RETURNING id::text AS id
        `,
        [patient.id, scopeCheck.data, member.id, member.displayName],
      );
      const consentId = inserted.rows[0]?.id;
      if (!consentId) throw new Error("Consent revocation insert returned no identifier");

      await client.query(
        `
          INSERT INTO patient_events
            (patient_id, event_type, content, author_id, author_name, meta)
          VALUES
            ($1::uuid, 'consent', $2, $3::uuid, $4, $5::jsonb)
        `,
        [
          patient.id,
          `Consent withdrawn: ${scopeCheck.data}`,
          member.id,
          member.displayName,
          JSON.stringify({ consent_id: consentId, scope: scopeCheck.data, granted: false }),
        ],
      );
      await auditConsent(client, member, "revoke", consentId, patient.id, {
        scope: scopeCheck.data,
        previous_consent_id: prior.id,
      });

      const result = await client.query<ConsentRow>(
        `
          SELECT
            c.id::text AS id, c.patient_id::text AS patient_id,
            c.purpose AS scope, c.granted, c.source, c.reference_code,
            COALESCE(actor.external_subject, '') AS recorded_by,
            c.recorded_by_name, c.valid_from AS recorded_at,
            c.valid_until, c.revoked_at
          FROM patient_consents AS c
          LEFT JOIN app_users AS actor ON actor.id = c.recorded_by
          WHERE c.id=$1::uuid
        `,
        [consentId],
      );
      return { notFound: false as const, conflict: false as const, consent: result.rows[0] ?? null };
    });

    if (outcome.notFound) {
      await consentScopeDenied(database, member, patientCheck.data, "revoke_consent");
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    if (outcome.conflict || !outcome.consent) {
      response.status(409).json({ error: "active_consent_not_found" });
      return;
    }
    response.status(201).json(outcome.consent);
  });

  return router;
}
