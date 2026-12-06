import { Router } from "express";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { z } from "zod";

import { inTransaction } from "../db/transaction.js";
import {
  invoiceCreateSchema,
  paymentCreateSchema,
} from "../modules/billing/schemas.js";
import type { AuthenticatedMember } from "../types/express.js";

type InvoiceStatus = "draft" | "issued" | "part_paid" | "paid" | "void";

interface InvoiceLineRow extends QueryResultRow {
  description: string;
  quantity: number;
  unit_price_minor: number | string;
  line_total_minor: number | string;
}

interface InvoicePaymentRow extends QueryResultRow {
  id: string;
  amount_minor: number | string;
  method: string;
  reference: string;
  received_by: string;
  received_by_name: string;
  received_at: Date;
}

interface InvoiceRow extends QueryResultRow {
  id: string;
  patient_id: string;
  patient_name: string;
  currency: "INR" | "USD" | "EUR" | "GBP";
  lines: InvoiceLineRow[];
  total_minor: number | string;
  amount_paid_minor: number | string;
  payments: InvoicePaymentRow[];
  status: InvoiceStatus;
  due_date: string | null;
  notes: string;
  created_by: string;
  created_by_name: string;
  created_at: Date;
  updated_at: Date;
}

interface PatientRow extends QueryResultRow {
  id: string;
  full_name: string;
}

interface ExistingPaymentRow extends QueryResultRow {
  invoice_id: string;
  amount_minor: number | string;
  method: string;
  provider_reference: string;
  idempotency_key: string;
}

const BILLING_ROLES = ["admin", "front_desk", "billing_officer"];

const INVOICE_SELECT = `
  SELECT
    i.id::text AS id,
    i.patient_id::text AS patient_id,
    p.full_name AS patient_name,
    i.currency,
    COALESCE((
      SELECT json_agg(json_build_object(
        'description', line.description,
        'quantity', line.quantity,
        'unit_price_minor', line.unit_price_minor,
        'line_total_minor', line.line_total_minor
      ) ORDER BY line.id)
      FROM invoice_lines AS line
      WHERE line.invoice_id = i.id
    ), '[]'::json) AS lines,
    i.total_minor,
    i.paid_minor AS amount_paid_minor,
    COALESCE((
      SELECT json_agg(json_build_object(
        'id', payment.id::text,
        'amount_minor', payment.amount_minor,
        'method', payment.method,
        'reference', payment.provider_reference,
        'received_by', COALESCE(receiver.external_subject, ''),
        'received_by_name', payment.received_by_name,
        'received_at', payment.received_at
      ) ORDER BY payment.received_at, payment.id)
      FROM payments AS payment
      LEFT JOIN app_users AS receiver ON receiver.id = payment.received_by
      WHERE payment.invoice_id = i.id
    ), '[]'::json) AS payments,
    i.status,
    to_char(i.due_date, 'YYYY-MM-DD') AS due_date,
    i.notes,
    COALESCE(creator.external_subject, '') AS created_by,
    i.created_by_name,
    i.created_at,
    i.updated_at
  FROM invoices AS i
  JOIN patients AS p ON p.id = i.patient_id
  LEFT JOIN app_users AS creator ON creator.id = i.created_by
`;

