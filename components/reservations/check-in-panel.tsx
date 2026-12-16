"use client";

import { useActionState, useState } from "react";
import {
  checkInReservationAction,
  type ReservationActionState,
} from "@/app/reservations/actions";
import { GUEST_ID_TYPES } from "@/lib/validation/reservations";

const ID_TYPE_LABELS: Record<(typeof GUEST_ID_TYPES)[number], string> = {
  aadhaar: "Aadhaar",
  passport: "Passport",
  driving_licence: "Driving Licence",
  voter_id: "Voter ID",
  pan: "PAN Card",
  other: "Other ID",
};

const INITIAL_STATE: ReservationActionState = { status: "idle" };

export interface CheckInRoomInput {
  reservationRoomId: string;
  originalRoomId: string;
  roomTypeId: string;
  roomNumber: string;
  roomStatus: string;
  roomTypeCode: string;
  roomTypeName: string;
  maxOccupancy: number;
  maxAdults: number;
  maxChildren: number;
  adults: number;
  children: number;
}

export interface SwapCandidateRoom {
  roomId: string;
  roomNumber: string;
  floor: string | null;
  wing: string | null;
}

interface DraftStayGuest {
  key: string;
  fullName: string;
  guestKind: "adult" | "child";
  isPrimary: boolean;
  idType: string;
  idLast4: string;
}

interface DraftRoomState {
  reservationRoomId: string;
  roomId: string;
  adults: number;
  children: number;
  stayGuests: DraftStayGuest[];
}

