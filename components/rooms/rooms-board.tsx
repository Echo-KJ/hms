"use client";

import Link from "next/link";
import { useActionState, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { signOutAction } from "@/app/auth/actions";
import {
  bulkCreateRoomsAction,
  createRoomAction,
  createRoomBlockAction,
  fetchRoomStatusHistoryAction,
  releaseRoomBlockAction,
  toggleRoomActiveAction,
  transitionRoomStatusAction,
  updateRoomAction,
  type RoomsActionState,
  type RoomStatusLogEntry,
} from "@/app/rooms/actions";
import type { StaffRole } from "@/lib/auth/membership";
import { formatTimestampInTimezone } from "@/lib/dates/format";
import { formatPaiseToRupees } from "@/lib/rooms/format";
import {
  canManageRoomBlocks,
  canManageRoomInventory,
  canViewRoomTypesPage,
  getAllowedNextRoomStatuses,
} from "@/lib/rooms/permissions";
import { STAFF_ROLE_LABELS } from "@/lib/staff/permissions";
import type { RoomOccupancyState } from "@/lib/validation/reservations";
import { formatBulkRoomNumber, type RoomStatus } from "@/lib/validation/rooms";

export interface RoomTypeOption {
  id: string;
  code: string;
  name: string;
  baseRatePaise: number;
  isActive: boolean;
}

export interface RoomBlockView {
  id: string;
  roomId: string;
  blockType: "out_of_service" | "out_of_order";
  startsAt: string;
  endsAt: string;
  reason: string;
  status: string;
}

export interface RoomBoardItem {
  id: string;
  roomTypeId: string;
  roomTypeCode: string;
  roomTypeName: string;
  baseRatePaise: number;
  roomNumber: string;
  floor: string | null;
  wing: string | null;
  notes: string | null;
  status: RoomStatus;
  isActive: boolean;
  occupancyState?: RoomOccupancyState;
}

interface RoomsBoardProps {
  orgName: string;
  propertyName: string;
  propertyCode: string;
  currencyCode: string;
  timezone: string;
  activeRole: StaffRole;
  serverNowIso: string;
  defaultBlockWindow: {
    startsDate: string;
    startsTime: string;
    endsDate: string;
    endsTime: string;
  };
  roomTypes: RoomTypeOption[];
  rooms: RoomBoardItem[];
  activeBlocks: RoomBlockView[];
}

const INITIAL_STATE: RoomsActionState = { status: "idle" };

const STATUS_BADGE_CLASSES: Record<RoomStatus, string> = {
  available: "bg-emerald-100 text-emerald-900 border-emerald-200",
  inspected: "bg-sky-100 text-sky-900 border-sky-200",
  cleaned: "bg-indigo-100 text-indigo-900 border-indigo-200",
  cleaning: "bg-amber-100 text-amber-900 border-amber-200",
  dirty: "bg-rose-100 text-rose-900 border-rose-200",
};

const STATUS_LABELS: Record<RoomStatus, string> = {
  available: "Available",
  inspected: "Inspected",
  cleaned: "Cleaned",
  cleaning: "Cleaning",
  dirty: "Dirty",
};

const OCCUPANCY_LABELS: Record<RoomOccupancyState, string> = {
  vacant: "Vacant",
  reserved_today: "Arrival today",
  occupied: "Occupied",
  due_out_today: "Due out today",
  overdue: "Overdue",
};

const OCCUPANCY_BADGE_CLASSES: Record<RoomOccupancyState, string> = {
  vacant: "bg-slate-100 text-slate-700 border-slate-200",
  reserved_today: "bg-indigo-50 text-indigo-800 border-indigo-200",
  occupied: "bg-blue-50 text-blue-900 border-blue-200",
  due_out_today: "bg-amber-50 text-amber-900 border-amber-200",
  overdue: "bg-red-100 text-red-900 border-red-300",
};

const TRANSITION_BUTTON_LABELS: Record<RoomStatus, string> = {
  cleaning: "Start cleaning",
  cleaned: "Mark cleaned",
  inspected: "Mark inspected",
  available: "Mark available",
  dirty: "Mark dirty",
};

function RoomCard({
  room,
  blocks,
  serverNowMs,
  timezone,
  currencyCode,
  activeRole,
  canManage,
  canBlock,
  activeRoomTypes,
  allRoomTypes,
  defaultBlockWindow,
  onOpenHistory,
  onGlobalFeedback,
}: {
  room: RoomBoardItem;
  blocks: RoomBlockView[];
  serverNowMs: number;
  timezone: string;
  currencyCode: string;
  activeRole: StaffRole;
  canManage: boolean;
  canBlock: boolean;
  activeRoomTypes: RoomTypeOption[];
  allRoomTypes: RoomTypeOption[];
  defaultBlockWindow: RoomsBoardProps["defaultBlockWindow"];
  onOpenHistory: (room: RoomBoardItem) => void;
  onGlobalFeedback: (state: RoomsActionState) => void;
}) {
  const router = useRouter();
  const [panel, setPanel] = useState<"none" | "edit" | "block">("none");
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [releaseNoteDraft, setReleaseNoteDraft] = useState("");

  const [transState, transAction, transPending] = useActionState(
    async (prev: RoomsActionState, fd: FormData) => {
      const res = await transitionRoomStatusAction(prev, fd);
      if (res.status === "success") {
        setNoteDraft("");
        onGlobalFeedback(res);
        router.refresh();
      } else if (res.status === "error") {
        onGlobalFeedback(res);
      }
      return res;
    },
    INITIAL_STATE
  );
  const [editState, editAction, editPending] = useActionState(
    async (prev: RoomsActionState, fd: FormData) => {
      const res = await updateRoomAction(prev, fd);
      if (res.status === "success") {
        setPanel("none");
        onGlobalFeedback(res);
        router.refresh();
      }
      return res;
    },
    INITIAL_STATE
  );
  const [retireState, retireAction, retirePending] = useActionState(
    async (prev: RoomsActionState, fd: FormData) => {
      const res = await toggleRoomActiveAction(prev, fd);
      if (res.status === "success") {
        setConfirmRetire(false);
        onGlobalFeedback(res);
        router.refresh();
      }
      return res;
    },
    INITIAL_STATE
  );
  const [blockState, blockAction, blockPending] = useActionState(
    async (prev: RoomsActionState, fd: FormData) => {
      const res = await createRoomBlockAction(prev, fd);
      if (res.status === "success") {
        setPanel("none");
        onGlobalFeedback(res);
        router.refresh();
      }
      return res;
    },
    INITIAL_STATE
  );
  const [releaseState, releaseAction, releasePending] = useActionState(
    async (prev: RoomsActionState, fd: FormData) => {
      const res = await releaseRoomBlockAction(prev, fd);
      if (res.status === "success") {
        setReleaseNoteDraft("");
        onGlobalFeedback(res);
        router.refresh();
      }
      return res;
    },
    INITIAL_STATE
  );

  const currentBlock = blocks.find((b) => {
    const startMs = Date.parse(b.startsAt);
    const endMs = Date.parse(b.endsAt);
    return startMs <= serverNowMs && endMs > serverNowMs;
  });

  const nextTransitions = room.isActive
    ? getAllowedNextRoomStatuses(activeRole, room.status)
    : [];

  const isSellableNow =
    room.isActive && room.status === "available" && !currentBlock;

  // Ensure current roomType appears in edit dropdown even if inactive
  const editableRoomTypes = useMemo(() => {
    if (activeRoomTypes.some((rt) => rt.id === room.roomTypeId)) {
      return activeRoomTypes;
    }
    const current = allRoomTypes.find((rt) => rt.id === room.roomTypeId);
    return current ? [current, ...activeRoomTypes] : activeRoomTypes;
  }, [activeRoomTypes, allRoomTypes, room.roomTypeId]);

  return (
    <article
      className={`flex flex-col justify-between rounded-2xl border p-4 shadow-xs ${
        !room.isActive
          ? "border-slate-200 bg-slate-50 opacity-85"
          : currentBlock
          ? "border-amber-300 bg-white"
          : "border-slate-200 bg-white"
      }`}
    >
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xl font-bold text-slate-900">
                Room {room.roomNumber}
              </h3>
              {!room.isActive ? (
                <span className="rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                  Retired
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              <span className="font-mono font-semibold text-slate-800">
                {room.roomTypeCode}
              </span>{" "}
              &middot; {room.roomTypeName} &middot;{" "}
              {formatPaiseToRupees(room.baseRatePaise, currencyCode)}
            </p>
            {(room.floor || room.wing) ? (
              <p className="mt-0.5 text-xs text-slate-500">
                {room.floor ? `Floor ${room.floor}` : ""}
                {room.floor && room.wing ? " · " : ""}
                {room.wing ? `Wing ${room.wing}` : ""}
              </p>
            ) : null}
          </div>

          <span
            className={`shrink-0 rounded-full border px-3 py-1 text-xs font-semibold ${STATUS_BADGE_CLASSES[room.status]}`}
          >
            {STATUS_LABELS[room.status]}
          </span>
        </div>

        {/* Sellability, occupancy & active block badges */}
        <div className="flex flex-wrap gap-1.5">
          {room.occupancyState ? (
            <span
              className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${OCCUPANCY_BADGE_CLASSES[room.occupancyState]}`}
            >
              {OCCUPANCY_LABELS[room.occupancyState]}
            </span>
          ) : null}
          {currentBlock ? (
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                currentBlock.blockType === "out_of_order"
                  ? "bg-red-100 text-red-900"
                  : "bg-amber-100 text-amber-900"
              }`}
            >
              {currentBlock.blockType === "out_of_order"
                ? "Out of order"
                : "Out of service"}{" "}
              (Not sellable)
            </span>
          ) : isSellableNow &&
            (room.occupancyState === undefined ||
              room.occupancyState === "vacant" ||
              room.occupancyState === "reserved_today") ? (
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
              Sellable now
            </span>
          ) : null}
        </div>

        {room.notes ? (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
            {room.notes}
          </p>
        ) : null}

        {/* Active & upcoming maintenance blocks */}
        {blocks.length > 0 ? (
          <div className="space-y-2">
            {blocks.map((blk) => {
              const isCurrent =
                Date.parse(blk.startsAt) <= serverNowMs &&
                Date.parse(blk.endsAt) > serverNowMs;
              return (
                <div
                  key={blk.id}
                  className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      {blk.blockType === "out_of_order"
                        ? "Out of order"
                        : "Out of service"}{" "}
                      {isCurrent ? "(Active now)" : "(Upcoming)"}
                    </span>
                  </div>
                  <p className="mt-1">{blk.reason}</p>
                  <p className="mt-1 text-[11px] text-amber-900">
                    {formatTimestampInTimezone(blk.startsAt, timezone)} &rarr;{" "}
                    {formatTimestampInTimezone(blk.endsAt, timezone)}
                  </p>
                  {canBlock ? (
                    <form
                      action={releaseAction}
                      className="mt-2 flex flex-col gap-2 sm:flex-row"
                    >
                      <input type="hidden" name="allocationId" value={blk.id} />
                      <input
                        type="text"
                        name="releaseNote"
                        maxLength={300}
                        value={releaseNoteDraft}
                        onChange={(e) => setReleaseNoteDraft(e.target.value)}
                        placeholder="Release note (optional)"
                        className="min-h-11 flex-1 rounded-lg border border-amber-300 bg-white px-2.5 text-xs text-slate-900"
                      />
                      <button
                        type="submit"
                        disabled={releasePending}
                        className="min-h-11 rounded-lg bg-amber-900 px-3 text-xs font-medium text-white hover:bg-amber-950 disabled:opacity-60"
                      >
                        {releasePending ? "Releasing..." : "Release block"}
                      </button>
                    </form>
                  ) : null}
                </div>
              );
            })}
            {releaseState.status === "error" && releaseState.message ? (
              <p className="text-xs text-red-700">{releaseState.message}</p>
            ) : null}
          </div>
        ) : null}

        {/* Status Transition Actions */}
        {nextTransitions.length > 0 ? (
          <div className="space-y-2 border-t border-slate-100 pt-3">
            <input
              type="text"
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              maxLength={300}
              placeholder="Status note (optional)"
              aria-label={`Status note for Room ${room.roomNumber}`}
              className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
            />
            <div className="flex flex-wrap gap-2">
              {nextTransitions.map((nextStatus) => (
                <form key={nextStatus} action={transAction} className="flex-1">
                  <input type="hidden" name="roomId" value={room.id} />
                  <input
                    type="hidden"
                    name="expectedStatus"
                    value={room.status}
                  />
                  <input type="hidden" name="toStatus" value={nextStatus} />
                  <input type="hidden" name="note" value={noteDraft} />
                  <button
                    type="submit"
                    disabled={transPending}
                    className="min-h-11 w-full rounded-lg bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                  >
                    {transPending
                      ? "Updating..."
                      : TRANSITION_BUTTON_LABELS[nextStatus]}
                  </button>
                </form>
              ))}
            </div>
            {transState.status === "error" && transState.message ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                <span>{transState.message}</span>
                {transState.conflict ? (
                  <button
                    type="button"
                    onClick={() => router.refresh()}
                    className="min-h-9 rounded-md bg-red-800 px-2.5 font-medium text-white hover:bg-red-900"
                  >
                    Reload
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Footer Actions */}
      <div className="mt-4 space-y-3 border-t border-slate-100 pt-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onOpenHistory(room)}
            className="min-h-11 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            History
          </button>

          {canBlock && room.isActive ? (
            <button
              type="button"
              onClick={() =>
                setPanel((prev) => (prev === "block" ? "none" : "block"))
              }
              className="min-h-11 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              {panel === "block" ? "Close block" : "Block"}
            </button>
          ) : null}

          {canManage ? (
            <button
              type="button"
              onClick={() =>
                setPanel((prev) => (prev === "edit" ? "none" : "edit"))
              }
              className="min-h-11 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              {panel === "edit" ? "Close edit" : "Edit"}
            </button>
          ) : null}
        </div>

        {/* Create Block Panel */}
        {canBlock && panel === "block" && room.isActive ? (
          <form
            action={blockAction}
            className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3"
          >
            <input type="hidden" name="roomId" value={room.id} />
            <p className="text-xs font-semibold text-slate-900">
              Block Room {room.roomNumber}
            </p>
            <p className="text-[11px] text-slate-600">
              All times are in property timezone ({timezone}).
            </p>

            {blockState.status === "error" && blockState.message ? (
              <p className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-xs text-red-800">
                {blockState.message}
              </p>
            ) : null}

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Block type
              </label>
              <select
                name="blockType"
                defaultValue="out_of_service"
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900"
              >
                <option value="out_of_service">Out of service (minor)</option>
                <option value="out_of_order">Out of order (major repair)</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Start date
                </label>
                <input
                  type="date"
                  name="startsDate"
                  required
                  placeholder="YYYY-MM-DD"
                  defaultValue={defaultBlockWindow.startsDate}
                  className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Start time
                </label>
                <input
                  type="time"
                  name="startsTime"
                  required
                  placeholder="HH:MM"
                  defaultValue={defaultBlockWindow.startsTime}
                  className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  End date
                </label>
                <input
                  type="date"
                  name="endsDate"
                  required
                  placeholder="YYYY-MM-DD"
                  defaultValue={defaultBlockWindow.endsDate}
                  className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  End time
                </label>
                <input
                  type="time"
                  name="endsTime"
                  required
                  placeholder="HH:MM"
                  defaultValue={defaultBlockWindow.endsTime}
                  className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Reason *
              </label>
              <input
                type="text"
                name="reason"
                required
                maxLength={300}
                placeholder="e.g. AC compressor repair"
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={blockPending}
              className="min-h-11 w-full rounded-lg bg-amber-800 px-4 text-sm font-medium text-white hover:bg-amber-900 disabled:opacity-60"
            >
              {blockPending ? "Saving block..." : "Save block"}
            </button>
          </form>
        ) : null}

        {/* Edit / Retire Room Panel */}
        {canManage && panel === "edit" ? (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <form action={editAction} className="space-y-3">
              <input type="hidden" name="roomId" value={room.id} />
              <p className="text-xs font-semibold text-slate-900">
                Edit Room {room.roomNumber}
              </p>

              {editState.status === "error" && editState.message ? (
                <p className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-xs text-red-800">
                  {editState.message}
                </p>
              ) : null}

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Room type *
                </label>
                <select
                  name="roomTypeId"
                  defaultValue={room.roomTypeId}
                  className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900"
                >
                  {editableRoomTypes.map((rt) => (
                    <option key={rt.id} value={rt.id}>
                      {rt.code} - {rt.name}
                      {rt.isActive ? "" : " (Inactive)"}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Room number *
                  </label>
                  <input
                    name="roomNumber"
                    required
                    maxLength={20}
                    defaultValue={room.roomNumber}
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Floor
                  </label>
                  <input
                    name="floor"
                    maxLength={20}
                    defaultValue={room.floor ?? ""}
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Wing
                </label>
                <input
                  name="wing"
                  maxLength={40}
                  defaultValue={room.wing ?? ""}
                  className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Notes
                </label>
                <textarea
                  name="notes"
                  rows={2}
                  maxLength={500}
                  defaultValue={room.notes ?? ""}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm text-slate-900"
                />
              </div>

              <button
                type="submit"
                disabled={editPending}
                className="min-h-11 w-full rounded-lg bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {editPending ? "Saving..." : "Save room"}
              </button>
            </form>

            <div className="border-t border-slate-200 pt-3">
              {retireState.status === "error" && retireState.message ? (
                <p className="mb-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-xs text-red-800">
                  {retireState.message}
                </p>
              ) : null}

              {!confirmRetire ? (
                <button
                  type="button"
                  onClick={() => setConfirmRetire(true)}
                  className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-100"
                >
                  {room.isActive ? "Retire room" : "Reactivate room"}
                </button>
              ) : (
                <form action={retireAction} className="space-y-2">
                  <input type="hidden" name="roomId" value={room.id} />
                  <input
                    type="hidden"
                    name="nextIsActive"
                    value={room.isActive ? "false" : "true"}
                  />
                  <p className="text-xs text-slate-700">
                    {room.isActive
                      ? "Retiring keeps this room's history and reserves its number."
                      : "Reactivate this room so it can appear in active inventory."}
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={retirePending}
                      className="min-h-11 flex-1 rounded-lg bg-red-700 px-3 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-60"
                    >
                      {retirePending
                        ? "Saving..."
                        : room.isActive
                        ? "Confirm retire"
                        : "Confirm reactivate"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRetire(false)}
                      className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-700 hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </article>
  );
}

export function RoomsBoard({
  orgName,
  propertyName,
  propertyCode,
  currencyCode,
  timezone,
  activeRole,
  serverNowIso,
  defaultBlockWindow,
  roomTypes,
  rooms,
  activeBlocks,
}: RoomsBoardProps) {
  const router = useRouter();
  const canManage = canManageRoomInventory(activeRole);
  const canBlock = canManageRoomBlocks(activeRole);
  const activeRoomTypes = useMemo(
    () => roomTypes.filter((rt) => rt.isActive),
    [roomTypes]
  );

  const [toolPanel, setToolPanel] = useState<"none" | "add" | "bulk">("none");
  const [globalFeedback, setGlobalFeedback] = useState<RoomsActionState | null>(
    null
  );

  // Filters
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [sellFilter, setSellFilter] = useState<string>("active_all");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [floorFilter, setFloorFilter] = useState<string>("all");

  // Bulk preview state
  const [bulkPrefix, setBulkPrefix] = useState("");
  const [bulkStart, setBulkStart] = useState("101");
  const [bulkEnd, setBulkEnd] = useState("105");
  const [bulkPad, setBulkPad] = useState("0");

  // History drawer state
  const [historyRoom, setHistoryRoom] = useState<RoomBoardItem | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyEntries, setHistoryEntries] = useState<RoomStatusLogEntry[]>(
    []
  );

  const [addState, addFormAction, addPending] = useActionState(
    async (prev: RoomsActionState, fd: FormData) => {
      const res = await createRoomAction(prev, fd);
      if (res.status === "success") {
        setToolPanel("none");
        setGlobalFeedback(res);
        router.refresh();
      }
      return res;
    },
    INITIAL_STATE
  );
  const [bulkState, bulkFormAction, bulkPending] = useActionState(
    async (prev: RoomsActionState, fd: FormData) => {
      const res = await bulkCreateRoomsAction(prev, fd);
      if (res.status === "success") {
        setToolPanel("none");
        setGlobalFeedback(res);
        router.refresh();
      }
      return res;
    },
    INITIAL_STATE
  );

  const serverNowMs = useMemo(() => Date.parse(serverNowIso), [serverNowIso]);

  const blocksByRoom = useMemo(() => {
    const map = new Map<string, RoomBlockView[]>();
    for (const blk of activeBlocks) {
      const existing = map.get(blk.roomId) ?? [];
      existing.push(blk);
      map.set(blk.roomId, existing);
    }
    return map;
  }, [activeBlocks]);

  const distinctFloors = useMemo(() => {
    const set = new Set<string>();
    for (const r of rooms) {
      if (r.floor) set.add(r.floor);
    }
    return Array.from(set).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true })
    );
  }, [rooms]);

  const summary = useMemo(() => {
    let activeCount = 0;
    let sellableNow = 0;
    let blockedNow = 0;
    const byStatus: Record<RoomStatus, number> = {
      available: 0,
      dirty: 0,
      cleaning: 0,
      cleaned: 0,
      inspected: 0,
    };
    for (const r of rooms) {
      if (!r.isActive) continue;
      activeCount++;
      byStatus[r.status]++;
      const hasCurrentBlock = (blocksByRoom.get(r.id) ?? []).some(
        (b) =>
          Date.parse(b.startsAt) <= serverNowMs &&
          Date.parse(b.endsAt) > serverNowMs
      );
      if (hasCurrentBlock) blockedNow++;
      if (r.status === "available" && !hasCurrentBlock) sellableNow++;
    }
    return { activeCount, sellableNow, blockedNow, byStatus };
  }, [rooms, blocksByRoom, serverNowMs]);

  const filteredRooms = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return rooms.filter((r) => {
      if (q && !r.roomNumber.toLowerCase().includes(q)) return false;
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (typeFilter !== "all" && r.roomTypeId !== typeFilter) return false;
      if (floorFilter !== "all" && (r.floor ?? "") !== floorFilter) return false;

      const hasCurrentBlock = (blocksByRoom.get(r.id) ?? []).some(
        (b) =>
          Date.parse(b.startsAt) <= serverNowMs &&
          Date.parse(b.endsAt) > serverNowMs
      );
      if (sellFilter === "active_all" && !r.isActive) return false;
      if (
        sellFilter === "sellable" &&
        (!r.isActive || r.status !== "available" || hasCurrentBlock)
      ) {
        return false;
      }
      if (sellFilter === "blocked" && (!r.isActive || !hasCurrentBlock)) {
        return false;
      }
      if (sellFilter === "retired" && r.isActive) return false;
      return true;
    });
  }, [
    rooms,
    searchTerm,
    statusFilter,
    typeFilter,
    floorFilter,
    sellFilter,
    blocksByRoom,
    serverNowMs,
  ]);

  const bulkPreviewText = useMemo(() => {
    const start = Number.parseInt(bulkStart, 10);
    const end = Number.parseInt(bulkEnd, 10);
    const pad = Number.parseInt(bulkPad, 10) || 0;
    if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || end < start) {
      return "Enter a valid range to preview.";
    }
    const count = end - start + 1;
    if (count > 100) {
      return `Range has ${count} rooms (maximum 100 per batch).`;
    }
    const first = formatBulkRoomNumber(bulkPrefix.trim() || null, start, pad);
    const last = formatBulkRoomNumber(bulkPrefix.trim() || null, end, pad);
    return count === 1
      ? `Preview: ${first} (1 room)`
      : `Preview: ${first} … ${last} (${count} rooms)`;
  }, [bulkPrefix, bulkStart, bulkEnd, bulkPad]);

  async function openHistoryDrawer(room: RoomBoardItem) {
    setHistoryRoom(room);
    setHistoryLoading(true);
    setHistoryError(null);
    setHistoryEntries([]);
    const res = await fetchRoomStatusHistoryAction(room.id);
    setHistoryLoading(false);
    if (res.status === "error") {
      setHistoryError(res.message ?? "Could not load history.");
    } else {
      setHistoryEntries(res.entries ?? []);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-8">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            {orgName} &middot; {propertyName} ({propertyCode})
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            Room board &amp; inventory
          </h1>
          <p className="mt-1 text-xs text-slate-600">
            Role: <span className="font-medium">{STAFF_ROLE_LABELS[activeRole]}</span>{" "}
            &middot; Times in <span className="font-mono">{timezone}</span> (12h AM/PM)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => router.refresh()}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Refresh
          </button>
          {canViewRoomTypesPage(activeRole) ? (
            <Link
              href="/rooms/types"
              className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Room types
            </Link>
          ) : null}
          <Link
            href="/dashboard"
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Dashboard
          </Link>
          <form action={signOutAction}>
            <button
              type="submit"
              className="min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800"
            >
              Sign out
            </button>
          </form>
        </div>
      </header>

      {activeRole === "accounting" ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
          Read-only view for Accounting. Room statuses, inventory details, and
          maintenance blocks cannot be modified with this role.
        </div>
      ) : null}

      {globalFeedback?.message ? (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            globalFeedback.status === "error"
              ? "border-red-200 bg-red-50 text-red-900"
              : "border-emerald-200 bg-emerald-50 text-emerald-900"
          }`}
        >
          <span>{globalFeedback.message}</span>
          {globalFeedback.conflict ? (
            <button
              type="button"
              onClick={() => {
                setGlobalFeedback(null);
                router.refresh();
              }}
              className="min-h-11 rounded-lg bg-red-800 px-4 text-sm font-medium text-white hover:bg-red-900"
            >
              Reload board
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setGlobalFeedback(null)}
              className="min-h-9 rounded-md px-2 text-xs font-medium underline"
            >
              Dismiss
            </button>
          )}
        </div>
      ) : null}

      {/* Summary Bar */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-xs text-slate-500">Active rooms</p>
          <p className="mt-1 text-xl font-bold text-slate-900">
            {summary.activeCount}
          </p>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
          <p className="text-xs text-emerald-800">Sellable now</p>
          <p className="mt-1 text-xl font-bold text-emerald-900">
            {summary.sellableNow}
          </p>
        </div>
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
          <p className="text-xs text-rose-800">Dirty</p>
          <p className="mt-1 text-xl font-bold text-rose-900">
            {summary.byStatus.dirty}
          </p>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
          <p className="text-xs text-amber-800">Cleaning</p>
          <p className="mt-1 text-xl font-bold text-amber-900">
            {summary.byStatus.cleaning}
          </p>
        </div>
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3">
          <p className="text-xs text-indigo-800">Cleaned</p>
          <p className="mt-1 text-xl font-bold text-indigo-900">
            {summary.byStatus.cleaned}
          </p>
        </div>
        <div className="rounded-xl border border-sky-200 bg-sky-50 p-3">
          <p className="text-xs text-sky-800">Inspected</p>
          <p className="mt-1 text-xl font-bold text-sky-900">
            {summary.byStatus.inspected}
          </p>
        </div>
        <div className="rounded-xl border border-red-200 bg-red-50 p-3">
          <p className="text-xs text-red-800">Blocked now</p>
          <p className="mt-1 text-xl font-bold text-red-900">
            {summary.blockedNow}
          </p>
        </div>
      </section>

      {/* Manager Creation Tools */}
      {canManage ? (
        <section className="space-y-4">
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() =>
                setToolPanel((prev) => (prev === "add" ? "none" : "add"))
              }
              className="min-h-11 rounded-lg bg-slate-900 px-5 text-sm font-medium text-white hover:bg-slate-800"
            >
              {toolPanel === "add" ? "Hide add room" : "+ Add room"}
            </button>
            <button
              type="button"
              onClick={() =>
                setToolPanel((prev) => (prev === "bulk" ? "none" : "bulk"))
              }
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-5 text-sm font-medium text-slate-800 hover:bg-slate-50"
            >
              {toolPanel === "bulk" ? "Hide bulk create" : "Bulk create rooms"}
            </button>
          </div>

          {activeRoomTypes.length === 0 && toolPanel !== "none" ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              You need at least one active room type before adding rooms.{" "}
              <Link href="/rooms/types" className="font-semibold underline">
                Go to Room types
              </Link>
              .
            </div>
          ) : null}

          {toolPanel === "add" && activeRoomTypes.length > 0 ? (
            <form
              action={addFormAction}
              className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <h2 className="text-lg font-semibold text-slate-900">
                Add single room
              </h2>

              {addState.status === "error" && addState.message ? (
                <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                  {addState.message}
                </p>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Room type *
                  </label>
                  <select
                    name="roomTypeId"
                    required
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  >
                    {activeRoomTypes.map((rt) => (
                      <option key={rt.id} value={rt.id}>
                        {rt.code} - {rt.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Room number *
                  </label>
                  <input
                    name="roomNumber"
                    required
                    maxLength={20}
                    placeholder="101"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  />
                  {addState.fieldErrors?.roomNumber?.[0] ? (
                    <p className="mt-1 text-xs text-red-700">
                      {addState.fieldErrors.roomNumber[0]}
                    </p>
                  ) : null}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Initial status *
                  </label>
                  <select
                    name="initialStatus"
                    defaultValue="dirty"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  >
                    <option value="dirty">Dirty (needs cleaning)</option>
                    <option value="available">Available (ready for sale)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Floor
                  </label>
                  <input
                    name="floor"
                    maxLength={20}
                    placeholder="1"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Wing
                  </label>
                  <input
                    name="wing"
                    maxLength={40}
                    placeholder="Main"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Notes
                  </label>
                  <input
                    name="notes"
                    maxLength={500}
                    placeholder="Optional notes"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={addPending}
                  className="min-h-11 rounded-lg bg-slate-900 px-5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  {addPending ? "Creating..." : "Create room"}
                </button>
                <button
                  type="button"
                  onClick={() => setToolPanel("none")}
                  className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : null}

          {toolPanel === "bulk" && activeRoomTypes.length > 0 ? (
            <form
              action={bulkFormAction}
              className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Bulk create rooms
                </h2>
                <p className="mt-1 text-xs text-slate-600">
                  Runs in one transaction (max 100 rooms). If any room number
                  already exists, no rooms are created and duplicates are listed.
                </p>
              </div>

              {bulkState.status === "error" && bulkState.message ? (
                <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                  {bulkState.message}
                </p>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Room type *
                  </label>
                  <select
                    name="roomTypeId"
                    required
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  >
                    {activeRoomTypes.map((rt) => (
                      <option key={rt.id} value={rt.id}>
                        {rt.code} - {rt.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Floor
                  </label>
                  <input
                    name="floor"
                    maxLength={20}
                    placeholder="1"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Wing
                  </label>
                  <input
                    name="wing"
                    maxLength={40}
                    placeholder="East Wing"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Prefix (optional)
                  </label>
                  <input
                    name="prefix"
                    maxLength={20}
                    value={bulkPrefix}
                    onChange={(e) => setBulkPrefix(e.target.value)}
                    placeholder="e.g. A-"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Start *
                    </label>
                    <input
                      name="startNumber"
                      type="number"
                      min={0}
                      required
                      value={bulkStart}
                      onChange={(e) => setBulkStart(e.target.value)}
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      End *
                    </label>
                    <input
                      name="endNumber"
                      type="number"
                      min={0}
                      required
                      value={bulkEnd}
                      onChange={(e) => setBulkEnd(e.target.value)}
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Zero-pad (0-5)
                    </label>
                    <input
                      name="padWidth"
                      type="number"
                      min={0}
                      max={5}
                      value={bulkPad}
                      onChange={(e) => setBulkPad(e.target.value)}
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Initial status *
                    </label>
                    <select
                      name="initialStatus"
                      defaultValue="dirty"
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900"
                    >
                      <option value="dirty">Dirty</option>
                      <option value="available">Available</option>
                    </select>
                  </div>
                </div>
              </div>

              <p className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-medium text-slate-800">
                {bulkPreviewText}
              </p>

              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={bulkPending}
                  className="min-h-11 rounded-lg bg-slate-900 px-5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  {bulkPending ? "Creating batch..." : "Create rooms batch"}
                </button>
                <button
                  type="button"
                  onClick={() => setToolPanel("none")}
                  className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : null}
        </section>
      ) : null}

      {/* Filters */}
      <section className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <label className="block text-xs font-medium text-slate-600">
            Search room
          </label>
          <input
            type="search"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="e.g. 101"
            className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600">
            Cleaning status
          </label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
          >
            <option value="all">All statuses</option>
            <option value="available">Available</option>
            <option value="dirty">Dirty</option>
            <option value="cleaning">Cleaning</option>
            <option value="cleaned">Cleaned</option>
            <option value="inspected">Inspected</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600">
            Sellability &amp; blocks
          </label>
          <select
            value={sellFilter}
            onChange={(e) => setSellFilter(e.target.value)}
            className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
          >
            <option value="active_all">All active rooms</option>
            <option value="sellable">Sellable now</option>
            <option value="blocked">Blocked now (OOS/OOO)</option>
            <option value="retired">Retired rooms</option>
            <option value="all_including_retired">All (incl. retired)</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600">
            Room type
          </label>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
          >
            <option value="all">All room types</option>
            {roomTypes.map((rt) => (
              <option key={rt.id} value={rt.id}>
                {rt.code} - {rt.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600">
            Floor
          </label>
          <select
            value={floorFilter}
            onChange={(e) => setFloorFilter(e.target.value)}
            className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
          >
            <option value="all">All floors</option>
            {distinctFloors.map((f) => (
              <option key={f} value={f}>
                Floor {f}
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* Room Cards */}
      {filteredRooms.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <p className="text-base font-medium text-slate-900">
            {rooms.length === 0
              ? "No rooms created for this property yet"
              : "No rooms match these filters"}
          </p>
          <p className="mt-1 text-sm text-slate-600">
            {rooms.length === 0 && canManage
              ? "Use Add room or Bulk create rooms above to set up your inventory."
              : "Try clearing one or more filters."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredRooms.map((room) => (
            <RoomCard
              key={room.id}
              room={room}
              blocks={blocksByRoom.get(room.id) ?? []}
              serverNowMs={serverNowMs}
              timezone={timezone}
              currencyCode={currencyCode}
              activeRole={activeRole}
              canManage={canManage}
              canBlock={canBlock}
              activeRoomTypes={activeRoomTypes}
              allRoomTypes={roomTypes}
              defaultBlockWindow={defaultBlockWindow}
              onOpenHistory={openHistoryDrawer}
              onGlobalFeedback={setGlobalFeedback}
            />
          ))}
        </div>
      )}

      {/* History Drawer */}
      {historyRoom ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Cleaning status history for Room ${historyRoom.roomNumber}`}
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/50"
        >
          <div className="flex h-full w-full max-w-md flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Room {historyRoom.roomNumber} history
                </h2>
                <p className="text-xs text-slate-500">
                  Timestamps in {timezone} (12-hour AM/PM)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryRoom(null)}
                className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Close
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {historyLoading ? (
                <p className="text-sm text-slate-600">Loading history...</p>
              ) : historyError ? (
                <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                  {historyError}
                </p>
              ) : historyEntries.length === 0 ? (
                <p className="text-sm text-slate-600">No status history recorded.</p>
              ) : (
                <ol className="space-y-3">
                  {historyEntries.map((entry) => (
                    <li
                      key={entry.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          {entry.fromStatus
                            ? `${entry.fromStatus} → ${entry.toStatus}`
                            : `Created as ${entry.toStatus}`}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-600">
                        By {entry.changedByLabel}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {formatTimestampInTimezone(entry.createdAt, timezone)}
                      </p>
                      {entry.note ? (
                        <p className="mt-2 rounded-md bg-white px-2.5 py-1.5 text-xs text-slate-800">
                          {entry.note}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
