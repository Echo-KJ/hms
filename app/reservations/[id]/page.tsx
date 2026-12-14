import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { signOutAction } from "@/app/auth/actions";
import { RestrictedNoticeCard } from "@/components/auth/restricted-notice-card";
import {
  ReservationDetailView,
  type ReservationHistoryItem,
  type ReservationRoomDetail,
} from "@/components/reservations/reservation-detail";
import { getTenantContext } from "@/lib/auth/tenant-context";
import {
  formatDateTime12hInZone,
  getCurrentTimestampMs,
} from "@/lib/reservations/dates";
import {
  canManageReservations,
  canViewGuestIdentity,
  canViewReservationsPage,
} from "@/lib/reservations/permissions";
import { computeReservationTotalBeforeTaxPaise } from "@/lib/reservations/pricing";
import { STAFF_ROLE_LABELS } from "@/lib/staff/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

interface RawReservationRow {
  id: string;
  reservation_code: string;
  booking_source: "phone" | "walk_in";
  status: string;
  stay_policy: string;
  turnaround_minutes: number;
  arrival_at: string;
  days: number;
  departure_at: string;
  special_requests: string | null;
  internal_notes: string | null;
  cancellation_reason: string | null;
  cancelled_at: string | null;
  created_at: string;
  guest_id: string;
  guests:
    | {
        full_name: string;
        mobile: string;
        email: string | null;
        city: string | null;
        company_name: string | null;
      }
    | Array<{
        full_name: string;
        mobile: string;
        email: string | null;
        city: string | null;
        company_name: string | null;
      }>
    | null;
  reservation_rooms: Array<{
    id: string;
    room_id: string;
    adults: number;
    children: number;
    currency_code: string;
    snapshot_base_occupancy: number;
    snapshot_rate_paise: number;
    snapshot_extra_adult_rate_paise: number;
    snapshot_extra_child_rate_paise: number;
    rooms:
      | { room_number: string; floor: string | null; wing: string | null }
      | Array<{ room_number: string; floor: string | null; wing: string | null }>
      | null;
    room_types:
      | { code: string; name: string }
      | Array<{ code: string; name: string }>
      | null;
  }> | null;
}

interface RawHistoryRow {
  id: string;
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  reason: string | null;
  created_at: string;
  profiles:
    | { full_name: string | null; email: string }
    | Array<{ full_name: string | null; email: string }>
    | null;
}

