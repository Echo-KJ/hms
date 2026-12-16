import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { signOutAction } from "@/app/auth/actions";
import { RestrictedNoticeCard } from "@/components/auth/restricted-notice-card";
import {
  ReservationsBoard,
  type ReservationListItem,
  type ReservationViewFilter,
} from "@/components/reservations/reservations-board";
import { getTenantContext } from "@/lib/auth/tenant-context";
import {
  formatDateTime12hInZone,
  getDateKeyInZone,
  getDayRangeUtcIsoInZone,
} from "@/lib/reservations/dates";
import {
  canCheckInOrOutReservation,
  canManageReservations,
  canViewDailyRegister,
  canViewReservationsPage,
} from "@/lib/reservations/permissions";
import { computeReservationTotalBeforeTaxPaise } from "@/lib/reservations/pricing";
import { buildReservationSearchPlan } from "@/lib/reservations/search";
import { STAFF_ROLE_LABELS } from "@/lib/staff/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

interface SearchParamsInput {
  q?: string;
  view?: string;
}

interface RawReservationRow {
  id: string;
  reservation_code: string;
  booking_source: string;
  status: string;
  arrival_at: string;
  days: number;
  departure_at: string;
  checked_in_at: string | null;
  due_out_at: string | null;
  checked_out_at: string | null;
  created_at: string;
  guest_id: string;
  guests:
    | { full_name: string; mobile: string }
    | Array<{ full_name: string; mobile: string }>
    | null;
  reservation_rooms: Array<{
    room_id: string;
    adults: number;
    children: number;
    currency_code: string;
    snapshot_base_occupancy: number;
    snapshot_rate_paise: number;
    snapshot_extra_adult_rate_paise: number;
    snapshot_extra_child_rate_paise: number;
    rooms:
      | { room_number: string }
      | Array<{ room_number: string }>
      | null;
  }> | null;
}

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

function normalizeView(raw: string | undefined): ReservationViewFilter {
  if (
    raw === "arrivals" ||
    raw === "departures" ||
    raw === "in_house" ||
    raw === "upcoming" ||
    raw === "reserved" ||
    raw === "closed"
  ) {
    return raw;
  }
  return "today";
}

