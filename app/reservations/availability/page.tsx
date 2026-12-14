import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { signOutAction } from "@/app/auth/actions";
import { RestrictedNoticeCard } from "@/components/auth/restricted-notice-card";
import {
  AvailabilityGrid,
  type AvailabilityRoomRow,
} from "@/components/reservations/availability-grid";
import { getTenantContext } from "@/lib/auth/tenant-context";
import {
  buildAvailabilityDateWindow,
  buildRoomAvailabilityRowCells,
  type AvailabilityAllocationRow,
  type AvailabilityReservationMeta,
} from "@/lib/reservations/availability";
import {
  addDaysToDateKey,
  formatShortDayLabel,
  getDateKeyInZone,
} from "@/lib/reservations/dates";
import {
  canManageReservations,
  canViewReservationsPage,
} from "@/lib/reservations/permissions";
import { STAFF_ROLE_LABELS } from "@/lib/staff/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

interface SearchParamsInput {
  days?: string;
  start?: string;
}

interface RawRoomRow {
  id: string;
  room_number: string;
  floor: string | null;
  wing: string | null;
  room_types:
    | { code: string; name: string; is_active: boolean }
    | Array<{ code: string; name: string; is_active: boolean }>
    | null;
}

interface RawResMeta {
  id: string;
  reservation_code: string;
  status: string;
  guests:
    | { full_name: string }
    | Array<{ full_name: string }>
    | null;
}

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

function parseStartDateKey(
  rawStart: string | undefined,
  fallbackTodayKey: string
): string {
  if (!rawStart || !/^\d{4}-\d{2}-\d{2}$/.test(rawStart)) {
    return fallbackTodayKey;
  }
  const [y, m, d] = rawStart.split("-").map((n) => Number.parseInt(n, 10));
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return fallbackTodayKey;
  }
  return rawStart;
}

async function AvailabilityContent({
  searchParamsPromise,
}: {
  searchParamsPromise: Promise<SearchParamsInput>;
}) {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in?next=%2Freservations%2Favailability");
  }

  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }

  const { tenant } = ctx;
  const { activeOrg, activeProperty, activeRole } = tenant;

  if (!canViewReservationsPage(activeRole)) {
    return (
      <RestrictedNoticeCard
        eyebrow="Hotel HMS"
        title="Access restricted"
        description={`Your current role (${STAFF_ROLE_LABELS[activeRole]}) does not have access to the availability grid.`}
      />
    );
  }

  if (!activeProperty) {
    return (
      <RestrictedNoticeCard
        eyebrow={activeOrg.name}
        title="Assigned property is inactive"
        description="No active property is available for your membership in this organization. Contact an organization owner or org admin."
        tone="amber"
      />
    );
  }

  const sp = await searchParamsPromise;
  const dayCount: 7 | 14 = sp.days === "14" ? 14 : 7;
  const todayKey = getDateKeyInZone(new Date(), activeProperty.timezone);
  const startDateKey = parseStartDateKey(sp.start, todayKey);

  const { dateKeys, windowStartIso, windowEndIso } =
    buildAvailabilityDateWindow(startDateKey, dayCount, activeProperty.timezone);

  const supabase = await createSupabaseServerClient();

  // Single window query for rooms + single window query for allocations overlapping [windowStartIso, windowEndIso)
  const [roomsRes, allocsRes] = await Promise.all([
    supabase
      .from("rooms")
      .select(
        "id, room_number, floor, wing, room_types ( code, name, is_active )"
      )
      .eq("org_id", activeOrg.id)
      .eq("property_id", activeProperty.id)
      .eq("is_active", true)
      .order("room_number", { ascending: true }),
    supabase
      .from("room_allocations")
      .select(
        "id, room_id, kind, block_type, reservation_id, starts_at, ends_at, reason, status"
      )
      .eq("org_id", activeOrg.id)
      .eq("property_id", activeProperty.id)
      .eq("status", "active")
      .lt("starts_at", windowEndIso)
      .gt("ends_at", windowStartIso),
  ]);

  const allocations = (allocsRes.data ?? []) as unknown as AvailabilityAllocationRow[];
  const reservationIds = Array.from(
    new Set(
      allocations
        .map((a) => a.reservation_id)
        .filter((id): id is string => Boolean(id))
    )
  );

  const metaMap = new Map<string, AvailabilityReservationMeta>();
  if (reservationIds.length > 0) {
    const { data: resMetaRows } = await supabase
      .from("reservations")
      .select("id, reservation_code, status, guests ( full_name )")
      .eq("org_id", activeOrg.id)
      .eq("property_id", activeProperty.id)
      .in("id", reservationIds);

    for (const row of (resMetaRows ?? []) as unknown as RawResMeta[]) {
      metaMap.set(row.id, {
        id: row.id,
        reservationCode: row.reservation_code,
        guestName: unwrapSingle(row.guests)?.full_name ?? "Guest",
        status: row.status,
      });
    }
  }

  const allocsByRoom = new Map<string, AvailabilityAllocationRow[]>();
  for (const a of allocations) {
    const list = allocsByRoom.get(a.room_id) ?? [];
    list.push(a);
    allocsByRoom.set(a.room_id, list);
  }

  const gridRows: AvailabilityRoomRow[] = (
    (roomsRes.data ?? []) as unknown as RawRoomRow[]
  )
    .filter((r) => unwrapSingle(r.room_types)?.is_active !== false)
    .sort((a, b) =>
      a.room_number.localeCompare(b.room_number, undefined, { numeric: true })
    )
    .map((r) => {
      const rt = unwrapSingle(r.room_types);
      return {
        roomId: r.id,
        roomNumber: r.room_number,
        roomTypeCode: rt?.code ?? "",
        roomTypeName: rt?.name ?? "Room Type",
        floor: r.floor,
        cells: buildRoomAvailabilityRowCells(
          dateKeys,
          activeProperty.timezone,
          allocsByRoom.get(r.id) ?? [],
          metaMap
        ),
      };
    });

  const dateHeaders = dateKeys.map((dateKey) => ({
    dateKey,
    label: formatShortDayLabel(dateKey),
  }));

  const prevStartKey = addDaysToDateKey(startDateKey, -dayCount);
  const nextStartKey = addDaysToDateKey(startDateKey, dayCount);

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            {activeOrg.name} · {activeProperty.name} ({activeProperty.code})
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            Availability Grid
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {dayCount}-day room calendar in{" "}
            <span className="font-mono">{activeProperty.timezone}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canManageReservations(activeRole) ? (
            <Link
              href="/reservations/new"
              className="inline-flex min-h-11 items-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              + New reservation
            </Link>
          ) : null}
          <Link
            href="/reservations"
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Reservations list
          </Link>
          <Link
            href="/dashboard"
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Dashboard
          </Link>
          <form action={signOutAction}>
            <button
              type="submit"
              className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Sign out
            </button>
          </form>
        </div>
      </header>

      <AvailabilityGrid
        rows={gridRows}
        dateHeaders={dateHeaders}
        dayCount={dayCount}
        startDateKey={startDateKey}
        todayDateKey={todayKey}
        prevStartKey={prevStartKey}
        nextStartKey={nextStartKey}
        canBook={canManageReservations(activeRole)}
      />
    </div>
  );
}

export default function AvailabilityPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamsInput>;
}) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-7xl px-4 py-10 text-sm text-slate-500">
          Loading availability grid...
        </div>
      }
    >
      <AvailabilityContent searchParamsPromise={searchParams} />
    </Suspense>
  );
}
