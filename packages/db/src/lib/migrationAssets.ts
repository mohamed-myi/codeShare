import { copyFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";

export interface MigrationAssetCopyOptions {
  sourceDir: string;
  targetDir: string;
}

export async function copyMigrationSqlAssets(
  options: MigrationAssetCopyOptions,
): Promise<string[]> {
  const entries = await readdir(options.sourceDir, { withFileTypes: true });
  const migrationFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort();

  await mkdir(options.targetDir, { recursive: true });

  for (const fileName of migrationFiles) {
    await copyFile(join(options.sourceDir, fileName), join(options.targetDir, fileName));
  }

  return migrationFiles;
}
