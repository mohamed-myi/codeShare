import pg from "pg";
import { parsePoolMax } from "./lib/poolConfig.js";
import { createDbLogger } from "./logger.js";

const { Pool } = pg;
const logger = createDbLogger();

function readPoolMax(): number {
  const result = parsePoolMax(process.env.PG_POOL_MAX);
  if (result.ok) {
    return result.value;
  }
  logger.error("db_pool_config_rejected", {
    invalid_fields: ["PG_POOL_MAX"],
    reason: result.reason,
  });
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: readPoolMax(),
});

pool.on("error", (err) => {
  logger.error("db_pool_idle_error", {
    err,
    error_message: err.message,
  });
});

export { pool };
