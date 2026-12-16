"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { readActiveTenantCookies } from "@/lib/auth/cookies";
import { fetchResolvedTenantForUser } from "@/lib/auth/tenant-context";
import {
  canTogglePropertyActive,
  canViewSettingsPage,
} from "@/lib/staff/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { toFieldErrors, type FieldErrors } from "@/lib/validation/auth";
import {
  hotelSettingsSchema,
  propertyProfileSchema,
  togglePropertyActiveSchema,
} from "@/lib/validation/settings";

export interface SettingsActionState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: FieldErrors;
}

const CONCURRENCY_CONFLICT_MESSAGE =
  "Someone else changed this record since you loaded the page. Please reload and try again.";

function mapSettingsDbError(
  error: { code?: string; message?: string },
  fallback: string
): string {
  const msg = error.message ?? "";
  if (/last active property/i.test(msg)) {
    return "Cannot deactivate the last active property of your organization.";
  }
  if (/only an organization owner or org_admin/i.test(msg)) {
    return "Only an organization owner or org_admin can change property active status.";
  }
  if (error.code === "42501") {
    return "You do not have permission to update this field.";
  }
  if (error.code === "23514") {
    return "One or more values failed database format or length rules.";
  }
  return fallback;
}

async function requireSettingsActor() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/auth/sign-in");
  }

  const { orgId, propertyId } = await readActiveTenantCookies();
  const tenant = await fetchResolvedTenantForUser(user.id, orgId, propertyId);

  if (!tenant) {
    redirect("/onboarding");
  }

  const { data: orgMemberships } = await supabase
    .from("staff_memberships")
    .select("property_id, role")
    .eq("org_id", tenant.activeOrg.id)
    .eq("user_id", user.id)
    .eq("is_active", true);

  const managedPropertyIds = (orgMemberships ?? [])
    .filter((m) => m.role === "property_manager" && Boolean(m.property_id))
    .map((m) => m.property_id as string);

  return { supabase, user, tenant, managedPropertyIds };
}

function actorCanEditProperty(
  activeRole: string,
  managedPropertyIds: readonly string[],
  propertyId: string
): boolean {
  if (activeRole === "owner" || activeRole === "org_admin") {
    return true;
  }
  if (activeRole === "property_manager") {
    return managedPropertyIds.includes(propertyId);
  }
  return false;
}

