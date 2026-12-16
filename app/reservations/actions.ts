"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { readActiveTenantCookies } from "@/lib/auth/cookies";
import { fetchResolvedTenantForUser } from "@/lib/auth/tenant-context";
import { formatDateTime12hInZone } from "@/lib/reservations/dates";
import { mapReservationDbError } from "@/lib/reservations/errors";
import {
  canCancelOrNoShowReservation,
  canCheckInOrOutReservation,
  canManageReservations,
  canOverrideCheckInRules,
} from "@/lib/reservations/permissions";
import { computeRolling24hWindow } from "@/lib/reservations/pricing";
import {
  escapeLikeWildcards,
  normalizeIndianMobile,
} from "@/lib/reservations/search";
import { localDateTimeInZoneToUtcIso } from "@/lib/rooms/format";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { toFieldErrors, type FieldErrors } from "@/lib/validation/auth";
import {
  BOOKING_SOURCES,
  MAX_IDEMPOTENCY_KEY_LEN,
  MIN_IDEMPOTENCY_KEY_LEN,
  cancelReservationSchema,
  checkInReservationSchema,
  checkOutReservationSchema,
  createReservationSchema,
  guestIdentitySchema,
  guestSchema,
  markNoShowSchema,
  updateStayGuestsSchema,
} from "@/lib/validation/reservations";

export interface ReservationActionState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: FieldErrors;
  conflict?: boolean;
  partialSuccess?: boolean;
  reservationId?: string;
  reservationCode?: string;
  overstayMinutes?: number;
  wasReplay?: boolean;
}

export interface GuestSearchItem {
  id: string;
  fullName: string;
  mobile: string;
  email: string | null;
  city: string | null;
  companyName: string | null;
}

export interface GuestSearchResult {
  status: "error" | "success";
  message?: string;
  guests?: GuestSearchItem[];
}

export interface CreateGuestActionState {
  status: "idle" | "error" | "success";
  message?: string;
  fieldErrors?: FieldErrors;
  createdGuest?: GuestSearchItem;
}

export interface AvailableRoomItem {
  roomId: string;
  roomNumber: string;
  floor: string | null;
  wing: string | null;
  roomTypeId: string;
  roomTypeCode: string;
  roomTypeName: string;
  baseOccupancy: number;
  maxOccupancy: number;
  maxAdults: number;
  maxChildren: number;
  baseRatePaise: number;
  extraAdultRatePaise: number;
  extraChildRatePaise: number;
}

export interface AvailableRoomsActionResult {
  status: "error" | "success";
  message?: string;
  arrivalAtIso?: string;
  departureAtIso?: string;
  checkoutLabel?: string;
  turnaroundMinutes?: number;
  rooms?: AvailableRoomItem[];
}

const reservationNotesUpdateSchema = z.object({
  reservationId: z.string().uuid({ error: "Invalid reservation identifier." }),
  bookingSource: z.enum(BOOKING_SOURCES, {
    error: "Booking source must be phone or walk-in.",
  }),
  specialRequests: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : typeof v === "string" ? v.trim() : null),
    z
      .string()
      .max(500, { error: "Special requests must be 500 characters or fewer." })
      .nullable()
  ),
  internalNotes: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : typeof v === "string" ? v.trim() : null),
    z
      .string()
      .max(500, { error: "Internal notes must be 500 characters or fewer." })
      .nullable()
  ),
});

async function requireReservationActor() {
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

  return { supabase, user, tenant };
}

function revalidateReservationRoutes(reservationId?: string) {
  revalidatePath("/reservations");
  revalidatePath("/reservations/new");
  revalidatePath("/reservations/availability");
  revalidatePath("/reservations/register");
  revalidatePath("/rooms");
  if (reservationId) {
    revalidatePath(`/reservations/${reservationId}`);
  }
}

