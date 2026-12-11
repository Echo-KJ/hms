"use server";

import { redirect } from "next/navigation";
import {
  clearActiveTenantCookies,
  readActiveTenantCookies,
  setActiveTenantCookies,
} from "@/lib/auth/cookies";
import { formatAuthEmailError } from "@/lib/auth/errors";
import { sanitizeNextPath } from "@/lib/auth/next-path";
import { getRequestOrigin } from "@/lib/auth/origin";
import { fetchResolvedTenantForUser } from "@/lib/auth/tenant-context";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  forgotPasswordSchema,
  resetPasswordSchema,
  signInSchema,
  signUpSchema,
  toFieldErrors,
  type FieldErrors,
} from "@/lib/validation/auth";

export interface AuthActionState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: FieldErrors;
}

export async function signUpAction(
  _prevState: AuthActionState,
  formData: FormData
): Promise<AuthActionState> {
  const parsed = signUpSchema.safeParse({
    fullName: formData.get("fullName"),
    email: formData.get("email"),
    password: formData.get("password"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const supabase = await createSupabaseServerClient();
  const origin = await getRequestOrigin();
  const nextPath = sanitizeNextPath(formData.get("next")?.toString());
  const callbackNext = nextPath ?? "/onboarding";

  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      data: {
        full_name: parsed.data.fullName,
      },
      emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent(callbackNext)}`,
    },
  });

  if (error) {
    return {
      status: "error",
      message: formatAuthEmailError(error),
    };
  }

  // If Supabase auto-confirmed (not expected when Confirm email is ON), route appropriately
  if (data.session && data.user?.email_confirmed_at) {
    if (nextPath && nextPath.startsWith("/invite/")) {
      redirect(nextPath);
    }
    const tenant = await fetchResolvedTenantForUser(data.user.id);
    if (tenant) {
      await setActiveTenantCookies(
        tenant.activeOrg.id,
        tenant.activeProperty?.id ?? null
      );
      redirect(nextPath === "/staff" ? "/staff" : "/dashboard");
    }
    await clearActiveTenantCookies();
    redirect("/onboarding");
  }

  return {
    status: "success",
    message:
      "Account created. Please check your inbox and confirm your email address before signing in.",
  };
}

export async function signInAction(
  _prevState: AuthActionState,
  formData: FormData
): Promise<AuthActionState> {
  const parsed = signInSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error || !data.user) {
    return {
      status: "error",
      message: error?.message ?? "Invalid email or password.",
    };
  }

  const nextPath = sanitizeNextPath(formData.get("next")?.toString());
  if (nextPath && nextPath.startsWith("/invite/")) {
    redirect(nextPath);
  }

  const cookiesState = await readActiveTenantCookies();
  const tenant = await fetchResolvedTenantForUser(
    data.user.id,
    cookiesState.orgId,
    cookiesState.propertyId
  );

  if (!tenant) {
    await clearActiveTenantCookies();
    redirect("/onboarding");
  }

  await setActiveTenantCookies(
    tenant.activeOrg.id,
    tenant.activeProperty?.id ?? null
  );
  redirect(nextPath === "/staff" ? "/staff" : "/dashboard");
}

export async function forgotPasswordAction(
  _prevState: AuthActionState,
  formData: FormData
): Promise<AuthActionState> {
  const parsed = forgotPasswordSchema.safeParse({
    email: formData.get("email"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please enter a valid email address.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const supabase = await createSupabaseServerClient();
  const origin = await getRequestOrigin();

  const { error } = await supabase.auth.resetPasswordForEmail(
    parsed.data.email,
    {
      redirectTo: `${origin}/auth/callback?next=/auth/reset-password`,
    }
  );

  if (error) {
    return {
      status: "error",
      message: formatAuthEmailError(error),
    };
  }

  return {
    status: "success",
    message:
      "If an account exists for that email, a password reset link has been sent.",
  };
}

export async function resetPasswordAction(
  _prevState: AuthActionState,
  formData: FormData
): Promise<AuthActionState> {
  const parsed = resetPasswordSchema.safeParse({
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      status: "error",
      message:
        "Your reset session is missing or expired. Please request a new password reset link.",
    };
  }

  const { error } = await supabase.auth.updateUser({
    password: parsed.data.password,
  });

  if (error) {
    return {
      status: "error",
      message: formatAuthEmailError(error),
    };
  }

  const cookiesState = await readActiveTenantCookies();
  const tenant = await fetchResolvedTenantForUser(
    user.id,
    cookiesState.orgId,
    cookiesState.propertyId
  );

  if (!tenant) {
    await clearActiveTenantCookies();
    redirect("/onboarding");
  }

  await setActiveTenantCookies(
    tenant.activeOrg.id,
    tenant.activeProperty?.id ?? null
  );
  redirect("/dashboard");
}

export async function resendConfirmationAction(
  _prevState: AuthActionState,
  formData: FormData
): Promise<AuthActionState> {
  const parsed = forgotPasswordSchema.safeParse({
    email: formData.get("email"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please enter a valid email address.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const supabase = await createSupabaseServerClient();
  const origin = await getRequestOrigin();
  const nextPath = sanitizeNextPath(formData.get("next")?.toString());
  const callbackNext = nextPath ?? "/onboarding";

  const { error } = await supabase.auth.resend({
    type: "signup",
    email: parsed.data.email,
    options: {
      emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent(callbackNext)}`,
    },
  });

  if (error) {
    return {
      status: "error",
      message: formatAuthEmailError(error),
    };
  }

  return {
    status: "success",
    message: "Confirmation email sent. Please check your inbox.",
  };
}

export async function signOutAction(formData?: FormData) {
  const supabase = await createSupabaseServerClient();
  try {
    const { error } = await supabase.auth.signOut();
    if (error) {
      await supabase.auth.signOut({ scope: "local" });
    }
  } catch {
    // Ignore errors when session is already invalidated (e.g. signed out in another tab)
    try {
      await supabase.auth.signOut({ scope: "local" });
    } catch {
      // Proceed to clear tenant cookies and redirect
    }
  }
  await clearActiveTenantCookies();
  const nextRaw =
    formData && typeof formData.get === "function"
      ? formData.get("next")?.toString()
      : null;
  const safeNext = sanitizeNextPath(nextRaw);
  if (safeNext && safeNext.startsWith("/invite/")) {
    redirect(`/auth/sign-in?next=${encodeURIComponent(safeNext)}`);
  }
  redirect("/auth/sign-in");
}
