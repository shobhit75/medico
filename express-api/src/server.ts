import "dotenv/config";

import { createApp } from "./app.js";
import { pool } from "./db/pool.js";

const port = Number.parseInt(process.env.PORT ?? "8002", 10);
const host = process.env.HOST ?? "0.0.0.0";
const app = createApp();

const server = app.listen(port, host, () => {
  console.log(`MediCore Express API listening on ${host}:${port}`);
});

let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; closing Express API`);

  server.close(async () => {
    await pool.end();
    process.exitCode = 0;
  });

  const forceExit = setTimeout(() => {
    process.exit(1);
  }, 10_000);
  forceExit.unref();
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
