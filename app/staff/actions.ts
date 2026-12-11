"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { StaffRole } from "@/lib/auth/membership";
import { readActiveTenantCookies } from "@/lib/auth/cookies";
import { getRequestOrigin } from "@/lib/auth/origin";
import { fetchResolvedTenantForUser } from "@/lib/auth/tenant-context";
import {
  canChangeMemberRole,
  canInviteRole,
  canRevokeInvitation,
  canToggleMemberActive,
} from "@/lib/staff/permissions";
import { computeInviteExpiryIso, generateInviteToken } from "@/lib/staff/tokens";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { toFieldErrors, type FieldErrors } from "@/lib/validation/auth";
import {
  createInvitationSchema,
  revokeInvitationSchema,
  toggleMembershipActiveSchema,
  updateMembershipRoleSchema,
} from "@/lib/validation/staff";

export interface StaffActionState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: FieldErrors;
  inviteLink?: string;
  invitedEmail?: string;
  invitedRole?: StaffRole;
}

const DUPLICATE_PENDING_INVITE_MESSAGE =
  "A pending invitation for this email already exists. Revoke it first.";

function mapStaffDbError(
  error: { code?: string; message?: string },
  operation: "create_invite" | "update_role" | "toggle_active" | "revoke_invite"
): string {
  const msg = error.message ?? "";
  if (/last active owner/i.test(msg)) {
    return operation === "update_role"
      ? "Cannot demote the last active organization owner."
      : "Cannot deactivate the last active organization owner.";
  }
  if (error.code === "23505") {
    return DUPLICATE_PENDING_INVITE_MESSAGE;
  }
  if (error.code === "42501") {
    switch (operation) {
      case "create_invite":
        return "You do not have permission to create an invitation for this role or property.";
      case "update_role":
        return "You do not have permission to update this member's role.";
      case "toggle_active":
        return "You do not have permission to change this member's active status.";
      case "revoke_invite":
        return "You do not have permission to revoke this invitation.";
    }
  }
  switch (operation) {
    case "create_invite":
      return "Could not create invitation. Check role permissions and try again.";
    case "update_role":
      return "Could not update member role.";
    case "toggle_active":
      return "Could not update member access.";
    case "revoke_invite":
      return "Could not revoke invitation.";
  }
}

