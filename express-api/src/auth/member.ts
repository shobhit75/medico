import { clerkClient, getAuth } from "@clerk/express";
import type { RequestHandler } from "express";
import type { Pool, QueryResultRow } from "pg";

import { inTransaction } from "../db/transaction.js";
import type { AuthenticatedMember } from "../types/express.js";

interface MemberRow extends QueryResultRow {
  id: string;
  external_subject: string;
  display_name: string;
  email: string;
  active: boolean;
  roles: string[];
}

const ROLE_PRIORITY = [
  "admin",
  "doctor",
  "nurse",
  "front_desk",
  "lab_technician",
  "billing_officer",
  "patient",
] as const;

function primaryRole(roles: string[]): string {
  return ROLE_PRIORITY.find((role) => roles.includes(role)) ?? "unassigned";
}

async function loadMember(database: Pool, externalSubject: string): Promise<MemberRow | null> {
  const result = await database.query<MemberRow>(
    `
      SELECT
        u.id::text AS id,
        u.external_subject,
        u.display_name,
        u.email,
        u.active,
        COALESCE(
          array_agg(DISTINCT ur.role_code) FILTER (WHERE ur.role_code IS NOT NULL),
          ARRAY[]::varchar[]
        ) AS roles
      FROM app_users AS u
      LEFT JOIN user_roles AS ur ON ur.user_id = u.id
      WHERE u.external_subject = $1
      GROUP BY u.id
    `,
    [externalSubject],
  );

  return result.rows[0] ?? null;
}

async function provisionMember(
  database: Pool,
  externalSubject: string,
): Promise<MemberRow> {
  const clerkUser = await clerkClient.users.getUser(externalSubject);
  const verifiedEmail = clerkUser.emailAddresses.find(
    (entry) => entry.verification?.status === "verified",
  )?.emailAddress ?? "";
  const displayName =
    [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ").trim() ||
    verifiedEmail;
  const administrators = new Set(
    (process.env.ADMIN_EMAIL ?? "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );
  const initialRole =
    verifiedEmail && administrators.has(verifiedEmail.toLowerCase())
      ? "admin"
      : "front_desk";

  await inTransaction(database, async (client) => {
    const userResult = await client.query<{ id: string; active: boolean }>(
      `
        INSERT INTO app_users (external_subject, display_name, email)
        VALUES ($1, $2, $3)
        ON CONFLICT (external_subject) DO UPDATE
          SET display_name = CASE
                WHEN EXCLUDED.display_name <> '' THEN EXCLUDED.display_name
                ELSE app_users.display_name
              END,
              email = CASE
                WHEN EXCLUDED.email <> '' THEN EXCLUDED.email
                ELSE app_users.email
              END
        RETURNING id::text AS id, active
      `,
      [externalSubject, displayName, verifiedEmail],
    );

    const user = userResult.rows[0];
    if (!user || !user.active) {
      throw new Error("Account is inactive");
    }

    // First-login provisioning never overwrites an existing administrator-
    // assigned role. The row lock serializes concurrent first requests.
    await client.query("SELECT id FROM app_users WHERE id = $1::uuid FOR UPDATE", [user.id]);
    const roleResult = await client.query(
      "SELECT 1 FROM user_roles WHERE user_id = $1::uuid LIMIT 1",
      [user.id],
    );

    if (roleResult.rowCount === 0) {
      await client.query(
        "INSERT INTO user_roles (user_id, role_code) VALUES ($1::uuid, $2) ON CONFLICT DO NOTHING",
        [user.id, initialRole],
      );
      await client.query(
        `
          INSERT INTO audit_events
            (actor_id, action, entity_type, entity_id, details, actor_name, actor_role)
          VALUES
            ($1::uuid, 'provision', 'user', $1, $2::jsonb, $3, $4)
        `,
        [
          user.id,
          JSON.stringify({ source: "clerk_first_login", role: initialRole }),
          displayName,
          initialRole,
        ],
      );
    }
  });

  const member = await loadMember(database, externalSubject);
  if (!member || !member.active || member.roles.length === 0) {
    throw new Error("Member provisioning did not produce an active role");
  }
  return member;
}

export function requireMember(database: Pool): RequestHandler {
  return async (request, response, next) => {
    if (!process.env.CLERK_SECRET_KEY || !process.env.CLERK_PUBLISHABLE_KEY) {
      response.status(503).json({ error: "authentication_not_configured" });
      return;
    }

    try {
      const { userId } = getAuth(request);
      if (!userId) {
        response.status(401).json({ error: "authentication_required" });
        return;
      }

      let member = await loadMember(database, userId);
      if (!member) {
        member = await provisionMember(database, userId);
      } else if (member.roles.length === 0) {
        // Existing accounts with no role are assigned the same least-privilege
        // default used for a first login; existing role assignments are untouched.
        await database.query(
          `
            INSERT INTO user_roles (user_id, role_code)
            VALUES ($1::uuid, 'front_desk')
            ON CONFLICT DO NOTHING
          `,
          [member.id],
        );
        member = await loadMember(database, userId);
      }

      if (!member || !member.active) {
        response.status(403).json({ error: "account_inactive_or_unprovisioned" });
        return;
      }

      request.member = {
        id: member.id,
        externalSubject: member.external_subject,
        displayName: member.display_name,
        email: member.email,
        active: member.active,
        roles: member.roles,
        primaryRole: primaryRole(member.roles),
      } satisfies AuthenticatedMember;

      next();
    } catch {
      // Do not return Clerk or PostgreSQL error text to the caller; it may
      // contain upstream details or connection information.
      response.status(503).json({ error: "identity_or_database_unavailable" });
    }
  };
}

export function requireRoles(...allowedRoles: string[]): RequestHandler {
  return (request, response, next) => {
    const member = request.member;
    if (!member) {
      response.status(401).json({ error: "authentication_required" });
      return;
    }
    if (!allowedRoles.some((role) => member.roles.includes(role))) {
      response.status(403).json({ error: "insufficient_role" });
      return;
    }
    next();
  };
}
