import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { signOutAction } from "@/app/auth/actions";
import { type AvailableRoomItem } from "@/app/reservations/actions";
import { RestrictedNoticeCard } from "@/components/auth/restricted-notice-card";
import { NewReservationForm } from "@/components/reservations/new-reservation-form";
import { getTenantContext } from "@/lib/auth/tenant-context";
import { formatDateTime12hInZone } from "@/lib/reservations/dates";
import { canManageReservations } from "@/lib/reservations/permissions";
import { computeRolling24hWindow } from "@/lib/reservations/pricing";
import {
  localDateTimeInZoneToUtcIso,
  utcIsoToLocalDateAndTime,
} from "@/lib/rooms/format";
import { STAFF_ROLE_LABELS } from "@/lib/staff/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

interface SearchParamsInput {
  roomId?: string;
  arrivalDate?: string;
}

function sanitizeYmdParam(raw: string | undefined, fallback: string): string {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return fallback;
  }
  const [y, m, d] = raw.split("-").map((n) => Number.parseInt(n, 10));
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return fallback;
  }
  return raw;
}

async function NewReservationContent({
  searchParamsPromise,
}: {
  searchParamsPromise: Promise<SearchParamsInput>;
}) {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in?next=%2Freservations%2Fnew");
  }

  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }

  const { tenant } = ctx;
  const { activeOrg, activeProperty, activeRole } = tenant;

  if (!canManageReservations(activeRole)) {
    return (
      <RestrictedNoticeCard
        eyebrow="Hotel HMS"
        title="Access restricted"
        description={`Your current role (${STAFF_ROLE_LABELS[activeRole]}) cannot create reservations. Only Front Desk, Property Manager, Org Admin, or Owner can create bookings.`}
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
  const serverNowIso = new Date().toISOString();
  const localNow = utcIsoToLocalDateAndTime(serverNowIso, activeProperty.timezone);

  const supabase = await createSupabaseServerClient();
  const [rtRes, settingsRes] = await Promise.all([
    supabase
      .from("room_types")
      .select(
        "id, code, name, base_occupancy, max_occupancy, max_adults, max_children, base_rate_paise, extra_adult_rate_paise, extra_child_rate_paise"
      )
      .eq("org_id", activeOrg.id)
      .eq("property_id", activeProperty.id)
      .eq("is_active", true),
    supabase
      .from("hotel_settings")
      .select("check_in_time, turnaround_minutes")
      .eq("org_id", activeOrg.id)
      .eq("property_id", activeProperty.id)
      .maybeSingle(),
  ]);

  const defaultCheckIn =
    typeof settingsRes.data?.check_in_time === "string"
      ? settingsRes.data.check_in_time.slice(0, 5)
      : "14:00";
  const turnaroundMinutes = settingsRes.data?.turnaround_minutes ?? 0;

  const prefilledDate = sanitizeYmdParam(sp.arrivalDate, localNow.date);
  const defaultPhoneTime =
    prefilledDate === localNow.date ? localNow.time : defaultCheckIn;
  const defaultArrivalIso =
    localDateTimeInZoneToUtcIso(
      prefilledDate,
      defaultPhoneTime,
      activeProperty.timezone
    ) ?? serverNowIso;

  const prefilledRoomId =
    sp.roomId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      sp.roomId
    )
      ? sp.roomId
      : null;

  const { data: availData } = await supabase.rpc("list_available_rooms", {
    _property_id: activeProperty.id,
    _arrival_at: defaultArrivalIso,
    _days: 1,
  });

  const rtMap = new Map(
    (rtRes.data ?? []).map((rt) => [rt.id, rt])
  );

  const initialRooms: AvailableRoomItem[] = [];
  for (const r of (availData ?? []) as Array<{
    out_id: string;
    out_room_number: string;
    out_floor: string | null;
    out_wing: string | null;
    out_room_type_id: string;
  }>) {
    const rt = rtMap.get(r.out_room_type_id);
    if (!rt) continue;
    initialRooms.push({
      roomId: r.out_id,
      roomNumber: r.out_room_number,
      floor: r.out_floor,
      wing: r.out_wing,
      roomTypeId: r.out_room_type_id,
      roomTypeCode: rt.code,
      roomTypeName: rt.name,
      baseOccupancy: rt.base_occupancy,
      maxOccupancy: rt.max_occupancy,
      maxAdults: rt.max_adults,
      maxChildren: rt.max_children,
      baseRatePaise: rt.base_rate_paise,
      extraAdultRatePaise: rt.extra_adult_rate_paise,
      extraChildRatePaise: rt.extra_child_rate_paise,
    });
  }

  const initialWindow = computeRolling24hWindow(
    defaultArrivalIso,
    1,
    turnaroundMinutes
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            {activeOrg.name} · {activeProperty.name} ({activeProperty.code})
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            New Reservation
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Rolling 24-hour stay in{" "}
            <span className="font-mono">{activeProperty.timezone}</span> ·{" "}
            {turnaroundMinutes > 0
              ? `${turnaroundMinutes}m turnaround hold after check-out`
              : "No turnaround buffer"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/reservations"
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Reservations list
          </Link>
          <Link
            href="/reservations/availability"
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Availability grid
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

      <NewReservationForm
        timezone={activeProperty.timezone}
        currencyCode={activeProperty.currency_code}
        initialDate={prefilledDate}
        initialTime={defaultPhoneTime}
        nowDate={localNow.date}
        nowTime={localNow.time}
        initialCheckoutLabel={formatDateTime12hInZone(
          initialWindow.departureAtIso,
          activeProperty.timezone
        )}
        initialRooms={initialRooms}
        prefilledRoomId={prefilledRoomId}
      />
    </div>
  );
}

export default function NewReservationPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamsInput>;
}) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-5xl px-4 py-10 text-sm text-slate-500">
          Loading booking form...
        </div>
      }
    >
      <NewReservationContent searchParamsPromise={searchParams} />
    </Suspense>
  );
}
