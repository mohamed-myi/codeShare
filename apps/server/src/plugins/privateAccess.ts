import type { FastifyInstance } from "fastify";
import type { Config } from "../config.js";
import type { AccessService } from "../services/AccessService.js";

export function registerPrivateAccessProtection(
  app: FastifyInstance,
  config: Config,
  accessService?: AccessService,
): void {
  if (!config.ENABLE_PRIVATE_ACCESS) {
    return;
  }

  app.addHook("onRequest", async (request, reply) => {
    // Use the matched route pattern: the router decodes the path, so the raw
    // URL can hide an /api/ route behind percent-encoding.
    if (isPublicAccessPath(request.routeOptions.url ?? request.url)) {
      return;
    }

    const validation = await accessService
      ?.validateCookie(request.headers.cookie)
      .catch(() => ({ allowed: false as const, reason: "service_unavailable" }));
    if (validation?.allowed) {
      return;
    }

    request.log.warn(
      {
        event: "private_access_request_rejected",
        route: request.routeOptions.url ?? request.url,
        reason: validation?.reason ?? "service_unavailable",
      },
      "Private access request rejected",
    );
    if (!validation || validation.reason === "service_unavailable")
      return reply.status(503).send({ error: "Unable to verify access." });
    return reply.status(401).send({ error: "Access required." });
  });
}

function isPublicAccessPath(url: string): boolean {
  const pathname = url.split("?")[0] ?? "";

  // Static assets and SPA routes stay public: the client boots and shows its
  // own invite gate, while every data API and WebSocket remains protected.
  // Without this, same-origin deployments would 401 the JS bundle itself and
  // the invite form could never load.
  if (!pathname.startsWith("/api/") && !pathname.startsWith("/ws/")) {
    return true;
  }

  return (
    pathname.startsWith("/api/access/") ||
    pathname === "/api/health" ||
    pathname === "/api/live" ||
    pathname === "/api/ready" ||
    pathname === "/api/status"
  );
}
