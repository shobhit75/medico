import { randomUUID } from "node:crypto";
import { Router } from "express";
import type { Pool, QueryResultRow } from "pg";
import { z } from "zod";

import type { AuthenticatedMember } from "../types/express.js";

interface FhirPatientRow extends QueryResultRow {
  id: string;
  mrn: string;
  full_name: string;
  date_of_birth: string;
  sex: string;
  phone: string;
  email: string;
  address: string;
  status: string;
}

interface FhirAppointmentRow extends QueryResultRow {
  id: string;
  starts_at: Date;
  ends_at: Date;
  status: string;
  reason: string;
  clinician_id: string | null;
  clinician_name: string;
}

interface FhirEncounterRow extends QueryResultRow {
  id: string;
  appointment_id: string | null;
  clinician_id: string | null;
  clinician_name: string;
  started_at: Date;
  ended_at: Date | null;
  clinical_summary: string;
}

interface FhirObservationRow extends QueryResultRow {
  id: string;
  order_id: string;
  code: string;
  display: string;
  value_numeric: string | number | null;
  value_text: string | null;
  unit_code: string;
  reference_low: string | number | null;
  reference_high: string | number | null;
  observed_at: Date;
  status: string;
}

const READ_ROLES = ["admin", "doctor", "nurse", "lab_technician"];

function hasRole(member: AuthenticatedMember, ...roles: string[]): boolean {
  return roles.some((role) => member.roles.includes(role));
}

function doctorScoped(member: AuthenticatedMember): boolean {
  return member.roles.includes("doctor") && !member.roles.includes("admin");
}

function operationOutcome(
  response: import("express").Response,
  status: number,
  code: string,
  diagnostics: string,
) {
  response
    .status(status)
    .type("application/fhir+json")
    .json({
      resourceType: "OperationOutcome",
      issue: [{ severity: status >= 500 ? "error" : "error", code, diagnostics }],
    });
}

function escapeXhtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fhirGender(value: string): string {
  if (value === "male" || value === "female" || value === "other") return value;
  return "unknown";
}

function fhirAppointmentStatus(value: string): string {
  const map: Record<string, string> = {
    scheduled: "booked",
    checked_in: "checked-in",
    in_consultation: "checked-in",
    completed: "fulfilled",
    cancelled: "cancelled",
    no_show: "noshow",
  };
  return map[value] ?? "proposed";
}

function appointmentResource(row: FhirAppointmentRow, patientId: string) {
  return {
    resourceType: "Appointment",
    id: row.id,
    status: fhirAppointmentStatus(row.status),
    description: row.reason || undefined,
    start: row.starts_at.toISOString(),
    end: row.ends_at.toISOString(),
    participant: [
      {
        actor: { reference: `Patient/${patientId}` },
        status: "accepted",
      },
      ...(row.clinician_id
        ? [{
            actor: {
              reference: `Practitioner/${row.clinician_id}`,
              display: row.clinician_name,
            },
            status: "accepted",
          }]
        : []),
    ],
  };
}

function encounterResource(row: FhirEncounterRow, patientId: string) {
  return {
    resourceType: "Encounter",
    id: row.id,
    status: row.ended_at ? "finished" : "in-progress",
    subject: { reference: `Patient/${patientId}` },
    appointment: row.appointment_id
      ? [{ reference: `Appointment/${row.appointment_id}` }]
      : undefined,
    period: {
      start: row.started_at.toISOString(),
      ...(row.ended_at ? { end: row.ended_at.toISOString() } : {}),
    },
    participant: row.clinician_id
      ? [{
          individual: {
            reference: `Practitioner/${row.clinician_id}`,
            display: row.clinician_name,
          },
        }]
      : [],
    ...(row.clinical_summary
      ? {
          text: {
            status: "generated",
            div: `<div xmlns="http://www.w3.org/1999/xhtml">${escapeXhtml(row.clinical_summary)}</div>`,
          },
        }
      : {}),
  };
}

