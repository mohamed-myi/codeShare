import type { ProblemDetail, PublicProblemDetail } from "@codeshare/shared";

/**
 * The detail as it may leave the server: the solution text becomes `hasSolution` (R-21).
 * Server code that needs the text keeps the full detail.
 */
export function toPublicProblemDetail(detail: ProblemDetail): PublicProblemDetail {
  const { solution, ...rest } = detail;
  return { ...rest, hasSolution: Boolean(solution) };
}
