import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyMigrationSqlAssets } from "../lib/migrationAssets.js";

describe("copyMigrationSqlAssets", () => {
  let workspace: string;
  let sourceDir: string;
  let targetDir: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "codeshare-migrations-"));
    sourceDir = join(workspace, "src");
    targetDir = join(workspace, "dist");
    await mkdir(sourceDir, { recursive: true });
    await writeFile(join(sourceDir, "002_second.sql"), "select 2;");
    await writeFile(join(sourceDir, "001_first.sql"), "select 1;");
    await writeFile(join(sourceDir, "README.md"), "ignored");
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it("copies only migration SQL files in deterministic order", async () => {
    const copiedFiles = await copyMigrationSqlAssets({ sourceDir, targetDir });

    expect(copiedFiles).toEqual(["001_first.sql", "002_second.sql"]);
    await expect(readFile(join(targetDir, "001_first.sql"), "utf8")).resolves.toBe("select 1;");
    await expect(readFile(join(targetDir, "002_second.sql"), "utf8")).resolves.toBe("select 2;");
    await expect(readFile(join(targetDir, "README.md"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
