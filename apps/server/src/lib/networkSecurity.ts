function normalizeIp(ip: string | undefined): string | null {
  if (!ip) {
    return null;
  }

  return ip.startsWith("::ffff:") ? ip.slice(7) : ip;
}

export function isOriginAllowed(options: {
  origin: string | undefined;
  allowedOrigins: readonly string[];
  host?: string | string[];
  forwardedProto?: string | string[];
}): boolean {
  const sameOrigin = resolveSameOrigin({
    host: firstHeaderValue(options.host),
    forwardedProto: firstForwardedProto(options.forwardedProto),
  });

  if (!options.origin) {
    // Browsers omit the Origin header only on same-origin GETs (e.g. Socket.io's
    // initial polling request when the client is served by this server), while
    // cross-site browser requests always carry one. Stay default-deny by
    // requiring the request's own origin to be allow-listed.
    return sameOrigin !== null && options.allowedOrigins.includes(sameOrigin);
  }

  if (options.allowedOrigins.includes(options.origin)) {
    return true;
  }

  return sameOrigin === options.origin;
}

function resolveSameOrigin(options: { host?: string; forwardedProto?: string }): string | null {
  if (!options.host) {
    return null;
  }

  // Direct connections reach the server over plain HTTP; TLS terminates at a
  // proxy that sets x-forwarded-proto.
  const proto = options.forwardedProto ?? "http";
  if (proto !== "http" && proto !== "https") {
    return null;
  }

  return `${proto}://${options.host}`;
}

function firstHeaderValue(header: string | string[] | undefined): string | undefined {
  if (Array.isArray(header)) {
    return header[0];
  }

  return header;
}

function firstForwardedProto(header: string | string[] | undefined): string | undefined {
  return firstHeaderValue(header)?.split(",")[0]?.trim().toLowerCase();
}

export function extractClientIp(opts: {
  remoteAddress?: string;
  forwardedForHeader?: string | string[];
  trustedProxyIps: readonly string[];
}): string {
  const remoteAddress = normalizeIp(opts.remoteAddress);
  const trustedProxyIps = new Set(
    opts.trustedProxyIps.map((ip) => normalizeIp(ip)).filter(Boolean),
  );

  if (remoteAddress && trustedProxyIps.has(remoteAddress)) {
    const header = Array.isArray(opts.forwardedForHeader)
      ? opts.forwardedForHeader[0]
      : opts.forwardedForHeader;
    const forwardedIp = header?.split(",")[0]?.trim();
    if (forwardedIp) {
      return forwardedIp;
    }
  }

  return remoteAddress ?? "unknown";
}
