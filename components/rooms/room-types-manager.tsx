"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { signOutAction } from "@/app/auth/actions";
import {
  createRoomTypeAction,
  toggleRoomTypeActiveAction,
  updateRoomTypeAction,
  type RoomsActionState,
} from "@/app/rooms/actions";
import { formatPaiseToRupees, paiseToRupeeInput } from "@/lib/rooms/format";
import { STAFF_ROLE_LABELS } from "@/lib/staff/permissions";
import type { StaffRole } from "@/lib/auth/membership";

export interface RoomTypeView {
  id: string;
  code: string;
  name: string;
  description: string | null;
  baseOccupancy: number;
  maxOccupancy: number;
  maxAdults: number;
  maxChildren: number;
  baseRatePaise: number;
  extraAdultRatePaise: number;
  extraChildRatePaise: number;
  amenities: string[];
  isActive: boolean;
}

interface RoomTypesManagerProps {
  orgName: string;
  propertyName: string;
  propertyCode: string;
  currencyCode: string;
  timezone: string;
  activeRole: StaffRole;
  canManage: boolean;
  roomTypes: RoomTypeView[];
}

const INITIAL_STATE: RoomsActionState = { status: "idle" };

function AmenitiesEditor({
  initialAmenities,
}: {
  initialAmenities: string[];
}) {
  const [items, setItems] = useState<string[]>(initialAmenities);
  const [draft, setDraft] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  function addItem() {
    const clean = draft.trim();
    if (!clean) return;
    if (clean.length > 40) {
      setLocalError("Each amenity must be 40 characters or fewer.");
      return;
    }
    if (items.length >= 30) {
      setLocalError("At most 30 amenities are allowed.");
      return;
    }
    if (items.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      setLocalError("Amenity already added.");
      return;
    }
    setItems([...items, clean]);
    setDraft("");
    setLocalError(null);
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-700">
          Amenities ({items.length}/30)
        </span>
        <span className="text-xs text-slate-500">Max 40 chars each</span>
      </div>
      <input type="hidden" name="amenities" value={JSON.stringify(items)} />
      <div className="flex gap-2">
        <input
          type="text"
          value={draft}
          maxLength={40}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addItem();
            }
          }}
          placeholder="e.g. WiFi, AC, Breakfast"
          className="min-h-11 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
        />
        <button
          type="button"
          onClick={addItem}
          className="min-h-11 rounded-lg border border-slate-300 bg-slate-50 px-4 text-sm font-medium text-slate-800 hover:bg-slate-100"
        >
          Add
        </button>
      </div>
      {localError ? (
        <p className="text-xs text-red-700">{localError}</p>
      ) : null}
      {items.length > 0 ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {items.map((item, idx) => (
            <span
              key={`${item}-${idx}`}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-3 py-1 text-xs font-medium text-slate-800"
            >
              {item}
              <button
                type="button"
                aria-label={`Remove ${item}`}
                onClick={() =>
                  setItems(items.filter((_, itemIdx) => itemIdx !== idx))
                }
                className="ml-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full text-slate-600 hover:bg-slate-200 hover:text-slate-900"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function RoomTypeCard({
  rt,
  currencyCode,
  canManage,
}: {
  rt: RoomTypeView;
  currencyCode: string;
  canManage: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [confirmToggle, setConfirmToggle] = useState(false);

  const [editState, editFormAction, editPending] = useActionState(
    async (prev: RoomsActionState, fd: FormData) => {
      const res = await updateRoomTypeAction(prev, fd);
      if (res.status === "success") {
        setEditing(false);
        router.refresh();
      }
      return res;
    },
    INITIAL_STATE
  );
  const [toggleState, toggleFormAction, togglePending] = useActionState(
    async (prev: RoomsActionState, fd: FormData) => {
      const res = await toggleRoomTypeActiveAction(prev, fd);
      if (res.status === "success") {
        setConfirmToggle(false);
        router.refresh();
      }
      return res;
    },
    INITIAL_STATE
  );

  return (
    <div
      className={`rounded-2xl border p-5 shadow-xs ${
        rt.isActive
          ? "border-slate-200 bg-white"
          : "border-slate-200 bg-slate-50 opacity-85"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-slate-900 px-2.5 py-1 font-mono text-xs font-semibold text-white">
              {rt.code}
            </span>
            <h2 className="text-lg font-semibold text-slate-900">{rt.name}</h2>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                rt.isActive
                  ? "bg-emerald-100 text-emerald-800"
                  : "bg-slate-200 text-slate-700"
              }`}
            >
              {rt.isActive ? "Active" : "Inactive"}
            </span>
          </div>
          {rt.description ? (
            <p className="mt-1.5 text-sm text-slate-600">{rt.description}</p>
          ) : null}
        </div>

        <div className="text-left sm:text-right">
          <p className="text-lg font-bold text-slate-900">
            {formatPaiseToRupees(rt.baseRatePaise, currencyCode)}
            <span className="text-xs font-normal text-slate-500"> / night</span>
          </p>
          <p className="text-xs text-slate-600">
            Extra adult: {formatPaiseToRupees(rt.extraAdultRatePaise, currencyCode)}{" "}
            &middot; Child: {formatPaiseToRupees(rt.extraChildRatePaise, currencyCode)}
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2 text-xs text-slate-700">
        <span className="rounded-md bg-slate-100 px-2.5 py-1">
          Base: {rt.baseOccupancy}
        </span>
        <span className="rounded-md bg-slate-100 px-2.5 py-1">
          Max guests: {rt.maxOccupancy}
        </span>
        <span className="rounded-md bg-slate-100 px-2.5 py-1">
          Max adults: {rt.maxAdults}
        </span>
        <span className="rounded-md bg-slate-100 px-2.5 py-1">
          Max children: {rt.maxChildren}
        </span>
      </div>

      {rt.amenities.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {rt.amenities.map((a, idx) => (
            <span
              key={`${a}-${idx}`}
              className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs text-slate-700"
            >
              {a}
            </span>
          ))}
        </div>
      ) : null}

      {toggleState.status === "error" && toggleState.message ? (
        <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          {toggleState.message}
        </p>
      ) : null}

      {canManage ? (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
          <button
            type="button"
            onClick={() => {
              setEditing((prev) => !prev);
              setConfirmToggle(false);
            }}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50"
          >
            {editing ? "Close edit" : "Edit"}
          </button>

          {!confirmToggle ? (
            <button
              type="button"
              onClick={() => {
                setConfirmToggle(true);
                setEditing(false);
              }}
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              {rt.isActive ? "Deactivate" : "Reactivate"}
            </button>
          ) : (
            <form action={toggleFormAction} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="roomTypeId" value={rt.id} />
              <input
                type="hidden"
                name="nextIsActive"
                value={rt.isActive ? "false" : "true"}
              />
              <button
                type="submit"
                disabled={togglePending}
                className="min-h-11 rounded-lg bg-amber-700 px-4 text-sm font-medium text-white hover:bg-amber-800 disabled:opacity-60"
              >
                {togglePending
                  ? "Saving..."
                  : rt.isActive
                  ? "Confirm deactivate"
                  : "Confirm reactivate"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmToggle(false)}
                className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
            </form>
          )}
        </div>
      ) : null}

      {canManage && editing ? (
        <form
          action={editFormAction}
          className="mt-4 space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4"
        >
          <input type="hidden" name="roomTypeId" value={rt.id} />

          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
            Room type code: <span className="font-mono font-semibold text-slate-900">{rt.code}</span>{" "}
            (read-only after creation)
          </div>

          {editState.status === "error" && editState.message ? (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {editState.message}
            </p>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Name *
              </label>
              <input
                name="name"
                required
                maxLength={80}
                defaultValue={rt.name}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              />
              {editState.fieldErrors?.name?.[0] ? (
                <p className="mt-1 text-xs text-red-700">
                  {editState.fieldErrors.name[0]}
                </p>
              ) : null}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Base rate ({currencyCode}) *
              </label>
              <input
                name="baseRateRupees"
                type="number"
                step="0.01"
                min="0"
                required
                defaultValue={paiseToRupeeInput(rt.baseRatePaise)}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              />
              {editState.fieldErrors?.baseRatePaise?.[0] ? (
                <p className="mt-1 text-xs text-red-700">
                  {editState.fieldErrors.baseRatePaise[0]}
                </p>
              ) : null}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Extra adult rate ({currencyCode})
              </label>
              <input
                name="extraAdultRateRupees"
                type="number"
                step="0.01"
                min="0"
                defaultValue={paiseToRupeeInput(rt.extraAdultRatePaise)}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Extra child rate ({currencyCode})
              </label>
              <input
                name="extraChildRateRupees"
                type="number"
                step="0.01"
                min="0"
                defaultValue={paiseToRupeeInput(rt.extraChildRatePaise)}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Base occupancy *
              </label>
              <input
                name="baseOccupancy"
                type="number"
                min={1}
                max={20}
                required
                defaultValue={rt.baseOccupancy}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Max occupancy *
              </label>
              <input
                name="maxOccupancy"
                type="number"
                min={1}
                max={20}
                required
                defaultValue={rt.maxOccupancy}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              />
              {editState.fieldErrors?.maxOccupancy?.[0] ? (
                <p className="mt-1 text-xs text-red-700">
                  {editState.fieldErrors.maxOccupancy[0]}
                </p>
              ) : null}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Max adults *
              </label>
              <input
                name="maxAdults"
                type="number"
                min={1}
                max={20}
                required
                defaultValue={rt.maxAdults}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              />
              {editState.fieldErrors?.maxAdults?.[0] ? (
                <p className="mt-1 text-xs text-red-700">
                  {editState.fieldErrors.maxAdults[0]}
                </p>
              ) : null}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Max children *
              </label>
              <input
                name="maxChildren"
                type="number"
                min={0}
                max={20}
                required
                defaultValue={rt.maxChildren}
                className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
              />
              {editState.fieldErrors?.maxChildren?.[0] ? (
                <p className="mt-1 text-xs text-red-700">
                  {editState.fieldErrors.maxChildren[0]}
                </p>
              ) : null}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Description
            </label>
            <textarea
              name="description"
              rows={2}
              maxLength={500}
              defaultValue={rt.description ?? ""}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-3 text-sm text-slate-900"
            />
          </div>

          <AmenitiesEditor initialAmenities={rt.amenities} />

          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={editPending}
              className="min-h-11 rounded-lg bg-slate-900 px-5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {editPending ? "Saving..." : "Save changes"}
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

export function RoomTypesManager({
  orgName,
  propertyName,
  propertyCode,
  currencyCode,
  timezone,
  activeRole,
  canManage,
  roomTypes,
}: RoomTypesManagerProps) {
  const router = useRouter();
  const [showCreate, setShowCreate] = useState(false);
  const [createKey, setCreateKey] = useState(0);

  const [createState, createFormAction, createPending] = useActionState(
    async (prev: RoomsActionState, fd: FormData) => {
      const res = await createRoomTypeAction(prev, fd);
      if (res.status === "success") {
        setShowCreate(false);
        setCreateKey((k) => k + 1);
        router.refresh();
      }
      return res;
    },
    INITIAL_STATE
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            {orgName} &middot; {propertyName} ({propertyCode})
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            Room types &amp; rates
          </h1>
          <p className="mt-1 text-xs text-slate-600">
            Role: <span className="font-medium">{STAFF_ROLE_LABELS[activeRole]}</span>{" "}
            &middot; Currency: <span className="font-mono">{currencyCode}</span>{" "}
            &middot; Timezone: <span className="font-mono">{timezone}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/rooms"
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Room board
          </Link>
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

      {!canManage ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
          Read-only view. Only an Owner, Org Admin, or Property Manager can add or
          edit room types.
        </div>
      ) : null}

      {createState.status === "success" && createState.message ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {createState.message}
        </div>
      ) : null}

      {canManage ? (
        <div>
          <button
            type="button"
            onClick={() => setShowCreate((prev) => !prev)}
            className="min-h-11 rounded-lg bg-slate-900 px-5 text-sm font-medium text-white hover:bg-slate-800"
          >
            {showCreate ? "Hide new room type form" : "+ Add room type"}
          </button>

          {showCreate ? (
            <form
              key={createKey}
              action={createFormAction}
              className="mt-4 space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <h2 className="text-lg font-semibold text-slate-900">
                New room type
              </h2>
              <p className="text-xs text-slate-600">
                Rates are entered in {currencyCode} (e.g. 4500 or 4500.50) and
                saved in exact integer paise. Room type code cannot be changed later.
              </p>

              {createState.status === "error" && createState.message ? (
                <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                  {createState.message}
                </p>
              ) : null}

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Code * (e.g. DLX, STD-KING)
                  </label>
                  <input
                    name="code"
                    required
                    maxLength={20}
                    placeholder="DLX"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm uppercase text-slate-900"
                  />
                  {createState.fieldErrors?.code?.[0] ? (
                    <p className="mt-1 text-xs text-red-700">
                      {createState.fieldErrors.code[0]}
                    </p>
                  ) : null}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Name *
                  </label>
                  <input
                    name="name"
                    required
                    maxLength={80}
                    placeholder="Deluxe Room"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  />
                  {createState.fieldErrors?.name?.[0] ? (
                    <p className="mt-1 text-xs text-red-700">
                      {createState.fieldErrors.name[0]}
                    </p>
                  ) : null}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Base nightly rate ({currencyCode}) *
                  </label>
                  <input
                    name="baseRateRupees"
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    placeholder="4500"
                    className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                  />
                  {createState.fieldErrors?.baseRatePaise?.[0] ? (
                    <p className="mt-1 text-xs text-red-700">
                      {createState.fieldErrors.baseRatePaise[0]}
                    </p>
                  ) : null}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Extra adult ({currencyCode})
                    </label>
                    <input
                      name="extraAdultRateRupees"
                      type="number"
                      step="0.01"
                      min="0"
                      defaultValue="0"
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Extra child ({currencyCode})
                    </label>
                    <input
                      name="extraChildRateRupees"
                      type="number"
                      step="0.01"
                      min="0"
                      defaultValue="0"
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Base occupancy *
                    </label>
                    <input
                      name="baseOccupancy"
                      type="number"
                      min={1}
                      max={20}
                      required
                      defaultValue={2}
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Max occupancy *
                    </label>
                    <input
                      name="maxOccupancy"
                      type="number"
                      min={1}
                      max={20}
                      required
                      defaultValue={3}
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Max adults *
                    </label>
                    <input
                      name="maxAdults"
                      type="number"
                      min={1}
                      max={20}
                      required
                      defaultValue={2}
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Max children *
                    </label>
                    <input
                      name="maxChildren"
                      type="number"
                      min={0}
                      max={20}
                      required
                      defaultValue={1}
                      className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Description
                </label>
                <textarea
                  name="description"
                  rows={2}
                  maxLength={500}
                  placeholder="Optional description shown to staff"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-3 text-sm text-slate-900"
                />
              </div>

              <AmenitiesEditor initialAmenities={[]} />

              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={createPending}
                  className="min-h-11 rounded-lg bg-slate-900 px-5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  {createPending ? "Creating..." : "Create room type"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : null}
        </div>
      ) : null}

      {roomTypes.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <p className="text-base font-medium text-slate-900">
            No room types yet
          </p>
          <p className="mt-1 text-sm text-slate-600">
            {canManage
              ? "Create your first room type (for example Standard or Deluxe) before adding rooms."
              : "Ask a property manager or owner to set up room types."}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {roomTypes.map((rt) => (
            <RoomTypeCard
              key={rt.id}
              rt={rt}
              currencyCode={currencyCode}
              canManage={canManage}
            />
          ))}
        </div>
      )}
    </div>
  );
}