export async function findGuestsByMobileAction(
  rawQuery: string
): Promise<GuestSearchResult> {
  const { supabase, tenant } = await requireReservationActor();

  if (!canManageReservations(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to search guests.",
    };
  }

  const activeProperty = tenant.activeProperty;
  if (!activeProperty) {
    return { status: "error", message: "No active property is selected." };
  }

  const trimmed = rawQuery.trim();
  if (trimmed.length < 3) {
    return { status: "success", guests: [] };
  }

  const norm = normalizeIndianMobile(trimmed);
  const byId = new Map<string, GuestSearchItem>();

  if (norm.lookupVariants.length > 0) {
    const { data, error } = await supabase
      .from("guests")
      .select("id, full_name, mobile, email, city, company_name")
      .eq("org_id", tenant.activeOrg.id)
      .eq("property_id", activeProperty.id)
      .eq("is_active", true)
      .in("mobile", norm.lookupVariants)
      .order("full_name", { ascending: true })
      .limit(25);

    if (error) {
      return {
        status: "error",
        message: mapReservationDbError(error, "Could not search guests by mobile."),
      };
    }

    for (const row of data ?? []) {
      byId.set(row.id, {
        id: row.id,
        fullName: row.full_name,
        mobile: row.mobile,
        email: row.email,
        city: row.city,
        companyName: row.company_name,
      });
    }
  }

  // Parameterized partial match with escaped LIKE wildcards (no raw filter string interpolation)
  if (byId.size === 0 && norm.digitsOnly.length >= 3) {
    const escapedDigits = escapeLikeWildcards(norm.digitsOnly);
    const { data, error } = await supabase
      .from("guests")
      .select("id, full_name, mobile, email, city, company_name")
      .eq("org_id", tenant.activeOrg.id)
      .eq("property_id", activeProperty.id)
      .eq("is_active", true)
      .ilike("mobile", `%${escapedDigits}%`)
      .order("full_name", { ascending: true })
      .limit(25);

    if (error) {
      return {
        status: "error",
        message: mapReservationDbError(error, "Could not search guests by mobile."),
      };
    }

    for (const row of data ?? []) {
      byId.set(row.id, {
        id: row.id,
        fullName: row.full_name,
        mobile: row.mobile,
        email: row.email,
        city: row.city,
        companyName: row.company_name,
      });
    }
  }

  return { status: "success", guests: Array.from(byId.values()) };
}

export async function createGuestInlineAction(
  _prevState: CreateGuestActionState,
  formData: FormData
): Promise<CreateGuestActionState> {
  const { supabase, tenant } = await requireReservationActor();

  if (!canManageReservations(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to create guest profiles.",
    };
  }

  const activeProperty = tenant.activeProperty;
  if (!activeProperty) {
    return { status: "error", message: "No active property is selected." };
  }

  const rawMobile = String(formData.get("mobile") ?? "");
  const normalizedMobile = normalizeIndianMobile(rawMobile).normalized;

  const parsedGuest = guestSchema.safeParse({
    fullName: formData.get("fullName"),
    mobile: normalizedMobile,
    email: formData.get("email"),
    city: formData.get("city"),
    companyName: formData.get("companyName"),
    notes: formData.get("notes"),
  });

  if (!parsedGuest.success) {
    return {
      status: "error",
      message: "Please fix the highlighted guest details.",
      fieldErrors: toFieldErrors(parsedGuest.error),
    };
  }

  const rawIdType = String(formData.get("idType") ?? "").trim();
  const rawIdLast4 = String(formData.get("idLast4") ?? "").trim();

  let parsedIdData: { idType: string; idLast4: string } | null = null;
  if (rawIdType || rawIdLast4) {
    const idCheck = guestIdentitySchema.safeParse({
      idType: rawIdType,
      idLast4: rawIdLast4,
    });
    if (!idCheck.success) {
      return {
        status: "error",
        message: "Please fix the highlighted ID details.",
        fieldErrors: toFieldErrors(idCheck.error),
      };
    }
    parsedIdData = idCheck.data;
  }

  const g = parsedGuest.data;
  const { data: insertedGuest, error: guestErr } = await supabase
    .from("guests")
    .insert({
      org_id: tenant.activeOrg.id,
      property_id: activeProperty.id,
      full_name: g.fullName,
      mobile: g.mobile,
      email: g.email,
      city: g.city,
      company_name: g.companyName,
      notes: g.notes,
    })
    .select("id, full_name, mobile, email, city, company_name")
    .single();

  if (guestErr || !insertedGuest) {
    return {
      status: "error",
      message: mapReservationDbError(
        guestErr ?? {},
        "Could not save guest profile."
      ),
    };
  }

  if (parsedIdData) {
    const { error: idErr } = await supabase.from("guest_identities").insert({
      org_id: tenant.activeOrg.id,
      property_id: activeProperty.id,
      guest_id: insertedGuest.id,
      id_type: parsedIdData.idType,
      id_last4: parsedIdData.idLast4,
    });

    if (idErr) {
      return {
        status: "error",
        message: mapReservationDbError(
          idErr,
          "Guest was created, but government ID details could not be saved."
        ),
        createdGuest: {
          id: insertedGuest.id,
          fullName: insertedGuest.full_name,
          mobile: insertedGuest.mobile,
          email: insertedGuest.email,
          city: insertedGuest.city,
          companyName: insertedGuest.company_name,
        },
      };
    }
  }

  return {
    status: "success",
    message: "Guest profile created.",
    createdGuest: {
      id: insertedGuest.id,
      fullName: insertedGuest.full_name,
      mobile: insertedGuest.mobile,
      email: insertedGuest.email,
      city: insertedGuest.city,
      companyName: insertedGuest.company_name,
    },
  };
}

