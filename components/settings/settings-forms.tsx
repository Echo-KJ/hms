"use client";

import { useActionState, useState } from "react";
import {
  togglePropertyActiveAction,
  updateHotelSettingsAction,
  updatePropertyProfileAction,
  type SettingsActionState,
} from "@/app/settings/actions";
import type { StaffRole } from "@/lib/auth/membership";
import { STAFF_ROLE_LABELS } from "@/lib/staff/permissions";
import { toFieldErrors, type FieldErrors } from "@/lib/validation/auth";
import {
  ALLOWED_DATE_FORMATS,
  hotelSettingsSchema,
  propertyProfileSchema,
  type AllowedDateFormat,
} from "@/lib/validation/settings";

export interface PropertySettingsView {
  id: string;
  name: string;
  code: string;
  timezone: string;
  currencyCode: string;
  addressLine1: string;
  city: string;
  state: string;
  postalCode: string;
  countryCode: string;
  phone: string;
  email: string;
  isActive: boolean;
  updatedAt: string;
}

export interface HotelSettingsFormView {
  hasRow: boolean;
  legalName: string;
  gstin: string;
  checkInTime: string;
  checkOutTime: string;
  cancellationCutoffHours: string;
  invoicePrefix: string;
  receiptPrefix: string;
  dateFormat: AllowedDateFormat;
  stayPolicy: "rolling_24h" | "fixed_checkout";
  turnaroundMinutes: string;
  releaseRoomOnEarlyCheckout: boolean;
  updatedAt: string | null;
  lastUpdatedLabel: string | null;
}

export interface OrgPropertyToggleOption {
  id: string;
  name: string;
  code: string;
  isActive: boolean;
  updatedAt: string;
}

interface SettingsFormsProps {
  orgName: string;
  actorRole: StaffRole;
  canToggleActive: boolean;
  property: PropertySettingsView;
  hotelSettings: HotelSettingsFormView;
  orgProperties: OrgPropertyToggleOption[];
}

const initialActionState: SettingsActionState = { status: "idle" };

