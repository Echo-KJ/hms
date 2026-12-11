import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { signOutAction } from "@/app/auth/actions";
import {
  StaffManagement,
  type PendingInviteRowView,
  type StaffMemberRowView,
} from "@/components/staff/staff-management";
import type { StaffRole } from "@/lib/auth/membership";
import { getTenantContext } from "@/lib/auth/tenant-context";
import { formatTimestampInTimezone } from "@/lib/dates/format";
import {
  canRevokeInvitation,
  canToggleMemberActive,
  canViewStaffPage,
  getEditableRolesForMember,
  getInvitableRoles,
  STAFF_ROLE_LABELS,
} from "@/lib/staff/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

interface RawStaffRow {
  id: string;
  org_id: string;
  property_id: string | null;
  user_id: string;
  role: string;
  is_active: boolean;
  created_at: string;
  profiles:
    | { id: string; full_name: string | null; email: string }
    | Array<{ id: string; full_name: string | null; email: string }>
    | null;
  properties:
    | { id: string; name: string; code: string }
    | Array<{ id: string; name: string; code: string }>
    | null;
}

interface RawInvitationRow {
  id: string;
  org_id: string;
  property_id: string | null;
  email: string;
  role: string;
  invited_by: string | null;
  expires_at: string;
  created_at: string;
  properties:
    | { id: string; name: string; code: string }
    | Array<{ id: string; name: string; code: string }>
    | null;
  profiles:
    | { full_name: string | null; email: string }
    | Array<{ full_name: string | null; email: string }>
    | null;
}

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

async function loadStaffWorkspaceData(params: {
  orgId: string;
  userId: string;
  activeRole: StaffRole;
  accessibleProperties: Array<{ id: string; name: string; code: string }>;
  displayTimezone: string;
}) {
  const { orgId, userId, activeRole, accessibleProperties, displayTimezone } =
    params;
  const supabase = await createSupabaseServerClient();

  const { data: actorMemberships } = await supabase
    .from("staff_memberships")
    .select("property_id, role")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .eq("is_active", true);

  const managedPropertyIds = (actorMemberships ?? [])
    .filter((m) => m.role === "property_manager" && Boolean(m.property_id))
    .map((m) => m.property_id as string);

  const [{ data: rawMembers }, { data: rawInvites }] = await Promise.all([
    supabase
      .from("staff_memberships")
      .select(
        "id, org_id, property_id, user_id, role, is_active, created_at, profiles ( id, full_name, email ), properties ( id, name, code )"
      )
      .eq("org_id", orgId)
      .order("created_at", { ascending: true }),
    supabase
      .from("staff_invitations")
      .select(
        "id, org_id, property_id, email, role, invited_by, expires_at, created_at, properties ( id, name, code ), profiles!staff_invitations_invited_by_fkey ( full_name, email )"
      )
      .eq("org_id", orgId)
      .is("accepted_at", null)
      .order("created_at", { ascending: false }),
  ]);

  const members: StaffMemberRowView[] = (
    (rawMembers ?? []) as unknown as RawStaffRow[]
  ).map((row) => {
    const profile = unwrapSingle(row.profiles);
    const property = unwrapSingle(row.properties);
    const role = row.role as StaffRole;
    const isSelf = row.user_id === userId;
    const target = {
      user_id: row.user_id,
      role,
      property_id: row.property_id,
    };

    return {
      membershipId: row.id,
      userId: row.user_id,
      fullName: profile?.full_name?.trim() || profile?.email || "Team member",
      email: profile?.email ?? "",
      role,
      propertyLabel: property
        ? `${property.name} (${property.code})`
        : "Organization-wide",
      isActive: row.is_active,
      isSelf,
      editableRoles: getEditableRolesForMember(
        activeRole,
        userId,
        managedPropertyIds,
        target
      ),
      canToggleActive: canToggleMemberActive(
        activeRole,
        userId,
        managedPropertyIds,
        target
      ),
      createdAtDisplay: formatTimestampInTimezone(row.created_at, displayTimezone),
    };
  });

  const nowMs = Date.now();
  const invitations: PendingInviteRowView[] = (
    (rawInvites ?? []) as unknown as RawInvitationRow[]
  ).map((row) => {
    const property = unwrapSingle(row.properties);
    const inviter = unwrapSingle(row.profiles);
    const role = row.role as StaffRole;

    return {
      id: row.id,
      email: row.email,
      role,
      propertyLabel: property
        ? `${property.name} (${property.code})`
        : "Organization-wide",
      invitedByLabel: inviter?.full_name?.trim() || inviter?.email || "Staff",
      expiresAtDisplay: formatTimestampInTimezone(row.expires_at, displayTimezone),
      createdAtDisplay: formatTimestampInTimezone(row.created_at, displayTimezone),
      isExpired: new Date(row.expires_at).getTime() <= nowMs,
      canRevoke: canRevokeInvitation(activeRole, managedPropertyIds, {
        role,
        property_id: row.property_id,
      }),
    };
  });

  const assignableProperties =
    activeRole === "property_manager"
      ? accessibleProperties
          .filter((p) => managedPropertyIds.includes(p.id))
          .map((p) => ({ id: p.id, name: p.name, code: p.code }))
      : accessibleProperties.map((p) => ({ id: p.id, name: p.name, code: p.code }));

  return { members, invitations, assignableProperties };
}

async function StaffContent() {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in?next=%2Fstaff");
  }

  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }

  const { user, tenant } = ctx;
  const { activeOrg, activeProperty, activeRole, accessibleProperties } = tenant;

  if (!canViewStaffPage(activeRole)) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16">
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-8 shadow-xs">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Hotel HMS
          </p>
          <h1 className="text-xl font-semibold text-slate-900">Access restricted</h1>
          <p className="text-sm text-slate-600">
            Your current role ({STAFF_ROLE_LABELS[activeRole]}) does not have
            permission to view or manage staff and invitations.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Link
              href="/dashboard"
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Back to dashboard
            </Link>
            <form action={signOutAction}>
              <button
                type="submit"
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Sign out
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  const displayTimezone = activeProperty?.timezone ?? "UTC";
  const { members, invitations, assignableProperties } =
    await loadStaffWorkspaceData({
      orgId: activeOrg.id,
      userId: user.id,
      activeRole,
      accessibleProperties,
      displayTimezone,
    });

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            {activeOrg.name} &middot; Staff Management
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            Staff &amp; Invitations
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Signed in as <span className="font-medium text-slate-900">{user.email}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/dashboard"
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Dashboard
          </Link>
          <form action={signOutAction}>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Sign out
            </button>
          </form>
        </div>
      </header>

      <StaffManagement
        orgName={activeOrg.name}
        actorRole={activeRole}
        displayTimezone={displayTimezone}
        invitableRoles={getInvitableRoles(activeRole)}
        assignableProperties={assignableProperties}
        members={members}
        invitations={invitations}
      />
    </div>
  );
}

export default function StaffPage() {
  return (
    <main className="min-h-screen bg-slate-50">
      <Suspense
        fallback={
          <div className="mx-auto max-w-5xl px-4 py-10">
            <p className="text-sm text-slate-500">Loading staff workspace...</p>
          </div>
        }
      >
        <StaffContent />
      </Suspense>
    </main>
  );
}