function hasBillingRole(member: AuthenticatedMember): boolean {
  return BILLING_ROLES.some((role) => member.roles.includes(role));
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

function publicInvoice(invoice: InvoiceRow) {
  return {
    ...invoice,
    total_minor: Number(invoice.total_minor),
    amount_paid_minor: Number(invoice.amount_paid_minor),
    lines: invoice.lines.map((line) => ({
      ...line,
      unit_price_minor: Number(line.unit_price_minor),
      line_total_minor: Number(line.line_total_minor),
    })),
    payments: invoice.payments.map((payment) => ({
      ...payment,
      amount_minor: Number(payment.amount_minor),
    })),
  };
}

async function loadInvoice(
  client: Pool | PoolClient,
  invoiceId: string,
): Promise<InvoiceRow | null> {
  const result = await client.query<InvoiceRow>(
    `${INVOICE_SELECT} WHERE i.id = $1::uuid`,
    [invoiceId],
  );
  return result.rows[0] ?? null;
}

async function auditBilling(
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

async function billingEvent(
  client: PoolClient,
  member: AuthenticatedMember,
  patientId: string,
  content: string,
  meta: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `
      INSERT INTO patient_events
        (patient_id, event_type, content, author_id, author_name, meta)
      VALUES
        ($1::uuid, 'billing', $2, $3::uuid, $4, $5::jsonb)
    `,
    [patientId, content, member.id, member.displayName, JSON.stringify(meta)],
  );
}

export function createBillingRouter(database: Pool): Router {
  const router = Router();

  router.get("/billing/patients", async (request, response) => {
    const member = request.member;
    if (!member || !hasBillingRole(member)) {
      response.status(403).json({ error: "billing_patient_lookup_forbidden" });
      return;
    }

    const term = typeof request.query.q === "string" ? request.query.q.trim() : "";
    if (term.length < 2 || term.length > 80) {
      response.status(422).json({
        error: "validation_error",
        details: [{ field: "q", message: "Search text must contain 2–80 characters" }],
      });
      return;
    }

    const result = await database.query(
      `
        SELECT id::text AS id, mrn, full_name
        FROM patients
        WHERE position(lower($1) in lower(full_name)) > 0
           OR position(lower($1) in lower(mrn)) > 0
        ORDER BY full_name
        LIMIT 50
      `,
      [term],
    );
    await database.query(
      `
        INSERT INTO audit_events
          (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
        VALUES
          ($1::uuid, 'lookup', 'patient_registry', 'billing', $2::jsonb, $3, $4)
      `,
      [
        member.id,
        JSON.stringify({ query_length: term.length, result_count: result.rows.length }),
        member.displayName,
        member.primaryRole,
      ],
    );
    response.json(result.rows);
  });

  router.get("/invoices", async (request, response) => {
    const member = request.member;
    if (!member || !hasBillingRole(member)) {
      response.status(403).json({ error: "invoice_registry_forbidden" });
      return;
    }

    const values: unknown[] = [];
    let patientFilter = "";
    if (typeof request.query.patient_id === "string") {
      const parsed = z.string().uuid().safeParse(request.query.patient_id);
      if (!parsed.success) {
        response.status(422).json({ error: "invalid_patient_id" });
        return;
      }
      values.push(parsed.data);
      patientFilter = "WHERE i.patient_id = $1::uuid";
    }
    values.push(Math.min(Math.max(Number(request.query.limit ?? 500), 1), 500));
    const result = await database.query<InvoiceRow>(
      `
        ${INVOICE_SELECT}
        ${patientFilter}
        ORDER BY i.created_at DESC, i.id
        LIMIT $${values.length}
      `,
      values,
    );
    response.json(result.rows.map(publicInvoice));
  });

  router.post("/invoices", async (request, response) => {
    const member = request.member;
    if (!member || !hasBillingRole(member)) {
      response.status(403).json({ error: "invoice_creation_forbidden" });
      return;
    }
    const parsed = invoiceCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      validationError(response, parsed.error);
      return;
    }

    const input = parsed.data;
    const total = input.lines.reduce(
      (sum, line) => sum + line.quantity * line.unit_price_minor,
      0,
    );
    const outcome = await inTransaction(database, async (client) => {
      const patientResult = await client.query<PatientRow>(
        "SELECT id::text AS id, full_name FROM patients WHERE id=$1::uuid FOR UPDATE",
        [input.patient_id],
      );
      const patient = patientResult.rows[0];
      if (!patient) return { notFound: true as const, invoice: null };

      const inserted = await client.query<{ id: string } & QueryResultRow>(
        `
          INSERT INTO invoices (
            patient_id, currency, total_minor, paid_minor, status,
            due_date, notes, created_by, created_by_name
          )
          VALUES ($1::uuid, $2, $3, 0, 'draft', $4::date, $5, $6::uuid, $7)
          RETURNING id::text AS id
        `,
        [
          patient.id,
          input.currency,
          total,
          input.due_date ?? null,
          input.notes.trim(),
          member.id,
          member.displayName,
        ],
      );
      const invoiceId = inserted.rows[0]?.id;
      if (!invoiceId) throw new Error("Invoice insert returned no identifier");

      for (const line of input.lines) {
        await client.query(
          `
            INSERT INTO invoice_lines
              (invoice_id, description, quantity, unit_price_minor)
            VALUES ($1::uuid, $2, $3, $4)
          `,
          [invoiceId, line.description, line.quantity, line.unit_price_minor],
        );
      }

      await billingEvent(
        client,
        member,
        patient.id,
        `Draft invoice created: ${input.currency} ${(total / 100).toFixed(2)}`,
        { invoice_id: invoiceId },
      );
      await auditBilling(client, member, "create", "invoice", invoiceId, {
        patient_id: patient.id,
        total_minor: total,
        currency: input.currency,
      });
      return { notFound: false as const, invoice: await loadInvoice(client, invoiceId) };
    });

    if (outcome.notFound) {
      response.status(404).json({ error: "patient_not_found" });
      return;
    }
    if (!outcome.invoice) {
      response.status(500).json({ error: "invoice_creation_failed" });
      return;
    }
    response.status(201).json(publicInvoice(outcome.invoice));
  });

  router.post("/invoices/:invoiceId/issue", async (request, response) => {
    const member = request.member;
    if (!member || !hasBillingRole(member)) {
      response.status(403).json({ error: "invoice_issue_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.invoiceId);
    if (!idCheck.success) {
      response.status(404).json({ error: "draft_invoice_not_found" });
      return;
    }

    const outcome = await inTransaction(database, async (client) => {
      const current = await client.query<{
        id: string;
        patient_id: string;
        total_minor: number | string;
        status: InvoiceStatus;
        currency: string;
      } & QueryResultRow>(
        "SELECT id::text AS id, patient_id::text AS patient_id, total_minor, status, currency FROM invoices WHERE id=$1::uuid FOR UPDATE",
        [idCheck.data],
      );
      const invoice = current.rows[0];
      if (!invoice) return { notFound: true as const, conflict: false, record: null };
      if (invoice.status !== "draft") {
        return { notFound: false as const, conflict: true as const, record: null };
      }

      await client.query(
        "UPDATE invoices SET status='issued', updated_at=now() WHERE id=$1::uuid AND status='draft'",
        [idCheck.data],
      );
      await billingEvent(
        client,
        member,
        invoice.patient_id,
        `Invoice issued: ${invoice.currency} ${(Number(invoice.total_minor) / 100).toFixed(2)}`,
        { invoice_id: idCheck.data },
      );
      await auditBilling(client, member, "issue", "invoice", idCheck.data, {
        patient_id: invoice.patient_id,
      });
      return { notFound: false as const, conflict: false as const, record: await loadInvoice(client, idCheck.data) };
    });

    if (outcome.notFound) {
      response.status(404).json({ error: "draft_invoice_not_found" });
      return;
    }
    if (outcome.conflict) {
      response.status(409).json({ error: "draft_invoice_not_found_or_already_issued" });
      return;
    }
    response.json(outcome.record ? publicInvoice(outcome.record) : null);
  });

  router.post("/invoices/:invoiceId/payments", async (request, response) => {
    const member = request.member;
    if (!member || !hasBillingRole(member)) {
      response.status(403).json({ error: "payment_recording_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.invoiceId);
    if (!idCheck.success) {
      response.status(404).json({ error: "payable_invoice_not_found" });
      return;
    }
    const parsed = paymentCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      validationError(response, parsed.error);
      return;
    }

    const input = parsed.data;
    try {
      const outcome = await inTransaction(database, async (client) => {
        const current = await client.query<{
          id: string;
          patient_id: string;
          total_minor: number | string;
          paid_minor: number | string;
          currency: string;
          status: InvoiceStatus;
        } & QueryResultRow>(
          `
            SELECT id::text AS id, patient_id::text AS patient_id,
                   total_minor, paid_minor, currency, status
            FROM invoices
            WHERE id=$1::uuid
            FOR UPDATE
          `,
          [idCheck.data],
        );
        const invoice = current.rows[0];
        if (!invoice) return { notFound: true as const, conflict: false, duplicate: false, record: null };

        const priorPayment = await client.query<ExistingPaymentRow>(
          `
            SELECT invoice_id::text AS invoice_id, amount_minor, method,
                   provider_reference, idempotency_key::text AS idempotency_key
            FROM payments
            WHERE idempotency_key=$1::uuid
          `,
          [input.idempotency_key],
        );
        const prior = priorPayment.rows[0];
        if (prior) {
          const sameRequest =
            prior.invoice_id === idCheck.data &&
            Number(prior.amount_minor) === input.amount_minor &&
            prior.method === input.method &&
            prior.provider_reference === input.reference;
          if (!sameRequest) {
            return { notFound: false as const, conflict: true as const, duplicate: false, record: null };
          }
          return {
            notFound: false as const,
            conflict: false as const,
            duplicate: true as const,
            record: await loadInvoice(client, idCheck.data),
          };
        }

        if (!["issued", "part_paid"].includes(invoice.status)) {
          return { notFound: false as const, conflict: true as const, duplicate: false, record: null };
        }
        const outstanding = Number(invoice.total_minor) - Number(invoice.paid_minor);
        if (input.amount_minor > outstanding) {
          return { notFound: false as const, conflict: true as const, duplicate: false, record: null };
        }

        await client.query(
          `
            INSERT INTO payments
              (invoice_id, amount_minor, method, provider_reference,
               received_by, received_by_name, idempotency_key)
            VALUES
              ($1::uuid, $2, $3, $4, $5::uuid, $6, $7::uuid)
          `,
          [
            idCheck.data,
            input.amount_minor,
            input.method,
            input.reference,
            member.id,
            member.displayName,
            input.idempotency_key,
          ],
        );

        const newPaid = Number(invoice.paid_minor) + input.amount_minor;
        const newStatus = newPaid === Number(invoice.total_minor) ? "paid" : "part_paid";
        await client.query(
          "UPDATE invoices SET paid_minor=$2, status=$3, updated_at=now() WHERE id=$1::uuid",
          [idCheck.data, newPaid, newStatus],
        );
        await billingEvent(
          client,
          member,
          invoice.patient_id,
          `Payment recorded: ${invoice.currency} ${(input.amount_minor / 100).toFixed(2)}`,
          { invoice_id: idCheck.data, idempotency_key: input.idempotency_key },
        );
        await auditBilling(client, member, "payment", "invoice", idCheck.data, {
          amount_minor: input.amount_minor,
          method: input.method,
        });
        return {
          notFound: false as const,
          conflict: false as const,
          duplicate: false as const,
          record: await loadInvoice(client, idCheck.data),
        };
      });

      if (outcome.notFound) {
        response.status(404).json({ error: "payable_invoice_not_found" });
        return;
      }
      if (outcome.conflict) {
        response.status(409).json({ error: "payment_conflict_or_exceeds_outstanding_balance" });
        return;
      }
      if (!outcome.record) {
        response.status(500).json({ error: "payment_recording_failed" });
        return;
      }
      response.status(outcome.duplicate ? 200 : 201).json(publicInvoice(outcome.record));
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: string }).code === "23505"
      ) {
        response.status(409).json({ error: "payment_idempotency_key_already_used" });
        return;
      }
      throw error;
    }
  });

  router.post("/invoices/:invoiceId/void", async (request, response) => {
    const member = request.member;
    if (!member || !hasBillingRole(member)) {
      response.status(403).json({ error: "invoice_void_forbidden" });
      return;
    }
    const idCheck = z.string().uuid().safeParse(request.params.invoiceId);
    if (!idCheck.success) {
      response.status(404).json({ error: "voidable_invoice_not_found" });
      return;
    }

    const outcome = await inTransaction(database, async (client) => {
      const current = await client.query<{
        id: string;
        patient_id: string;
        status: InvoiceStatus;
        paid_minor: number | string;
      } & QueryResultRow>(
        "SELECT id::text AS id, patient_id::text AS patient_id, status, paid_minor FROM invoices WHERE id=$1::uuid FOR UPDATE",
        [idCheck.data],
      );
      const invoice = current.rows[0];
      if (!invoice) return { notFound: true as const, conflict: false, record: null };
      if (!["draft", "issued"].includes(invoice.status) || Number(invoice.paid_minor) !== 0) {
        return { notFound: false as const, conflict: true as const, record: null };
      }

      await client.query(
        "UPDATE invoices SET status='void', updated_at=now() WHERE id=$1::uuid",
        [idCheck.data],
      );
      await billingEvent(client, member, invoice.patient_id, "Invoice voided", {
        invoice_id: idCheck.data,
      });
      await auditBilling(client, member, "void", "invoice", idCheck.data, {
        patient_id: invoice.patient_id,
      });
      return { notFound: false as const, conflict: false as const, record: await loadInvoice(client, idCheck.data) };
    });

    if (outcome.notFound) {
      response.status(404).json({ error: "voidable_invoice_not_found" });
      return;
    }
    if (outcome.conflict) {
      response.status(409).json({ error: "invoice_with_payments_cannot_be_voided" });
      return;
    }
    response.json(outcome.record ? publicInvoice(outcome.record) : null);
  });

  return router;
}
