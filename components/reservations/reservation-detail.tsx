"use client";

import { useActionState, useState } from "react";
import {
  cancelReservationAction,
  checkOutReservationAction,
  markNoShowAction,
  updateReservationNotesAction,
  type ReservationActionState,
} from "@/app/reservations/actions";
import {
  CheckInPanel,
  type SwapCandidateRoom,
} from "@/components/reservations/check-in-panel";
import {
  StayGuestsSection,
  type StayGuestRowItem,
} from "@/components/reservations/stay-guests-editor";
import {
  computeRoomChargePaise,
  formatPaiseBeforeTax,
} from "@/lib/reservations/pricing";

export interface ReservationRoomDetail {
  id: string;
  roomId: string;
  roomTypeId: string;
  roomNumber: string;
  roomStatus: string;
  floor: string | null;
  wing: string | null;
  roomTypeCode: string;
  roomTypeName: string;
  maxOccupancy: number;
  maxAdults: number;
  maxChildren: number;
  adults: number;
  children: number;
  currencyCode: string;
  snapshotBaseOccupancy: number;
  snapshotRatePaise: number;
  snapshotExtraAdultRatePaise: number;
  snapshotExtraChildRatePaise: number;
}

export interface ReservationHistoryItem {
  id: string;
  eventType: string;
  fromStatus: string | null;
  toStatus: string | null;
  reason: string | null;
  details: Record<string, unknown> | null;
  actorLabel: string;
  createdAtLabel: string;
}

const INITIAL_STATE: ReservationActionState = { status: "idle" };

