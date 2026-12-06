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

postgresTest("records idempotent invoice payments exactly once and prevents overpayment", async () => {
  const suffix = randomUUID();
  const adminId = randomUUID();
  const patientId = randomUUID();
  const mrn = `BILLING-CI-${suffix.slice(0, 12)}`;
  const subject = `billing-ci-admin-${suffix}`;
  const idempotencyKey = randomUUID();
  const secondPaymentKey = randomUUID();

  const member: AuthenticatedMember = {
    id: adminId,
    externalSubject: subject,
    displayName: "CI Synthetic Billing Admin",
    email: "billing-admin@example.invalid",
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
      "INSERT INTO app_users(id,external_subject,display_name,email) VALUES($1,$2,$3,$4)",
      [adminId, subject, "CI Synthetic Billing Admin", "billing-admin@example.invalid"],
    );
    await pool.query(
      "INSERT INTO user_roles(user_id,role_code) VALUES($1,'admin')",
      [adminId],
    );
    await pool.query(
      "INSERT INTO patients(id,mrn,full_name,date_of_birth,sex,created_by) VALUES($1,$2,$3,'1990-01-01','unknown',$4)",
      [patientId, mrn, "CI Synthetic Billing Patient", adminId],
    );

    const app = createApp({ database: pool, memberMiddleware });
    server = await new Promise<Server>((resolve) => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const createdResponse = await fetch(`${baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        patient_id: patientId,
        currency: "INR",
        lines: [
          { description: "Synthetic consultation", quantity: 1, unit_price_minor: 5000 },
        ],
        notes: "Synthetic billing integration test",
      }),
    });
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as {
      id: string;
      status: string;
      total_minor: number;
      amount_paid_minor: number;
    };
    expect(created).toMatchObject({
      status: "draft",
      total_minor: 5000,
      amount_paid_minor: 0,
    });

    const issued = await fetch(`${baseUrl}/api/invoices/${created.id}/issue`, {
      method: "POST",
    });
    expect(issued.status).toBe(200);
    expect((await issued.json() as { status: string }).status).toBe("issued");

    const firstPaymentBody = {
      amount_minor: 3000,
      method: "upi",
      reference: "synthetic-provider-reference-1",
      idempotency_key: idempotencyKey,
    };
    const firstPayment = await fetch(`${baseUrl}/api/invoices/${created.id}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(firstPaymentBody),
    });
    expect(firstPayment.status).toBe(201);
    const firstInvoice = await firstPayment.json() as {
      amount_paid_minor: number;
      status: string;
      payments: Array<{ amount_minor: number }>;
    };
    expect(firstInvoice).toMatchObject({
      amount_paid_minor: 3000,
      status: "part_paid",
    });
    expect(firstInvoice.payments).toHaveLength(1);

    const retry = await fetch(`${baseUrl}/api/invoices/${created.id}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(firstPaymentBody),
    });
    expect(retry.status).toBe(200);
    const retriedInvoice = await retry.json() as {
      amount_paid_minor: number;
      payments: Array<{ amount_minor: number }>;
    };
    expect(retriedInvoice.amount_paid_minor).toBe(3000);
    expect(retriedInvoice.payments).toHaveLength(1);

    const reusedKeyWithDifferentDetails = await fetch(`${baseUrl}/api/invoices/${created.id}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...firstPaymentBody,
        amount_minor: 3500,
        reference: "different-synthetic-reference",
      }),
    });
    expect(reusedKeyWithDifferentDetails.status).toBe(409);

    const finalPayment = await fetch(`${baseUrl}/api/invoices/${created.id}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount_minor: 2000,
        method: "cash",
        reference: "synthetic-cash-receipt-2",
        idempotency_key: secondPaymentKey,
      }),
    });
    expect(finalPayment.status).toBe(201);
    const paidInvoice = await finalPayment.json() as {
      amount_paid_minor: number;
      status: string;
      payments: Array<{ amount_minor: number }>;
    };
    expect(paidInvoice).toMatchObject({
      amount_paid_minor: 5000,
      status: "paid",
    });
    expect(paidInvoice.payments).toHaveLength(2);

    const overpayment = await fetch(`${baseUrl}/api/invoices/${created.id}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount_minor: 1,
        method: "cash",
        idempotency_key: randomUUID(),
      }),
    });
    expect(overpayment.status).toBe(409);

    const persisted = await pool.query(
      "SELECT count(*)::int AS payment_count, COALESCE(sum(amount_minor),0)::bigint AS paid FROM payments WHERE invoice_id=$1::uuid",
      [created.id],
    );
    expect(persisted.rows[0]).toMatchObject({
      payment_count: 2,
      // node-postgres returns PostgreSQL BIGINT values as strings to avoid precision loss.
      paid: "5000",
    });
  } finally {
    await pool.query(
      "DELETE FROM audit_events WHERE entity_type='invoice' AND entity_id IN (SELECT id::text FROM invoices WHERE patient_id=$1::uuid)",
      [patientId],
    );
    await pool.query("DELETE FROM patient_events WHERE patient_id=$1::uuid", [patientId]);
    await pool.query(
      "DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE patient_id=$1::uuid)",
      [patientId],
    );
    await pool.query(
      "DELETE FROM invoice_lines WHERE invoice_id IN (SELECT id FROM invoices WHERE patient_id=$1::uuid)",
      [patientId],
    );
    await pool.query("DELETE FROM invoices WHERE patient_id=$1::uuid", [patientId]);
    await pool.query("DELETE FROM patients WHERE id=$1::uuid", [patientId]);
    await pool.query("DELETE FROM user_roles WHERE user_id=$1::uuid", [adminId]);
    await pool.query("DELETE FROM audit_events WHERE actor_id=$1::uuid", [adminId]);
    await pool.query("DELETE FROM app_users WHERE id=$1::uuid", [adminId]);
  }
});
