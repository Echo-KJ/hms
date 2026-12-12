import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { signOutAction } from "@/app/auth/actions";
import { RestrictedNoticeCard } from "@/components/auth/restricted-notice-card";
import {
  AuditLogViewer,
  type AuditActorOption,
  type AuditLogRowView,
  type AuditPropertyOption,
} from "@/components/audit/audit-log-viewer";
import {
  buildAuditKeysetOrFilter,
  extractVisibleActorIds,
  parseAuditCursor,
  redactAuditMetadata,
  zonedDateBoundaryToUtcIso,
  type AuditCursor,
} from "@/lib/audit/query";
import { getTenantContext } from "@/lib/auth/tenant-context";
import { formatTimestampInTimezone } from "@/lib/dates/format";
import { canViewAuditLogsPage, STAFF_ROLE_LABELS } from "@/lib/staff/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const PAGE_SIZE = 25;

const KNOWN_AUDIT_ACTIONS = [
  "organizations.created",
  "organizations.updated",
  "properties.created",
  "properties.updated",
  "hotel_settings.created",
  "hotel_settings.updated",
  "hotel_settings.prefix_changed",
  "staff_memberships.created",
  "staff_memberships.updated",
  "staff_invitations.created",
  "staff_invitations.updated",
  "staff_invitations.deleted",
];

const UUID_CHECK = z.uuid();

interface RawAuditRow {
  id: string;
  org_id: string;
  property_id: string | null;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: unknown;
  created_at: string;
  properties:
    | { name: string; code: string }
    | Array<{ name: string; code: string }>
    | null;
  profiles:
    | { id: string; full_name: string | null; email: string }
    | Array<{ id: string; full_name: string | null; email: string }>
    | null;
}

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

function parseHistoryStack(raw: string | undefined): {
  items: Array<"root" | AuditCursor>;
  valid: boolean;
} {
  if (!raw) return { items: [], valid: true };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > 50) {
      return { items: [], valid: false };
    }
    const items: Array<"root" | AuditCursor> = [];
    for (const entry of parsed) {
      if (entry === "root") {
        items.push("root");
        continue;
      }
      if (
        entry &&
        typeof entry === "object" &&
        typeof entry.createdAt === "string" &&
        typeof entry.id === "string"
      ) {
        const checked = parseAuditCursor(entry.createdAt, entry.id);
        if (checked.status !== "valid") {
          return { items: [], valid: false };
        }
        items.push(checked.cursor);
      } else {
        return { items: [], valid: false };
      }
    }
    return { items, valid: true };
  } catch {
    return { items: [], valid: false };
  }
}

function buildAuditHref(params: {
  from: string;
  to: string;
  actor: string;
  action: string;
  property: string;
  isOrgWideViewer: boolean;
  cursor?: "root" | AuditCursor;
  hist: Array<"root" | AuditCursor>;
}): string {
  const sp = new URLSearchParams();
  if (params.from) sp.set("from", params.from);
  if (params.to) sp.set("to", params.to);
  if (params.actor && params.actor !== "all") sp.set("actor", params.actor);
  if (params.action && params.action !== "all") sp.set("action", params.action);
  if (params.isOrgWideViewer && params.property && params.property !== "all") {
    sp.set("property", params.property);
  }
  if (params.cursor && params.cursor !== "root") {
    sp.set("cursorTs", params.cursor.createdAt);
    sp.set("cursorId", params.cursor.id);
  }
  if (params.hist.length > 0) {
    sp.set("hist", JSON.stringify(params.hist));
  }
  const qs = sp.toString();
  return qs ? `/audit-logs?${qs}` : "/audit-logs";
}

