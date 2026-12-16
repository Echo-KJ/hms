import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { signOutAction } from "@/app/auth/actions";
import { RestrictedNoticeCard } from "@/components/auth/restricted-notice-card";
import {
  SettingsForms,
  type HotelSettingsFormView,
  type OrgPropertyToggleOption,
  type PropertySettingsView,
} from "@/components/settings/settings-forms";
import { getTenantContext } from "@/lib/auth/tenant-context";
import { formatTimestampInTimezone } from "@/lib/dates/format";
import {
  canTogglePropertyActive,
  canViewSettingsPage,
  STAFF_ROLE_LABELS,
} from "@/lib/staff/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { AllowedDateFormat } from "@/lib/validation/settings";

interface RawPropertyRow {
  id: string;
  name: string;
  code: string;
  timezone: string;
  currency_code: string;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  country_code: string | null;
  phone: string | null;
  email: string | null;
  is_active: boolean;
  updated_at: string;
}

interface RawSettingsRow {
  property_id: string;
  legal_name: string | null;
  gstin: string | null;
  check_in_time: string | null;
  check_out_time: string | null;
  cancellation_cutoff_hours: number | null;
  invoice_prefix: string | null;
  receipt_prefix: string | null;
  date_format: string;
  stay_policy: string;
  turnaround_minutes: number;
  release_room_on_early_checkout: boolean;
  updated_by: string | null;
  updated_at: string;
  profiles:
    | { full_name: string | null; email: string }
    | Array<{ full_name: string | null; email: string }>
    | null;
}

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