async function requireStaffActor() {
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

export async function createInvitationAction(
  _prevState: StaffActionState,
  formData: FormData
): Promise<StaffActionState> {
  const { supabase, user, tenant, managedPropertyIds } = await requireStaffActor();

  const parsed = createInvitationSchema.safeParse({
    email: formData.get("email"),
    role: formData.get("role"),
    propertyId: formData.get("propertyId") ?? "",
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const { email, role, propertyId } = parsed.data;

  if (!canInviteRole(tenant.activeRole, managedPropertyIds, role, propertyId)) {
    return {
      status: "error",
      message: "You do not have permission to invite that role or property scope.",
    };
  }

  if (
    propertyId !== null &&
    !tenant.accessibleProperties.some((p) => p.id === propertyId)
  ) {
    return {
      status: "error",
      message: "Selected property is not accessible in the active organization.",
    };
  }

  let pendingQuery = supabase
    .from("staff_invitations")
    .select("id, email, expires_at")
    .eq("org_id", tenant.activeOrg.id)
    .is("accepted_at", null);

  pendingQuery =
    propertyId === null
      ? pendingQuery.is("property_id", null)
      : pendingQuery.eq("property_id", propertyId);

  const { data: pendingRows, error: pendingErr } = await pendingQuery;

  if (pendingErr) {
    return {
      status: "error",
      message: "Could not verify existing invitations. Please try again.",
    };
  }

  const matchingPending = (pendingRows ?? []).find(
    (row) => row.email.toLowerCase() === email
  );

  if (matchingPending) {
    if (new Date(matchingPending.expires_at).getTime() <= Date.now()) {
      const { error: deleteExpiredErr } = await supabase
        .from("staff_invitations")
        .delete()
        .eq("id", matchingPending.id)
        .eq("org_id", tenant.activeOrg.id)
        .is("accepted_at", null);

      if (deleteExpiredErr) {
        return {
          status: "error",
          message:
            "An expired invitation exists for this email and could not be replaced automatically.",
        };
      }
    } else {
      return {
        status: "error",
        message: DUPLICATE_PENDING_INVITE_MESSAGE,
      };
    }
  }

  const { rawToken, tokenHash } = generateInviteToken();
  const expiresAt = computeInviteExpiryIso();

  const { error: insertErr } = await supabase.from("staff_invitations").insert({
    org_id: tenant.activeOrg.id,
    property_id: propertyId,
    email,
    role,
    token_hash: tokenHash,
    invited_by: user.id,
    expires_at: expiresAt,
  });

  if (insertErr) {
    return {
      status: "error",
      message: mapStaffDbError(insertErr, "create_invite"),
    };
  }

  const origin = await getRequestOrigin();
  revalidatePath("/staff");

  return {
    status: "success",
    message:
      "Invitation created. Copy and share this single-use link now — it will not be shown again.",
    inviteLink: `${origin}/invite/${rawToken}`,
    invitedEmail: email,
    invitedRole: role,
  };
}

export async function updateMemberRoleAction(
  _prevState: StaffActionState,
  formData: FormData
): Promise<StaffActionState> {
  const { supabase, user, tenant, managedPropertyIds } = await requireStaffActor();

  const parsed = updateMembershipRoleSchema.safeParse({
    membershipId: formData.get("membershipId"),
    role: formData.get("role"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Invalid role update request.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const { data: target, error: targetErr } = await supabase
    .from("staff_memberships")
    .select("id, org_id, user_id, property_id, role, is_active")
    .eq("id", parsed.data.membershipId)
    .eq("org_id", tenant.activeOrg.id)
    .maybeSingle();

  if (targetErr || !target) {
    return {
      status: "error",
      message: "Staff membership not found in the active organization.",
    };
  }

  if (target.user_id === user.id) {
    return {
      status: "error",
      message: "You cannot change or demote your own role.",
    };
  }

  const typedTarget = {
    user_id: target.user_id,
    role: target.role as StaffRole,
    property_id: target.property_id,
  };

  if (
    !canChangeMemberRole(
      tenant.activeRole,
      user.id,
      managedPropertyIds,
      typedTarget,
      parsed.data.role
    )
  ) {
    return {
      status: "error",
      message: "You do not have permission to assign that role within this scope.",
    };
  }

  if (target.role === parsed.data.role) {
    return {
      status: "success",
      message: "Role is unchanged.",
    };
  }

  const { error: updateErr } = await supabase
    .from("staff_memberships")
    .update({ role: parsed.data.role })
    .eq("id", target.id)
    .eq("org_id", tenant.activeOrg.id);

  if (updateErr) {
    return {
      status: "error",
      message: mapStaffDbError(updateErr, "update_role"),
    };
  }

  revalidatePath("/staff");
  revalidatePath("/dashboard");

  return {
    status: "success",
    message: "Member role updated.",
  };
}

export async function toggleMemberActiveAction(
  _prevState: StaffActionState,
  formData: FormData
): Promise<StaffActionState> {
  const { supabase, user, tenant, managedPropertyIds } = await requireStaffActor();

  const parsed = toggleMembershipActiveSchema.safeParse({
    membershipId: formData.get("membershipId"),
    nextIsActive: formData.get("nextIsActive"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Invalid membership status request.",
    };
  }

  const { data: target, error: targetErr } = await supabase
    .from("staff_memberships")
    .select("id, org_id, user_id, property_id, role, is_active")
    .eq("id", parsed.data.membershipId)
    .eq("org_id", tenant.activeOrg.id)
    .maybeSingle();

  if (targetErr || !target) {
    return {
      status: "error",
      message: "Staff membership not found in the active organization.",
    };
  }

  if (target.user_id === user.id) {
    return {
      status: "error",
      message: "You cannot deactivate or modify your own membership.",
    };
  }

  const typedTarget = {
    user_id: target.user_id,
    role: target.role as StaffRole,
    property_id: target.property_id,
  };

  if (
    !canToggleMemberActive(
      tenant.activeRole,
      user.id,
      managedPropertyIds,
      typedTarget
    )
  ) {
    return {
      status: "error",
      message: "You do not have permission to update this member's access.",
    };
  }

  const { error: updateErr } = await supabase
    .from("staff_memberships")
    .update({ is_active: parsed.data.nextIsActive })
    .eq("id", target.id)
    .eq("org_id", tenant.activeOrg.id);

  if (updateErr) {
    return {
      status: "error",
      message: mapStaffDbError(updateErr, "toggle_active"),
    };
  }

  revalidatePath("/staff");
  revalidatePath("/dashboard");

  return {
    status: "success",
    message: parsed.data.nextIsActive
      ? "Member access reactivated."
      : "Member access deactivated.",
  };
}

export async function revokeInvitationAction(
  _prevState: StaffActionState,
  formData: FormData
): Promise<StaffActionState> {
  const { supabase, tenant, managedPropertyIds } = await requireStaffActor();

  const parsed = revokeInvitationSchema.safeParse({
    invitationId: formData.get("invitationId"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Invalid invitation identifier.",
    };
  }

  const { data: invite, error: inviteErr } = await supabase
    .from("staff_invitations")
    .select("id, org_id, property_id, role, accepted_at")
    .eq("id", parsed.data.invitationId)
    .eq("org_id", tenant.activeOrg.id)
    .is("accepted_at", null)
    .maybeSingle();

  if (inviteErr || !invite) {
    return {
      status: "error",
      message: "Pending invitation not found.",
    };
  }

  if (
    !canRevokeInvitation(tenant.activeRole, managedPropertyIds, {
      role: invite.role as StaffRole,
      property_id: invite.property_id,
    })
  ) {
    return {
      status: "error",
      message: "You do not have permission to revoke this invitation.",
    };
  }

  const { error: deleteErr } = await supabase
    .from("staff_invitations")
    .delete()
    .eq("id", invite.id)
    .eq("org_id", tenant.activeOrg.id)
    .is("accepted_at", null);

  if (deleteErr) {
    return {
      status: "error",
      message: mapStaffDbError(deleteErr, "revoke_invite"),
    };
  }

  revalidatePath("/staff");

  return {
    status: "success",
    message: "Invitation revoked.",
  };
}
