import "server-only";
import type { User } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { readActiveTenantCookies } from "./cookies";
import {
  resolveActiveMembership,
  type MembershipRecord,
  type OrgSummary,
  type PropertySummary,
  type ResolvedTenant,
  type StaffRole,
} from "./membership";

export type TenantContextResult =
  | { status: "unauthenticated" }
  | { status: "no_membership"; user: User }
  | { status: "ready"; user: User; tenant: ResolvedTenant };

interface RawMembershipRow {
  id: string;
  org_id: string;
  property_id: string | null;
  role: string;
  is_active: boolean;
  organizations: OrgSummary | OrgSummary[] | null;
}

export async function fetchResolvedTenantForUser(
  userId: string,
  requestedOrgId?: string | null,
  requestedPropertyId?: string | null
): Promise<ResolvedTenant | null> {
  const supabase = await createSupabaseServerClient();

  const { data: rawMemberships, error: memError } = await supabase
    .from("staff_memberships")
    .select(
      "id, org_id, property_id, role, is_active, organizations ( id, name, slug )"
    )
    .eq("user_id", userId)
    .eq("is_active", true);

  if (memError || !rawMemberships || rawMemberships.length === 0) {
    return null;
  }

  const memberships: MembershipRecord[] = [];
  for (const row of rawMemberships as unknown as RawMembershipRow[]) {
    const org = Array.isArray(row.organizations)
      ? row.organizations[0]
      : row.organizations;
    if (!org) continue;
    memberships.push({
      id: row.id,
      org_id: row.org_id,
      property_id: row.property_id,
      role: row.role as StaffRole,
      is_active: row.is_active,
      organization: org,
    });
  }

  if (memberships.length === 0) {
    return null;
  }

  const orgIds = Array.from(new Set(memberships.map((m) => m.org_id)));
  const { data: properties } = await supabase
    .from("properties")
    .select("id, org_id, name, code, timezone, currency_code, is_active")
    .in("org_id", orgIds)
    .eq("is_active", true);

  return resolveActiveMembership(
    memberships,
    (properties ?? []) as PropertySummary[],
    requestedOrgId,
    requestedPropertyId
  );
}

export async function getTenantContext(): Promise<TenantContextResult> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { status: "unauthenticated" };
  }

  const { orgId, propertyId } = await readActiveTenantCookies();
  const tenant = await fetchResolvedTenantForUser(user.id, orgId, propertyId);

  if (!tenant) {
    return { status: "no_membership", user };
  }

  return { status: "ready", user, tenant };
}