export async function fetchAvailableRoomsAction(input: {
  arrivalDate: string;
  arrivalTime: string;
  days: number;
}): Promise<AvailableRoomsActionResult> {
  const { supabase, tenant } = await requireReservationActor();

  if (!canManageReservations(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to check room availability.",
    };
  }

  const activeProperty = tenant.activeProperty;
  if (!activeProperty) {
    return { status: "error", message: "No active property is selected." };
  }

  const daysNum = Number(input.days);
  if (!Number.isSafeInteger(daysNum) || daysNum < 1 || daysNum > 90) {
    return {
      status: "error",
      message: "Stay length must be a whole number between 1 and 90 days.",
    };
  }

  const arrivalIso = localDateTimeInZoneToUtcIso(
    input.arrivalDate,
    input.arrivalTime,
    activeProperty.timezone
  );
  if (!arrivalIso) {
    return {
      status: "error",
      message: "Enter a valid arrival date and time.",
    };
  }

  const [availRes, rtRes, settingsRes] = await Promise.all([
    supabase.rpc("list_available_rooms", {
      _property_id: activeProperty.id,
      _arrival_at: arrivalIso,
      _days: daysNum,
    }),
    supabase
      .from("room_types")
      .select(
        "id, code, name, base_occupancy, max_occupancy, max_adults, max_children, base_rate_paise, extra_adult_rate_paise, extra_child_rate_paise"
      )
      .eq("org_id", tenant.activeOrg.id)
      .eq("property_id", activeProperty.id)
      .eq("is_active", true),
    supabase
      .from("hotel_settings")
      .select("turnaround_minutes")
      .eq("org_id", tenant.activeOrg.id)
      .eq("property_id", activeProperty.id)
      .maybeSingle(),
  ]);

  if (availRes.error) {
    return {
      status: "error",
      message: mapReservationDbError(
        availRes.error,
        "Could not load available rooms."
      ),
    };
  }

  const rtMap = new Map<
    string,
    {
      code: string;
      name: string;
      baseOccupancy: number;
      maxOccupancy: number;
      maxAdults: number;
      maxChildren: number;
      baseRatePaise: number;
      extraAdultRatePaise: number;
      extraChildRatePaise: number;
    }
  >();

  for (const rt of rtRes.data ?? []) {
    rtMap.set(rt.id, {
      code: rt.code,
      name: rt.name,
      baseOccupancy: rt.base_occupancy,
      maxOccupancy: rt.max_occupancy,
      maxAdults: rt.max_adults,
      maxChildren: rt.max_children,
      baseRatePaise: rt.base_rate_paise,
      extraAdultRatePaise: rt.extra_adult_rate_paise,
      extraChildRatePaise: rt.extra_child_rate_paise,
    });
  }

  const rawRooms = (availRes.data ?? []) as Array<{
    out_id: string;
    out_room_number: string;
    out_floor: string | null;
    out_wing: string | null;
    out_room_type_id: string;
  }>;

  const rooms: AvailableRoomItem[] = [];
  for (const r of rawRooms) {
    const rt = rtMap.get(r.out_room_type_id);
    if (!rt) continue;
    rooms.push({
      roomId: r.out_id,
      roomNumber: r.out_room_number,
      floor: r.out_floor,
      wing: r.out_wing,
      roomTypeId: r.out_room_type_id,
      roomTypeCode: rt.code,
      roomTypeName: rt.name,
      baseOccupancy: rt.baseOccupancy,
      maxOccupancy: rt.maxOccupancy,
      maxAdults: rt.maxAdults,
      maxChildren: rt.maxChildren,
      baseRatePaise: rt.baseRatePaise,
      extraAdultRatePaise: rt.extraAdultRatePaise,
      extraChildRatePaise: rt.extraChildRatePaise,
    });
  }

  const turnaroundMinutes = settingsRes.data?.turnaround_minutes ?? 0;
  const win = computeRolling24hWindow(arrivalIso, daysNum, turnaroundMinutes);

  return {
    status: "success",
    arrivalAtIso: win.arrivalAtIso,
    departureAtIso: win.departureAtIso,
    checkoutLabel: formatDateTime12hInZone(
      win.departureAtIso,
      activeProperty.timezone
    ),
    turnaroundMinutes,
    rooms,
  };
}