export function ReservationDetailView({
  reservation,
  guest,
  guestIdentities,
  rooms,
  freeSwapRoomsByType,
  stayGuestsByRoom,
  history,
  canEdit,
  canCheckInOut,
  canOverride,
  canMarkNoShowNow,
  canCancelNow,
}: {
  reservation: {
    id: string;
    reservationCode: string;
    bookingSource: "phone" | "walk_in";
    status: string;
    stayPolicy: string;
    turnaroundMinutes: number;
    days: number;
    arrivalLabel: string;
    departureLabel: string;
    checkedInLabel: string | null;
    dueOutLabel: string | null;
    checkedOutLabel: string | null;
    checkinOverrideReason: string | null;
    dueOutOverrideReason: string | null;
    overstayMinutes: number | null;
    overstayPreviewMinutes: number;
    isOverdue: boolean;
    isWithinEarlyWindow: boolean;
    specialRequests: string;
    internalNotes: string;
    cancellationReason: string | null;
    cancelledLabel: string | null;
    createdLabel: string;
    currencyCode: string;
    totalBeforeTaxPaise: number;
  };
  guest: {
    fullName: string;
    mobile: string;
    email: string | null;
    city: string | null;
    companyName: string | null;
  };
  guestIdentities: Array<{
    id: string;
    idType: string;
    idLast4: string;
  }> | null;
  rooms: ReservationRoomDetail[];
  freeSwapRoomsByType: Record<string, SwapCandidateRoom[]>;
  stayGuestsByRoom: Record<string, StayGuestRowItem[]> | null;
  history: ReservationHistoryItem[];
  canEdit: boolean;
  canCheckInOut: boolean;
  canOverride: boolean;
  canMarkNoShowNow: boolean;
  canCancelNow: boolean;
}) {
  const [notesState, notesAction, notesPending] = useActionState(
    updateReservationNotesAction,
    INITIAL_STATE
  );
  const [cancelState, cancelAction, cancelPending] = useActionState(
    cancelReservationAction,
    INITIAL_STATE
  );
  const [noShowState, noShowAction, noShowPending] = useActionState(
    markNoShowAction,
    INITIAL_STATE
  );
  const [checkOutState, checkOutAction, checkOutPending] = useActionState(
    checkOutReservationAction,
    INITIAL_STATE
  );

  const [checkOutIdempotencyKey] = useState<string>(() => crypto.randomUUID());

  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const [showNoShowDialog, setShowNoShowDialog] = useState(false);
  const [showCheckOutDialog, setShowCheckOutDialog] = useState(false);

  return (
    <div className="space-y-6">
      {cancelState.status === "success" && cancelState.message ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {cancelState.message}
        </div>
      ) : null}
      {noShowState.status === "success" && noShowState.message ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {noShowState.message}
        </div>
      ) : null}
      {checkOutState.status === "success" && checkOutState.message ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {checkOutState.message}
        </div>
      ) : null}
      {/* Guest & Stay Summary */}
      <section className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Stay Window (Planned vs Actual)
            </h2>
            {reservation.isOverdue ? (
              <span className="rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-700">
                Overdue
              </span>
            ) : null}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1.5">
              <p className="font-semibold uppercase tracking-wide text-slate-600">
                Planned
              </p>
              <p className="text-slate-700">
                <span className="text-slate-500">Arrival:</span>{" "}
                <span className="font-medium text-slate-900">
                  {reservation.arrivalLabel}
                </span>
              </p>
              <p className="text-slate-700">
                <span className="text-slate-500">Departure:</span>{" "}
                <span className="font-medium text-slate-900">
                  {reservation.departureLabel}
                </span>
              </p>
              <p className="text-slate-700">
                <span className="text-slate-500">Length:</span>{" "}
                <span className="font-medium text-slate-900">
                  {reservation.days} day{reservation.days === 1 ? "" : "s"} (rolling 24h)
                </span>
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1.5">
              <p className="font-semibold uppercase tracking-wide text-slate-600">
                Actual
              </p>
              <p className="text-slate-700">
                <span className="text-slate-500">Checked in:</span>{" "}
                <span className="font-medium text-slate-900">
                  {reservation.checkedInLabel ?? "Not checked in yet"}
                </span>
              </p>
              <p className="text-slate-700">
                <span className="text-slate-500">Due out:</span>{" "}
                <span className="font-medium text-slate-900">
                  {reservation.dueOutLabel ?? "—"}
                </span>
              </p>
              <p className="text-slate-700">
                <span className="text-slate-500">Checked out:</span>{" "}
                <span className="font-medium text-slate-900">
                  {reservation.checkedOutLabel ?? "—"}
                </span>
              </p>
              {reservation.overstayMinutes !== null &&
              reservation.overstayMinutes > 0 ? (
                <p className="font-semibold text-amber-800">
                  Overstay: {reservation.overstayMinutes} min (billing in Phase 3)
                </p>
              ) : reservation.status === "checked_in" &&
                reservation.overstayPreviewMinutes > 0 ? (
                <p className="font-semibold text-red-700">
                  Overdue now by {reservation.overstayPreviewMinutes} min
                </p>
              ) : null}
            </div>
          </div>

          <dl className="space-y-1.5 border-t border-slate-100 pt-3 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Source</dt>
              <dd className="text-right font-medium text-slate-900">
                {reservation.bookingSource === "walk_in" ? "Walk-in" : "Phone"}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Turnaround snapshot</dt>
              <dd className="text-right text-slate-700">
                {reservation.turnaroundMinutes} min
              </dd>
            </div>
          </dl>

          {reservation.checkinOverrideReason || reservation.dueOutOverrideReason ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 space-y-1">
              {reservation.checkinOverrideReason ? (
                <p>
                  <span className="font-semibold">Check-in override:</span>{" "}
                  {reservation.checkinOverrideReason}
                </p>
              ) : null}
              {reservation.dueOutOverrideReason ? (
                <p>
                  <span className="font-semibold">Due-out override:</span>{" "}
                  {reservation.dueOutOverrideReason}
                </p>
              ) : null}
            </div>
          ) : null}

          {reservation.cancellationReason ? (
            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
              <p className="font-semibold text-slate-900">Cancellation reason</p>
              <p className="mt-0.5">{reservation.cancellationReason}</p>
              {reservation.cancelledLabel ? (
                <p className="mt-1 text-slate-500">
                  Cancelled at {reservation.cancelledLabel}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="text-sm font-semibold text-slate-900">
            Guest Details
          </h2>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Name</dt>
              <dd className="text-right font-medium text-slate-900">
                {guest.fullName}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Mobile</dt>
              <dd className="text-right font-mono font-medium text-slate-900">
                {guest.mobile}
              </dd>
            </div>
            {guest.email ? (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Email</dt>
                <dd className="text-right text-slate-700">{guest.email}</dd>
              </div>
            ) : null}
            {guest.city ? (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">City</dt>
                <dd className="text-right text-slate-700">{guest.city}</dd>
              </div>
            ) : null}
            {guest.companyName ? (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Company</dt>
                <dd className="text-right text-slate-700">
                  {guest.companyName}
                </dd>
              </div>
            ) : null}
          </dl>

          {/* Identity details are never fetched or shown for accounting */}
          {guestIdentities !== null ? (
            <div className="mt-4 border-t border-slate-100 pt-3">
              <p className="text-xs font-medium text-slate-700">
                Recorded Government ID (last 4 only)
              </p>
              {guestIdentities.length === 0 ? (
                <p className="mt-1 text-xs text-slate-500">
                  No government ID on file yet.
                </p>
              ) : (
                <ul className="mt-1 space-y-1 text-xs text-slate-800">
                  {guestIdentities.map((idRow) => (
                    <li key={idRow.id} className="font-mono">
                      {idRow.idType.replace("_", " ")}: ••••{idRow.idLast4}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      </section>

      {/* Reserved Rooms & Snapshot Rates */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">
            Rooms &amp; Immutable Rate Snapshot
          </h2>
          <p className="text-sm font-semibold text-slate-900">
            Total:{" "}
            {formatPaiseBeforeTax(
              reservation.totalBeforeTaxPaise,
              reservation.currencyCode
            )}
          </p>
        </div>

        <div className="mt-4 space-y-3">
          {rooms.map((rm) => {
            const charge = computeRoomChargePaise({
              days: reservation.days,
              ratePer24hPaise: rm.snapshotRatePaise,
              extraAdultRatePaise: rm.snapshotExtraAdultRatePaise,
              extraChildRatePaise: rm.snapshotExtraChildRatePaise,
              baseOccupancySnapshot: rm.snapshotBaseOccupancy,
              adults: rm.adults,
              children: rm.children,
            });
            return (
              <div
                key={rm.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm"
              >
                <div>
                  <p className="font-semibold text-slate-900">
                    Room {rm.roomNumber} · {rm.roomTypeName} ({rm.roomTypeCode})
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {rm.adults} adult{rm.adults === 1 ? "" : "s"}
                    {rm.children > 0
                      ? `, ${rm.children} child${rm.children === 1 ? "" : "ren"}`
                      : ""}{" "}
                    · Snapshot rate:{" "}
                    {formatPaiseBeforeTax(rm.snapshotRatePaise, rm.currencyCode)}{" "}
                    / 24h
                    {charge.extraAdults > 0
                      ? ` + ${charge.extraAdults} extra adult`
                      : ""}
                    {charge.extraChildren > 0
                      ? ` + ${charge.extraChildren} extra child`
                      : ""}
                  </p>
                </div>
                <p className="font-semibold text-slate-900">
                  {formatPaiseBeforeTax(
                    charge.totalBeforeTaxPaise,
                    rm.currencyCode
                  )}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Check-In Panel (reserved -> checked_in) */}
      {canCheckInOut && reservation.status === "reserved" ? (
        <CheckInPanel
          reservationId={reservation.id}
          primaryGuestName={guest.fullName}
          initialIdentity={
            guestIdentities && guestIdentities.length > 0
              ? {
                  idType: guestIdentities[0].idType,
                  idLast4: guestIdentities[0].idLast4,
                }
              : null
          }
          rooms={rooms.map((r) => ({
            reservationRoomId: r.id,
            originalRoomId: r.roomId,
            roomTypeId: r.roomTypeId,
            roomNumber: r.roomNumber,
            roomStatus: r.roomStatus,
            roomTypeCode: r.roomTypeCode,
            roomTypeName: r.roomTypeName,
            maxOccupancy: r.maxOccupancy,
            maxAdults: r.maxAdults,
            maxChildren: r.maxChildren,
            adults: r.adults,
            children: r.children,
          }))}
          freeSwapRoomsByType={freeSwapRoomsByType}
          canOverride={canOverride}
          isWithinEarlyWindow={reservation.isWithinEarlyWindow}
        />
      ) : null}

      {/* Stay Guest Editor / Frozen Register (never fetched or shown for accounting) */}
      {stayGuestsByRoom !== null &&
      (reservation.status === "checked_in" ||
        reservation.status === "checked_out") ? (
        <StayGuestsSection
          reservationId={reservation.id}
          rooms={rooms.map((r) => ({
            id: r.id,
            roomNumber: r.roomNumber,
            roomTypeCode: r.roomTypeCode,
          }))}
          stayGuestsByRoom={stayGuestsByRoom}
          canEdit={canCheckInOut}
          isCheckedIn={reservation.status === "checked_in"}
        />
      ) : null}

      {/* Cancel / Check-out / No-Show Controls & Notes (Hidden for accounting) */}
      {canEdit ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Reservation Actions
              </h2>
              {reservation.status === "reserved" && !canMarkNoShowNow ? (
                <p className="mt-0.5 text-xs text-slate-500">
                  No-show is offered only after the scheduled arrival time passes.
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap gap-2.5">
              {canCheckInOut && reservation.status === "checked_in" ? (
                <button
                  id="check-out"
                  type="button"
                  onClick={() => setShowCheckOutDialog(true)}
                  className="min-h-11 rounded-lg bg-sky-900 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800"
                >
                  Check out guest
                </button>
              ) : null}
              {canMarkNoShowNow ? (
                <button
                  type="button"
                  onClick={() => setShowNoShowDialog(true)}
                  className="min-h-11 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100"
                >
                  Mark No-Show
                </button>
              ) : null}
              {canCancelNow ? (
                <button
                  type="button"
                  onClick={() => setShowCancelDialog(true)}
                  className="min-h-11 rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-100"
                >
                  Cancel Reservation
                </button>
              ) : null}
            </div>
          </div>

          <form action={notesAction} className="grid gap-4 sm:grid-cols-2">
            <input type="hidden" name="reservationId" value={reservation.id} />

            <div>
              <label
                htmlFor="detailSource"
                className="block text-xs font-medium text-slate-700"
              >
                Booking source
              </label>
              <select
                id="detailSource"
                name="bookingSource"
                defaultValue={reservation.bookingSource}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="phone">Phone</option>
                <option value="walk_in">Walk-in</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="detailSpecialRequests"
                className="block text-xs font-medium text-slate-700"
              >
                Special requests
              </label>
              <input
                id="detailSpecialRequests"
                name="specialRequests"
                type="text"
                maxLength={500}
                defaultValue={reservation.specialRequests}
                placeholder="Blank clears to NULL"
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="detailInternalNotes"
                className="block text-xs font-medium text-slate-700"
              >
                Internal front desk notes
              </label>
              <input
                id="detailInternalNotes"
                name="internalNotes"
                type="text"
                maxLength={500}
                defaultValue={reservation.internalNotes}
                placeholder="Blank clears to NULL"
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            {notesState.status === "error" && notesState.message ? (
              <div className="sm:col-span-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {notesState.message}
              </div>
            ) : null}
            {notesState.status === "success" && notesState.message ? (
              <div className="sm:col-span-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                {notesState.message}
              </div>
            ) : null}

            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={notesPending}
                className="min-h-11 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {notesPending ? "Saving..." : "Save notes"}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {/* History Timeline */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <h2 className="text-base font-semibold text-slate-900">
          Reservation History
        </h2>
        {history.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No history entries yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {history.map((h) => (
              <li
                key={h.id}
                className="flex flex-wrap items-start justify-between gap-2 py-2.5"
              >
                <div>
                  <p className="font-medium capitalize text-slate-900">
                    {h.eventType.replace("_", " ")}
                    {h.toStatus ? ` → ${h.toStatus.replace("_", " ")}` : ""}
                  </p>
                  {h.eventType === "room_changed" &&
                  h.details &&
                  (typeof h.details.previous_room_number === "string" ||
                    typeof h.details.previous_room_id === "string") ? (
                    <p className="mt-0.5 text-xs text-slate-700">
                      Room changed:{" "}
                      {String(
                        h.details.previous_room_number ??
                          h.details.previous_room_id
                      )}{" "}
                      →{" "}
                      {String(
                        h.details.new_room_number ??
                          h.details.new_room_id ??
                          ""
                      )}
                    </p>
                  ) : null}
                  {h.reason ? (
                    <p className="mt-0.5 text-xs text-slate-700">{h.reason}</p>
                  ) : null}
                </div>
                <div className="text-right text-xs text-slate-500">
                  <p>{h.actorLabel}</p>
                  <p>{h.createdAtLabel}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* In-Page Cancel Dialog */}
      {showCancelDialog && cancelState.status !== "success" ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <h3 className="text-base font-semibold text-slate-900">
              Cancel Reservation {reservation.reservationCode}
            </h3>
            <p className="mt-1 text-xs text-slate-600">
              This will release the room allocation immediately and keep an immutable record in reservation history.
            </p>
            <form action={cancelAction} className="mt-4 space-y-3">
              <input type="hidden" name="reservationId" value={reservation.id} />
              <div>
                <label
                  htmlFor="cancelReason"
                  className="block text-xs font-medium text-slate-700"
                >
                  Cancellation reason *
                </label>
                <textarea
                  id="cancelReason"
                  name="reason"
                  rows={3}
                  required
                  maxLength={300}
                  placeholder="Guest called to cancel plans..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
                {cancelState.fieldErrors?.reason?.[0] ? (
                  <p className="mt-1 text-xs text-red-600">
                    {cancelState.fieldErrors.reason[0]}
                  </p>
                ) : null}
              </div>

              {cancelState.status === "error" && cancelState.message ? (
                <p className="text-xs text-red-600">{cancelState.message}</p>
              ) : null}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCancelDialog(false)}
                  className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={cancelPending}
                  className="min-h-11 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {cancelPending ? "Cancelling..." : "Confirm cancel"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* In-Page Check-Out Dialog */}
      {showCheckOutDialog && checkOutState.status !== "success" ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Check Out {reservation.reservationCode}
              </h3>
              <p className="mt-1 text-xs text-slate-600">
                Server check-out time will be recorded now, stay guests will be locked, and assigned rooms will move to <span className="font-semibold">dirty</span> for housekeeping.
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800 space-y-1">
              <p>
                <span className="text-slate-500">Checked in:</span>{" "}
                {reservation.checkedInLabel ?? "—"}
              </p>
              <p>
                <span className="text-slate-500">Due out:</span>{" "}
                {reservation.dueOutLabel ?? "—"}
              </p>
              <p
                className={
                  reservation.overstayPreviewMinutes > 0
                    ? "font-semibold text-amber-800"
                    : "font-medium text-slate-700"
                }
              >
                {reservation.overstayPreviewMinutes > 0
                  ? `Overstay preview: ${reservation.overstayPreviewMinutes} minutes past due-out (billing comes in Phase 3)`
                  : "Overstay preview: 0 minutes past due-out (billing comes in Phase 3)"}
              </p>
            </div>

            <form action={checkOutAction} className="space-y-3">
              <input type="hidden" name="reservationId" value={reservation.id} />
              <input
                type="hidden"
                name="idempotencyKey"
                value={checkOutIdempotencyKey}
              />

              {checkOutState.status === "error" && checkOutState.message ? (
                <p role="alert" className="text-xs text-red-600">
                  {checkOutState.message}
                </p>
              ) : null}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCheckOutDialog(false)}
                  className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={checkOutPending}
                  className="min-h-11 rounded-lg bg-sky-900 px-4 py-2 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50"
                >
                  {checkOutPending ? "Checking out..." : "Confirm check-out"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* In-Page No-Show Dialog */}
      {showNoShowDialog && noShowState.status !== "success" ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <h3 className="text-base font-semibold text-slate-900">
              Mark {reservation.reservationCode} as No-Show
            </h3>
            <p className="mt-1 text-xs text-slate-600">
              Scheduled arrival has passed. Marking no-show releases the room allocation for new guests.
            </p>
            <form action={noShowAction} className="mt-4 space-y-3">
              <input type="hidden" name="reservationId" value={reservation.id} />
              <div>
                <label
                  htmlFor="noShowReason"
                  className="block text-xs font-medium text-slate-700"
                >
                  Note (optional)
                </label>
                <textarea
                  id="noShowReason"
                  name="reason"
                  rows={2}
                  maxLength={300}
                  placeholder="Tried calling guest twice, no response..."
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </div>

              {noShowState.status === "error" && noShowState.message ? (
                <p className="text-xs text-red-600">{noShowState.message}</p>
              ) : null}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowNoShowDialog(false)}
                  className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={noShowPending}
                  className="min-h-11 rounded-lg bg-amber-700 px-4 py-2 text-sm font-medium text-white hover:bg-amber-800 disabled:opacity-50"
                >
                  {noShowPending ? "Updating..." : "Confirm no-show"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