async function ReservationDetailContent({
  paramsPromise,
}: {
  paramsPromise: Promise<{ id: string }>;
}) {
  const { id } = await paramsPromise;

  if (!UUID_REGEX.test(id)) {
    notFound();
  }

  const ctx = await getTenantContext();
  if (ctx.status === "unauthenticated") {
    redirect(`/auth/sign-in?next=${encodeURIComponent(`/reservations/${id}`)}`);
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
        description={`Your current role (${STAFF_ROLE_LABELS[activeRole]}) does not have permission to view reservation details.`}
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

  const supabase = await createSupabaseServerClient();
  const canSeeIdentity = canViewGuestIdentity(activeRole);
  const canEdit = canManageReservations(activeRole);

  const { data: rawRes } = await supabase
    .from("reservations")
    .select(
      "id, reservation_code, booking_source, status, stay_policy, turnaround_minutes, arrival_at, days, departure_at, special_requests, internal_notes, cancellation_reason, cancelled_at, created_at, guest_id, guests ( full_name, mobile, email, city, company_name ), reservation_rooms ( id, room_id, adults, children, currency_code, snapshot_base_occupancy, snapshot_rate_paise, snapshot_extra_adult_rate_paise, snapshot_extra_child_rate_paise, rooms ( room_number, floor, wing ), room_types ( code, name ) )"
    )
    .eq("org_id", activeOrg.id)
    .eq("property_id", activeProperty.id)
    .eq("id", id)
    .maybeSingle();

  if (!rawRes) {
    notFound();
  }

  const resRow = rawRes as unknown as RawReservationRow;

  // Accounting MUST NOT fetch or view guest_identities
  const [historyRes, identitiesRes] = await Promise.all([
    supabase
      .from("reservation_history")
      .select(
        "id, event_type, from_status, to_status, reason, created_at, profiles!reservation_history_actor_user_id_fkey ( full_name, email )"
      )
      .eq("org_id", activeOrg.id)
      .eq("property_id", activeProperty.id)
      .eq("reservation_id", resRow.id)
      .order("created_at", { ascending: false }),
    canSeeIdentity
      ? supabase
          .from("guest_identities")
          .select("id, id_type, id_last4")
          .eq("org_id", activeOrg.id)
          .eq("property_id", activeProperty.id)
          .eq("guest_id", resRow.guest_id)
          .order("updated_at", { ascending: false })
          .limit(3)
      : Promise.resolve({ data: null }),
  ]);

  const guest = unwrapSingle(resRow.guests);
  const rooms: ReservationRoomDetail[] = (resRow.reservation_rooms ?? [])
    .map((rr) => {
      const rm = unwrapSingle(rr.rooms);
      const rt = unwrapSingle(rr.room_types);
      return {
        id: rr.id,
        roomNumber: rm?.room_number ?? "—",
        floor: rm?.floor ?? null,
        wing: rm?.wing ?? null,
        roomTypeCode: rt?.code ?? "",
        roomTypeName: rt?.name ?? "Room Type",
        adults: rr.adults,
        children: rr.children,
        currencyCode: rr.currency_code,
        snapshotBaseOccupancy: rr.snapshot_base_occupancy,
        snapshotRatePaise: rr.snapshot_rate_paise,
        snapshotExtraAdultRatePaise: rr.snapshot_extra_adult_rate_paise,
        snapshotExtraChildRatePaise: rr.snapshot_extra_child_rate_paise,
      };
    })
    .sort((a, b) =>
      a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true })
    );

  const totalCharge =
    rooms.length > 0
      ? computeReservationTotalBeforeTaxPaise(
          rooms.map((r) => ({
            ratePer24hPaise: r.snapshotRatePaise,
            extraAdultRatePaise: r.snapshotExtraAdultRatePaise,
            extraChildRatePaise: r.snapshotExtraChildRatePaise,
            baseOccupancySnapshot: r.snapshotBaseOccupancy,
            adults: r.adults,
            children: r.children,
          })),
          resRow.days
        ).totalBeforeTaxPaise
      : 0;

  const history: ReservationHistoryItem[] = (
    (historyRes.data ?? []) as unknown as RawHistoryRow[]
  ).map((h) => {
    const actor = unwrapSingle(h.profiles);
    return {
      id: h.id,
      eventType: h.event_type,
      fromStatus: h.from_status,
      toStatus: h.to_status,
      reason: h.reason,
      actorLabel: actor?.full_name?.trim() || actor?.email || "Staff",
      createdAtLabel: formatDateTime12hInZone(
        h.created_at,
        activeProperty.timezone
      ),
    };
  });

  const nowMs = getCurrentTimestampMs();
  const isPastArrival = nowMs >= Date.parse(resRow.arrival_at);
  const isOverdue =
    resRow.status === "reserved" && nowMs > Date.parse(resRow.departure_at);

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            {activeOrg.name} · {activeProperty.name} ({activeProperty.code})
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2.5">
            <h1 className="font-mono text-2xl font-semibold text-slate-900">
              {resRow.reservation_code}
            </h1>
            <span className="rounded-full border border-slate-200 bg-slate-100 px-3 py-0.5 text-xs font-medium capitalize text-slate-800">
              {resRow.status.replace("_", " ")}
            </span>
            {isOverdue ? (
              <span className="rounded-full border border-red-200 bg-red-50 px-3 py-0.5 text-xs font-semibold text-red-700">
                Overdue
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Times shown in 12-hour <span className="font-mono">{activeProperty.timezone}</span>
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

      <ReservationDetailView
        reservation={{
          id: resRow.id,
          reservationCode: resRow.reservation_code,
          bookingSource: resRow.booking_source,
          status: resRow.status,
          stayPolicy: resRow.stay_policy,
          turnaroundMinutes: resRow.turnaround_minutes,
          days: resRow.days,
          arrivalLabel: formatDateTime12hInZone(
            resRow.arrival_at,
            activeProperty.timezone
          ),
          departureLabel: formatDateTime12hInZone(
            resRow.departure_at,
            activeProperty.timezone
          ),
          specialRequests: resRow.special_requests ?? "",
          internalNotes: resRow.internal_notes ?? "",
          cancellationReason: resRow.cancellation_reason,
          cancelledLabel: resRow.cancelled_at
            ? formatDateTime12hInZone(
                resRow.cancelled_at,
                activeProperty.timezone
              )
            : null,
          createdLabel: formatDateTime12hInZone(
            resRow.created_at,
            activeProperty.timezone
          ),
          currencyCode: rooms[0]?.currencyCode ?? activeProperty.currency_code,
          totalBeforeTaxPaise: totalCharge,
        }}
        guest={{
          fullName: guest?.full_name ?? "Guest",
          mobile: guest?.mobile ?? "",
          email: guest?.email ?? null,
          city: guest?.city ?? null,
          companyName: guest?.company_name ?? null,
        }}
        guestIdentities={
          canSeeIdentity
            ? (identitiesRes.data ?? []).map((idRow) => ({
                id: idRow.id,
                idType: idRow.id_type,
                idLast4: idRow.id_last4,
              }))
            : null
        }
        rooms={rooms}
        history={history}
        canEdit={canEdit}
        canMarkNoShowNow={canEdit && resRow.status === "reserved" && isPastArrival}
        canCancelNow={canEdit && resRow.status === "reserved"}
      />
    </div>
  );
}

export default function ReservationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-5xl px-4 py-10 text-sm text-slate-500">
          Loading reservation detail...
        </div>
      }
    >
      <ReservationDetailContent paramsPromise={params} />
    </Suspense>
  );
}