function HotelSettingsFormCard({
  propertyTimezone,
  hotelSettings,
}: {
  propertyTimezone: string;
  hotelSettings: HotelSettingsFormView;
}) {
  const [state, formAction, isPending] = useActionState(
    updateHotelSettingsAction,
    initialActionState
  );
  const [clientErrors, setClientErrors] = useState<FieldErrors>({});
  const [invoicePrefix, setInvoicePrefix] = useState(hotelSettings.invoicePrefix);
  const [receiptPrefix, setReceiptPrefix] = useState(hotelSettings.receiptPrefix);

  const fieldErrors =
    Object.keys(clientErrors).length > 0 ? clientErrors : state.fieldErrors ?? {};

  const prefixChanged =
    invoicePrefix.trim().toUpperCase() !== hotelSettings.invoicePrefix ||
    receiptPrefix.trim().toUpperCase() !== hotelSettings.receiptPrefix;

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    const fd = new FormData(e.currentTarget);
    const parsed = hotelSettingsSchema.safeParse({
      legalName: fd.get("legalName"),
      gstin: fd.get("gstin"),
      checkInTime: fd.get("checkInTime"),
      checkOutTime: fd.get("checkOutTime"),
      cancellationCutoffHours: fd.get("cancellationCutoffHours"),
      invoicePrefix: fd.get("invoicePrefix"),
      receiptPrefix: fd.get("receiptPrefix"),
      dateFormat: fd.get("dateFormat"),
      stayPolicy: fd.get("stayPolicy"),
      turnaroundMinutes: fd.get("turnaroundMinutes"),
      releaseRoomOnEarlyCheckout: fd.get("releaseRoomOnEarlyCheckout"),
      expectedUpdatedAt: fd.get("expectedUpdatedAt"),
    });

    if (!parsed.success) {
      e.preventDefault();
      setClientErrors(toFieldErrors(parsed.error));
      return;
    }
    setClientErrors({});
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Hotel &amp; Billing Settings
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Leave optional fields blank to clear them (`NULL`). Times and timestamps
            reflect property timezone <span className="font-mono">{propertyTimezone}</span>.
          </p>
        </div>
        {hotelSettings.lastUpdatedLabel ? (
          <p className="text-xs text-slate-500">{hotelSettings.lastUpdatedLabel}</p>
        ) : null}
      </div>

      {!hotelSettings.hasRow ? (
        <div
          role="status"
          className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900"
        >
          No hotel settings record exists yet for this property. Saving below will
          create one.
        </div>
      ) : null}

      <form
        action={formAction}
        onSubmit={handleSubmit}
        className="mt-5 grid gap-4 sm:grid-cols-2"
        noValidate
      >
        <input
          type="hidden"
          name="expectedUpdatedAt"
          value={hotelSettings.updatedAt ?? ""}
        />

        <div>
          <label
            htmlFor="legalName"
            className="block text-xs font-medium text-slate-700"
          >
            Legal business name
          </label>
          <input
            id="legalName"
            name="legalName"
            type="text"
            maxLength={150}
            defaultValue={hotelSettings.legalName}
            placeholder="Sunrise Hospitality Pvt Ltd"
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.legalName?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.legalName[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="gstin"
            className="block text-xs font-medium text-slate-700"
          >
            GSTIN
          </label>
          <input
            id="gstin"
            name="gstin"
            type="text"
            maxLength={15}
            defaultValue={hotelSettings.gstin}
            placeholder="27AABCU9603R1ZM"
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Format check only, not verified against the GST portal.
          </p>
          {fieldErrors.gstin?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.gstin[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="checkInTime"
            className="block text-xs font-medium text-slate-700"
          >
            Standard check-in time
          </label>
          <input
            id="checkInTime"
            name="checkInTime"
            type="time"
            defaultValue={hotelSettings.checkInTime}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.checkInTime?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.checkInTime[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="checkOutTime"
            className="block text-xs font-medium text-slate-700"
          >
            Standard check-out time
          </label>
          <input
            id="checkOutTime"
            name="checkOutTime"
            type="time"
            defaultValue={hotelSettings.checkOutTime}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.checkOutTime?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.checkOutTime[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="cancellationCutoffHours"
            className="block text-xs font-medium text-slate-700"
          >
            Cancellation cutoff (hours before check-in)
          </label>
          <input
            id="cancellationCutoffHours"
            name="cancellationCutoffHours"
            type="number"
            min={0}
            max={8760}
            step={1}
            defaultValue={hotelSettings.cancellationCutoffHours}
            placeholder="24"
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.cancellationCutoffHours?.[0] ? (
            <p className="mt-1 text-xs text-red-600">
              {fieldErrors.cancellationCutoffHours[0]}
            </p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="dateFormat"
            className="block text-xs font-medium text-slate-700"
          >
            Date display format
          </label>
          <select
            id="dateFormat"
            name="dateFormat"
            defaultValue={hotelSettings.dateFormat}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          >
            {ALLOWED_DATE_FORMATS.map((fmt) => (
              <option key={fmt} value={fmt}>
                {fmt}
              </option>
            ))}
          </select>
          {fieldErrors.dateFormat?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.dateFormat[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="invoicePrefix"
            className="block text-xs font-medium text-slate-700"
          >
            Invoice prefix
          </label>
          <input
            id="invoicePrefix"
            name="invoicePrefix"
            type="text"
            maxLength={16}
            value={invoicePrefix}
            onChange={(e) => setInvoicePrefix(e.target.value)}
            placeholder="INV-26"
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.invoicePrefix?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.invoicePrefix[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="receiptPrefix"
            className="block text-xs font-medium text-slate-700"
          >
            Receipt prefix
          </label>
          <input
            id="receiptPrefix"
            name="receiptPrefix"
            type="text"
            maxLength={16}
            value={receiptPrefix}
            onChange={(e) => setReceiptPrefix(e.target.value)}
            placeholder="RCP-26"
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.receiptPrefix?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.receiptPrefix[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="stayPolicy"
            className="block text-xs font-medium text-slate-700"
          >
            Stay timing policy
          </label>
          <select
            id="stayPolicy"
            name="stayPolicy"
            defaultValue={hotelSettings.stayPolicy}
            className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          >
            <option value="rolling_24h">
              Rolling 24-hour stay (check-out matches check-in hour)
            </option>
            <option value="fixed_checkout" disabled>
              Fixed checkout time (planned)
            </option>
          </select>
          <p className="mt-1 text-[11px] text-slate-500">
            Applies only to new bookings; existing bookings keep their original policy snapshot.
          </p>
          {fieldErrors.stayPolicy?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.stayPolicy[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="turnaroundMinutes"
            className="block text-xs font-medium text-slate-700"
          >
            Room turnaround buffer (minutes)
          </label>
          <input
            id="turnaroundMinutes"
            name="turnaroundMinutes"
            type="number"
            min={0}
            max={240}
            step={5}
            defaultValue={hotelSettings.turnaroundMinutes}
            placeholder="0"
            className="mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Hold buffer after departure (0–240 min). Only affects new bookings.
          </p>
          {fieldErrors.turnaroundMinutes?.[0] ? (
            <p className="mt-1 text-xs text-red-600">
              {fieldErrors.turnaroundMinutes[0]}
            </p>
          ) : null}
        </div>

        <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
          <label
            htmlFor="releaseRoomOnEarlyCheckout"
            className="flex cursor-pointer items-start gap-3"
          >
            <input
              id="releaseRoomOnEarlyCheckout"
              name="releaseRoomOnEarlyCheckout"
              type="checkbox"
              defaultChecked={hotelSettings.releaseRoomOnEarlyCheckout}
              className="mt-0.5 h-5 w-5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            <span>
              <span className="block text-sm font-medium text-slate-900">
                Release room allocation immediately on early check-out
              </span>
              <span className="mt-0.5 block text-xs text-slate-600">
                By default (off), checking out early still holds the room until the
                scheduled due-out time + turnaround buffer. Turn this on to release
                early check-outs immediately so the room can be rebooked once
                housekeeping cleans it.
              </span>
            </span>
          </label>
        </div>

        {prefixChanged ? (
          <div
            role="note"
            className="sm:col-span-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
          >
            Changing invoice or receipt prefixes applies only to newly issued documents
            — existing document numbers stay unchanged, and the change is recorded in
            the audit log automatically.
          </div>
        ) : null}

        {state.status === "error" && state.message ? (
          <div
            role="alert"
            className="sm:col-span-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
          >
            {state.message}
          </div>
        ) : null}

        {state.status === "success" && state.message ? (
          <div
            role="status"
            className="sm:col-span-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800"
          >
            {state.message}
          </div>
        ) : null}

        <div className="sm:col-span-2 flex justify-end">
          <button
            type="submit"
            disabled={isPending}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {isPending ? "Saving..." : "Save hotel settings"}
          </button>
        </div>
      </form>
    </section>
  );
}

function PropertyProfileFormCard({
  property,
}: {
  property: PropertySettingsView;
}) {
  const [state, formAction, isPending] = useActionState(
    updatePropertyProfileAction,
    initialActionState
  );
  const [clientErrors, setClientErrors] = useState<FieldErrors>({});

  const fieldErrors =
    Object.keys(clientErrors).length > 0 ? clientErrors : state.fieldErrors ?? {};

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    const fd = new FormData(e.currentTarget);
    const parsed = propertyProfileSchema.safeParse({
      name: fd.get("name"),
      addressLine1: fd.get("addressLine1"),
      city: fd.get("city"),
      state: fd.get("state"),
      postalCode: fd.get("postalCode"),
      countryCode: fd.get("countryCode"),
      phone: fd.get("phone"),
      email: fd.get("email"),
      expectedUpdatedAt: fd.get("expectedUpdatedAt"),
    });

    if (!parsed.success) {
      e.preventDefault();
      setClientErrors(toFieldErrors(parsed.error));
      return;
    }
    setClientErrors({});
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <div>
        <h2 className="text-base font-semibold text-slate-900">
          Property Profile
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Property identity fields (code, timezone, currency) are locked after
          onboarding to keep billing and reporting consistent.
        </p>
      </div>

      <div className="mt-4 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
            Property code (read-only)
          </p>
          <p className="mt-1 font-mono text-sm font-semibold text-slate-900">
            {property.code}
          </p>
        </div>
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
            Timezone (read-only)
          </p>
          <p className="mt-1 font-mono text-sm text-slate-900">
            {property.timezone}
          </p>
        </div>
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
            Currency (read-only)
          </p>
          <p className="mt-1 font-mono text-sm font-semibold text-slate-900">
            {property.currencyCode}
          </p>
        </div>
      </div>

      <form
        action={formAction}
        onSubmit={handleSubmit}
        className="mt-5 grid gap-4 sm:grid-cols-2"
        noValidate
      >
        <input
          type="hidden"
          name="expectedUpdatedAt"
          value={property.updatedAt}
        />

        <div className="sm:col-span-2">
          <label
            htmlFor="prop-name"
            className="block text-xs font-medium text-slate-700"
          >
            Property display name
          </label>
          <input
            id="prop-name"
            name="name"
            type="text"
            maxLength={120}
            required
            defaultValue={property.name}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.name?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.name[0]}</p>
          ) : null}
        </div>

        <div className="sm:col-span-2">
          <label
            htmlFor="prop-addressLine1"
            className="block text-xs font-medium text-slate-700"
          >
            Address line 1
          </label>
          <input
            id="prop-addressLine1"
            name="addressLine1"
            type="text"
            maxLength={200}
            defaultValue={property.addressLine1}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.addressLine1?.[0] ? (
            <p className="mt-1 text-xs text-red-600">
              {fieldErrors.addressLine1[0]}
            </p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="prop-city"
            className="block text-xs font-medium text-slate-700"
          >
            City
          </label>
          <input
            id="prop-city"
            name="city"
            type="text"
            maxLength={100}
            defaultValue={property.city}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.city?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.city[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="prop-state"
            className="block text-xs font-medium text-slate-700"
          >
            State
          </label>
          <input
            id="prop-state"
            name="state"
            type="text"
            maxLength={100}
            defaultValue={property.state}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.state?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.state[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="prop-postalCode"
            className="block text-xs font-medium text-slate-700"
          >
            Postal code
          </label>
          <input
            id="prop-postalCode"
            name="postalCode"
            type="text"
            maxLength={20}
            defaultValue={property.postalCode}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.postalCode?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.postalCode[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="prop-countryCode"
            className="block text-xs font-medium text-slate-700"
          >
            Country code (2-letter ISO)
          </label>
          <input
            id="prop-countryCode"
            name="countryCode"
            type="text"
            maxLength={2}
            defaultValue={property.countryCode}
            placeholder="IN"
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.countryCode?.[0] ? (
            <p className="mt-1 text-xs text-red-600">
              {fieldErrors.countryCode[0]}
            </p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="prop-phone"
            className="block text-xs font-medium text-slate-700"
          >
            Contact phone
          </label>
          <input
            id="prop-phone"
            name="phone"
            type="text"
            maxLength={30}
            defaultValue={property.phone}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.phone?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.phone[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="prop-email"
            className="block text-xs font-medium text-slate-700"
          >
            Contact email
          </label>
          <input
            id="prop-email"
            name="email"
            type="email"
            maxLength={254}
            defaultValue={property.email}
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.email?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.email[0]}</p>
          ) : null}
        </div>

        {state.status === "error" && state.message ? (
          <div
            role="alert"
            className="sm:col-span-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
          >
            {state.message}
          </div>
        ) : null}

        {state.status === "success" && state.message ? (
          <div
            role="status"
            className="sm:col-span-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800"
          >
            {state.message}
          </div>
        ) : null}

        <div className="sm:col-span-2 flex justify-end">
          <button
            type="submit"
            disabled={isPending}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {isPending ? "Saving..." : "Save property profile"}
          </button>
        </div>
      </form>
    </section>
  );
}

function PropertyStatusCard({
  orgName,
  orgProperties,
}: {
  orgName: string;
  orgProperties: OrgPropertyToggleOption[];
}) {
  const [pendingTarget, setPendingTarget] = useState<OrgPropertyToggleOption | null>(
    null
  );
  const [state, formAction, isPending] = useActionState(
    togglePropertyActiveAction,
    initialActionState
  );

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <div>
        <h2 className="text-base font-semibold text-slate-900">
          Property Active Status ({orgName})
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Only organization owners and org admins may deactivate or reactivate a
          property. At least one active property must remain in the organization.
        </p>
      </div>

      {state.status === "error" && state.message ? (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
        >
          {state.message}
        </div>
      ) : null}

      {state.status === "success" && state.message ? (
        <div
          role="status"
          className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800"
        >
          {state.message}
        </div>
      ) : null}

      <div className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
        {orgProperties.map((prop) => (
          <div
            key={prop.id}
            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
          >
            <div>
              <p className="text-sm font-medium text-slate-900">
                {prop.name}{" "}
                <span className="font-mono text-xs text-slate-500">({prop.code})</span>
              </p>
              <p className="text-xs text-slate-500">
                Status: {prop.isActive ? "Active" : "Inactive"}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setPendingTarget(prop)}
              className={
                prop.isActive
                  ? "rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                  : "rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
              }
            >
              {prop.isActive ? "Deactivate property" : "Reactivate property"}
            </button>
          </div>
        ))}
      </div>

      {pendingTarget ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="prop-status-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-lg">
            <h3
              id="prop-status-dialog-title"
              className="text-base font-semibold text-slate-900"
            >
              {pendingTarget.isActive
                ? `Deactivate ${pendingTarget.name}?`
                : `Reactivate ${pendingTarget.name}?`}
            </h3>
            <p className="text-sm text-slate-600">
              {pendingTarget.isActive
                ? "Property-scoped staff assigned only to this property will be locked out until the property is reactivated. Historical audit records are preserved."
                : "Staff assigned to this property will regain access immediately."}
            </p>
            <div className="flex flex-wrap justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setPendingTarget(null)}
                disabled={isPending}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <form
                action={formAction}
                onSubmit={() => {
                  setPendingTarget(null);
                }}
              >
                <input type="hidden" name="propertyId" value={pendingTarget.id} />
                <input
                  type="hidden"
                  name="nextIsActive"
                  value={pendingTarget.isActive ? "false" : "true"}
                />
                <input
                  type="hidden"
                  name="expectedUpdatedAt"
                  value={pendingTarget.updatedAt}
                />
                <button
                  type="submit"
                  disabled={isPending}
                  className={
                    pendingTarget.isActive
                      ? "rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-60"
                      : "rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                  }
                >
                  {isPending
                    ? "Updating..."
                    : pendingTarget.isActive
                      ? "Confirm deactivate"
                      : "Confirm reactivate"}
                </button>
              </form>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function SettingsForms({
  orgName,
  actorRole,
  canToggleActive,
  property,
  hotelSettings,
  orgProperties,
}: SettingsFormsProps) {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
        <span>
          Editing <span className="font-medium text-slate-900">{property.name}</span>{" "}
          (<span className="font-mono">{property.code}</span>) in {orgName}
        </span>
        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-slate-700">
          Role: {STAFF_ROLE_LABELS[actorRole]}
        </span>
      </div>

      <HotelSettingsFormCard
        key={hotelSettings.updatedAt ?? "missing-row"}
        propertyTimezone={property.timezone}
        hotelSettings={hotelSettings}
      />

      <PropertyProfileFormCard
        key={property.updatedAt}
        property={property}
      />

      {canToggleActive ? (
        <PropertyStatusCard
          key={orgProperties.map((p) => `${p.id}:${p.isActive}:${p.updatedAt}`).join("|")}
          orgName={orgName}
          orgProperties={orgProperties}
        />
      ) : null}
    </div>
  );
}
