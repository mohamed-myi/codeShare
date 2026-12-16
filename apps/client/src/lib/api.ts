import type {
  AccessSessionResponse,
  ProblemListItem,
  RoomInfoResponse,
  RoomMode,
  StatusResponse,
} from "@codeshare/shared";
import { CLIENT_LOG_EVENTS, formatRetryAfter, statusResponseSchema } from "@codeshare/shared";
import { AccessRequiredError, notifyAccessRequired, RateLimitedError } from "./accessEvents.ts";
import { getBrowserLogger } from "./logger.ts";

const BASE = "/api";
const logger = getBrowserLogger();

async function rateLimitError(response: Response) {
  const payload: unknown = await response.json().catch(() => null);
  const text =
    payload &&
    typeof payload === "object" &&
    "error" in payload &&
    typeof payload.error === "string"
      ? payload.error.trim()
      : "";
  if (
    text === "Invite session limit reached." ||
    /^Too many attempts\. Try again in \d+ minutes?\.$/.test(text)
  )
    return new RateLimitedError(text);
  const wait = formatRetryAfter(Number(response.headers.get("retry-after")));
  return new RateLimitedError(`Too many attempts. ${wait}`);
}

async function parseJsonResponse<T>(
  requestPath: string,
  response: Response,
  failureMessage: string,
): Promise<T> {
  if (response.ok) {
    return response.json() as Promise<T>;
  }

  const requestId = response.headers.get("x-request-id") ?? undefined;
  await logger.error({
    event: CLIENT_LOG_EVENTS.CLIENT_API_REQUEST_FAILED,
    requestId,
    context: {
      request_path: requestPath,
      status_code: response.status,
    },
    error: new Error(`Request failed with status ${response.status}`),
  });
  if (
    response.status === 401 &&
    !requestPath.startsWith("/api/access/") &&
    requestPath !== "/api/status"
  ) {
    notifyAccessRequired();
    throw new AccessRequiredError("Access required.");
  }
  if (response.status === 429) throw await rateLimitError(response);
  throw new Error(`${failureMessage}: ${response.status}`);
}

export async function fetchProblems(filters?: {
  category?: string;
  difficulty?: string;
}): Promise<ProblemListItem[]> {
  const params = new URLSearchParams();
  if (filters?.category) params.set("category", filters.category);
  if (filters?.difficulty) params.set("difficulty", filters.difficulty);

  const url = `${BASE}/problems${params.toString() ? `?${params}` : ""}`;
  const res = await fetch(url, { credentials: "include" });
  const data = await parseJsonResponse<{ problems: ProblemListItem[] }>(
    url,
    res,
    "Failed to fetch problems",
  );
  return data.problems;
}

export async function fetchStatus(): Promise<StatusResponse> {
  const url = "/api/status";
  const res = await fetch(url);
  const data = await parseJsonResponse<unknown>(url, res, "Failed to fetch status");
  return statusResponseSchema.parse(data);
}

export async function createRoom(
  mode: RoomMode,
  displayName: string,
): Promise<{ roomCode: string }> {
  const res = await fetch(`${BASE}/rooms`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode, displayName }),
  });
  return parseJsonResponse<{ roomCode: string }>(`${BASE}/rooms`, res, "Failed to create room");
}

export async function checkRoom(roomCode: string, signal?: AbortSignal): Promise<RoomInfoResponse> {
  const res = await fetch(`${BASE}/rooms/${encodeURIComponent(roomCode)}`, {
    credentials: "include",
    signal,
  });
  return parseJsonResponse<RoomInfoResponse>(
    `${BASE}/rooms/${encodeURIComponent(roomCode)}`,
    res,
    "Failed to check room",
  );
}

export async function fetchAccessSession(): Promise<AccessSessionResponse> {
  const res = await fetch(`${BASE}/access/session`, { credentials: "include" });
  return parseJsonResponse<AccessSessionResponse>(
    `${BASE}/access/session`,
    res,
    "Failed to check access session",
  );
}

export async function loginWithInviteCode(code: string): Promise<AccessSessionResponse> {
  const res = await fetch(`${BASE}/access/login`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });

  if (res.ok) {
    return res.json() as Promise<AccessSessionResponse>;
  }

  if (res.status === 429) throw await rateLimitError(res);
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  throw new Error(body?.error ?? "Invalid invite code.");
}
