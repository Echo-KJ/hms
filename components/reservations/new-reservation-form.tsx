"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useMemo, useState, useTransition } from "react";
import {
  createGuestInlineAction,
  createReservationAction,
  createWalkInAndCheckInAction,
  fetchAvailableRoomsAction,
  findGuestsByMobileAction,
  type AvailableRoomItem,
  type CreateGuestActionState,
  type GuestSearchItem,
  type ReservationActionState,
} from "@/app/reservations/actions";
import { formatDateTime12hInZone } from "@/lib/reservations/dates";
import {
  computeReservationTotalBeforeTaxPaise,
  computeRolling24hWindow,
  computeRoomChargePaise,
  formatPaiseBeforeTax,
} from "@/lib/reservations/pricing";
import { normalizeIndianMobile } from "@/lib/reservations/search";
import {
  localDateTimeInZoneToUtcIso,
  utcIsoToLocalDateAndTime,
} from "@/lib/rooms/format";
import { GUEST_ID_TYPES } from "@/lib/validation/reservations";

const INITIAL_RES_STATE: ReservationActionState = { status: "idle" };
const INITIAL_GUEST_STATE: CreateGuestActionState = { status: "idle" };

const ID_TYPE_LABELS: Record<(typeof GUEST_ID_TYPES)[number], string> = {
  aadhaar: "Aadhaar",
  passport: "Passport",
  driving_licence: "Driving Licence",
  voter_id: "Voter ID",
  pan: "PAN Card",
  other: "Other ID",
};

interface SelectedRoomEntry {
  roomId: string;
  adults: number;
  children: number;
}

