"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { setActiveTenantCookies } from "@/lib/auth/cookies";
import { fetchResolvedTenantForUser } from "@/lib/auth/tenant-context";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { acceptInvitationSchema } from "@/lib/validation/staff";

export interface AcceptInviteActionState {
  status: "idle" | "error";
  message?: string;
}

interface AcceptInvitationRow {
  out_org_id: string | null;
  out_property_id: string | null;
}

function mapAcceptInvitationError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes("expired")) {
    return "This invitation link has expired. Ask an administrator for a new invite.";
  }
  if (lower.includes("already been used")) {
    return "This invitation has already been accepted.";
  }
  if (lower.includes("does not match signed-in user")) {
    return "This invitation belongs to a different email address than your signed-in account.";
  }
  if (lower.includes("email must be confirmed")) {
    return "Please confirm your email address before accepting this invitation.";
  }
  return "This invitation link is invalid or has been revoked.";
}

export async function acceptInvitationAction(
  _prevState: AcceptInviteActionState,
  formData: FormData
): Promise<AcceptInviteActionState> {
  const parsed = acceptInvitationSchema.safeParse({
    token: formData.get("token"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "This invitation link is invalid.",
    };
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect(`/auth/sign-in?next=${encodeURIComponent(`/invite/${parsed.data.token}`)}`);
  }

  const { data, error } = await supabase.rpc("accept_invitation", {
    _token: parsed.data.token,
  });

  if (error) {
    return {
      status: "error",
      message: mapAcceptInvitationError(error.message),
    };
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | AcceptInvitationRow
    | null
    | undefined;

  if (!row?.out_org_id) {
    return {
      status: "error",
      message: "Invitation acceptance did not return an active organization.",
    };
  }

  const tenant = await fetchResolvedTenantForUser(
    user.id,
    row.out_org_id,
    row.out_property_id
  );

  if (tenant) {
    await setActiveTenantCookies(
      tenant.activeOrg.id,
      tenant.activeProperty?.id ?? null
    );
  } else {
    await setActiveTenantCookies(row.out_org_id, row.out_property_id ?? null);
  }

  revalidatePath("/dashboard");
  revalidatePath("/staff");
  redirect("/dashboard");
}
