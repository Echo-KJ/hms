import { redirect } from "next/navigation";
import { Suspense } from "react";
import { RestrictedNoticeCard } from "@/components/auth/restricted-notice-card";
import {
  GuestRegisterView,
  type DailyRegisterEntry,
} from "@/components/reservations/guest-register-view";
import { getTenantContext } from "@/lib/auth/tenant-context";
import {
  formatDateTime12hInZone,
  getCurrentTimestampMs,
  getDateKeyInZone,
  getDayRangeUtcIsoInZone,
} from "@/lib/reservations/dates";
import { canViewDailyRegister } from "@/lib/reservations/permissions";
import { STAFF_ROLE_LABELS } from "@/lib/staff/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import "./register-print.css";

interface SearchParamsInput {
  date?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

interface RawRegisterReservation {
  id: string;
  reservation_code: string;
  status: string;
  checked_in_at: string | null;
  checked_out_at: string | null;
  guests:
    | { full_name: string; mobile: string }
    | Array<{ full_name: string; mobile: string }>
    | null;
  reservation_rooms: Array<{
    adults: number;
    children: number;
    rooms:
      | { room_number: string }
      | Array<{ room_number: string }>
      | null;
  }> | null;
  stay_guests: Array<{
    id: string;
    full_name: string;
    guest_kind: "adult" | "child";
    is_primary: boolean;
    is_active: boolean;
    id_type: string | null;
    id_last4: string | null;
  }> | null;
}

async function GuestRegisterContent({
  searchParamsPromise,
}: {
  searchParamsPromise: Promise<SearchParamsInput>;
}) {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in?next=%2Freservations%2Fregister");
  }

  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }

  const { tenant } = ctx;
  const { activeOrg, activeProperty, activeRole } = tenant;

  if (!canViewDailyRegister(activeRole)) {
    return (
      <RestrictedNoticeCard
        eyebrow="Hotel HMS"
        title="Access restricted"
        description={`Your current role (${STAFF_ROLE_LABELS[activeRole]}) does not have permission to view the daily guest register or guest ID details.`}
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
  const defaultDate = getDateKeyInZone(
    new Date(getCurrentTimestampMs()).toISOString(),
    activeProperty.timezone
  );
  const selectedDate =
    sp.date && DATE_RE.test(sp.date) ? sp.date : defaultDate;
  const { startIso, endIso } = getDayRangeUtcIsoInZone(
    selectedDate,
    activeProperty.timezone
  );

  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("reservations")
    .select(
      "id, reservation_code, status, checked_in_at, checked_out_at, guests ( full_name, mobile ), reservation_rooms ( adults, children, rooms ( room_number ) ), stay_guests ( id, full_name, guest_kind, is_primary, is_active, id_type, id_last4 )"
    )
    .eq("org_id", activeOrg.id)
    .eq("property_id", activeProperty.id)
    .in("status", ["checked_in", "checked_out"])
    .lt("checked_in_at", endIso)
    .or(`checked_out_at.is.null,checked_out_at.gte.${startIso}`)
    .order("checked_in_at", { ascending: true })
    .limit(300);

  const rows = (data ?? []) as unknown as RawRegisterReservation[];
  const entries: DailyRegisterEntry[] = rows.map((row) => {
    const guest = unwrapSingle(row.guests);
    const rrList = row.reservation_rooms ?? [];
    const roomNumbers = rrList
      .map((rr) => unwrapSingle(rr.rooms)?.room_number)
      .filter((n): n is string => Boolean(n))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    const adults = rrList.reduce((sum, rr) => sum + rr.adults, 0);
    const children = rrList.reduce((sum, rr) => sum + rr.children, 0);

    const activeStayGuests = (row.stay_guests ?? [])
      .filter((sg) => sg.is_active)
      .sort((a, b) => Number(b.is_primary) - Number(a.is_primary))
      .map((sg) => ({
        id: sg.id,
        fullName: sg.full_name,
        guestKind: sg.guest_kind,
        isPrimary: sg.is_primary,
        idType: sg.id_type,
        idLast4: sg.id_last4,
      }));

    return {
      reservationId: row.id,
      reservationCode: row.reservation_code,
      primaryGuestName: guest?.full_name ?? "Guest",
      mobile: guest?.mobile ?? "",
      roomNumbers,
      adults,
      children,
      checkedInLabel: row.checked_in_at
        ? formatDateTime12hInZone(row.checked_in_at, activeProperty.timezone)
        : "—",
      checkedOutLabel: row.checked_out_at
        ? formatDateTime12hInZone(row.checked_out_at, activeProperty.timezone)
        : null,
      stayGuests: activeStayGuests,
    };
  });

  return (
    <GuestRegisterView
      orgName={activeOrg.name}
      propertyName={activeProperty.name}
      propertyCode={activeProperty.code}
      timezone={activeProperty.timezone}
      selectedDate={selectedDate}
      entries={entries}
    />
  );
}

export default function GuestRegisterPage({
  searchParams,
}: {
  searchParams: Promise<SearchParamsInput>;
}) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-6xl px-4 py-10 text-sm text-slate-500">
          Loading daily guest register...
        </div>
      }
    >
      <GuestRegisterContent searchParamsPromise={searchParams} />
    </Suspense>
  );
}
