"use client";

import { useActionState, useState } from "react";
import {
  updateStayGuestsAction,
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

export interface StayGuestRowItem {
  id: string;
  reservationRoomId: string;
  fullName: string;
  guestKind: "adult" | "child";
  isPrimary: boolean;
  isActive: boolean;
  idType: string | null;
  idLast4: string | null;
}

interface EditableStayGuest {
  localKey: string;
  id?: string;
  fullName: string;
  guestKind: "adult" | "child";
  isPrimary: boolean;
  isActive: boolean;
  idType: string;
  idLast4: string;
  initialIdType: string;
  initialIdLast4: string;
  explicitlyClearedId: boolean;
}

function toEditableList(guests: StayGuestRowItem[]): EditableStayGuest[] {
  return guests.map((g) => ({
    localKey: g.id,
    id: g.id,
    fullName: g.fullName,
    guestKind: g.guestKind,
    isPrimary: g.isPrimary,
    isActive: g.isActive,
    idType: g.idType ?? "",
    idLast4: g.idLast4 ?? "",
    initialIdType: g.idType ?? "",
    initialIdLast4: g.idLast4 ?? "",
    explicitlyClearedId: false,
  }));
}

function RoomStayGuestsCard({
  reservationId,
  reservationRoomId,
  roomLabel,
  guests,
  canEdit,
  isCheckedIn,
}: {
  reservationId: string;
  reservationRoomId: string;
  roomLabel: string;
  guests: StayGuestRowItem[];
  canEdit: boolean;
  isCheckedIn: boolean;
}) {
  const [state, submitAction, isPending] = useActionState(
    updateStayGuestsAction,
    INITIAL_STATE
  );
  const [prevGuests, setPrevGuests] = useState(guests);
  const [rows, setRows] = useState<EditableStayGuest[]>(() =>
    toEditableList(guests)
  );
  const [note, setNote] = useState("");

  if (prevGuests !== guests) {
    setPrevGuests(guests);
    setRows(toEditableList(guests));
  }

  const editable = canEdit && isCheckedIn;
  const activeAdultCount = rows.filter(
    (r) => r.isActive && r.guestKind === "adult"
  ).length;

  function addCompanion(guestKind: "adult" | "child") {
    setRows((prev) => [
      ...prev,
      {
        localKey: crypto.randomUUID(),
        fullName: "",
        guestKind,
        isPrimary: false,
        isActive: true,
        idType: "",
        idLast4: "",
        initialIdType: "",
        initialIdLast4: "",
        explicitlyClearedId: false,
      },
    ]);
  }

  function updateRow(localKey: string, patch: Partial<EditableStayGuest>) {
    setRows((prev) =>
      prev.map((r) => (r.localKey === localKey ? { ...r, ...patch } : r))
    );
  }

  function clearRowId(localKey: string) {
    updateRow(localKey, {
      idType: "",
      idLast4: "",
      explicitlyClearedId: true,
    });
  }

  const serializedGuests = JSON.stringify(
    rows.map((r) => {
      const payload: Record<string, unknown> = {
        fullName: r.fullName.trim(),
        guestKind: r.guestKind,
        isActive: r.isActive,
      };
      if (r.id) payload.id = r.id;

      const curType = r.idType.trim();
      const curLast4 = r.idLast4.trim();

      if (curType && curLast4) {
        if (
          !r.id ||
          curType !== r.initialIdType ||
          curLast4 !== r.initialIdLast4
        ) {
          payload.idType = curType;
          payload.idLast4 = curLast4;
        }
      } else if (
        r.id &&
        (r.explicitlyClearedId ||
          ((r.initialIdType || r.initialIdLast4) && !curType && !curLast4))
      ) {
        payload.idType = null;
        payload.idLast4 = null;
      }

      return payload;
    })
  );

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-slate-900">{roomLabel}</p>
          <p className="text-xs text-slate-600">
            {rows.filter((r) => r.isActive).length} active guest
            {rows.filter((r) => r.isActive).length === 1 ? "" : "s"}
            {!isCheckedIn ? " · Frozen after check-out" : ""}
          </p>
        </div>

        {editable ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => addCompanion("adult")}
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              + Add adult
            </button>
            <button
              type="button"
              onClick={() => addCompanion("child")}
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              + Add child
            </button>
          </div>
        ) : null}
      </div>

      {!editable ? (
        <ul className="space-y-2 text-xs">
          {rows.map((r) => (
            <li
              key={r.localKey}
              className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white px-3 py-2 ${
                r.isActive
                  ? "border-slate-200 text-slate-800"
                  : "border-slate-100 text-slate-400 line-through"
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-900">
                  {r.fullName}
                </span>
                <span className="capitalize text-slate-500">
                  ({r.guestKind})
                </span>
                {r.isPrimary ? (
                  <span className="rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-white">
                    Primary
                  </span>
                ) : null}
                {r.isActive && r.guestKind === "adult" && (!r.idType || !r.idLast4) ? (
                  <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                    ID missing
                  </span>
                ) : null}
              </div>
              <span className="font-mono text-slate-700">
                {r.idType && r.idLast4
                  ? `${r.idType.replace("_", " ")} ••••${r.idLast4}`
                  : "—"}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <form action={submitAction} className="space-y-3">
          <input type="hidden" name="reservationId" value={reservationId} />
          <input
            type="hidden"
            name="reservationRoomId"
            value={reservationRoomId}
          />
          <input type="hidden" name="guestsJson" value={serializedGuests} />

          <p className="text-[11px] text-slate-600">
            last 4 only, never type the full number
          </p>

          <div className="space-y-2">
            {rows.map((r) => {
              const missingId =
                r.isActive &&
                r.guestKind === "adult" &&
                (!r.idType.trim() || !r.idLast4.trim());
              const cannotDeactivate =
                r.isPrimary ||
                (r.isActive &&
                  r.guestKind === "adult" &&
                  activeAdultCount <= 1);

              return (
                <div
                  key={r.localKey}
                  className="grid gap-2.5 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-12"
                >
                  <div className="sm:col-span-4">
                    <div className="flex items-center justify-between gap-1.5">
                      <label className="text-[11px] font-medium text-slate-700">
                        Name *
                      </label>
                      <div className="flex items-center gap-1">
                        {r.isPrimary ? (
                          <span className="rounded-full bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-white">
                            Primary
                          </span>
                        ) : null}
                        {missingId ? (
                          <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                            ID missing
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <input
                      type="text"
                      required
                      maxLength={120}
                      value={r.fullName}
                      onChange={(e) =>
                        updateRow(r.localKey, { fullName: e.target.value })
                      }
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm text-slate-900"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="text-[11px] font-medium text-slate-700">
                      Type
                    </label>
                    <select
                      value={r.guestKind}
                      disabled={r.isPrimary}
                      onChange={(e) =>
                        updateRow(r.localKey, {
                          guestKind: e.target.value as "adult" | "child",
                        })
                      }
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm text-slate-900 disabled:bg-slate-100"
                    >
                      <option value="adult">Adult</option>
                      <option value="child">Child</option>
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="text-[11px] font-medium text-slate-700">
                      ID type
                    </label>
                    <select
                      value={r.idType}
                      onChange={(e) =>
                        updateRow(r.localKey, {
                          idType: e.target.value,
                          explicitlyClearedId: false,
                        })
                      }
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm text-slate-900"
                    >
                      <option value="">None</option>
                      {GUEST_ID_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {ID_TYPE_LABELS[t]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-1">
                    <label className="text-[11px] font-medium text-slate-700">
                      Last 4
                    </label>
                    <input
                      type="text"
                      maxLength={4}
                      value={r.idLast4}
                      onChange={(e) =>
                        updateRow(r.localKey, {
                          idLast4: e.target.value,
                          explicitlyClearedId: false,
                        })
                      }
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-2 py-2 font-mono text-sm text-slate-900"
                    />
                  </div>

                  <div className="flex items-end gap-1.5 sm:col-span-2">
                    {(r.idType || r.idLast4) && !r.isPrimary ? (
                      <button
                        type="button"
                        onClick={() => clearRowId(r.localKey)}
                        className="min-h-11 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Clear ID
                      </button>
                    ) : null}
                    {!cannotDeactivate ? (
                      <button
                        type="button"
                        onClick={() =>
                          updateRow(r.localKey, { isActive: !r.isActive })
                        }
                        className={`min-h-11 flex-1 rounded-lg border px-2.5 py-2 text-xs font-medium ${
                          r.isActive
                            ? "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                            : "border-emerald-300 bg-emerald-50 text-emerald-800"
                        }`}
                      >
                        {r.isActive ? "Remove" : "Restore"}
                      </button>
                    ) : !r.id ? (
                      <button
                        type="button"
                        onClick={() =>
                          setRows((prev) =>
                            prev.filter((x) => x.localKey !== r.localKey)
                          )
                        }
                        className="min-h-11 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label
                htmlFor={`sgNote-${reservationRoomId}`}
                className="block text-[11px] font-medium text-slate-700"
              >
                Update note (optional)
              </label>
              <input
                id={`sgNote-${reservationRoomId}`}
                name="note"
                type="text"
                maxLength={300}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Fixed spelling typo / added companion guest"
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <button
              type="submit"
              disabled={isPending}
              className="min-h-11 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {isPending ? "Saving..." : "Save room guests"}
            </button>
          </div>

          {state.status === "error" && state.message ? (
            <p role="alert" className="text-xs text-red-600">
              {state.message}
            </p>
          ) : null}
          {state.status === "success" && state.message ? (
            <p role="status" className="text-xs text-emerald-700">
              {state.message}
            </p>
          ) : null}
        </form>
      )}
    </div>
  );
}

export function StayGuestsSection({
  reservationId,
  rooms,
  stayGuestsByRoom,
  canEdit,
  isCheckedIn,
}: {
  reservationId: string;
  rooms: Array<{ id: string; roomNumber: string; roomTypeCode: string }>;
  stayGuestsByRoom: Record<string, StayGuestRowItem[]>;
  canEdit: boolean;
  isCheckedIn: boolean;
}) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Stay Guest Register {!isCheckedIn ? "(Frozen)" : ""}
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            {isCheckedIn
              ? "Add companion guests, fix spelling typos, or clear/update ID last 4 while checked in."
              : "Guest list is locked now that the stay has checked out."}
          </p>
        </div>
      </div>

      <div className="space-y-4">
        {rooms.map((rm) => (
          <RoomStayGuestsCard
            key={rm.id}
            reservationId={reservationId}
            reservationRoomId={rm.id}
            roomLabel={`Room ${rm.roomNumber} (${rm.roomTypeCode})`}
            guests={stayGuestsByRoom[rm.id] ?? []}
            canEdit={canEdit}
            isCheckedIn={isCheckedIn}
          />
        ))}
      </div>
    </section>
  );
}
