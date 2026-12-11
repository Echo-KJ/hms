"use client";

import { useActionState, useMemo, useState } from "react";
import {
  createOrganizationAction,
  type OnboardingActionState,
} from "@/app/onboarding/actions";
import { toFieldErrors, type FieldErrors } from "@/lib/validation/auth";
import {
  getSupportedTimezones,
  onboardingSchema,
  SUPPORTED_CURRENCIES,
} from "@/lib/validation/onboarding";

const initialState: OnboardingActionState = { status: "idle" };

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export function OnboardingForm({ emailConfirmed }: { emailConfirmed: boolean }) {
  const [state, formAction, isPending] = useActionState(
    createOrganizationAction,
    initialState
  );
  const [clientErrors, setClientErrors] = useState<FieldErrors>({});
  const [orgName, setOrgName] = useState("");
  const [orgSlug, setOrgSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);

  const timezones = useMemo(() => getSupportedTimezones(), []);

  const fieldErrors =
    Object.keys(clientErrors).length > 0 ? clientErrors : state.fieldErrors ?? {};

  function handleOrgNameChange(value: string) {
    setOrgName(value);
    if (!slugEdited) {
      setOrgSlug(slugify(value));
    }
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    const fd = new FormData(e.currentTarget);
    const parsed = onboardingSchema.safeParse({
      orgName: fd.get("orgName"),
      orgSlug: fd.get("orgSlug"),
      propertyName: fd.get("propertyName"),
      propertyCode: fd.get("propertyCode"),
      timezone: fd.get("timezone"),
      currencyCode: fd.get("currencyCode"),
    });
    if (!parsed.success) {
      e.preventDefault();
      setClientErrors(toFieldErrors(parsed.error));
      return;
    }
    setClientErrors({});
  }

  return (
    <form action={formAction} onSubmit={handleSubmit} className="space-y-5" noValidate>
      {!emailConfirmed ? (
        <div
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800"
        >
          Please confirm your email address before creating an organization.
        </div>
      ) : null}

      {state.status === "error" && state.message ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
        >
          {state.message}
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="orgName" className="block text-sm font-medium text-slate-700">
            Organization name
          </label>
          <input
            id="orgName"
            name="orgName"
            type="text"
            value={orgName}
            onChange={(e) => handleOrgNameChange(e.target.value)}
            required
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.orgName?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.orgName[0]}</p>
          ) : null}
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="orgSlug" className="block text-sm font-medium text-slate-700">
            Organization slug
          </label>
          <input
            id="orgSlug"
            name="orgSlug"
            type="text"
            value={orgSlug}
            onChange={(e) => {
              setSlugEdited(true);
              setOrgSlug(e.target.value);
            }}
            required
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          <p className="mt-1 text-xs text-slate-500">
            Lowercase letters, numbers, and hyphens only.
          </p>
          {fieldErrors.orgSlug?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.orgSlug[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="propertyName"
            className="block text-sm font-medium text-slate-700"
          >
            First property name
          </label>
          <input
            id="propertyName"
            name="propertyName"
            type="text"
            required
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.propertyName?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.propertyName[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="propertyCode"
            className="block text-sm font-medium text-slate-700"
          >
            Property code
          </label>
          <input
            id="propertyCode"
            name="propertyCode"
            type="text"
            maxLength={16}
            required
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.propertyCode?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.propertyCode[0]}</p>
          ) : null}
        </div>

        <div>
          <label htmlFor="timezone" className="block text-sm font-medium text-slate-700">
            Property timezone
          </label>
          <select
            id="timezone"
            name="timezone"
            defaultValue=""
            required
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          >
            <option value="" disabled>
              Select timezone...
            </option>
            {timezones.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
          {fieldErrors.timezone?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.timezone[0]}</p>
          ) : null}
        </div>

        <div>
          <label
            htmlFor="currencyCode"
            className="block text-sm font-medium text-slate-700"
          >
            Currency
          </label>
          <select
            id="currencyCode"
            name="currencyCode"
            defaultValue="INR"
            required
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          >
            {SUPPORTED_CURRENCIES.map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))}
          </select>
          {fieldErrors.currencyCode?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.currencyCode[0]}</p>
          ) : null}
        </div>
      </div>

      <button
        type="submit"
        disabled={isPending || !emailConfirmed}
        className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
      >
        {isPending ? "Creating organization..." : "Create organization & continue"}
      </button>
    </form>
  );
}
