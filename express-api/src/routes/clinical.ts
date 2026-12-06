import { Router } from "express";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";

import { inTransaction } from "../db/transaction.js";
import {
  labObservationsCreateSchema,
  labOrderCreateSchema,
  labOrderStatusSchema,
  prescriptionCreateSchema,
} from "../modules/clinical/schemas.js";
import type { AuthenticatedMember } from "../types/express.js";

type PrescriptionStatus = "issued" | "discontinued";
type LabStatus = "ordered" | "collected" | "processing" | "completed" | "cancelled";

interface MedicationItemRow extends QueryResultRow {
  medication_name: string;
  strength: string;
  dose: string;
  route: string;
  frequency: string;
  duration_days: number;
  quantity: number;
  refills: number;
  instructions: string;
}

interface PrescriptionRow extends QueryResultRow {
  id: string;
  patient_id: string;
  patient_name: string;
  diagnosis: string;
  items: MedicationItemRow[];
  status: PrescriptionStatus;
  prescriber_id: string;
  prescriber_name: string;
  created_at: Date;
  updated_at: Date;
}

interface LabOrderRow extends QueryResultRow {
  id: string;
  patient_id: string;
  patient_name: string;
  assigned_clinician: string | null;
  test_code: string;
  test_name: string;
  specimen: string;
  priority: "routine" | "urgent" | "stat";
  notes: string;
  status: LabStatus;
  result_summary: string;
  ordered_by: string;
  ordered_by_name: string;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

interface PatientRow extends QueryResultRow {
  id: string;
  full_name: string;
  status: string;
  assigned_clinician: string | null;
}

interface PrescriberRow extends QueryResultRow {
  id: string;
  name: string;
}

interface ObservationRow extends QueryResultRow {
  id: string;
  lab_order_id: string;
  code: string;
  display: string;
  value_numeric: string | number | null;
  value_text: string | null;
  unit_code: string;
  reference_low: string | number | null;
  reference_high: string | number | null;
  observed_at: Date;
  observed_by: string;
  observed_by_name: string;
}

const CLINICAL_ROLES = ["admin", "doctor", "nurse"];
const PRESCRIBE_ROLES = ["admin", "doctor"];
const LAB_STAFF_ROLES = ["admin", "doctor", "nurse", "lab_technician"];
const PRESCRIPTION_TRANSITIONS: Record<PrescriptionStatus, PrescriptionStatus[]> = {
  issued: ["discontinued"],
  discontinued: [],
};
const LAB_TRANSITIONS: Record<LabStatus, LabStatus[]> = {
  ordered: ["collected", "cancelled"],
  collected: ["processing", "cancelled"],
  processing: ["completed", "cancelled"],
  completed: [],
  cancelled: [],
};

const PRESCRIPTION_SELECT = `
  SELECT
    rx.id::text AS id,
    rx.patient_id::text AS patient_id,
    p.full_name AS patient_name,
    rx.diagnosis,
    COALESCE(
      json_agg(
        json_build_object(
          'medication_name', item.medication_name,
          'strength', item.strength,
          'dose', item.dose,
          'route', item.route,
          'frequency', item.frequency,
          'duration_days', item.duration_days,
          'quantity', item.quantity,
          'refills', item.refills,
          'instructions', item.instructions
        ) ORDER BY item.id
      ) FILTER (WHERE item.id IS NOT NULL),
      '[]'::json
    ) AS items,
    rx.status,
    COALESCE(prescriber.external_subject, '') AS prescriber_id,
    rx.prescriber_name,
    rx.issued_at AS created_at,
    rx.updated_at
  FROM prescriptions AS rx
  JOIN patients AS p ON p.id = rx.patient_id
  LEFT JOIN app_users AS prescriber ON prescriber.id = rx.prescriber_id
  LEFT JOIN prescription_items AS item ON item.prescription_id = rx.id
`;

const LAB_ORDER_SELECT = `
  SELECT
    lo.id::text AS id,
    lo.patient_id::text AS patient_id,
    p.full_name AS patient_name,
    p.assigned_clinician::text AS assigned_clinician,
    lo.test_code,
    lo.test_name,
    lo.specimen,
    lo.priority,
    lo.notes,
    lo.status,
    ''::text AS result_summary,
    COALESCE(author.external_subject, '') AS ordered_by,
    lo.ordered_by_name,
    lo.created_at,
    lo.updated_at,
    lo.completed_at
  FROM lab_orders AS lo
  JOIN patients AS p ON p.id = lo.patient_id
  LEFT JOIN app_users AS author ON author.id = lo.ordered_by
`;

function hasRole(member: AuthenticatedMember, ...roles: string[]): boolean {
  return roles.some((role) => member.roles.includes(role));
}

function doctorScoped(member: AuthenticatedMember): boolean {
  return member.roles.includes("doctor") && !member.roles.includes("admin");
}

function sendValidationError(response: import("express").Response, error: z.ZodError) {
  response.status(422).json({
    error: "validation_error",
    details: error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    })),
  });
}

