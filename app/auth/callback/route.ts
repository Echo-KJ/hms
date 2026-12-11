import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import {
  clearActiveTenantCookies,
  readActiveTenantCookies,
  setActiveTenantCookies,
} from "@/lib/auth/cookies";
import { classifyCallbackError } from "@/lib/auth/errors";
import { fetchResolvedTenantForUser } from "@/lib/auth/tenant-context";
import { createSupabaseServerClient } from "@/lib/supabase/server";

function sanitizeNextPath(nextParam: string | null): string | null {
  if (!nextParam) return null;
  if (!nextParam.startsWith("/") || nextParam.startsWith("//")) {
    return null;
  }
  return nextParam;
}

function redirectWithCallbackError(
  origin: string,
  params: {
    error?: string | null;
    errorCode?: string | null;
    errorDescription?: string | null;
    status?: number;
  }
) {
  const classified = classifyCallbackError(params);
  const errUrl = new URL("/auth/sign-in", origin);
  errUrl.searchParams.set("error_code", classified.kind);
  errUrl.searchParams.set("error", classified.message);
  return NextResponse.redirect(errUrl);
}

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const queryError = searchParams.get("error");
  const queryErrorCode = searchParams.get("error_code");
  const queryErrorDescription = searchParams.get("error_description");

  if (queryError || queryErrorCode) {
    return redirectWithCallbackError(origin, {
      error: queryError,
      errorCode: queryErrorCode,
      errorDescription: queryErrorDescription,
    });
  }

  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  const nextPath = sanitizeNextPath(searchParams.get("next"));

  const supabase = await createSupabaseServerClient();

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      return redirectWithCallbackError(origin, {
        errorCode: error.code,
        errorDescription: error.message,
        status: error.status,
      });
    }
  } else if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type,
    });
    if (error) {
      return redirectWithCallbackError(origin, {
        errorCode: error.code,
        errorDescription: error.message,
        status: error.status,
      });
    }
  } else {
    const errUrl = new URL("/auth/sign-in", origin);
    errUrl.searchParams.set("error", "Missing confirmation token.");
    return NextResponse.redirect(errUrl);
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.redirect(new URL("/auth/sign-in", origin));
  }

  if (nextPath === "/auth/reset-password" || type === "recovery") {
    return NextResponse.redirect(new URL("/auth/reset-password", origin));
  }

  const cookiesState = await readActiveTenantCookies();
  const tenant = await fetchResolvedTenantForUser(
    user.id,
    cookiesState.orgId,
    cookiesState.propertyId
  );

  if (!tenant) {
    await clearActiveTenantCookies();
    return NextResponse.redirect(new URL("/onboarding", origin));
  }

  await setActiveTenantCookies(
    tenant.activeOrg.id,
    tenant.activeProperty?.id ?? null
  );
  return NextResponse.redirect(new URL("/dashboard", origin));
}