async function AuditLogsContent({
  searchParams,
}: {
  searchParams: Promise<{
    from?: string;
    to?: string;
    actor?: string;
    action?: string;
    property?: string;
    cursorTs?: string;
    cursorId?: string;
    hist?: string;
  }>;
}) {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in?next=%2Faudit-logs");
  }

  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }

  const { user, tenant } = ctx;
  const { activeOrg, activeProperty, activeRole } = tenant;

  if (!canViewAuditLogsPage(activeRole)) {
    return (
      <RestrictedNoticeCard
        eyebrow="Hotel HMS"
        title="Access restricted"
        description={`Your current role (${STAFF_ROLE_LABELS[activeRole]}) does not have permission to view audit logs.`}
      />
    );
  }

  const isOrgWideViewer = activeRole === "owner" || activeRole === "org_admin";

  if (!isOrgWideViewer && !activeProperty) {
    return (
      <RestrictedNoticeCard
        eyebrow={activeOrg.name}
        title="Assigned property is inactive"
        description="No active property is available for your membership in this organization. Contact an organization administrator."
        tone="amber"
      />
    );
  }

  const sp = await searchParams;
  const displayTimezone = activeProperty?.timezone ?? "UTC";

  const rawFrom = sp.from?.trim() ?? "";
  const rawTo = sp.to?.trim() ?? "";
  const fromUtc = rawFrom
    ? zonedDateBoundaryToUtcIso(rawFrom, "start", displayTimezone)
    : null;
  const toUtc = rawTo
    ? zonedDateBoundaryToUtcIso(rawTo, "end", displayTimezone)
    : null;

  let filterWarning: string | null = null;
  if ((rawFrom && !fromUtc) || (rawTo && !toUtc)) {
    filterWarning = "Invalid date filter ignored.";
  } else if (fromUtc && toUtc && fromUtc > toUtc) {
    filterWarning = "From date cannot be later than To date; showing all dates.";
  }

  const actorParam = sp.actor?.trim() ?? "all";
  const validActorFilter =
    actorParam !== "all" && UUID_CHECK.safeParse(actorParam).success
      ? actorParam
      : "all";
  if (actorParam !== "all" && validActorFilter === "all") {
    filterWarning = filterWarning ?? "Invalid actor filter ignored.";
  }

  const actionParam = sp.action?.trim() ?? "all";
  const validActionFilter =
    actionParam !== "all" && /^[a-z0-9._-]{1,80}$/i.test(actionParam)
      ? actionParam
      : "all";

  const propertyParam = sp.property?.trim() ?? "all";
  const validPropertyFilter =
    !isOrgWideViewer
      ? "all"
      : propertyParam === "org"
        ? "org"
        : propertyParam !== "all" && UUID_CHECK.safeParse(propertyParam).success
          ? propertyParam
          : "all";

  const cursorResult = parseAuditCursor(sp.cursorTs, sp.cursorId);
  const historyParsed = parseHistoryStack(sp.hist);

  let cursorWarning: string | null = null;
  if (cursorResult.status === "invalid" || !historyParsed.valid) {
    cursorWarning =
      "Invalid or tampered pagination cursor was ignored; showing the latest events.";
  }

  const activeCursor =
    cursorResult.status === "valid" ? cursorResult.cursor : null;
  const safeHistory = historyParsed.valid ? historyParsed.items : [];

  const supabase = await createSupabaseServerClient();

  let eventsQuery = supabase
    .from("audit_logs")
    .select(
      "id, org_id, property_id, actor_user_id, action, entity_type, entity_id, metadata, created_at, properties ( name, code ), profiles!audit_logs_actor_user_id_fkey ( id, full_name, email )"
    )
    .eq("org_id", activeOrg.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(PAGE_SIZE + 1);

  if (fromUtc && toUtc && fromUtc <= toUtc) {
    eventsQuery = eventsQuery.gte("created_at", fromUtc).lte("created_at", toUtc);
  } else if (fromUtc && !toUtc) {
    eventsQuery = eventsQuery.gte("created_at", fromUtc);
  } else if (toUtc && !fromUtc) {
    eventsQuery = eventsQuery.lte("created_at", toUtc);
  }

  if (validActorFilter !== "all") {
    eventsQuery = eventsQuery.eq("actor_user_id", validActorFilter);
  }
  if (validActionFilter !== "all") {
    eventsQuery = eventsQuery.eq("action", validActionFilter);
  }
  if (isOrgWideViewer) {
    if (validPropertyFilter === "org") {
      eventsQuery = eventsQuery.is("property_id", null);
    } else if (validPropertyFilter !== "all") {
      eventsQuery = eventsQuery.eq("property_id", validPropertyFilter);
    }
  }

  if (activeCursor) {
    eventsQuery = eventsQuery.or(buildAuditKeysetOrFilter(activeCursor));
  }

  // Actor options & action options are derived strictly from rows visible to the caller via RLS
  const [eventsRes, visibleScopeRes, orgPropsRes] = await Promise.all([
    eventsQuery,
    supabase
      .from("audit_logs")
      .select(
        "actor_user_id, action, profiles!audit_logs_actor_user_id_fkey ( id, full_name, email )"
      )
      .eq("org_id", activeOrg.id)
      .order("created_at", { ascending: false })
      .limit(500),
    isOrgWideViewer
      ? supabase
          .from("properties")
          .select("id, name, code, is_active")
          .eq("org_id", activeOrg.id)
          .order("name", { ascending: true })
      : Promise.resolve({ data: null }),
  ]);

  const rawList = (eventsRes.data ?? []) as unknown as RawAuditRow[];
  const hasNextPage = rawList.length > PAGE_SIZE;
  const visibleSlice = hasNextPage ? rawList.slice(0, PAGE_SIZE) : rawList;

  const rows: AuditLogRowView[] = visibleSlice.map((row) => {
    const prop = unwrapSingle(row.properties);
    const actor = unwrapSingle(row.profiles);
    const sanitized = redactAuditMetadata(row.metadata);

    return {
      id: row.id,
      createdAtExact: row.created_at,
      timestampDisplay: formatTimestampInTimezone(row.created_at, displayTimezone),
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      actorLabel: actor?.full_name?.trim() || actor?.email || "System",
      propertyLabel: prop ? `${prop.name} (${prop.code})` : "Organization-wide",
      metadataText: JSON.stringify(sanitized ?? {}, null, 2),
    };
  });

  const lastRow = visibleSlice[visibleSlice.length - 1];
  const nextCursor: AuditCursor | null =
    hasNextPage && lastRow
      ? { createdAt: lastRow.created_at, id: lastRow.id }
      : null;

  const nextHistory: Array<"root" | AuditCursor> = activeCursor
    ? [...safeHistory, activeCursor]
    : ["root"];

  const previousHref =
    activeCursor !== null
      ? buildAuditHref({
          from: rawFrom,
          to: rawTo,
          actor: validActorFilter,
          action: validActionFilter,
          property: validPropertyFilter,
          isOrgWideViewer,
          cursor: safeHistory[safeHistory.length - 1] ?? "root",
          hist: safeHistory.slice(0, -1),
        })
      : null;

  // Build visible actor options strictly from visible rows returned under caller RLS
  const visibleScopeRows = (visibleScopeRes.data ?? []) as unknown as Array<{
    actor_user_id: string | null;
    action: string;
    profiles:
      | { id: string; full_name: string | null; email: string }
      | Array<{ id: string; full_name: string | null; email: string }>
      | null;
  }>;

  const visibleActorIds = extractVisibleActorIds(visibleScopeRows);
  const actorLabelMap = new Map<string, string>();
  for (const r of visibleScopeRows) {
    if (!r.actor_user_id || actorLabelMap.has(r.actor_user_id)) continue;
    const p = unwrapSingle(r.profiles);
    actorLabelMap.set(
      r.actor_user_id,
      p?.full_name?.trim() || p?.email || r.actor_user_id
    );
  }
  const actorOptions: AuditActorOption[] = visibleActorIds.map((id) => ({
    id,
    label: actorLabelMap.get(id) ?? id,
  }));

  const actionSet = new Set<string>(KNOWN_AUDIT_ACTIONS);
  for (const r of visibleScopeRows) {
    actionSet.add(r.action);
  }

  const propertyOptions: AuditPropertyOption[] = (
    (orgPropsRes.data ?? []) as Array<{
      id: string;
      name: string;
      code: string;
      is_active: boolean;
    }>
  ).map((p) => ({
    id: p.id,
    label: p.is_active ? `${p.name} (${p.code})` : `${p.name} (${p.code}, inactive)`,
  }));

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            {activeOrg.name} &middot;{" "}
            {isOrgWideViewer
              ? "Organization Audit Trail"
              : `${activeProperty?.name ?? "Property"} Audit Trail`}
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">Audit logs</h1>
          <p className="mt-1 text-sm text-slate-600">
            Signed in as{" "}
            <span className="font-medium text-slate-900">{user.email}</span>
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

      <AuditLogViewer
        isOrgWideViewer={isOrgWideViewer}
        displayTimezone={displayTimezone}
        filters={{
          from: rawFrom,
          to: rawTo,
          actor: validActorFilter,
          action: validActionFilter,
          property: validPropertyFilter,
        }}
        cursorWarning={cursorWarning}
        filterWarning={filterWarning}
        actorOptions={actorOptions}
        actionOptions={Array.from(actionSet).sort()}
        propertyOptions={propertyOptions}
        rows={rows}
        hasNextPage={hasNextPage}
        nextCursor={nextCursor}
        previousHref={previousHref}
        encodedHistoryForNext={JSON.stringify(nextHistory)}
      />
    </div>
  );
}

export default function AuditLogsPage({
  searchParams,
}: {
  searchParams: Promise<{
    from?: string;
    to?: string;
    actor?: string;
    action?: string;
    property?: string;
    cursorTs?: string;
    cursorId?: string;
    hist?: string;
  }>;
}) {
  return (
    <main className="min-h-screen bg-slate-50">
      <Suspense
        fallback={
          <div className="mx-auto max-w-6xl px-4 py-10">
            <p className="text-sm text-slate-500">Loading audit logs...</p>
          </div>
        }
      >
        <AuditLogsContent searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