export async function createReservationAction(
  _prevState: ReservationActionState,
  formData: FormData
): Promise<ReservationActionState> {
  const { supabase, tenant } = await requireReservationActor();

  if (!canManageReservations(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to create reservations.",
    };
  }

  const activeProperty = tenant.activeProperty;
  if (!activeProperty) {
    return { status: "error", message: "No active property is selected." };
  }

  const arrivalDate = String(formData.get("arrivalDate") ?? "");
  const arrivalTime = String(formData.get("arrivalTime") ?? "");
  const arrivalAtIso = localDateTimeInZoneToUtcIso(
    arrivalDate,
    arrivalTime,
    activeProperty.timezone
  );

  if (!arrivalAtIso) {
    return {
      status: "error",
      message: "Enter a valid arrival date and time.",
      fieldErrors: { arrivalAt: ["Enter a valid arrival date and time."] },
    };
  }

  let parsedRoomsJson: unknown = [];
  try {
    parsedRoomsJson = JSON.parse(String(formData.get("roomsJson") ?? "[]"));
  } catch {
    return {
      status: "error",
      message: "Invalid room selection payload.",
      fieldErrors: { rooms: ["Select at least one valid room."] },
    };
  }

  const parsed = createReservationSchema.safeParse({
    guestId: formData.get("guestId"),
    bookingSource: formData.get("bookingSource"),
    arrivalAt: arrivalAtIso,
    days: formData.get("days"),
    rooms: parsedRoomsJson,
    idempotencyKey: formData.get("idempotencyKey"),
    specialRequests: formData.get("specialRequests"),
    internalNotes: formData.get("internalNotes"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted booking fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const d = parsed.data;
  const { data, error } = await supabase.rpc("create_reservation", {
    _property_id: activeProperty.id,
    _guest_id: d.guestId,
    _booking_source: d.bookingSource,
    _arrival_at: d.arrivalAt,
    _days: d.days,
    _rooms: d.rooms.map((r) => ({
      room_id: r.roomId,
      adults: r.adults,
      children: r.children,
    })),
    _idempotency_key: d.idempotencyKey,
    _special_requests: d.specialRequests,
    _internal_notes: d.internalNotes,
  });

  if (error) {
    return {
      status: "error",
      message: mapReservationDbError(error, "Could not create reservation."),
      conflict: error.code === "23P01",
    };
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.out_reservation_id) {
    return {
      status: "error",
      message: "Reservation response was empty. Please check the reservations list.",
    };
  }

  revalidateReservationRoutes(row.out_reservation_id);

  return {
    status: "success",
    message: `Reservation ${row.out_reservation_code} created.`,
    reservationId: row.out_reservation_id,
    reservationCode: row.out_reservation_code,
    wasReplay: Boolean(row.out_was_replay),
  };
}

export async function cancelReservationAction(
  _prevState: ReservationActionState,
  formData: FormData
): Promise<ReservationActionState> {
  const { supabase, tenant } = await requireReservationActor();

  if (!canCancelOrNoShowReservation(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to cancel reservations.",
    };
  }

  const parsed = cancelReservationSchema.safeParse({
    reservationId: formData.get("reservationId"),
    reason: formData.get("reason"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please enter a valid cancellation reason.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const { error } = await supabase.rpc("cancel_reservation", {
    _reservation_id: parsed.data.reservationId,
    _reason: parsed.data.reason,
  });

  if (error) {
    return {
      status: "error",
      message: mapReservationDbError(error, "Could not cancel reservation."),
    };
  }

  revalidateReservationRoutes(parsed.data.reservationId);

  return {
    status: "success",
    message: "Reservation cancelled and rooms released.",
  };
}

export async function markNoShowAction(
  _prevState: ReservationActionState,
  formData: FormData
): Promise<ReservationActionState> {
  const { supabase, tenant } = await requireReservationActor();

  if (!canCancelOrNoShowReservation(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to mark reservations as no-show.",
    };
  }

  const parsed = markNoShowSchema.safeParse({
    reservationId: formData.get("reservationId"),
    reason: formData.get("reason"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please review the no-show details.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const { error } = await supabase.rpc("mark_reservation_no_show", {
    _reservation_id: parsed.data.reservationId,
    _reason: parsed.data.reason,
  });

  if (error) {
    return {
      status: "error",
      message: mapReservationDbError(
        error,
        "Could not mark reservation as no-show."
      ),
    };
  }

  revalidateReservationRoutes(parsed.data.reservationId);

  return {
    status: "success",
    message: "Reservation marked as no-show and rooms released.",
  };
}

export async function updateReservationNotesAction(
  _prevState: ReservationActionState,
  formData: FormData
): Promise<ReservationActionState> {
  const { supabase, tenant } = await requireReservationActor();

  if (!canManageReservations(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to update reservation notes.",
    };
  }

  const activeProperty = tenant.activeProperty;
  if (!activeProperty) {
    return { status: "error", message: "No active property is selected." };
  }

  const parsed = reservationNotesUpdateSchema.safeParse({
    reservationId: formData.get("reservationId"),
    bookingSource: formData.get("bookingSource"),
    specialRequests: formData.get("specialRequests"),
    internalNotes: formData.get("internalNotes"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Please fix the highlighted notes fields.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const d = parsed.data;
  const { error } = await supabase
    .from("reservations")
    .update({
      booking_source: d.bookingSource,
      special_requests: d.specialRequests,
      internal_notes: d.internalNotes,
    })
    .eq("id", d.reservationId)
    .eq("org_id", tenant.activeOrg.id)
    .eq("property_id", activeProperty.id);

  if (error) {
    return {
      status: "error",
      message: mapReservationDbError(error, "Could not update reservation notes."),
    };
  }

  revalidateReservationRoutes(d.reservationId);

  return {
    status: "success",
    message: "Reservation notes updated.",
  };
}

export async function checkInReservationAction(
  _prevState: ReservationActionState,
  formData: FormData
): Promise<ReservationActionState> {
  const { supabase, tenant } = await requireReservationActor();

  if (!canCheckInOrOutReservation(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to check in guests.",
    };
  }

  const activeProperty = tenant.activeProperty;
  if (!activeProperty) {
    return { status: "error", message: "No active property is selected." };
  }

  let parsedAssignments: unknown = [];
  const rawAssignments = formData.get("roomAssignmentsJson");
  if (typeof rawAssignments === "string" && rawAssignments.trim().length > 0) {
    try {
      parsedAssignments = JSON.parse(rawAssignments);
    } catch {
      return {
        status: "error",
        message: "Invalid room assignment data.",
      };
    }
  }

  const parseFlag = (name: string) => {
    const val = formData.get(name);
    return val === "true" || val === "on";
  };

  const parsed = checkInReservationSchema.safeParse({
    reservationId: formData.get("reservationId"),
    idempotencyKey: formData.get("idempotencyKey"),
    primaryIdType: formData.get("primaryIdType"),
    primaryIdLast4: formData.get("primaryIdLast4"),
    allowDirtyOverride: parseFlag("allowDirtyOverride"),
    allowMissingIdOverride: parseFlag("allowMissingIdOverride"),
    allowEarlyCheckinOverride: parseFlag("allowEarlyCheckinOverride"),
    keepPlannedDueOut: parseFlag("keepPlannedDueOut"),
    overrideReason: formData.get("overrideReason"),
    roomAssignments: parsedAssignments,
  });

  if (!parsed.success) {
    const firstMsg = parsed.error.issues[0]?.message;
    return {
      status: "error",
      message: firstMsg || "Please review the check-in details.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const d = parsed.data;
  const usesOverride =
    d.allowDirtyOverride ||
    d.allowMissingIdOverride ||
    d.allowEarlyCheckinOverride ||
    d.keepPlannedDueOut;

  if (usesOverride && !canOverrideCheckInRules(tenant.activeRole)) {
    return {
      status: "error",
      message:
        "Only Owner, Org Admin, or Property Manager can override check-in rules or due-out times.",
    };
  }

  const rpcRoomAssignments = d.roomAssignments.map((rm) => ({
    reservation_room_id: rm.reservationRoomId,
    room_id: rm.roomId,
    adults: rm.adults,
    children: rm.children,
    stay_guests: rm.stayGuests.map((g) => ({
      full_name: g.fullName,
      guest_kind: g.guestKind,
      is_primary: g.isPrimary,
      id_type: g.idType ?? null,
      id_last4: g.idLast4 ?? null,
    })),
  }));

  const { data, error } = await supabase.rpc("check_in_reservation", {
    _reservation_id: d.reservationId,
    _idempotency_key: d.idempotencyKey,
    _room_assignments: rpcRoomAssignments,
    _primary_id_type: d.primaryIdType ?? null,
    _primary_id_last4: d.primaryIdLast4 ?? null,
    _allow_dirty_override: d.allowDirtyOverride,
    _allow_missing_id_override: d.allowMissingIdOverride,
    _allow_early_checkin_override: d.allowEarlyCheckinOverride,
    _keep_planned_due_out: d.keepPlannedDueOut,
    _override_reason: d.overrideReason,
  });

  if (error) {
    return {
      status: "error",
      message: mapReservationDbError(error, "Could not complete check-in."),
      conflict: error.code === "23P01",
    };
  }

  const row = Array.isArray(data) ? data[0] : data;
  revalidateReservationRoutes(d.reservationId);

  return {
    status: "success",
    message: row?.out_was_replay
      ? "Check-in was already recorded."
      : "Guest checked in successfully.",
    reservationId: d.reservationId,
    wasReplay: Boolean(row?.out_was_replay),
  };
}

export async function createWalkInAndCheckInAction(
  _prevState: ReservationActionState,
  formData: FormData
): Promise<ReservationActionState> {
  const { supabase, tenant } = await requireReservationActor();

  if (!canCheckInOrOutReservation(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to create or check in walk-ins.",
    };
  }

  const activeProperty = tenant.activeProperty;
  if (!activeProperty) {
    return { status: "error", message: "No active property is selected." };
  }

  const arrivalDate = String(formData.get("arrivalDate") ?? "");
  const arrivalTime = String(formData.get("arrivalTime") ?? "");
  const arrivalAtIso = localDateTimeInZoneToUtcIso(
    arrivalDate,
    arrivalTime,
    activeProperty.timezone
  );

  if (!arrivalAtIso) {
    return {
      status: "error",
      message: "Enter a valid arrival date and time.",
      fieldErrors: { arrivalAt: ["Enter a valid arrival date and time."] },
    };
  }

  let parsedRoomsJson: unknown = [];
  try {
    parsedRoomsJson = JSON.parse(String(formData.get("roomsJson") ?? "[]"));
  } catch {
    return {
      status: "error",
      message: "Invalid room selection payload.",
      fieldErrors: { rooms: ["Select at least one valid room."] },
    };
  }

  const parsedBooking = createReservationSchema.safeParse({
    guestId: formData.get("guestId"),
    bookingSource: formData.get("bookingSource"),
    arrivalAt: arrivalAtIso,
    days: formData.get("days"),
    rooms: parsedRoomsJson,
    idempotencyKey: formData.get("idempotencyKey"),
    specialRequests: formData.get("specialRequests"),
    internalNotes: formData.get("internalNotes"),
  });

  if (!parsedBooking.success) {
    return {
      status: "error",
      message: "Please fix the highlighted booking fields.",
      fieldErrors: toFieldErrors(parsedBooking.error),
    };
  }

  if (parsedBooking.data.bookingSource !== "walk_in") {
    return {
      status: "error",
      message: "Reserve and check in now is available only for walk-in bookings.",
    };
  }

  const checkinKey = String(formData.get("checkinIdempotencyKey") ?? "").trim();
  if (
    checkinKey.length < MIN_IDEMPOTENCY_KEY_LEN ||
    checkinKey.length > MAX_IDEMPOTENCY_KEY_LEN ||
    checkinKey === parsedBooking.data.idempotencyKey
  ) {
    return {
      status: "error",
      message: "A distinct check-in submission key is required for walk-in check-in.",
    };
  }

  const rawPrimaryIdType = String(formData.get("primaryIdType") ?? "").trim();
  const rawPrimaryIdLast4 = String(formData.get("primaryIdLast4") ?? "").trim();
  let primaryIdType: string | null = null;
  let primaryIdLast4: string | null = null;
  if (rawPrimaryIdType || rawPrimaryIdLast4) {
    const idParsed = guestIdentitySchema.safeParse({
      idType: rawPrimaryIdType,
      idLast4: rawPrimaryIdLast4,
    });
    if (!idParsed.success) {
      return {
        status: "error",
        message: "Please enter a valid primary ID type and last 4 alphanumeric characters.",
        fieldErrors: toFieldErrors(idParsed.error),
      };
    }
    primaryIdType = idParsed.data.idType;
    primaryIdLast4 = idParsed.data.idLast4;
  }

  const d = parsedBooking.data;
  const { data: createData, error: createError } = await supabase.rpc(
    "create_reservation",
    {
      _property_id: activeProperty.id,
      _guest_id: d.guestId,
      _booking_source: "walk_in",
      _arrival_at: d.arrivalAt,
      _days: d.days,
      _rooms: d.rooms.map((r) => ({
        room_id: r.roomId,
        adults: r.adults,
        children: r.children,
      })),
      _idempotency_key: d.idempotencyKey,
      _special_requests: d.specialRequests,
      _internal_notes: d.internalNotes,
    }
  );

  if (createError) {
    return {
      status: "error",
      message: mapReservationDbError(createError, "Could not create reservation."),
      conflict: createError.code === "23P01",
    };
  }

  const createdRow = Array.isArray(createData) ? createData[0] : createData;
  if (!createdRow?.out_reservation_id) {
    return {
      status: "error",
      message: "Reservation response was empty. Please check the reservations list.",
    };
  }

  const reservationId = createdRow.out_reservation_id as string;
  const reservationCode = createdRow.out_reservation_code as string;

  // Step 2: check in immediately using the second idempotency key.
  // For multi-room walk-ins, assign primary adult cleanly on the first created reservation_room row
  // and default companion adult names only if single room; multi-room needs explicit named adults.
  const { error: ciError } = await supabase.rpc("check_in_reservation", {
    _reservation_id: reservationId,
    _idempotency_key: checkinKey,
    _room_assignments: [],
    _primary_id_type: primaryIdType,
    _primary_id_last4: primaryIdLast4,
  });

  revalidateReservationRoutes(reservationId);

  if (ciError) {
    const ciReason = mapReservationDbError(
      ciError,
      "Check-in could not be completed automatically."
    );
    return {
      status: "error",
      partialSuccess: true,
      reservationId,
      reservationCode,
      conflict: ciError.code === "23P01",
      message: `Reservation ${reservationCode} is saved, but automatic check-in failed: ${ciReason} Open the booking to complete check-in.`,
    };
  }

  return {
    status: "success",
    message: `Walk-in ${reservationCode} created and checked in.`,
    reservationId,
    reservationCode,
    wasReplay: Boolean(createdRow.out_was_replay),
  };
}

export async function updateStayGuestsAction(
  _prevState: ReservationActionState,
  formData: FormData
): Promise<ReservationActionState> {
  const { supabase, tenant } = await requireReservationActor();

  if (!canCheckInOrOutReservation(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to update stay guests.",
    };
  }

  if (!tenant.activeProperty) {
    return { status: "error", message: "No active property is selected." };
  }

  let parsedGuests: unknown = [];
  try {
    parsedGuests = JSON.parse(String(formData.get("guestsJson") ?? "[]"));
  } catch {
    return {
      status: "error",
      message: "Invalid guest list data.",
    };
  }

  const parsed = updateStayGuestsSchema.safeParse({
    reservationRoomId: formData.get("reservationRoomId"),
    guests: parsedGuests,
    note: formData.get("note"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message:
        parsed.error.issues[0]?.message ?? "Please review the stay guest entries.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const d = parsed.data;
  const reservationId = String(formData.get("reservationId") ?? "").trim();

  // Preserve omitted keys vs explicit JSON null cleanly for update_stay_guests
  const rpcGuests = d.guests.map((g) => {
    const entry: Record<string, unknown> = {
      full_name: g.fullName,
      guest_kind: g.guestKind,
      is_active: g.isActive,
    };
    if (g.id) entry.id = g.id;
    if (g.idType !== undefined) entry.id_type = g.idType;
    if (g.idLast4 !== undefined) entry.id_last4 = g.idLast4;
    return entry;
  });

  const { error } = await supabase.rpc("update_stay_guests", {
    _reservation_room_id: d.reservationRoomId,
    _guests: rpcGuests,
    _note: d.note,
  });

  if (error) {
    return {
      status: "error",
      message: mapReservationDbError(error, "Could not update stay guests."),
    };
  }

  revalidateReservationRoutes(reservationId || undefined);

  return {
    status: "success",
    message: "Stay guest list updated.",
  };
}

export async function checkOutReservationAction(
  _prevState: ReservationActionState,
  formData: FormData
): Promise<ReservationActionState> {
  const { supabase, tenant } = await requireReservationActor();

  if (!canCheckInOrOutReservation(tenant.activeRole)) {
    return {
      status: "error",
      message: "You do not have permission to check out guests.",
    };
  }

  if (!tenant.activeProperty) {
    return { status: "error", message: "No active property is selected." };
  }

  const parsed = checkOutReservationSchema.safeParse({
    reservationId: formData.get("reservationId"),
    idempotencyKey: formData.get("idempotencyKey"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Invalid check-out submission.",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const { data, error } = await supabase.rpc("check_out_reservation", {
    _reservation_id: parsed.data.reservationId,
    _idempotency_key: parsed.data.idempotencyKey,
  });

  if (error) {
    return {
      status: "error",
      message: mapReservationDbError(error, "Could not complete check-out."),
    };
  }

  const row = Array.isArray(data) ? data[0] : data;
  const overstayMinutes = Number(row?.out_overstay_minutes ?? 0);

  revalidateReservationRoutes(parsed.data.reservationId);

  return {
    status: "success",
    reservationId: parsed.data.reservationId,
    overstayMinutes,
    wasReplay: Boolean(row?.out_was_replay),
    message: row?.out_was_replay
      ? "Check-out was already recorded."
      : `Guest checked out. Rooms marked dirty for housekeeping.${
          overstayMinutes > 0
            ? ` Overstay recorded: ${overstayMinutes} min (billing comes in Phase 3).`
            : ""
        }`,
  };
}
