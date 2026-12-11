import { readFile, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

const MIME_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

interface StaticAssetsOptions {
  staticAssetDir?: string;
}

interface AssetLookup {
  filePath: string;
  isFallback: boolean;
}

export function resolveDefaultStaticAssetDir(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../../client/dist");
}

export async function registerStaticAssets(
  app: FastifyInstance,
  options: StaticAssetsOptions,
): Promise<void> {
  if (!options.staticAssetDir || !(await isDirectory(options.staticAssetDir))) {
    return;
  }

  const rootDir = resolve(options.staticAssetDir);
  const indexPath = join(rootDir, "index.html");
  if (!(await isFile(indexPath))) {
    app.log.warn(
      { event: "static_assets_disabled", static_asset_dir: rootDir, reason: "index_missing" },
      "Static asset serving disabled: index.html missing",
    );
    return;
  }

  app.route({
    method: ["GET", "HEAD"],
    url: "/*",
    handler: async (request, reply) => {
      const lookup = await resolveAssetLookup({
        request,
        rootDir,
        indexPath,
      });
      if (!lookup) {
        return reply.callNotFound();
      }

      return sendAsset(reply, lookup);
    },
  });
}

async function resolveAssetLookup(options: {
  request: FastifyRequest;
  rootDir: string;
  indexPath: string;
}): Promise<AssetLookup | null> {
  const pathname = getSafePathname(options.request.url);
  if (!pathname || pathname.startsWith("/api/") || pathname === "/api") {
    return null;
  }

  const requestedFile = resolve(options.rootDir, `.${pathname}`);
  if (!isWithinDirectory(requestedFile, options.rootDir)) {
    return null;
  }

  if (await isFile(requestedFile)) {
    return { filePath: requestedFile, isFallback: false };
  }

  if (pathname.startsWith("/assets/") || extname(pathname)) {
    return null;
  }

  if (!acceptsHtml(options.request.headers.accept)) {
    return null;
  }

  return { filePath: options.indexPath, isFallback: true };
}

async function sendAsset(reply: FastifyReply, lookup: AssetLookup): Promise<FastifyReply> {
  const contentType = MIME_TYPES[extname(lookup.filePath)] ?? "application/octet-stream";
  const cacheControl = lookup.isFallback ? "no-cache" : "public, max-age=31536000, immutable";

  return reply
    .type(contentType)
    .header("cache-control", cacheControl)
    .send(await readFile(lookup.filePath));
}

function getSafePathname(url: string): string | null {
  try {
    return new URL(url, "http://localhost").pathname;
  } catch {
    return null;
  }
}

function acceptsHtml(acceptHeader: string | string[] | undefined): boolean {
  if (!acceptHeader) {
    return true;
  }
  const header = Array.isArray(acceptHeader) ? acceptHeader.join(",") : acceptHeader;
  return header.includes("text/html") || header.includes("*/*");
}

function isWithinDirectory(filePath: string, rootDir: string): boolean {
  const relativePath = relative(rootDir, filePath);
  return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path)
    .then((entry) => entry.isDirectory())
    .catch(() => false);
}

async function isFile(path: string): Promise<boolean> {
  return stat(path)
    .then((entry) => entry.isFile())
    .catch(() => false);
}