export function NewReservationForm({
  timezone,
  currencyCode,
  initialDate,
  initialTime,
  nowDate,
  nowTime,
  initialCheckoutLabel,
  initialRooms,
  prefilledRoomId,
}: {
  timezone: string;
  currencyCode: string;
  initialDate: string;
  initialTime: string;
  nowDate: string;
  nowTime: string;
  initialCheckoutLabel: string;
  initialRooms: AvailableRoomItem[];
  prefilledRoomId: string | null;
}) {
  const router = useRouter();
  const [resState, submitReservationAction, isSubmitting] = useActionState(
    createReservationAction,
    INITIAL_RES_STATE
  );
  const [walkInState, submitWalkInAndCheckInAction, isWalkInSubmitting] =
    useActionState(createWalkInAndCheckInAction, INITIAL_RES_STATE);
  const [guestState, submitInlineGuestAction, isCreatingGuest] = useActionState(
    createGuestInlineAction,
    INITIAL_GUEST_STATE
  );

  // Generated once when form mounts so a double-tap reuses the same key
  const [idempotencyKey] = useState<string>(() => crypto.randomUUID());
  const [checkinIdempotencyKey] = useState<string>(() => crypto.randomUUID());

  const [bookingSource, setBookingSource] = useState<"phone" | "walk_in">("phone");
  const [reserveAndCheckInNow, setReserveAndCheckInNow] = useState(false);
  const [primaryIdType, setPrimaryIdType] = useState("");
  const [primaryIdLast4, setPrimaryIdLast4] = useState("");
  const [arrivalDate, setArrivalDate] = useState(initialDate);
  const [arrivalTime, setArrivalTime] = useState(initialTime);
  const [days, setDays] = useState(1);

  const [availableRooms, setAvailableRooms] = useState<AvailableRoomItem[]>(
    initialRooms
  );
  const [roomsLoading, startRoomsTransition] = useTransition();
  const [roomsFetchError, setRoomsFetchError] = useState<string | null>(null);

  const [selectedRooms, setSelectedRooms] = useState<Record<string, SelectedRoomEntry>>(
    () => {
      if (!prefilledRoomId) return {};
      const match = initialRooms.find((r) => r.roomId === prefilledRoomId);
      if (!match) return {};
      return {
        [match.roomId]: {
          roomId: match.roomId,
          adults: Math.min(match.baseOccupancy, match.maxAdults),
          children: 0,
        },
      };
    }
  );

  // Guest search & inline create state
  const [mobileQuery, setMobileQuery] = useState("");
  const [guestMatches, setGuestMatches] = useState<GuestSearchItem[]>([]);
  const [guestSearchMessage, setGuestSearchMessage] = useState<string | null>(null);
  const [searchingGuests, startGuestSearch] = useTransition();
  const [selectedGuest, setSelectedGuest] = useState<GuestSearchItem | null>(null);
  const [showCreateGuest, setShowCreateGuest] = useState(false);

  const [specialRequests, setSpecialRequests] = useState("");
  const [internalNotes, setInternalNotes] = useState("");

  // Compute exact rolling-24h checkout display live in the property timezone
  const checkoutDisplay = useMemo(() => {
    const arrivalIso = localDateTimeInZoneToUtcIso(
      arrivalDate,
      arrivalTime,
      timezone
    );
    if (!arrivalIso || !Number.isSafeInteger(days) || days < 1 || days > 90) {
      return initialCheckoutLabel;
    }
    const win = computeRolling24hWindow(arrivalIso, days);
    return formatDateTime12hInZone(win.departureAtIso, timezone);
  }, [arrivalDate, arrivalTime, days, timezone, initialCheckoutLabel]);

  const arrivalDisplay = useMemo(() => {
    const arrivalIso = localDateTimeInZoneToUtcIso(
      arrivalDate,
      arrivalTime,
      timezone
    );
    if (!arrivalIso) return "";
    return formatDateTime12hInZone(arrivalIso, timezone);
  }, [arrivalDate, arrivalTime, timezone]);

  function refreshAvailableRooms(nextDate: string, nextTime: string, nextDays: number) {
    setRoomsFetchError(null);
    startRoomsTransition(async () => {
      const result = await fetchAvailableRoomsAction({
        arrivalDate: nextDate,
        arrivalTime: nextTime,
        days: nextDays,
      });
      if (result.status === "error") {
        setRoomsFetchError(result.message ?? "Could not check room availability.");
        return;
      }
      const nextRooms = result.rooms ?? [];
      setAvailableRooms(nextRooms);
      const validIds = new Set(nextRooms.map((r) => r.roomId));
      setSelectedRooms((prev) => {
        const filtered: Record<string, SelectedRoomEntry> = {};
        for (const [id, entry] of Object.entries(prev)) {
          if (validIds.has(id)) filtered[id] = entry;
        }
        return filtered;
      });
    });
  }

  const activeSubmitState = reserveAndCheckInNow ? walkInState : resState;
  const isBusySubmitting = isSubmitting || isWalkInSubmitting;

  useEffect(() => {
    if (resState.status === "success" && resState.reservationId) {
      router.push(`/reservations/${resState.reservationId}`);
    }
  }, [resState.status, resState.reservationId, router]);

  useEffect(() => {
    if (walkInState.status === "success" && walkInState.reservationId) {
      router.push(`/reservations/${walkInState.reservationId}`);
    }
  }, [walkInState.status, walkInState.reservationId, router]);

  useEffect(() => {
    if (activeSubmitState.status === "error" && activeSubmitState.conflict) {
      startRoomsTransition(async () => {
        const result = await fetchAvailableRoomsAction({
          arrivalDate,
          arrivalTime,
          days,
        });
        if (result.status === "success" && result.rooms) {
          const nextRooms = result.rooms;
          setAvailableRooms(nextRooms);
          const validIds = new Set(nextRooms.map((r) => r.roomId));
          setSelectedRooms((prev) => {
            const filtered: Record<string, SelectedRoomEntry> = {};
            for (const [id, entry] of Object.entries(prev)) {
              if (validIds.has(id)) filtered[id] = entry;
            }
            return filtered;
          });
        }
      });
    }
  }, [activeSubmitState, arrivalDate, arrivalTime, days]);

  // Auto-select newly created guest cleanly when inline creation succeeds
  const activeSelectedGuest = guestState.createdGuest ?? selectedGuest;

  function handleSelectBookingSource(src: "phone" | "walk_in") {
    setBookingSource(src);
    if (src === "phone") {
      setReserveAndCheckInNow(false);
    } else {
      const freshLocal = utcIsoToLocalDateAndTime(
        new Date().toISOString(),
        timezone
      );
      const d = freshLocal.date || nowDate;
      const t = freshLocal.time || nowTime;
      setArrivalDate(d);
      setArrivalTime(t);
      refreshAvailableRooms(d, t, days);
    }
  }

  function handleSearchGuest() {
    setGuestSearchMessage(null);
    startGuestSearch(async () => {
      const res = await findGuestsByMobileAction(mobileQuery);
      if (res.status === "error") {
        setGuestSearchMessage(res.message ?? "Could not search guests.");
        setGuestMatches([]);
        return;
      }
      const list = res.guests ?? [];
      setGuestMatches(list);
      if (list.length === 0) {
        setGuestSearchMessage(
          "No existing guest found for that mobile. Create a new guest below."
        );
      } else if (list.length === 1) {
        setSelectedGuest(list[0]);
      } else {
        setGuestSearchMessage(
          `Found ${list.length} guest profiles sharing that mobile number. Pick the right guest:`
        );
      }
    });
  }

  function toggleRoomSelection(room: AvailableRoomItem) {
    setSelectedRooms((prev) => {
      if (prev[room.roomId]) {
        const copy = { ...prev };
        delete copy[room.roomId];
        return copy;
      }
      return {
        ...prev,
        [room.roomId]: {
          roomId: room.roomId,
          adults: Math.min(room.baseOccupancy, room.maxAdults),
          children: 0,
        },
      };
    });
  }

  function updateRoomOccupancy(
    room: AvailableRoomItem,
    nextAdults: number,
    nextChildren: number
  ) {
    const safeAdults = Math.max(1, Math.min(room.maxAdults, nextAdults));
    const maxAllowedChildren = Math.min(
      room.maxChildren,
      Math.max(0, room.maxOccupancy - safeAdults)
    );
    const safeChildren = Math.max(0, Math.min(maxAllowedChildren, nextChildren));

    setSelectedRooms((prev) => {
      if (!prev[room.roomId]) return prev;
      return {
        ...prev,
        [room.roomId]: {
          roomId: room.roomId,
          adults: safeAdults,
          children: safeChildren,
        },
      };
    });
  }

  const roomsGroupedByType = useMemo(() => {
    const groups = new Map<
      string,
      {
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
        rooms: AvailableRoomItem[];
      }
    >();

    for (const rm of availableRooms) {
      let grp = groups.get(rm.roomTypeId);
      if (!grp) {
        grp = {
          roomTypeId: rm.roomTypeId,
          roomTypeCode: rm.roomTypeCode,
          roomTypeName: rm.roomTypeName,
          baseOccupancy: rm.baseOccupancy,
          maxOccupancy: rm.maxOccupancy,
          maxAdults: rm.maxAdults,
          maxChildren: rm.maxChildren,
          baseRatePaise: rm.baseRatePaise,
          extraAdultRatePaise: rm.extraAdultRatePaise,
          extraChildRatePaise: rm.extraChildRatePaise,
          rooms: [],
        };
        groups.set(rm.roomTypeId, grp);
      }
      grp.rooms.push(rm);
    }
    return Array.from(groups.values());
  }, [availableRooms]);

  const selectedRoomDetails = useMemo(() => {
    const roomById = new Map(availableRooms.map((r) => [r.roomId, r]));
    const items: Array<{
      room: AvailableRoomItem;
      adults: number;
      children: number;
      breakdown: ReturnType<typeof computeRoomChargePaise>;
    }> = [];

    for (const sel of Object.values(selectedRooms)) {
      const room = roomById.get(sel.roomId);
      if (!room) continue;
      const breakdown = computeRoomChargePaise({
        days,
        ratePer24hPaise: room.baseRatePaise,
        extraAdultRatePaise: room.extraAdultRatePaise,
        extraChildRatePaise: room.extraChildRatePaise,
        baseOccupancySnapshot: room.baseOccupancy,
        adults: sel.adults,
        children: sel.children,
      });
      items.push({ room, adults: sel.adults, children: sel.children, breakdown });
    }
    return items;
  }, [availableRooms, selectedRooms, days]);

  const totalPreview = useMemo(() => {
    if (selectedRoomDetails.length === 0) {
      return { totalBeforeTaxPaise: 0, taxLabel: "before tax" as const };
    }
    return computeReservationTotalBeforeTaxPaise(
      selectedRoomDetails.map((d) => ({
        ratePer24hPaise: d.room.baseRatePaise,
        extraAdultRatePaise: d.room.extraAdultRatePaise,
        extraChildRatePaise: d.room.extraChildRatePaise,
        baseOccupancySnapshot: d.room.baseOccupancy,
        adults: d.adults,
        children: d.children,
      })),
      days
    );
  }, [selectedRoomDetails, days]);

  const normalizedMobileInfo = mobileQuery.trim()
    ? normalizeIndianMobile(mobileQuery)
    : null;
  const normalizedSearchPreview = normalizedMobileInfo?.isValid
    ? normalizedMobileInfo.normalized
    : "";

  return (
    <div className="space-y-6">
      {/* Step 1: Timing & Booking Source */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <h2 className="text-base font-semibold text-slate-900">
          1. Stay Timing &amp; Source
        </h2>

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => handleSelectBookingSource("phone")}
            className={`min-h-11 rounded-lg border px-4 py-2 text-sm font-medium ${
              bookingSource === "phone"
                ? "border-slate-900 bg-slate-900 text-white"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            Phone booking
          </button>
          <button
            type="button"
            onClick={() => handleSelectBookingSource("walk_in")}
            className={`min-h-11 rounded-lg border px-4 py-2 text-sm font-medium ${
              bookingSource === "walk_in"
                ? "border-slate-900 bg-slate-900 text-white"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            Walk-in (defaults to now)
          </button>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <div>
            <label
              htmlFor="arrivalDate"
              className="block text-xs font-medium text-slate-700"
            >
              Arrival date
            </label>
            <input
              id="arrivalDate"
              type="date"
              value={arrivalDate}
              onChange={(e) => {
                const next = e.target.value;
                setArrivalDate(next);
                if (next && arrivalTime) {
                  refreshAvailableRooms(next, arrivalTime, days);
                }
              }}
              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor="arrivalTime"
              className="block text-xs font-medium text-slate-700"
            >
              Arrival time ({timezone})
            </label>
            <input
              id="arrivalTime"
              type="time"
              value={arrivalTime}
              onChange={(e) => {
                const next = e.target.value;
                setArrivalTime(next);
                if (arrivalDate && next) {
                  refreshAvailableRooms(arrivalDate, next, days);
                }
              }}
              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor="stayDays"
              className="block text-xs font-medium text-slate-700"
            >
              Days (24h each)
            </label>
            <input
              id="stayDays"
              type="number"
              min={1}
              max={90}
              step={1}
              value={days}
              onChange={(e) => {
                const next = Math.max(
                  1,
                  Math.min(90, Number.parseInt(e.target.value || "1", 10) || 1)
                );
                setDays(next);
                if (arrivalDate && arrivalTime) {
                  refreshAvailableRooms(arrivalDate, arrivalTime, next);
                }
              }}
              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-800">
          {arrivalDisplay ? (
            <p>
              Check-in: <span className="font-medium">{arrivalDisplay}</span>
            </p>
          ) : null}
          <p className="mt-0.5 font-medium text-slate-900">
            Exact check-out (rolling 24h): {checkoutDisplay}
          </p>
        </div>
      </section>

      {/* Step 2: Guest Search & Inline Creation */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">
            2. Guest Profile
          </h2>
          <button
            type="button"
            onClick={() => setShowCreateGuest((v) => !v)}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {showCreateGuest ? "Hide new guest form" : "+ Create new guest"}
          </button>
        </div>

        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label
              htmlFor="guestMobileSearch"
              className="block text-xs font-medium text-slate-700"
            >
              Find existing guest by mobile number
            </label>
            <input
              id="guestMobileSearch"
              type="tel"
              value={mobileQuery}
              onChange={(e) => setMobileQuery(e.target.value)}
              placeholder="e.g. 9876543210"
              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
            {normalizedSearchPreview ? (
              <p className="mt-1 text-[11px] text-slate-500">
                Normalized lookup: <span className="font-mono">{normalizedSearchPreview}</span>
              </p>
            ) : null}
          </div>
          <button
            type="button"
            disabled={searchingGuests || mobileQuery.trim().length < 3}
            onClick={handleSearchGuest}
            className="min-h-11 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {searchingGuests ? "Searching..." : "Find guest"}
          </button>
        </div>

        {guestSearchMessage ? (
          <p className="mt-3 text-xs text-slate-700">{guestSearchMessage}</p>
        ) : null}

        {guestMatches.length > 0 ? (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {guestMatches.map((g) => {
              const isSelected = activeSelectedGuest?.id === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setSelectedGuest(g)}
                  className={`min-h-11 rounded-xl border p-3 text-left text-sm transition ${
                    isSelected
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-900 hover:border-slate-400"
                  }`}
                >
                  <p className="font-medium">{g.fullName}</p>
                  <p
                    className={`text-xs ${
                      isSelected ? "text-slate-200" : "text-slate-600"
                    }`}
                  >
                    {g.mobile}
                    {g.city ? ` · ${g.city}` : ""}
                  </p>
                </button>
              );
            })}
          </div>
        ) : null}

        {activeSelectedGuest ? (
          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950">
            Selected guest:{" "}
            <span className="font-semibold">{activeSelectedGuest.fullName}</span> (
            <span className="font-mono">{activeSelectedGuest.mobile}</span>)
          </div>
        ) : null}

        {showCreateGuest ? (
          <form
            action={submitInlineGuestAction}
            className="mt-5 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2"
          >
            <h3 className="sm:col-span-2 text-sm font-semibold text-slate-900">
              Inline Guest Registration
            </h3>

            <div>
              <label
                htmlFor="guestFullName"
                className="block text-xs font-medium text-slate-700"
              >
                Full name *
              </label>
              <input
                id="guestFullName"
                name="fullName"
                type="text"
                required
                maxLength={120}
                placeholder="Rajesh Sharma"
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
              {guestState.fieldErrors?.fullName?.[0] ? (
                <p className="mt-1 text-xs text-red-600">
                  {guestState.fieldErrors.fullName[0]}
                </p>
              ) : null}
            </div>

            <div>
              <label
                htmlFor="guestMobile"
                className="block text-xs font-medium text-slate-700"
              >
                Mobile * (10-digit starting 6–9, or +country code)
              </label>
              <input
                id="guestMobile"
                name="mobile"
                type="tel"
                required
                defaultValue={mobileQuery}
                placeholder="9876543210"
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
              {guestState.fieldErrors?.mobile?.[0] ? (
                <p className="mt-1 text-xs text-red-600">
                  {guestState.fieldErrors.mobile[0]}
                </p>
              ) : null}
            </div>

            <div>
              <label
                htmlFor="guestEmail"
                className="block text-xs font-medium text-slate-700"
              >
                Email (optional)
              </label>
              <input
                id="guestEmail"
                name="email"
                type="email"
                maxLength={254}
                placeholder="guest@example.com"
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="guestCity"
                className="block text-xs font-medium text-slate-700"
              >
                City (optional)
              </label>
              <input
                id="guestCity"
                name="city"
                type="text"
                maxLength={80}
                placeholder="Jaipur"
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="guestIdType"
                className="block text-xs font-medium text-slate-700"
              >
                ID type (optional)
              </label>
              <select
                id="guestIdType"
                name="idType"
                defaultValue=""
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="">None now</option>
                {GUEST_ID_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {ID_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="guestIdLast4"
                className="block text-xs font-medium text-slate-700"
              >
                ID last 4 characters (last 4 only, never type the full number)
              </label>
              <input
                id="guestIdLast4"
                name="idLast4"
                type="text"
                maxLength={4}
                placeholder="1234"
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm uppercase text-slate-900"
              />
              {guestState.fieldErrors?.idLast4?.[0] ? (
                <p className="mt-1 text-xs text-red-600">
                  {guestState.fieldErrors.idLast4[0]}
                </p>
              ) : null}
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="guestNotes"
                className="block text-xs font-medium text-slate-700"
              >
                Guest notes (optional)
              </label>
              <input
                id="guestNotes"
                name="notes"
                type="text"
                maxLength={500}
                placeholder="Prefers ground floor room"
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </div>

            {guestState.status === "error" && guestState.message ? (
              <div className="sm:col-span-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {guestState.message}
              </div>
            ) : null}

            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={isCreatingGuest}
                className="min-h-11 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {isCreatingGuest ? "Saving guest..." : "Save & select guest"}
              </button>
            </div>
          </form>
        ) : null}
      </section>

      {/* Step 3: Available Rooms (from list_available_rooms RPC only) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              3. Available Rooms ({availableRooms.length})
            </h2>
            <p className="text-xs text-slate-500">
              Verified live for {days} x 24h stay starting {arrivalDisplay || arrivalDate}
            </p>
          </div>
          <button
            type="button"
            disabled={roomsLoading}
            onClick={() => refreshAvailableRooms(arrivalDate, arrivalTime, days)}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {roomsLoading ? "Checking..." : "Refresh availability"}
          </button>
        </div>

        {roomsFetchError ? (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
            {roomsFetchError}
          </div>
        ) : null}

        {roomsGroupedByType.length === 0 ? (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-600">
            No rooms are available for the selected window. Try adjusting arrival time or days.
          </div>
        ) : (
          <div className="mt-4 space-y-5">
            {roomsGroupedByType.map((grp) => (
              <div
                key={grp.roomTypeId}
                className="rounded-xl border border-slate-200 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      {grp.roomTypeName} ({grp.roomTypeCode})
                    </h3>
                    <p className="text-xs text-slate-600">
                      Base {grp.baseOccupancy} guests · Max {grp.maxOccupancy} ({grp.maxAdults}A / {grp.maxChildren}C)
                    </p>
                  </div>
                  <div className="text-right text-xs text-slate-700">
                    <p className="font-semibold text-slate-900">
                      {formatPaiseBeforeTax(grp.baseRatePaise, currencyCode)} / 24h
                    </p>
                    <p>
                      Extra adult: {formatPaiseBeforeTax(grp.extraAdultRatePaise, currencyCode)} · Extra child:{" "}
                      {formatPaiseBeforeTax(grp.extraChildRatePaise, currencyCode)}
                    </p>
                  </div>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {grp.rooms.map((rm) => {
                    const sel = selectedRooms[rm.roomId];
                    return (
                      <div
                        key={rm.roomId}
                        className={`rounded-xl border p-3 transition ${
                          sel
                            ? "border-slate-900 bg-slate-50"
                            : "border-slate-200 bg-white"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleRoomSelection(rm)}
                          className="flex min-h-11 w-full items-center justify-between gap-2 text-left"
                        >
                          <div>
                            <p className="text-sm font-semibold text-slate-900">
                              Room {rm.roomNumber}
                            </p>
                            <p className="text-xs text-slate-500">
                              {rm.floor ? `Floor ${rm.floor}` : ""}
                              {rm.wing ? ` · ${rm.wing}` : ""}
                            </p>
                          </div>
                          <span
                            className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                              sel
                                ? "bg-slate-900 text-white"
                                : "border border-slate-300 bg-white text-slate-700"
                            }`}
                          >
                            {sel ? "Selected ✓" : "Select"}
                          </span>
                        </button>

                        {sel ? (
                          <div className="mt-3 grid grid-cols-2 gap-2 border-t border-slate-200 pt-3">
                            <div>
                              <label
                                htmlFor={`adults-${rm.roomId}`}
                                className="block text-[11px] font-medium text-slate-600"
                              >
                                Adults (1–{rm.maxAdults})
                              </label>
                              <input
                                id={`adults-${rm.roomId}`}
                                type="number"
                                min={1}
                                max={rm.maxAdults}
                                value={sel.adults}
                                onChange={(e) =>
                                  updateRoomOccupancy(
                                    rm,
                                    Number.parseInt(e.target.value || "1", 10) || 1,
                                    sel.children
                                  )
                                }
                                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-sm text-slate-900"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`children-${rm.roomId}`}
                                className="block text-[11px] font-medium text-slate-600"
                              >
                                Children (0–{Math.min(rm.maxChildren, rm.maxOccupancy - sel.adults)})
                              </label>
                              <input
                                id={`children-${rm.roomId}`}
                                type="number"
                                min={0}
                                max={Math.min(
                                  rm.maxChildren,
                                  Math.max(0, rm.maxOccupancy - sel.adults)
                                )}
                                value={sel.children}
                                onChange={(e) =>
                                  updateRoomOccupancy(
                                    rm,
                                    sel.adults,
                                    Number.parseInt(e.target.value || "0", 10) || 0
                                  )
                                }
                                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-sm text-slate-900"
                              />
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Step 4: Rate Preview & Confirm Submission */}
      <form
        action={
          reserveAndCheckInNow
            ? submitWalkInAndCheckInAction
            : submitReservationAction
        }
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6 space-y-4"
      >
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <input
          type="hidden"
          name="checkinIdempotencyKey"
          value={checkinIdempotencyKey}
        />
        <input type="hidden" name="guestId" value={activeSelectedGuest?.id ?? ""} />
        <input type="hidden" name="bookingSource" value={bookingSource} />
        <input type="hidden" name="arrivalDate" value={arrivalDate} />
        <input type="hidden" name="arrivalTime" value={arrivalTime} />
        <input type="hidden" name="days" value={String(days)} />
        <input
          type="hidden"
          name="roomsJson"
          value={JSON.stringify(Object.values(selectedRooms))}
        />

        <h2 className="text-base font-semibold text-slate-900">
          4. Rate Preview &amp; Confirm
        </h2>

        {selectedRoomDetails.length === 0 ? (
          <p className="text-sm text-slate-600">
            Select a guest and at least one available room above to see the rate preview.
          </p>
        ) : (
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
            {selectedRoomDetails.map(({ room, adults, children, breakdown }) => (
              <div
                key={room.roomId}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2 last:border-b-0 last:pb-0"
              >
                <div>
                  <span className="font-medium text-slate-900">
                    Room {room.roomNumber} ({room.roomTypeCode})
                  </span>{" "}
                  · {adults}A{children > 0 ? `, ${children}C` : ""} · {days}d
                </div>
                <span className="font-medium text-slate-900">
                  {formatPaiseBeforeTax(breakdown.totalBeforeTaxPaise, currencyCode)}
                </span>
              </div>
            ))}
            <div className="flex items-center justify-between pt-2 text-base font-semibold text-slate-950">
              <span>Estimated Total (before tax)</span>
              <span>
                {formatPaiseBeforeTax(totalPreview.totalBeforeTaxPaise, currencyCode)}
              </span>
            </div>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="specialRequests"
              className="block text-xs font-medium text-slate-700"
            >
              Special requests (optional)
            </label>
            <input
              id="specialRequests"
              name="specialRequests"
              type="text"
              maxLength={500}
              value={specialRequests}
              onChange={(e) => setSpecialRequests(e.target.value)}
              placeholder="Extra pillows, quiet wing..."
              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label
              htmlFor="internalNotes"
              className="block text-xs font-medium text-slate-700"
            >
              Internal front desk notes (optional)
            </label>
            <input
              id="internalNotes"
              name="internalNotes"
              type="text"
              maxLength={500}
              value={internalNotes}
              onChange={(e) => setInternalNotes(e.target.value)}
              placeholder="Caller confirmed arrival window..."
              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
        </div>

        {bookingSource === "walk_in" ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
            <label className="flex min-h-11 cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={reserveAndCheckInNow}
                onChange={(e) => setReserveAndCheckInNow(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              <div>
                <span className="text-sm font-medium text-slate-900">
                  Reserve and check in now
                </span>
                <p className="text-xs text-slate-600">
                  Saves the walk-in booking and immediately checks the guest in using two separate idempotency keys.
                </p>
              </div>
            </label>

            {reserveAndCheckInNow ? (
              <div className="grid gap-3 border-t border-slate-200 pt-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="walkinPrimaryIdType"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Primary guest ID type
                  </label>
                  <select
                    id="walkinPrimaryIdType"
                    name="primaryIdType"
                    value={primaryIdType}
                    onChange={(e) => setPrimaryIdType(e.target.value)}
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                  >
                    <option value="">Use ID already on file / select...</option>
                    {GUEST_ID_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {ID_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="walkinPrimaryIdLast4"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Last 4 digits/chars only (last 4 only, never type the full number)
                  </label>
                  <input
                    id="walkinPrimaryIdLast4"
                    name="primaryIdLast4"
                    type="text"
                    maxLength={4}
                    value={primaryIdLast4}
                    onChange={(e) => setPrimaryIdLast4(e.target.value)}
                    placeholder="e.g. 4821"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900"
                  />
                </div>
                {selectedRoomDetails.length > 1 ? (
                  <p className="sm:col-span-2 text-xs text-amber-800">
                    Multi-room booking selected: if companion adult names are needed per room, finish check-in from the booking detail page after Step 1 saves.
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            Need immediate check-in? Switch Booking Source to &ldquo;Walk-in&rdquo; above to enable &ldquo;Reserve and check in now&rdquo;.
          </p>
        )}

        {activeSubmitState.status === "error" && activeSubmitState.message ? (
          <div
            role="alert"
            className={`rounded-lg border px-3.5 py-3 text-sm ${
              activeSubmitState.partialSuccess
                ? "border-amber-300 bg-amber-50 text-amber-950"
                : "border-red-200 bg-red-50 text-red-700"
            }`}
          >
            <p>{activeSubmitState.message}</p>
            {activeSubmitState.partialSuccess && activeSubmitState.reservationId ? (
              <div className="mt-2">
                <Link
                  href={`/reservations/${activeSubmitState.reservationId}#check-in`}
                  className="inline-flex min-h-11 items-center rounded-lg bg-amber-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-800"
                >
                  Open {activeSubmitState.reservationCode ?? "reservation"} to finish check-in
                </Link>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-3">
          <button
            type="submit"
            disabled={
              isBusySubmitting ||
              !activeSelectedGuest ||
              selectedRoomDetails.length === 0 ||
              Boolean(walkInState.partialSuccess)
            }
            className="min-h-11 rounded-lg bg-slate-900 px-6 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isBusySubmitting
              ? reserveAndCheckInNow
                ? "Reserving & checking in..."
                : "Creating reservation..."
              : reserveAndCheckInNow
                ? "Reserve & check in now"
                : "Confirm reservation"}
          </button>
        </div>
      </form>
    </div>
  );
}