function observationResource(row: FhirObservationRow, patientId: string) {
  const value = row.value_numeric !== null
    ? {
        valueQuantity: {
          value: Number(row.value_numeric),
          unit: row.unit_code,
          system: "http://unitsofmeasure.org",
          code: row.unit_code,
        },
      }
    : { valueString: row.value_text ?? "" };

  const referenceRange =
    row.reference_low !== null || row.reference_high !== null
      ? [{
          ...(row.reference_low !== null
            ? { low: { value: Number(row.reference_low), unit: row.unit_code, system: "http://unitsofmeasure.org", code: row.unit_code } }
            : {}),
          ...(row.reference_high !== null
            ? { high: { value: Number(row.reference_high), unit: row.unit_code, system: "http://unitsofmeasure.org", code: row.unit_code } }
            : {}),
        }]
      : undefined;

  const status =
    row.status === "completed" ? "final" :
    row.status === "cancelled" ? "cancelled" : "preliminary";

  return {
    resourceType: "Observation",
    id: row.id,
    status,
    category: [{
      coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory" }],
    }],
    code: {
      coding: row.code ? [{ system: "urn:medicore:lab", code: row.code, display: row.display }] : [],
      text: row.display,
    },
    subject: { reference: `Patient/${patientId}` },
    effectiveDateTime: row.observed_at.toISOString(),
    ...value,
    ...(referenceRange ? { referenceRange } : {}),
  };
}

async function auditFhir(
  database: Pool,
  member: AuthenticatedMember,
  patientId: string,
  action: string,
  details: Record<string, unknown>,
) {
  await database.query(
    `
      INSERT INTO audit_events
        (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
      VALUES
        ($1::uuid, $2, 'patient', $3, $4::jsonb, $5, $6)
    `,
    [
      member.id,
      action,
      patientId,
      JSON.stringify(details),
      member.displayName,
      member.primaryRole,
    ],
  );
}

async function loadExportablePatient(
  database: Pool,
  patientId: string,
  member: AuthenticatedMember,
): Promise<FhirPatientRow | null> {
  const result = await database.query<FhirPatientRow>(
    `
      SELECT
        p.id::text AS id,
        p.mrn,
        p.full_name,
        to_char(p.date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
        p.sex,
        p.phone,
        p.email,
        p.address,
        p.status
      FROM patients AS p
      WHERE p.id=$1::uuid
      ${doctorScoped(member) ? "AND p.assigned_clinician=$2::uuid" : ""}
    `,
    doctorScoped(member) ? [patientId, member.id] : [patientId],
  );
  return result.rows[0] ?? null;
}

async function hasCurrentInteroperabilityConsent(
  database: Pool,
  patientId: string,
): Promise<boolean> {
  const result = await database.query<{
    granted: boolean;
    revoked_at: Date | null;
    valid_until: Date | null;
  } & QueryResultRow>(
    `
      SELECT granted, revoked_at, valid_until
      FROM patient_consents
      WHERE patient_id=$1::uuid AND purpose='interoperability'
      ORDER BY valid_from DESC, id DESC
      LIMIT 1
    `,
    [patientId],
  );
  const consent = result.rows[0];
  return Boolean(
    consent &&
    consent.granted &&
    !consent.revoked_at &&
    (!consent.valid_until || consent.valid_until.getTime() > Date.now()),
  );
}

function patientResource(patient: FhirPatientRow) {
  return {
    resourceType: "Patient",
    id: patient.id,
    identifier: [{
      use: "usual",
      system: "urn:medicore:mrn",
      value: patient.mrn,
    }],
    active: patient.status !== "discharged",
    name: [{ text: patient.full_name }],
    gender: fhirGender(patient.sex),
    birthDate: patient.date_of_birth,
    telecom: [
      ...(patient.phone ? [{ system: "phone", value: patient.phone }] : []),
      ...(patient.email ? [{ system: "email", value: patient.email }] : []),
    ],
    address: patient.address ? [{ text: patient.address }] : [],
  };
}