export function CheckInPanel({
  reservationId,
  primaryGuestName,
  initialIdentity,
  rooms,
  freeSwapRoomsByType,
  canOverride,
  isWithinEarlyWindow,
}: {
  reservationId: string;
  primaryGuestName: string;
  initialIdentity: { idType: string; idLast4: string } | null;
  rooms: CheckInRoomInput[];
  freeSwapRoomsByType: Record<string, SwapCandidateRoom[]>;
  canOverride: boolean;
  isWithinEarlyWindow: boolean;
}) {
  const [state, submitAction, isPending] = useActionState(
    checkInReservationAction,
    INITIAL_STATE
  );

  // Single idempotency key per check-in form mount
  const [idempotencyKey] = useState<string>(() => crypto.randomUUID());

  const [draftRooms, setDraftRooms] = useState<DraftRoomState[]>(() =>
    rooms.map((rm, idx) => ({
      reservationRoomId: rm.reservationRoomId,
      roomId: rm.originalRoomId,
      adults: Math.max(1, rm.adults),
      children: Math.max(0, rm.children),
      stayGuests: [
        {
          key: `${rm.reservationRoomId}-lead`,
          fullName: idx === 0 ? primaryGuestName : "",
          guestKind: "adult",
          isPrimary: idx === 0,
          idType: idx === 0 ? initialIdentity?.idType ?? "" : "",
          idLast4: idx === 0 ? initialIdentity?.idLast4 ?? "" : "",
        },
      ],
    }))
  );

  const [allowDirtyOverride, setAllowDirtyOverride] = useState(false);
  const [allowMissingIdOverride, setAllowMissingIdOverride] = useState(false);
  const [allowEarlyCheckinOverride, setAllowEarlyCheckinOverride] =
    useState(false);
  const [keepPlannedDueOut, setKeepPlannedDueOut] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");

  const anyOverrideSelected =
    allowDirtyOverride ||
    allowMissingIdOverride ||
    allowEarlyCheckinOverride ||
    keepPlannedDueOut;

  const primaryGuest = draftRooms[0]?.stayGuests.find((g) => g.isPrimary);
  const primaryIdMissing =
    !primaryGuest?.idType.trim() || !primaryGuest?.idLast4.trim();

  const anySelectedRoomDirty = draftRooms.some((dr) => {
    const base = rooms.find(
      (r) => r.reservationRoomId === dr.reservationRoomId
    );
    if (!base) return false;
    // Swap candidates in freeSwapRoomsByType are already filtered to status='available'
    if (dr.roomId !== base.originalRoomId) return false;
    return base.roomStatus !== "available";
  });

  function updateRoom(
    idx: number,
    updater: (prev: DraftRoomState, meta: CheckInRoomInput) => DraftRoomState
  ) {
    setDraftRooms((prev) =>
      prev.map((dr, i) => {
        if (i !== idx) return dr;
        const meta = rooms[i];
        if (!meta) return dr;
        return updater(dr, meta);
      })
    );
  }

  function addGuestRow(roomIdx: number, guestKind: "adult" | "child") {
    updateRoom(roomIdx, (dr, meta) => {
      const currentAdultsCount = dr.stayGuests.filter(
        (g) => g.guestKind === "adult"
      ).length;
      const currentChildrenCount = dr.stayGuests.filter(
        (g) => g.guestKind === "child"
      ).length;

      let nextAdults = dr.adults;
      let nextChildren = dr.children;

      if (guestKind === "adult") {
        if (currentAdultsCount >= meta.maxAdults) return dr;
        nextAdults = Math.max(dr.adults, currentAdultsCount + 1);
        if (nextAdults + nextChildren > meta.maxOccupancy) {
          return dr;
        }
      } else {
        if (currentChildrenCount >= meta.maxChildren) return dr;
        nextChildren = Math.max(dr.children, currentChildrenCount + 1);
        if (nextAdults + nextChildren > meta.maxOccupancy) {
          return dr;
        }
      }

      return {
        ...dr,
        adults: nextAdults,
        children: nextChildren,
        stayGuests: [
          ...dr.stayGuests,
          {
            key: `${dr.reservationRoomId}-${crypto.randomUUID()}`,
            fullName: "",
            guestKind,
            isPrimary: false,
            idType: "",
            idLast4: "",
          },
        ],
      };
    });
  }

  function removeGuestRow(roomIdx: number, guestKey: string) {
    updateRoom(roomIdx, (dr) => ({
      ...dr,
      stayGuests: dr.stayGuests.filter(
        (g) => g.isPrimary || g.key !== guestKey
      ),
    }));
  }

  function updateGuestField(
    roomIdx: number,
    guestKey: string,
    patch: Partial<DraftStayGuest>
  ) {
    updateRoom(roomIdx, (dr) => ({
      ...dr,
      stayGuests: dr.stayGuests.map((g) =>
        g.key === guestKey ? { ...g, ...patch } : g
      ),
    }));
  }

  const serializedRoomAssignments = JSON.stringify(
    draftRooms.map((dr) => {
      const base = rooms.find(
        (r) => r.reservationRoomId === dr.reservationRoomId
      );
      return {
        reservationRoomId: dr.reservationRoomId,
        roomId:
          base && dr.roomId !== base.originalRoomId ? dr.roomId : undefined,
        adults: dr.adults,
        children: dr.children,
        stayGuests: dr.stayGuests.map((g) => {
          const hasIdType = g.idType.trim().length > 0;
          const hasIdLast4 = g.idLast4.trim().length > 0;
          return {
            fullName: g.fullName.trim(),
            guestKind: g.guestKind,
            isPrimary: g.isPrimary,
            isActive: true,
            idType: hasIdType && hasIdLast4 ? g.idType.trim() : null,
            idLast4: hasIdType && hasIdLast4 ? g.idLast4.trim() : null,
          };
        }),
      };
    })
  );

  return (
    <section
      id="check-in"
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6"
    >
      <div className="border-b border-slate-100 pb-4">
        <h2 className="text-base font-semibold text-slate-900">
          Check-In Guest
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Check-in timestamp is set by the server when confirmed. Primary guest ID is required (or a manager override with reason).
        </p>
      </div>

      {!isWithinEarlyWindow ? (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          Scheduled arrival is more than 12 hours away.{" "}
          {canOverride
            ? "To check in now, enable the early check-in manager override below and enter a reason."
            : "A manager override is required for check-in more than 12 hours early."}
        </div>
      ) : null}

      {anySelectedRoomDirty ? (
        <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          One or more selected rooms are not yet marked <span className="font-semibold">available</span> in housekeeping. Swap to a ready room of the same type or{" "}
          {canOverride ? "enable a readiness override below." : "ask housekeeping/front desk to inspect the room or get a manager override."}
        </div>
      ) : null}

      <form action={submitAction} className="mt-5 space-y-5">
        <input type="hidden" name="reservationId" value={reservationId} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <input
          type="hidden"
          name="roomAssignmentsJson"
          value={serializedRoomAssignments}
        />
        <input
          type="hidden"
          name="primaryIdType"
          value={primaryGuest?.idType.trim() ?? ""}
        />
        <input
          type="hidden"
          name="primaryIdLast4"
          value={primaryGuest?.idLast4.trim() ?? ""}
        />

        <div className="space-y-4">
          {draftRooms.map((dr, roomIdx) => {
            const meta = rooms[roomIdx];
            if (!meta) return null;
            const candidates = (
              freeSwapRoomsByType[meta.roomTypeId] ?? []
            ).filter((c) => c.roomId !== meta.originalRoomId);
            const isSwapped = dr.roomId !== meta.originalRoomId;
            const currentRoomReady = meta.roomStatus === "available";
            const maxChildrenForAdults = Math.min(
              meta.maxChildren,
              Math.max(0, meta.maxOccupancy - dr.adults)
            );
            const adultsListed = dr.stayGuests.filter(
              (g) => g.guestKind === "adult"
            ).length;
            const childrenListed = dr.stayGuests.filter(
              (g) => g.guestKind === "child"
            ).length;

            return (
              <div
                key={dr.reservationRoomId}
                className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      Room {roomIdx + 1}: {meta.roomTypeName} ({meta.roomTypeCode})
                    </p>
                    <p className="text-xs text-slate-600">
                      Reserved room {meta.roomNumber} · Housekeeping status:{" "}
                      <span className="font-medium capitalize">
                        {meta.roomStatus}
                      </span>
                    </p>
                  </div>
                  {isSwapped ? (
                    <span className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-xs font-medium text-sky-800">
                      Same-type room swap selected
                    </span>
                  ) : null}
                </div>

                {/* Room swap + confirmed adults/children */}
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label
                      htmlFor={`swapRoom-${dr.reservationRoomId}`}
                      className="block text-xs font-medium text-slate-700"
                    >
                      Assigned room (same type)
                    </label>
                    <select
                      id={`swapRoom-${dr.reservationRoomId}`}
                      value={dr.roomId}
                      onChange={(e) =>
                        updateRoom(roomIdx, (prev) => ({
                          ...prev,
                          roomId: e.target.value,
                        }))
                      }
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                    >
                      <option value={meta.originalRoomId}>
                        Room {meta.roomNumber} (Reserved ·{" "}
                        {currentRoomReady ? "Ready" : meta.roomStatus})
                      </option>
                      {candidates.map((cand) => (
                        <option key={cand.roomId} value={cand.roomId}>
                          Swap → Room {cand.roomNumber} (Free &amp; available now)
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor={`ciAdults-${dr.reservationRoomId}`}
                      className="block text-xs font-medium text-slate-700"
                    >
                      Confirmed adults (1–{meta.maxAdults})
                    </label>
                    <input
                      id={`ciAdults-${dr.reservationRoomId}`}
                      type="number"
                      min={Math.max(1, adultsListed)}
                      max={meta.maxAdults}
                      value={dr.adults}
                      onChange={(e) => {
                        const raw =
                          Number.parseInt(e.target.value || "1", 10) || 1;
                        updateRoom(roomIdx, (prev) => {
                          const safeAdults = Math.max(
                            Math.max(1, adultsListed),
                            Math.min(meta.maxAdults, raw)
                          );
                          const nextMaxChildren = Math.min(
                            meta.maxChildren,
                            Math.max(0, meta.maxOccupancy - safeAdults)
                          );
                          return {
                            ...prev,
                            adults: safeAdults,
                            children: Math.max(
                              childrenListed,
                              Math.min(nextMaxChildren, prev.children)
                            ),
                          };
                        });
                      }}
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`ciChildren-${dr.reservationRoomId}`}
                      className="block text-xs font-medium text-slate-700"
                    >
                      Confirmed children (0–{maxChildrenForAdults})
                    </label>
                    <input
                      id={`ciChildren-${dr.reservationRoomId}`}
                      type="number"
                      min={childrenListed}
                      max={maxChildrenForAdults}
                      value={dr.children}
                      onChange={(e) => {
                        const raw =
                          Number.parseInt(e.target.value || "0", 10) || 0;
                        updateRoom(roomIdx, (prev) => ({
                          ...prev,
                          children: Math.max(
                            childrenListed,
                            Math.min(maxChildrenForAdults, raw)
                          ),
                        }));
                      }}
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                    />
                  </div>
                </div>

                {/* Stay guests per room */}
                <div className="space-y-3 border-t border-slate-200 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-800">
                      Room {meta.roomNumber} Guests ({dr.stayGuests.length} recorded)
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => addGuestRow(roomIdx, "adult")}
                        disabled={
                          adultsListed >= meta.maxAdults ||
                          adultsListed + childrenListed >= meta.maxOccupancy
                        }
                        className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                      >
                        + Add adult
                      </button>
                      <button
                        type="button"
                        onClick={() => addGuestRow(roomIdx, "child")}
                        disabled={
                          childrenListed >= meta.maxChildren ||
                          adultsListed + childrenListed >= meta.maxOccupancy
                        }
                        className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                      >
                        + Add child
                      </button>
                    </div>
                  </div>

                  <p className="text-[11px] text-slate-600">
                    last 4 only, never type the full number
                  </p>

                  <div className="space-y-2.5">
                    {dr.stayGuests.map((sg, sgIdx) => {
                      const missingId = !sg.idType.trim() || !sg.idLast4.trim();
                      const isOnlyAdultInRoom =
                        sg.guestKind === "adult" &&
                        dr.stayGuests.filter((x) => x.guestKind === "adult")
                          .length <= 1;

                      return (
                        <div
                          key={sg.key}
                          className="grid gap-2.5 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-12"
                        >
                          <div className="sm:col-span-5">
                            <div className="flex items-center justify-between gap-2">
                              <label
                                htmlFor={`sgName-${sg.key}`}
                                className="block text-[11px] font-medium text-slate-700"
                              >
                                {sg.isPrimary
                                  ? "Primary adult name *"
                                  : sg.guestKind === "adult"
                                    ? `Adult ${sgIdx + 1} name *`
                                    : "Child name *"}
                              </label>
                              <div className="flex items-center gap-1">
                                {sg.isPrimary ? (
                                  <span className="rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-white">
                                    Primary
                                  </span>
                                ) : null}
                                {sg.guestKind === "adult" && missingId ? (
                                  <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                                    ID missing
                                  </span>
                                ) : null}
                              </div>
                            </div>
                            <input
                              id={`sgName-${sg.key}`}
                              type="text"
                              required
                              maxLength={120}
                              value={sg.fullName}
                              onChange={(e) =>
                                updateGuestField(roomIdx, sg.key, {
                                  fullName: e.target.value,
                                })
                              }
                              placeholder="Full name as on register"
                              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                            />
                          </div>

                          <div className="sm:col-span-3">
                            <label
                              htmlFor={`sgIdType-${sg.key}`}
                              className="block text-[11px] font-medium text-slate-700"
                            >
                              ID type {sg.isPrimary ? "*" : "(optional)"}
                            </label>
                            <select
                              id={`sgIdType-${sg.key}`}
                              value={sg.idType}
                              onChange={(e) =>
                                updateGuestField(roomIdx, sg.key, {
                                  idType: e.target.value,
                                })
                              }
                              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900"
                            >
                              <option value="">None / Select</option>
                              {GUEST_ID_TYPES.map((t) => (
                                <option key={t} value={t}>
                                  {ID_TYPE_LABELS[t]}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="sm:col-span-2">
                            <label
                              htmlFor={`sgIdLast4-${sg.key}`}
                              className="block text-[11px] font-medium text-slate-700"
                            >
                              Last 4 only
                            </label>
                            <input
                              id={`sgIdLast4-${sg.key}`}
                              type="text"
                              maxLength={4}
                              value={sg.idLast4}
                              onChange={(e) =>
                                updateGuestField(roomIdx, sg.key, {
                                  idLast4: e.target.value,
                                })
                              }
                              placeholder="4821"
                              className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-sm text-slate-900"
                            />
                          </div>

                          <div className="flex items-end sm:col-span-2">
                            {!sg.isPrimary && !isOnlyAdultInRoom ? (
                              <button
                                type="button"
                                onClick={() => removeGuestRow(roomIdx, sg.key)}
                                className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                Remove
                              </button>
                            ) : (
                              <span className="inline-flex min-h-11 w-full items-center justify-center text-[11px] text-slate-400">
                                Required
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Manager-only override controls */}
        {canOverride ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-700">
              Manager Overrides (reason required when enabled)
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-slate-800">
                <input
                  type="checkbox"
                  name="allowDirtyOverride"
                  value="true"
                  checked={allowDirtyOverride}
                  onChange={(e) => setAllowDirtyOverride(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                <span>Override room not ready (dirty / cleaning / cleaned)</span>
              </label>

              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-slate-800">
                <input
                  type="checkbox"
                  name="allowMissingIdOverride"
                  value="true"
                  checked={allowMissingIdOverride}
                  onChange={(e) => setAllowMissingIdOverride(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                <span>Override missing primary guest ID</span>
              </label>

              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-slate-800">
                <input
                  type="checkbox"
                  name="allowEarlyCheckinOverride"
                  value="true"
                  checked={allowEarlyCheckinOverride}
                  onChange={(e) =>
                    setAllowEarlyCheckinOverride(e.target.checked)
                  }
                  className="h-4 w-4 rounded border-slate-300"
                />
                <span>Override early check-in (&gt;12h before arrival)</span>
              </label>

              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-slate-800">
                <input
                  type="checkbox"
                  name="keepPlannedDueOut"
                  value="true"
                  checked={keepPlannedDueOut}
                  onChange={(e) => setKeepPlannedDueOut(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                <span>Keep planned check-out time (collision override)</span>
              </label>
            </div>

            {anyOverrideSelected ? (
              <div>
                <label
                  htmlFor="ciOverrideReason"
                  className="block text-xs font-medium text-slate-700"
                >
                  Manager override reason *
                </label>
                <input
                  id="ciOverrideReason"
                  name="overrideReason"
                  type="text"
                  required
                  maxLength={300}
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="e.g. Guest showed paper ID copy, manager verified; next guest arrives after 2 PM..."
                  className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                />
              </div>
            ) : null}
          </div>
        ) : primaryIdMissing ? (
          <p className="text-xs text-amber-800">
            Primary guest ID (type + last 4) is missing. Enter it above or request a manager override.
          </p>
        ) : null}

        {state.status === "error" && state.message ? (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            <p className="font-medium">{state.message}</p>
            {state.conflict && canOverride ? (
              <p className="mt-1 text-xs text-red-800">
                Manager option: check &ldquo;Keep planned check-out time (collision override)&rdquo; above, add a reason, and submit check-in again.
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isPending}
            className="min-h-11 rounded-lg bg-slate-900 px-6 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {isPending ? "Checking in..." : "Confirm Check-In"}
          </button>
        </div>
      </form>
    </section>
  );
}
