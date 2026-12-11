import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerStaticAssets } from "../../plugins/staticAssets.js";

describe("registerStaticAssets", () => {
  let staticAssetDir: string;

  beforeEach(async () => {
    staticAssetDir = await mkdtemp(join(tmpdir(), "codeshare-static-"));
    await mkdir(join(staticAssetDir, "assets"), { recursive: true });
    await writeFile(
      join(staticAssetDir, "index.html"),
      '<!doctype html><html><body><div id="root"></div></body></html>',
    );
    await writeFile(join(staticAssetDir, "assets", "app.js"), "console.log('codeshare');");
  });

  afterEach(async () => {
    await rm(staticAssetDir, { recursive: true, force: true });
  });

  it("serves the SPA shell for root and client-side routes", async () => {
    const app = Fastify();
    await registerStaticAssets(app, { staticAssetDir });

    const root = await app.inject({ method: "GET", url: "/", headers: { accept: "text/html" } });
    const clientRoute = await app.inject({
      method: "GET",
      url: "/room/demo-room",
      headers: { accept: "text/html" },
    });

    expect(root.statusCode).toBe(200);
    expect(root.headers["content-type"]).toContain("text/html");
    expect(root.body).toContain('<div id="root"></div>');
    expect(clientRoute.statusCode).toBe(200);
    expect(clientRoute.body).toContain('<div id="root"></div>');
  });

  it("serves built assets directly", async () => {
    const app = Fastify();
    await registerStaticAssets(app, { staticAssetDir });

    const response = await app.inject({ method: "GET", url: "/assets/app.js" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/javascript");
    expect(response.body).toBe("console.log('codeshare');");
  });

  it("does not shadow API routes or fall back missing asset files to the SPA shell", async () => {
    const app = Fastify();
    app.get("/api/health", async () => ({ ok: true }));
    await registerStaticAssets(app, { staticAssetDir });

    const apiResponse = await app.inject({ method: "GET", url: "/api/health" });
    const missingAsset = await app.inject({ method: "GET", url: "/assets/missing.js" });

    expect(apiResponse.statusCode).toBe(200);
    expect(apiResponse.json()).toEqual({ ok: true });
    expect(missingAsset.statusCode).toBe(404);
    expect(missingAsset.body).not.toContain('<div id="root"></div>');
  });
});