async function ReservationsContent({
  searchParamsPromise,
}: {
  searchParamsPromise: Promise<SearchParamsInput>;
}) {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in?next=%2Freservations");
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
        description={`Your current role (${STAFF_ROLE_LABELS[activeRole]}) does not have access to guest reservations or folio details. Use the Rooms board for housekeeping status updates.`}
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

  const resolvedParams = await searchParamsPromise;
  const view = normalizeView(resolvedParams.view);
  const rawQuery = resolvedParams.q ?? "";
  const searchPlan = buildReservationSearchPlan(rawQuery);

  const nowDate = new Date();
  const nowMs = nowDate.getTime();
  const todayKey = getDateKeyInZone(nowDate, activeProperty.timezone);
  const { startIso: todayStartIso, endIso: todayEndIso } =
    getDayRangeUtcIsoInZone(todayKey, activeProperty.timezone);

  const supabase = await createSupabaseServerClient();

  let filteredIds: string[] | null = null;
  if (searchPlan.trimmed) {
    const matchedResIds = new Set<string>();
    const matchedGuestIds = new Set<string>();

    const searchQueries: Array<Promise<void>> = [];

    if (searchPlan.codeLikePattern) {
      searchQueries.push(
        (async () => {
          const { data } = await supabase
            .from("reservations")
            .select("id")
            .eq("org_id", activeOrg.id)
            .eq("property_id", activeProperty.id)
            .ilike("reservation_code", searchPlan.codeLikePattern!)
            .limit(100);
          for (const row of data ?? []) matchedResIds.add(row.id);
        })()
      );
    }

    if (searchPlan.nameLikePattern) {
      searchQueries.push(
        (async () => {
          const { data } = await supabase
            .from("guests")
            .select("id")
            .eq("org_id", activeOrg.id)
            .eq("property_id", activeProperty.id)
            .ilike("full_name", searchPlan.nameLikePattern!)
            .limit(100);
          for (const row of data ?? []) matchedGuestIds.add(row.id);
        })()
      );
    }

    if (searchPlan.mobileVariants.length > 0) {
      searchQueries.push(
        (async () => {
          const { data } = await supabase
            .from("guests")
            .select("id")
            .eq("org_id", activeOrg.id)
            .eq("property_id", activeProperty.id)
            .in("mobile", searchPlan.mobileVariants)
            .limit(100);
          for (const row of data ?? []) matchedGuestIds.add(row.id);
        })()
      );
    }

    if (searchPlan.mobileLikePattern) {
      searchQueries.push(
        (async () => {
          const { data } = await supabase
            .from("guests")
            .select("id")
            .eq("org_id", activeOrg.id)
            .eq("property_id", activeProperty.id)
            .ilike("mobile", searchPlan.mobileLikePattern!)
            .limit(100);
          for (const row of data ?? []) matchedGuestIds.add(row.id);
        })()
      );
    }

    await Promise.all(searchQueries);

    if (matchedGuestIds.size > 0) {
      const { data: guestResRows } = await supabase
        .from("reservations")
        .select("id")
        .eq("org_id", activeOrg.id)
        .eq("property_id", activeProperty.id)
        .in("guest_id", Array.from(matchedGuestIds))
        .limit(100);
      for (const row of guestResRows ?? []) matchedResIds.add(row.id);
    }

    filteredIds = Array.from(matchedResIds);
  }

  let rows: RawReservationRow[] = [];
  if (filteredIds === null || filteredIds.length > 0) {
    let query = supabase
      .from("reservations")
      .select(
        "id, reservation_code, booking_source, status, arrival_at, days, departure_at, checked_in_at, due_out_at, checked_out_at, created_at, guest_id, guests ( full_name, mobile ), reservation_rooms ( room_id, adults, children, currency_code, snapshot_base_occupancy, snapshot_rate_paise, snapshot_extra_adult_rate_paise, snapshot_extra_child_rate_paise, rooms ( room_number ) )"
      )
      .eq("org_id", activeOrg.id)
      .eq("property_id", activeProperty.id)
      .order("arrival_at", { ascending: true })
      .limit(200);

    if (filteredIds !== null) {
      query = query.in("id", filteredIds);
    }

    const { data } = await query;
    rows = (data ?? []) as unknown as RawReservationRow[];
  }

  const todayStartMs = Date.parse(todayStartIso);
  const todayEndMs = Date.parse(todayEndIso);

  const items: ReservationListItem[] = rows.map((r) => {
    const guest = unwrapSingle(r.guests);
    const rrList = r.reservation_rooms ?? [];
    const roomNumbers = rrList
      .map((rr) => unwrapSingle(rr.rooms)?.room_number)
      .filter((n): n is string => Boolean(n))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    const totalCharge =
      rrList.length > 0
        ? computeReservationTotalBeforeTaxPaise(
            rrList.map((rr) => ({
              ratePer24hPaise: rr.snapshot_rate_paise,
              extraAdultRatePaise: rr.snapshot_extra_adult_rate_paise,
              extraChildRatePaise: rr.snapshot_extra_child_rate_paise,
              baseOccupancySnapshot: rr.snapshot_base_occupancy,
              adults: rr.adults,
              children: rr.children,
            })),
            r.days
          ).totalBeforeTaxPaise
        : 0;

    const arrMs = Date.parse(r.arrival_at);
    const depMs = Date.parse(r.departure_at);
    const effectiveDueOutIso = r.due_out_at ?? r.departure_at;
    const effectiveDueOutMs = Date.parse(effectiveDueOutIso);
    const isReserved = r.status === "reserved";
    const isCheckedIn = r.status === "checked_in";
    const isTodayArrival =
      isReserved && arrMs >= todayStartMs && arrMs < todayEndMs;
    const isTodayDeparture =
      (isReserved || isCheckedIn) &&
      effectiveDueOutMs >= todayStartMs &&
      effectiveDueOutMs < todayEndMs;
    const isUpcoming = isReserved && arrMs >= todayEndMs;
    const isOverdue =
      (isReserved && depMs < nowMs) || (isCheckedIn && effectiveDueOutMs < nowMs);

    return {
      id: r.id,
      reservationCode: r.reservation_code,
      bookingSource: r.booking_source,
      status: r.status,
      arrivalAt: r.arrival_at,
      departureAt: r.departure_at,
      checkedInAt: r.checked_in_at,
      dueOutAt: r.due_out_at,
      checkedOutAt: r.checked_out_at,
      arrivalLabel: formatDateTime12hInZone(r.arrival_at, activeProperty.timezone),
      departureLabel: formatDateTime12hInZone(
        r.departure_at,
        activeProperty.timezone
      ),
      checkedInLabel: r.checked_in_at
        ? formatDateTime12hInZone(r.checked_in_at, activeProperty.timezone)
        : null,
      dueOutLabel: r.due_out_at
        ? formatDateTime12hInZone(r.due_out_at, activeProperty.timezone)
        : null,
      checkedOutLabel: r.checked_out_at
        ? formatDateTime12hInZone(r.checked_out_at, activeProperty.timezone)
        : null,
      days: r.days,
      guestName: guest?.full_name ?? "Guest",
      guestMobile: guest?.mobile ?? "",
      roomNumbers,
      totalBeforeTaxPaise: totalCharge,
      currencyCode: rrList[0]?.currency_code ?? activeProperty.currency_code,
      isTodayArrival,
      isTodayDeparture,
      isUpcoming,
      isOverdue,
    };
  });

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            {activeOrg.name} · {activeProperty.name} ({activeProperty.code})
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            Reservations
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Role:{" "}
            <span className="font-medium text-slate-900">
              {STAFF_ROLE_LABELS[activeRole]}
            </span>{" "}
            · Times shown in 12-hour <span className="font-mono">{activeProperty.timezone}</span>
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
          {canViewDailyRegister(activeRole) ? (
            <Link
              href="/reservations/register"
              className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Daily register
            </Link>
          ) : null}
          <Link
            href="/reservations/availability"
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Availability grid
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

      <ReservationsBoard
        items={items}
        initialView={view}
        searchQuery={rawQuery}
        todayDateKey={todayKey}
        timezone={activeProperty.timezone}
        canCheckIn={canCheckInOrOutReservation(activeRole)}
      />
    </div>
  );
}

export default function ReservationsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamsInput>;
}) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-6xl px-4 py-10 text-sm text-slate-500">
          Loading reservations...
        </div>
      }
    >
      <ReservationsContent searchParamsPromise={searchParams} />
    </Suspense>
  );
}
