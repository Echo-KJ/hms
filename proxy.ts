import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { sanitizeNextPath } from "@/lib/auth/next-path";
import { getSupabaseEnv } from "@/lib/supabase/env";

const PROTECTED_PREFIXES = [
  "/dashboard",
  "/onboarding",
  "/staff",
  "/settings",
  "/audit-logs",
  "/rooms",
  "/reservations",
];
const AUTH_ENTRY_PATHS = ["/auth/sign-in", "/auth/sign-up", "/auth/forgot-password"];

function applyInviteSecurityHeaders(response: NextResponse) {
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Robots-Tag", "noindex");
}

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({
    request,
  });

  const { url, anonKey } = getSupabaseEnv();

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({
          request,
        });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  // Always validate/refresh auth session via getUser() on the server
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const pathname = request.nextUrl.pathname;
  // Never 307-redirect POST requests (Server Actions via Next-Action header or
  // progressive-enhancement form POSTs); actions authenticate on the server.
  const isGetOrHead = request.method === "GET" || request.method === "HEAD";

  if (
    isGetOrHead &&
    !user &&
    PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  ) {
    const signInUrl = request.nextUrl.clone();
    signInUrl.pathname = "/auth/sign-in";
    signInUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(signInUrl);
  }

  if (
    isGetOrHead &&
    user &&
    AUTH_ENTRY_PATHS.some((path) => pathname === path)
  ) {
    const safeNext = sanitizeNextPath(request.nextUrl.searchParams.get("next"));
    const targetUrl = request.nextUrl.clone();
    targetUrl.pathname =
      safeNext && safeNext.startsWith("/invite/") ? safeNext : "/dashboard";
    targetUrl.search = "";
    const redirectResponse = NextResponse.redirect(targetUrl);
    if (targetUrl.pathname.startsWith("/invite/")) {
      applyInviteSecurityHeaders(redirectResponse);
    }
    return redirectResponse;
  }

  if (pathname.startsWith("/invite/")) {
    applyInviteSecurityHeaders(response);
  }

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
