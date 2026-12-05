import { Pool } from "pg";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is required by the Express API");
}

const ssl =
  process.env.PGSSLMODE === "require"
    ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED !== "false" }
    : undefined;

export const pool = new Pool({
  connectionString,
  max: Number.parseInt(process.env.PG_POOL_MAX ?? "10", 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  ssl,
});

pool.on("error", () => {
  // Never print driver errors here: connection diagnostics can contain secrets.
  console.error("Unexpected idle PostgreSQL client error");
});