async function resolvePrescriber(
  database: Pool,
  member: AuthenticatedMember,
): Promise<PrescriberRow | null> {
  const result = await database.query<PrescriberRow>(
    `
      SELECT u.id::text AS id, u.display_name AS name
      FROM app_users AS u
      JOIN clinicians AS c ON c.user_id = u.id
      JOIN user_roles AS ur ON ur.user_id = u.id
      WHERE u.id = $1::uuid
        AND u.active = TRUE
        AND c.active = TRUE
        AND ur.role_code IN ('admin', 'doctor')
      LIMIT 1
    `,
    [member.id],
  );
  return result.rows[0] ?? null;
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
      WHERE id = $1::uuid
      ${doctorScoped(member) ? "AND assigned_clinician = $2::uuid" : ""}
      FOR UPDATE
    `,
    doctorScoped(member) ? [patientId, member.id] : [patientId],
  );
  return result.rows[0] ?? null;
}

async function auditClinical(
  client: PoolClient,
  member: AuthenticatedMember,
  action: string,
  entityType: string,
  entityId: string,
  details: Record<string, unknown>,
): Promise<void> {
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

async function insertPatientEvent(
  client: PoolClient,
  member: AuthenticatedMember,
  patientId: string,
  eventType: "prescription" | "lab_order",
  content: string,
  meta: Record<string, unknown>,
  assignedClinician: string | null = null,
): Promise<void> {
  await client.query(
    `
      INSERT INTO patient_events
        (patient_id, event_type, content, author_id, author_name, meta)
      VALUES
        ($1::uuid, $2, $3, $4::uuid, $5, $6::jsonb)
    `,
    [patientId, eventType, content, member.id, member.displayName, JSON.stringify(meta)],
  );
  if (assignedClinician && assignedClinician !== member.id) {
    await client.query(
      `
        INSERT INTO user_notifications (user_id, kind, title, message, link)
        VALUES ($1::uuid, $2, 'Clinical record updated',
          'A clinical update was added to an assigned patient record.', $3)
      `,
      [assignedClinician, eventType, `/patients/${patientId}`],
    );
  }
}

async function loadPrescription(
  client: Pool | PoolClient,
  prescriptionId: string,
): Promise<PrescriptionRow | null> {
  const result = await client.query<PrescriptionRow>(
    `
      ${PRESCRIPTION_SELECT}
      WHERE rx.id = $1::uuid
      GROUP BY rx.id, p.full_name, prescriber.external_subject
    `,
    [prescriptionId],
  );
  return result.rows[0] ?? null;
}

function publicLabOrder(order: LabOrderRow | null) {
  if (!order) return null;
  const { assigned_clinician: _internalScope, ...record } = order;
  return record;
}

async function loadLabOrder(
  client: Pool | PoolClient,
  orderId: string,
): Promise<LabOrderRow | null> {
  const result = await client.query<LabOrderRow>(
    `${LAB_ORDER_SELECT} WHERE lo.id = $1::uuid`,
    [orderId],
  );
  return result.rows[0] ?? null;
}

async function lockLabOrder(
  client: PoolClient,
  orderId: string,
  member: AuthenticatedMember,
): Promise<LabOrderRow | null> {
  const result = await client.query<LabOrderRow>(
    `
      ${LAB_ORDER_SELECT}
      WHERE lo.id = $1::uuid
        ${doctorScoped(member) ? "AND p.assigned_clinician = $2::uuid" : ""}
      FOR UPDATE OF lo, p
    `,
    doctorScoped(member) ? [orderId, member.id] : [orderId],
  );
  return result.rows[0] ?? null;
}

async function auditScopeDenial(
  database: Pool,
  member: AuthenticatedMember,
  entityType: string,
  entityId: string,
  attemptedAction: string,
): Promise<void> {
  if (!doctorScoped(member)) return;

  const table = entityType === "prescription" ? "prescriptions" : "lab_orders";
  const idColumn = "id";
  const exists = await database.query<{ id: string } & QueryResultRow>(
    `SELECT id::text AS id FROM ${table} WHERE ${idColumn} = $1::uuid`,
    [entityId],
  );
  if (!exists.rows[0]) return;

  await database.query(
    `
      INSERT INTO audit_events
        (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
      VALUES
        ($1::uuid, 'access_denied', $2, $3, $4::jsonb, $5, 'doctor')
    `,
    [
      member.id,
      entityType,
      entityId,
      JSON.stringify({
        reason: "clinical_record_not_assigned_to_authenticated_clinician",
        attempted_action: attemptedAction,
      }),
      member.displayName,
    ],
  );
}

export function createClinicalRouter(database: Pool): Router {
  const router = Router();

  router.get("/prescriptions", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...CLINICAL_ROLES)) {
      response.status(403).json({ error: "prescription_registry_forbidden" });
      return;
    }

    const values: unknown[] = [];
    const conditions: string[] = [];
    if (typeof request.query.patient_id === "string") {
      const parsed = z.string().uuid().safeParse(request.query.patient_id);
      if (!parsed.success) {
        response.status(422).json({ error: "invalid_patient_id" });
        return;
      }
      values.push(parsed.data);
      conditions.push(`rx.patient_id = $${values.length}::uuid`);
    }
    if (doctorScoped(member)) {
      values.push(member.id);
      conditions.push(`p.assigned_clinician = $${values.length}::uuid`);
    }
    const limit = Math.min(Math.max(Number(request.query.limit ?? 500), 1), 500);
    values.push(limit);

    const result = await database.query<PrescriptionRow>(
      `
        ${PRESCRIPTION_SELECT}
        ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
        GROUP BY rx.id, p.full_name, prescriber.external_subject
        ORDER BY rx.issued_at DESC, rx.id
        LIMIT $${values.length}
      `,
      values,
    );
    response.json(result.rows);
  });

  router.post("/prescriptions", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...PRESCRIBE_ROLES)) {
      response.status(403).json({ error: "prescription_creation_forbidden" });
      return;
    }
    const parsed = prescriptionCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      sendValidationError(response, parsed.error);
      return;
    }

    const prescriber = await resolvePrescriber(database, member);
    if (!prescriber) {
      response.status(403).json({ error: "active_prescriber_record_required" });
      return;
    }

    const outcome = await inTransaction(database, async (client) => {
      const patient = await lockPatient(client, parsed.data.patient_id, member);
      if (!patient) return { notFound: true as const, discharged: false, prescription: null };
      if (patient.status === "discharged") {
        return { notFound: false as const, discharged: true as const, prescription: null };
      }

      const inserted = await client.query<{ id: string } & QueryResultRow>(
        `
          INSERT INTO prescriptions
            (patient_id, prescriber_id, diagnosis, prescriber_name, status)
          VALUES
            ($1::uuid, $2::uuid, $3, $4, 'issued')
          RETURNING id::text AS id
        `,
        [patient.id, prescriber.id, parsed.data.diagnosis.trim(), member.displayName],
      );
      const prescriptionId = inserted.rows[0]?.id;
      if (!prescriptionId) throw new Error("Prescription insert returned no identifier");

      for (const item of parsed.data.items) {
        await client.query(
          `
            INSERT INTO prescription_items (
              prescription_id, medication_name, strength, dose, route,
              frequency, duration_days, quantity, refills, instructions
            )
            VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          `,
          [
            prescriptionId,
            item.medication_name,
            item.strength,
            item.dose,
            item.route,
            item.frequency,
            item.duration_days,
            item.quantity,
            item.refills,
            item.instructions,
          ],
        );
      }

      await insertPatientEvent(
        client,
        member,
        patient.id,
        "prescription",
        `Prescription issued with ${parsed.data.items.length} medication item(s)`,
        { prescription_id: prescriptionId },
        patient.assigned_clinician,
      );
      await auditClinical(client, member, "create", "prescription", prescriptionId, {
        patient_id: patient.id,
        item_count: parsed.data.items.length,
      });

      return {
        notFound: false as const,
        discharged: false as const,
        prescription: await loadPrescription(client, prescriptionId),
      };
    });

    if (outcome.notFound) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    if (outcome.discharged) {
      response.status(409).json({ error: "cannot_prescribe_for_discharged_patient" });
      return;
    }
    if (!outcome.prescription) {
      response.status(500).json({ error: "prescription_creation_failed" });
      return;
    }
    response.status(201).json(outcome.prescription);
  });

  router.post("/prescriptions/:prescriptionId/discontinue", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...PRESCRIBE_ROLES)) {
      response.status(403).json({ error: "prescription_discontinuation_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.prescriptionId);
    if (!idCheck.success) {
      response.status(404).json({ error: "issued_prescription_not_found" });
      return;
    }

    const outcome = await inTransaction(database, async (client) => {
      const existing = await client.query<{
        id: string;
        patient_id: string;
        status: PrescriptionStatus;
        assigned_clinician: string | null;
      } & QueryResultRow>(
        `
          SELECT rx.id::text AS id, rx.patient_id::text AS patient_id, rx.status,
                 p.assigned_clinician::text AS assigned_clinician
          FROM prescriptions AS rx
          JOIN patients AS p ON p.id = rx.patient_id
          WHERE rx.id = $1::uuid
            ${doctorScoped(member) ? "AND p.assigned_clinician = $2::uuid" : ""}
          FOR UPDATE OF rx, p
        `,
        doctorScoped(member) ? [idCheck.data, member.id] : [idCheck.data],
      );
      const prescription = existing.rows[0];
      if (!prescription) return { notFound: true as const, conflict: false, record: null };
      if (prescription.status !== "issued") {
        return { notFound: false as const, conflict: true as const, record: null };
      }

      await client.query(
        "UPDATE prescriptions SET status='discontinued', updated_at=now() WHERE id=$1::uuid AND status='issued'",
        [idCheck.data],
      );
      await insertPatientEvent(
        client,
        member,
        prescription.patient_id,
        "prescription",
        "Prescription discontinued",
        { prescription_id: idCheck.data },
        prescription.assigned_clinician,
      );
      await auditClinical(client, member, "discontinue", "prescription", idCheck.data, {
        patient_id: prescription.patient_id,
      });
      return {
        notFound: false as const,
        conflict: false as const,
        record: await loadPrescription(client, idCheck.data),
      };
    });

    if (outcome.notFound) {
      await auditScopeDenial(database, member, "prescription", idCheck.data, "discontinue");
      response.status(404).json({ error: "issued_prescription_not_found" });
      return;
    }
    if (outcome.conflict) {
      response.status(409).json({ error: "prescription_already_discontinued" });
      return;
    }
    response.json(outcome.record);
  });

  router.get("/lab-orders", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...LAB_STAFF_ROLES)) {
      response.status(403).json({ error: "lab_registry_forbidden" });
      return;
    }

    const values: unknown[] = [];
    const conditions: string[] = [];
    if (typeof request.query.patient_id === "string") {
      const parsed = z.string().uuid().safeParse(request.query.patient_id);
      if (!parsed.success) {
        response.status(422).json({ error: "invalid_patient_id" });
        return;
      }
      values.push(parsed.data);
      conditions.push(`lo.patient_id = $${values.length}::uuid`);
    }
    if (typeof request.query.status === "string") {
      const parsed = z.enum(["ordered", "collected", "processing", "completed", "cancelled"])
        .safeParse(request.query.status);
      if (!parsed.success) {
        response.status(422).json({ error: "invalid_lab_status" });
        return;
      }
      values.push(parsed.data);
      conditions.push(`lo.status = $${values.length}`);
    }
    if (doctorScoped(member)) {
      values.push(member.id);
      conditions.push(`p.assigned_clinician = $${values.length}::uuid`);
    }
    const limit = Math.min(Math.max(Number(request.query.limit ?? 500), 1), 500);
    values.push(limit);

    const result = await database.query<LabOrderRow>(
      `
        ${LAB_ORDER_SELECT}
        ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
        ORDER BY lo.created_at DESC, lo.id
        LIMIT $${values.length}
      `,
      values,
    );
    response.json(result.rows.map(publicLabOrder));
  });

  router.post("/lab-orders", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...CLINICAL_ROLES)) {
      response.status(403).json({ error: "lab_order_creation_forbidden" });
      return;
    }
    const parsed = labOrderCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      sendValidationError(response, parsed.error);
      return;
    }

    const outcome = await inTransaction(database, async (client) => {
      const patient = await lockPatient(client, parsed.data.patient_id, member);
      if (!patient) return { notFound: true as const, order: null };

      const inserted = await client.query<{ id: string } & QueryResultRow>(
        `
          INSERT INTO lab_orders (
            patient_id, ordered_by, test_name, specimen, priority, status, notes, ordered_by_name
          )
          VALUES ($1::uuid, $2::uuid, $3, $4, $5, 'ordered', $6, $7)
          RETURNING id::text AS id
        `,
        [
          patient.id,
          member.id,
          parsed.data.test_name,
          parsed.data.specimen,
          parsed.data.priority,
          parsed.data.notes,
          member.displayName,
        ],
      );
      const orderId = inserted.rows[0]?.id;
      if (!orderId) throw new Error("Lab order insert returned no identifier");

      await insertPatientEvent(
        client,
        member,
        patient.id,
        "lab_order",
        `Diagnostic order placed: ${parsed.data.test_name}`,
        { lab_order_id: orderId, priority: parsed.data.priority },
        patient.assigned_clinician,
      );
      await auditClinical(client, member, "create", "lab_order", orderId, {
        patient_id: patient.id,
        priority: parsed.data.priority,
      });
      return { notFound: false as const, order: await loadLabOrder(client, orderId) };
    });

    if (outcome.notFound) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    if (!outcome.order) {
      response.status(500).json({ error: "lab_order_creation_failed" });
      return;
    }
    response.status(201).json(publicLabOrder(outcome.order));
  });

  router.patch("/lab-orders/:orderId/status", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...LAB_STAFF_ROLES)) {
      response.status(403).json({ error: "lab_status_update_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.orderId);
    if (!idCheck.success) {
      response.status(404).json({ error: "lab_order_not_found" });
      return;
    }
    const parsed = labOrderStatusSchema.safeParse(request.body);
    if (!parsed.success) {
      sendValidationError(response, parsed.error);
      return;
    }

    const target = parsed.data.status as LabStatus;
    const outcome = await inTransaction(database, async (client) => {
      const existing = await lockLabOrder(client, idCheck.data, member);
      if (!existing) return { notFound: true as const, conflict: false, order: null };
      if (!LAB_TRANSITIONS[existing.status].includes(target)) {
        return { notFound: false as const, conflict: true as const, order: null };
      }
      if (target === "completed") {
        const observations = await client.query<{ count: string } & QueryResultRow>(
          "SELECT count(*)::text AS count FROM lab_observations WHERE lab_order_id=$1::uuid",
          [idCheck.data],
        );
        if (Number(observations.rows[0]?.count ?? 0) === 0) {
          return { notFound: false as const, conflict: true as const, order: null };
        }
      }

      await client.query(
        `
          UPDATE lab_orders
          SET status = $2,
              completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE NULL END,
              updated_at = now()
          WHERE id = $1::uuid AND status = $3
        `,
        [idCheck.data, target, existing.status],
      );
      await insertPatientEvent(
        client,
        member,
        existing.patient_id,
        "lab_order",
        `Diagnostic order status changed to ${target}`,
        { lab_order_id: idCheck.data, status: target },
        existing.assigned_clinician,
      );
      await auditClinical(client, member, "update", "lab_order", idCheck.data, {
        from_status: existing.status,
        to_status: target,
      });
      return { notFound: false as const, conflict: false as const, order: await loadLabOrder(client, idCheck.data) };
    });

    if (outcome.notFound) {
      await auditScopeDenial(database, member, "lab_order", idCheck.data, "status_update");
      response.status(404).json({ error: "lab_order_not_found" });
      return;
    }
    if (outcome.conflict) {
      response.status(409).json({ error: "invalid_lab_status_transition_or_missing_observations" });
      return;
    }
    response.json(publicLabOrder(outcome.order));
  });

  router.post("/lab-orders/:orderId/observations", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...LAB_STAFF_ROLES)) {
      response.status(403).json({ error: "lab_result_entry_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.orderId);
    if (!idCheck.success) {
      response.status(404).json({ error: "lab_order_not_found" });
      return;
    }
    const parsed = labObservationsCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      sendValidationError(response, parsed.error);
      return;
    }

    const outcome = await inTransaction(database, async (client) => {
      const existing = await lockLabOrder(client, idCheck.data, member);
      if (!existing) return { notFound: true as const, conflict: false, observations: null, order: null };
      if (existing.status !== "processing") {
        return { notFound: false as const, conflict: true as const, observations: null, order: null };
      }

      const rows: ObservationRow[] = [];
      for (const observation of parsed.data.observations) {
        const inserted = await client.query<ObservationRow>(
          `
            INSERT INTO lab_observations (
              lab_order_id, code, display, value_numeric, value_text, unit_code,
              reference_low, reference_high, observed_at, observed_by, observed_by_name
            )
            VALUES (
              $1::uuid, $2, $3, $4, $5, $6,
              $7, $8, $9::timestamptz, $10::uuid, $11
            )
            RETURNING
              id::text AS id, lab_order_id::text AS lab_order_id,
              code, display, value_numeric, value_text, unit_code,
              reference_low, reference_high, observed_at,
              ''::text AS observed_by, observed_by_name
          `,
          [
            idCheck.data,
            observation.code,
            observation.display,
            observation.value_numeric ?? null,
            observation.value_text?.trim() || null,
            observation.unit_code,
            observation.reference_low ?? null,
            observation.reference_high ?? null,
            observation.observed_at ? new Date(observation.observed_at) : new Date(),
            member.id,
            member.displayName,
          ],
        );
        const savedObservation = inserted.rows[0];
        if (!savedObservation) {
          throw new Error("Lab observation insert returned no row");
        }
        rows.push(savedObservation);
      }

      if (parsed.data.complete) {
        await client.query(
          "UPDATE lab_orders SET status='completed', completed_at=now(), updated_at=now() WHERE id=$1::uuid AND status='processing'",
          [idCheck.data],
        );
      } else {
        await client.query(
          "UPDATE lab_orders SET updated_at=now() WHERE id=$1::uuid",
          [idCheck.data],
        );
      }

      await insertPatientEvent(
        client,
        member,
        existing.patient_id,
        "lab_order",
        parsed.data.complete
          ? `Diagnostic results recorded and order completed (${rows.length} observation(s))`
          : `Diagnostic results recorded (${rows.length} observation(s))`,
        { lab_order_id: idCheck.data, observation_count: rows.length, completed: parsed.data.complete },
        existing.assigned_clinician,
      );
      await auditClinical(client, member, "record_observations", "lab_order", idCheck.data, {
        observation_count: rows.length,
        completed: parsed.data.complete,
      });

      const observationsResult = await client.query<ObservationRow>(
        `
          SELECT
            obs.id::text AS id,
            obs.lab_order_id::text AS lab_order_id,
            obs.code,
            obs.display,
            obs.value_numeric,
            obs.value_text,
            obs.unit_code,
            obs.reference_low,
            obs.reference_high,
            obs.observed_at,
            COALESCE(author.external_subject, '') AS observed_by,
            obs.observed_by_name
          FROM lab_observations AS obs
          LEFT JOIN app_users AS author ON author.id = obs.observed_by
          WHERE obs.lab_order_id = $1::uuid
          ORDER BY obs.observed_at, obs.id
        `,
        [idCheck.data],
      );

      return {
        notFound: false as const,
        conflict: false as const,
        observations: observationsResult.rows,
        order: await loadLabOrder(client, idCheck.data),
      };
    });

    if (outcome.notFound) {
      await auditScopeDenial(database, member, "lab_order", idCheck.data, "record_observations");
      response.status(404).json({ error: "lab_order_not_found" });
      return;
    }
    if (outcome.conflict) {
      response.status(409).json({ error: "lab_order_must_be_processing" });
      return;
    }
    response.status(201).json({
      order: publicLabOrder(outcome.order),
      observations: outcome.observations.map((observation) => ({
        ...observation,
        value_numeric: observation.value_numeric === null ? null : Number(observation.value_numeric),
        reference_low: observation.reference_low === null ? null : Number(observation.reference_low),
        reference_high: observation.reference_high === null ? null : Number(observation.reference_high),
      })),
    });
  });

  router.get("/lab-orders/:orderId/observations", async (request, response) => {
    const member = request.member;
    if (!member || !hasRole(member, ...LAB_STAFF_ROLES)) {
      response.status(403).json({ error: "lab_result_access_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.orderId);
    if (!idCheck.success) {
      response.status(404).json({ error: "lab_order_not_found" });
      return;
    }

    const order = await database.query<{ id: string } & QueryResultRow>(
      `
        SELECT lo.id::text AS id
        FROM lab_orders AS lo
        JOIN patients AS p ON p.id = lo.patient_id
        WHERE lo.id = $1::uuid
          ${doctorScoped(member) ? "AND p.assigned_clinician = $2::uuid" : ""}
      `,
      doctorScoped(member) ? [idCheck.data, member.id] : [idCheck.data],
    );
    if (!order.rows[0]) {
      await auditScopeDenial(database, member, "lab_order", idCheck.data, "read_observations");
      response.status(404).json({ error: "lab_order_not_found" });
      return;
    }

    const result = await database.query<ObservationRow>(
      `
        SELECT
          obs.id::text AS id,
          obs.lab_order_id::text AS lab_order_id,
          obs.code,
          obs.display,
          obs.value_numeric,
          obs.value_text,
          obs.unit_code,
          obs.reference_low,
          obs.reference_high,
          obs.observed_at,
          COALESCE(author.external_subject, '') AS observed_by,
          obs.observed_by_name
        FROM lab_observations AS obs
        JOIN lab_orders AS lo ON lo.id = obs.lab_order_id
        JOIN patients AS p ON p.id = lo.patient_id
        LEFT JOIN app_users AS author ON author.id = obs.observed_by
        WHERE obs.lab_order_id = $1::uuid
          ${doctorScoped(member) ? "AND p.assigned_clinician = $2::uuid" : ""}
        ORDER BY obs.observed_at, obs.id
      `,
      doctorScoped(member) ? [idCheck.data, member.id] : [idCheck.data],
    );
    response.json(result.rows.map((observation) => ({
      ...observation,
      value_numeric: observation.value_numeric === null ? null : Number(observation.value_numeric),
      reference_low: observation.reference_low === null ? null : Number(observation.reference_low),
      reference_high: observation.reference_high === null ? null : Number(observation.reference_high),
    })));
  });

  return router;
}