export async function updateHotelSettingsAction(
  _prevState: SettingsActionState,
  formData: FormData
): Promise<SettingsActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireSettingsActor();

  if (!canViewSettingsPage(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to edit hotel settings.",
    };
  }

  const activeProperty = tenant.activeProperty;
  if (!activeProperty) {
    return {
      status: "error",
      message:
        "No active property is selected or your assigned property has been deactivated.",
    };
  }

  if (!actorCanEditProperty(tenant.activeRole, managedPropertyIds, activeProperty.id)) {
    return {
      status: "error",
      message: "You do not have permission to edit settings for this property.",
    };
  }

  const parsed = hotelSettingsSchema.safeParse({
    legalName: formData.get("legalName"),
    gstin: formData.get("gstin"),
    checkInTime: formData.get("checkInTime"),
    checkOutTime: formData.get("checkOutTime"),
    cancellationCutoffHours: formData.get("cancellationCutoffHours"),
    invoicePrefix: formData.get("invoicePrefix"),
    receiptPrefix: formData.get("receiptPrefix"),
    dateFormat: formData.get("dateFormat"),
    stayPolicy: formData.get("stayPolicy"),
    turnaroundMinutes: formData.get("turnaroundMinutes"),
    releaseRoomOnEarlyCheckout: formData.get("releaseRoomOnEarlyCheckout"),
    expectedUpdatedAt: formData.get("expectedUpdatedAt"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted hotel settings fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const d = parsed.data;
  // Send ONLY columns granted for authenticated UPDATE on hotel_settings
  const grantedPayload = {
    legal_name: d.legalName,
    gstin: d.gstin,
    check_in_time: d.checkInTime,
    check_out_time: d.checkOutTime,
    cancellation_cutoff_hours: d.cancellationCutoffHours,
    invoice_prefix: d.invoicePrefix,
    receipt_prefix: d.receiptPrefix,
    date_format: d.dateFormat,
    stay_policy: d.stayPolicy,
    turnaround_minutes: d.turnaroundMinutes,
    release_room_on_early_checkout: d.releaseRoomOnEarlyCheckout,
  };

  if (d.expectedUpdatedAt) {
    const { data: updatedRows, error } = await supabase
      .from("hotel_settings")
      .update(grantedPayload)
      .eq("property_id", activeProperty.id)
      .eq("org_id", tenant.activeOrg.id)
      .eq("updated_at", d.expectedUpdatedAt)
      .select("property_id");

    if (error) {
      return {
        status: "error",
        message: mapSettingsDbError(error, "Could not save hotel settings."),
      };
    }

    if (!updatedRows || updatedRows.length === 0) {
      return {
        status: "error",
        message: CONCURRENCY_CONFLICT_MESSAGE,
      };
    }
  } else {
    const { data: existingRow } = await supabase
      .from("hotel_settings")
      .select("property_id")
      .eq("property_id", activeProperty.id)
      .eq("org_id", tenant.activeOrg.id)
      .maybeSingle();

    if (existingRow) {
      return {
        status: "error",
        message: CONCURRENCY_CONFLICT_MESSAGE,
      };
    }

    const { error: insertErr } = await supabase.from("hotel_settings").insert({
      property_id: activeProperty.id,
      org_id: tenant.activeOrg.id,
      ...grantedPayload,
    });

    if (insertErr) {
      if (insertErr.code === "23505") {
        return {
          status: "error",
          message: CONCURRENCY_CONFLICT_MESSAGE,
        };
      }
      return {
        status: "error",
        message: mapSettingsDbError(insertErr, "Could not create hotel settings."),
      };
    }
  }

  revalidatePath("/settings");
  revalidatePath("/audit-logs");

  return {
    status: "success",
    message: "Hotel settings saved.",
  };
}

export async function updatePropertyProfileAction(
  _prevState: SettingsActionState,
  formData: FormData
): Promise<SettingsActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireSettingsActor();

  if (!canViewSettingsPage(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to edit property details.",
    };
  }

  const activeProperty = tenant.activeProperty;
  if (!activeProperty) {
    return {
      status: "error",
      message:
        "No active property is selected or your assigned property has been deactivated.",
    };
  }

  if (!actorCanEditProperty(tenant.activeRole, managedPropertyIds, activeProperty.id)) {
    return {
      status: "error",
      message: "You do not have permission to edit this property.",
    };
  }

  const parsed = propertyProfileSchema.safeParse({
    name: formData.get("name"),
    addressLine1: formData.get("addressLine1"),
    city: formData.get("city"),
    state: formData.get("state"),
    postalCode: formData.get("postalCode"),
    countryCode: formData.get("countryCode"),
    phone: formData.get("phone"),
    email: formData.get("email"),
    expectedUpdatedAt: formData.get("expectedUpdatedAt"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted property fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const d = parsed.data;
  // Send ONLY columns granted & mutable on properties (never code/timezone/currency_code/is_active)
  const { data: updatedRows, error } = await supabase
    .from("properties")
    .update({
      name: d.name,
      address_line1: d.addressLine1,
      city: d.city,
      state: d.state,
      postal_code: d.postalCode,
      country_code: d.countryCode,
      phone: d.phone,
      email: d.email,
    })
    .eq("id", activeProperty.id)
    .eq("org_id", tenant.activeOrg.id)
    .eq("updated_at", d.expectedUpdatedAt)
    .select("id");

  if (error) {
    return {
      status: "error",
      message: mapSettingsDbError(error, "Could not update property profile."),
    };
  }

  if (!updatedRows || updatedRows.length === 0) {
    return {
      status: "error",
      message: CONCURRENCY_CONFLICT_MESSAGE,
    };
  }

  revalidatePath("/settings");
  revalidatePath("/dashboard");
  revalidatePath("/audit-logs");

  return {
    status: "success",
    message: "Property profile saved.",
  };
}

export async function togglePropertyActiveAction(
  _prevState: SettingsActionState,
  formData: FormData
): Promise<SettingsActionState> {
  const { supabase, tenant } = await requireSettingsActor();

  if (!canTogglePropertyActive(tenant.activeRole)) {
    return {
      status: "error",
      message:
        "Only an organization owner or org_admin can activate or deactivate a property.",
    };
  }

  const parsed = togglePropertyActiveSchema.safeParse({
    propertyId: formData.get("propertyId"),
    nextIsActive: formData.get("nextIsActive"),
    expectedUpdatedAt: formData.get("expectedUpdatedAt"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Invalid property status update request.",
    };
  }

  const { data: updatedRows, error } = await supabase
    .from("properties")
    .update({ is_active: parsed.data.nextIsActive })
    .eq("id", parsed.data.propertyId)
    .eq("org_id", tenant.activeOrg.id)
    .eq("updated_at", parsed.data.expectedUpdatedAt)
    .select("id, is_active");

  if (error) {
    return {
      status: "error",
      message: mapSettingsDbError(error, "Could not change property status."),
    };
  }

  if (!updatedRows || updatedRows.length === 0) {
    return {
      status: "error",
      message: CONCURRENCY_CONFLICT_MESSAGE,
    };
  }

  revalidatePath("/settings");
  revalidatePath("/dashboard");
  revalidatePath("/staff");
  revalidatePath("/audit-logs");

  return {
    status: "success",
    message: parsed.data.nextIsActive
      ? "Property reactivated."
      : "Property deactivated.",
  };
}
