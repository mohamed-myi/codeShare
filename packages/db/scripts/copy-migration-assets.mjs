import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyMigrationSqlAssets } from "../dist/lib/migrationAssets.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

await copyMigrationSqlAssets({
  sourceDir: join(packageRoot, "src", "migrations"),
  targetDir: join(packageRoot, "dist", "migrations"),
});
