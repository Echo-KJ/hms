const SAFE_STATIC_NEXT_PATHS = new Set<string>([
  "/dashboard",
  "/onboarding",
  "/auth/reset-password",
  "/staff",
  "/settings",
  "/audit-logs",
  "/rooms",
  "/rooms/types",
  "/reservations",
  "/reservations/new",
  "/reservations/availability",
  "/reservations/register",
]);

export const INVITE_NEXT_PATH_REGEX = /^\/invite\/[A-Za-z0-9_-]{43}$/;
export const RESERVATION_DETAIL_NEXT_PATH_REGEX =
  /^\/reservations\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Sanitizes an untrusted "next" redirect target to an explicit allowlist
 * of safe internal paths, reservation detail UUID paths, and single-use invite links (/invite/<43-char>).
 */
export function sanitizeNextPath(
  nextParam: string | null | undefined
): string | null {
  if (!nextParam || typeof nextParam !== "string") {
    return null;
  }
  if (SAFE_STATIC_NEXT_PATHS.has(nextParam)) {
    return nextParam;
  }
  if (INVITE_NEXT_PATH_REGEX.test(nextParam)) {
    return nextParam;
  }
  if (RESERVATION_DETAIL_NEXT_PATH_REGEX.test(nextParam)) {
    return nextParam;
  }
  return null;
}
