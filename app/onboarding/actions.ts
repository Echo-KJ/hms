"use server";

import { redirect } from "next/navigation";
import { setActiveTenantCookies } from "@/lib/auth/cookies";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { FieldErrors } from "@/lib/validation/auth";
import { toFieldErrors } from "@/lib/validation/auth";
import { onboardingSchema } from "@/lib/validation/onboarding";

export interface OnboardingActionState {
  status: "idle" | "error";
  message?: string;
  fieldErrors?: FieldErrors;
}

export async function createOrganizationAction(
  _prevState: OnboardingActionState,
  formData: FormData
): Promise<OnboardingActionState> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/auth/sign-in");
  }

  if (!user.email_confirmed_at) {
    return {
      status: "error",
      message:
        "Please confirm your email address before creating an organization.",
    };
  }

  const parsed = onboardingSchema.safeParse({
    orgName: formData.get("orgName"),
    orgSlug: formData.get("orgSlug"),
    propertyName: formData.get("propertyName"),
    propertyCode: formData.get("propertyCode"),
    timezone: formData.get("timezone"),
    currencyCode: formData.get("currencyCode"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const { data, error } = await supabase.rpc("create_org_with_owner", {
    _org_name: parsed.data.orgName,
    _org_slug: parsed.data.orgSlug,
    _property_name: parsed.data.propertyName,
    _property_code: parsed.data.propertyCode,
    _timezone: parsed.data.timezone,
    _currency_code: parsed.data.currencyCode,
  });

  if (error) {
    if (error.code === "23505") {
      return {
        status: "error",
        message: "That organization slug is already taken.",
        fieldErrors: {
          orgSlug: ["This organization slug is already in use."],
        },
      };
    }

    return {
      status: "error",
      message: error.message,
    };
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.out_org_id || !row?.out_property_id) {
    return {
      status: "error",
      message: "Organization creation did not return valid identifiers.",
    };
  }

  await setActiveTenantCookies(row.out_org_id, row.out_property_id);
  redirect("/dashboard");
}