export function createFhirRouter(database: Pool): Router {
  const router = Router();

  async function checkRequest(
    patientIdValue: string,
    member: AuthenticatedMember | undefined,
    response: import("express").Response,
  ): Promise<FhirPatientRow | null> {
    if (!member || !hasRole(member, ...READ_ROLES)) {
      operationOutcome(response, 403, "forbidden", "FHIR access requires an authorized clinical role");
      return null;
    }
    const parsed = z.string().uuid().safeParse(patientIdValue);
    if (!parsed.success) {
      operationOutcome(response, 404, "not-found", "Patient not found");
      return null;
    }
    const patient = await loadExportablePatient(database, parsed.data, member);
    if (!patient) {
      if (doctorScoped(member)) {
        const exists = await database.query<{ id: string } & QueryResultRow>(
          "SELECT id::text AS id FROM patients WHERE id=$1::uuid",
          [parsed.data],
        );
        if (exists.rows[0]) {
          await auditFhir(database, member, parsed.data, "fhir_export_denied", {
            reason: "patient_not_assigned_to_authenticated_clinician",
          });
        }
      }
      operationOutcome(response, 404, "not-found", "Patient not found");
      return null;
    }
    if (!(await hasCurrentInteroperabilityConsent(database, patient.id))) {
      await auditFhir(database, member, patient.id, "fhir_export_denied", {
        reason: "current_interoperability_consent_missing_or_revoked",
      });
      operationOutcome(response, 403, "forbidden", "A current interoperability consent is required");
      return null;
    }
    return patient;
  }

  router.get("/R4/Patient/:patientId", async (request, response) => {
    const patient = await checkRequest(request.params.patientId, request.member, response);
    if (!patient) return;

    await auditFhir(database, request.member!, patient.id, "fhir_patient_export", {
      resource_count: 1,
    });
    response.type("application/fhir+json").json(patientResource(patient));
  });

  router.get("/R4/Patient/:patientId/$everything", async (request, response) => {
    const patient = await checkRequest(request.params.patientId, request.member, response);
    if (!patient) return;

    const [appointments, encounters, observations] = await Promise.all([
      database.query<FhirAppointmentRow>(
        `
          SELECT a.id::text AS id, a.starts_at, a.ends_at, a.status, a.reason,
                 a.clinician_id::text AS clinician_id,
                 COALESCE(clinician.display_name, '') AS clinician_name
          FROM appointments AS a
          LEFT JOIN app_users AS clinician ON clinician.id = a.clinician_id
          WHERE a.patient_id=$1::uuid
          ORDER BY a.starts_at
        `,
        [patient.id],
      ),
      database.query<FhirEncounterRow>(
        `
          SELECT e.id::text AS id, e.appointment_id::text AS appointment_id,
                 e.clinician_id::text AS clinician_id,
                 COALESCE(clinician.display_name, '') AS clinician_name,
                 e.started_at, e.ended_at, e.clinical_summary
          FROM encounters AS e
          LEFT JOIN app_users AS clinician ON clinician.id=e.clinician_id
          WHERE e.patient_id=$1::uuid
          ORDER BY e.started_at
        `,
        [patient.id],
      ),
      database.query<FhirObservationRow>(
        `
          SELECT
            obs.id::text AS id,
            lo.id::text AS order_id,
            obs.code, obs.display,
            obs.value_numeric, obs.value_text, obs.unit_code,
            obs.reference_low, obs.reference_high, obs.observed_at,
            lo.status
          FROM lab_observations AS obs
          JOIN lab_orders AS lo ON lo.id=obs.lab_order_id
          WHERE lo.patient_id=$1::uuid
          ORDER BY obs.observed_at
        `,
        [patient.id],
      ),
    ]);

    const resources = [
      patientResource(patient),
      ...appointments.rows.map((row) => appointmentResource(row, patient.id)),
      ...encounters.rows.map((row) => encounterResource(row, patient.id)),
      ...observations.rows.map((row) => observationResource(row, patient.id)),
    ];

    await auditFhir(database, request.member!, patient.id, "fhir_everything_export", {
      resource_count: resources.length,
      types: {
        Patient: 1,
        Appointment: appointments.rows.length,
        Encounter: encounters.rows.length,
        Observation: observations.rows.length,
      },
    });

    response.type("application/fhir+json").json({
      resourceType: "Bundle",
      id: randomUUID(),
      type: "searchset",
      timestamp: new Date().toISOString(),
      total: resources.length,
      entry: resources.map((resource) => ({
        fullUrl: `urn:uuid:${resource.id}`,
        resource,
      })),
    });
  });

  return router;
}

