import { Pool } from "pg";

const connectionString = process.env.DATABASE_URL?.trim();
const host = process.env.PGHOST?.trim();
const database = process.env.PGDATABASE?.trim();
const user = process.env.PGUSER?.trim();
const password = process.env.PGPASSWORD ?? "";

if (!connectionString && ![host, database, user, password].every(Boolean)) {
  throw new Error(
    "Set DATABASE_URL or PGHOST, PGDATABASE, PGUSER and PGPASSWORD for the Express API",
  );
}

const port = Number.parseInt(process.env.PGPORT ?? "5432", 10);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PGPORT must be a valid TCP port");
}

const ssl =
  process.env.PGSSLMODE === "require"
    ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED !== "false" }
    : undefined;

export const pool = new Pool({
  ...(connectionString
    ? { connectionString }
    : { host, port, database, user, password }),
  max: Number.parseInt(process.env.PG_POOL_MAX ?? "10", 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  ssl,
});

pool.on("error", () => {
  // Never print driver errors here: connection diagnostics can contain secrets.
  console.error("Unexpected idle PostgreSQL client error");
});
