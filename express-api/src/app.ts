import { readFileSync } from "node:fs";
import { clerkMiddleware } from "@clerk/express";
import swaggerUi from "swagger-ui-express";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import type { Pool } from "pg";
import type { RequestHandler } from "express";

import { requireMember } from "./auth/member.js";
import { pool } from "./db/pool.js";
import { createPatientsRouter } from "./routes/patients.js";
import { createAppointmentsRouter } from "./routes/appointments.js";
import { createWaitlistRouter } from "./routes/waitlist.js";
import { createClinicalRouter } from "./routes/clinical.js";
import { createEncountersRouter } from "./routes/encounters.js";
import { createAdmissionsRouter } from "./routes/admissions.js";
import { createBillingRouter } from "./routes/billing.js";
import { createConsentsRouter } from "./routes/consents.js";
import { createFhirRouter } from "./routes/fhir.js";

const openApiDocument = JSON.parse(
  readFileSync(new URL("../openapi.json", import.meta.url), "utf8"),
);

export interface AppOptions {
  database?: Pool;
  memberMiddleware?: RequestHandler;
}

export function createApp(options: AppOptions = {}) {
  const database = options.database ?? pool;
  const app = express();

  // Clerk must run before route/auth middleware so getAuth() can inspect
  // the verified bearer token supplied by the existing React provider.
  if (!options.memberMiddleware && process.env.CLERK_SECRET_KEY && process.env.CLERK_PUBLISHABLE_KEY) {
    app.use(clerkMiddleware());
  }

  const allowedOrigins = (process.env.CORS_ORIGINS ?? "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors({ origin: allowedOrigins, credentials: true }));
  app.use(express.json({ limit: "1mb", strict: true }));

  app.get("/openapi.json", (_request, response) => {
    response.status(200).json(openApiDocument);
  });
  // Swagger UI ships a small inline bootstrap script. Permit it only on the
  // documentation route; the rest of the API keeps Helmet's default CSP.
  app.use("/docs", (_request, response, next) => {
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    );
    next();
  });
  app.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));

  app.get("/health/live", (_request, response) => {
    response.status(200).json({ status: "ok", service: "medicore-express-api" });
  });

  app.get("/health/ready", async (_request, response) => {
    try {
      await database.query("SELECT 1");
      response.status(200).json({ status: "ready", database: "connected" });
    } catch {
      response.status(503).json({ status: "not_ready", database: "unavailable" });
    }
  });

  const authenticateMember = options.memberMiddleware ?? requireMember(database);
  app.use("/api", authenticateMember);
  app.use("/fhir", authenticateMember, createFhirRouter(database));
  app.use("/api/patients", createPatientsRouter(database));
  app.use("/api/appointments", createAppointmentsRouter(database));
  app.use("/api/waitlist", createWaitlistRouter(database));
  app.use("/api", createClinicalRouter(database));
  app.use("/api/encounters", createEncountersRouter(database));
  app.use("/api", createAdmissionsRouter(database));
  app.use("/api", createBillingRouter(database));
  app.use("/api", createConsentsRouter(database));

  app.use((_request, response) => {
    response.status(404).json({ error: "not_found" });
  });

  app.use((
    error: unknown,
    _request: express.Request,
    response: express.Response,
    next: express.NextFunction,
  ) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    // Do not return raw SQL, Clerk or driver errors to callers.
    response.status(500).json({ error: "internal_server_error" });
  });

  return app;
}