async function SettingsContent() {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in?next=%2Fsettings");
  }

  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }

  const { user, tenant } = ctx;
  const { activeOrg, activeProperty, activeRole } = tenant;

  if (!canViewSettingsPage(activeRole)) {
    return (
      <RestrictedNoticeCard
        eyebrow="Hotel HMS"
        title="Access restricted"
        description={`Your current role (${STAFF_ROLE_LABELS[activeRole]}) does not have permission to view or edit hotel settings.`}
      />
    );
  }

  if (!activeProperty) {
    return (
      <RestrictedNoticeCard
        eyebrow={activeOrg.name}
        title="Assigned property is inactive"
        description="No active property is available for your membership in this organization. Contact an organization owner or org admin to reactivate your property."
        tone="amber"
      />
    );
  }

  const supabase = await createSupabaseServerClient();
  const canToggleActive = canTogglePropertyActive(activeRole);

  const [{ data: rawProperty }, { data: rawSettings }, orgPropsRes] =
    await Promise.all([
      supabase
        .from("properties")
        .select(
          "id, name, code, timezone, currency_code, address_line1, city, state, postal_code, country_code, phone, email, is_active, updated_at"
        )
        .eq("id", activeProperty.id)
        .eq("org_id", activeOrg.id)
        .single(),
      supabase
        .from("hotel_settings")
        .select(
          "property_id, legal_name, gstin, check_in_time, check_out_time, cancellation_cutoff_hours, invoice_prefix, receipt_prefix, date_format, stay_policy, turnaround_minutes, release_room_on_early_checkout, updated_by, updated_at, profiles!hotel_settings_updated_by_fkey ( full_name, email )"
        )
        .eq("property_id", activeProperty.id)
        .eq("org_id", activeOrg.id)
        .maybeSingle(),
      canToggleActive
        ? supabase
            .from("properties")
            .select("id, name, code, is_active, updated_at")
            .eq("org_id", activeOrg.id)
            .order("name", { ascending: true })
        : Promise.resolve({ data: null }),
    ]);

  if (!rawProperty) {
    redirect("/dashboard");
  }

  const propRow = rawProperty as unknown as RawPropertyRow;
  const propertyView: PropertySettingsView = {
    id: propRow.id,
    name: propRow.name,
    code: propRow.code,
    timezone: propRow.timezone,
    currencyCode: propRow.currency_code,
    addressLine1: propRow.address_line1 ?? "",
    city: propRow.city ?? "",
    state: propRow.state ?? "",
    postalCode: propRow.postal_code ?? "",
    countryCode: propRow.country_code?.trim() ?? "",
    phone: propRow.phone ?? "",
    email: propRow.email ?? "",
    isActive: propRow.is_active,
    updatedAt: propRow.updated_at,
  };

  const settingsRow = rawSettings as unknown as RawSettingsRow | null;
  const updater = unwrapSingle(settingsRow?.profiles);
  const updaterName = updater?.full_name?.trim() || updater?.email || "System";

  const hotelSettingsView: HotelSettingsFormView = settingsRow
    ? {
        hasRow: true,
        legalName: settingsRow.legal_name ?? "",
        gstin: settingsRow.gstin ?? "",
        checkInTime: settingsRow.check_in_time
          ? settingsRow.check_in_time.slice(0, 5)
          : "",
        checkOutTime: settingsRow.check_out_time
          ? settingsRow.check_out_time.slice(0, 5)
          : "",
        cancellationCutoffHours:
          settingsRow.cancellation_cutoff_hours === null
            ? ""
            : String(settingsRow.cancellation_cutoff_hours),
        invoicePrefix: settingsRow.invoice_prefix ?? "",
        receiptPrefix: settingsRow.receipt_prefix ?? "",
        dateFormat: settingsRow.date_format as AllowedDateFormat,
        stayPolicy: (settingsRow.stay_policy === "fixed_checkout"
          ? "fixed_checkout"
          : "rolling_24h") as "rolling_24h" | "fixed_checkout",
        turnaroundMinutes: String(settingsRow.turnaround_minutes ?? 0),
        releaseRoomOnEarlyCheckout: Boolean(settingsRow.release_room_on_early_checkout),
        updatedAt: settingsRow.updated_at,
        lastUpdatedLabel: `Last updated by ${updaterName} at ${formatTimestampInTimezone(
          settingsRow.updated_at,
          propRow.timezone
        )}`,
      }
    : {
        hasRow: false,
        legalName: "",
        gstin: "",
        checkInTime: "",
        checkOutTime: "",
        cancellationCutoffHours: "",
        invoicePrefix: "",
        receiptPrefix: "",
        dateFormat: "DD/MM/YYYY",
        stayPolicy: "rolling_24h",
        turnaroundMinutes: "0",
        releaseRoomOnEarlyCheckout: false,
        updatedAt: null,
        lastUpdatedLabel: null,
      };

  const orgProperties: OrgPropertyToggleOption[] = (
    (orgPropsRes.data ?? []) as Array<{
      id: string;
      name: string;
      code: string;
      is_active: boolean;
      updated_at: string;
    }>
  ).map((p) => ({
    id: p.id,
    name: p.name,
    code: p.code,
    isActive: p.is_active,
    updatedAt: p.updated_at,
  }));

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            {activeOrg.name} &middot; Property Settings
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">Settings</h1>
          <p className="mt-1 text-sm text-slate-600">
            Signed in as{" "}
            <span className="font-medium text-slate-900">{user.email}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/dashboard"
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Dashboard
          </Link>
          <form action={signOutAction}>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Sign out
            </button>
          </form>
        </div>
      </header>

      <SettingsForms
        orgName={activeOrg.name}
        actorRole={activeRole}
        canToggleActive={canToggleActive}
        property={propertyView}
        hotelSettings={hotelSettingsView}
        orgProperties={orgProperties}
      />
    </div>
  );
}

export default function SettingsPage() {
  return (
    <main className="min-h-screen bg-slate-50">
      <Suspense
        fallback={
          <div className="mx-auto max-w-4xl px-4 py-10">
            <p className="text-sm text-slate-500">Loading settings...</p>
          </div>
        }
      >
        <SettingsContent />
      </Suspense>
    </main>
  );
}
