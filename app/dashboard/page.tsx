import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { signOutAction } from "@/app/auth/actions";
import { switchTenantAction } from "@/app/dashboard/actions";
import { getTenantContext } from "@/lib/auth/tenant-context";
import { canViewReservationsPage } from "@/lib/reservations/permissions";
import { canViewRoomTypesPage } from "@/lib/rooms/permissions";
import {
  canViewAuditLogsPage,
  canViewSettingsPage,
  canViewStaffPage,
} from "@/lib/staff/permissions";

async function DashboardContent() {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in");
  }

  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }

  const { user, tenant } = ctx;
  const { activeOrg, activeProperty, activeRole, accessibleProperties, availableOrgs } =
    tenant;

  const canSwitch = availableOrgs.length > 1 || accessibleProperties.length > 1;

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Hotel HMS
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            {activeOrg.name}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Signed in as <span className="font-medium text-slate-900">{user.email}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {canViewReservationsPage(activeRole) ? (
            <Link
              href="/reservations"
              className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Reservations
            </Link>
          ) : null}
          <Link
            href="/rooms"
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Rooms
          </Link>
          {canViewRoomTypesPage(activeRole) ? (
            <Link
              href="/rooms/types"
              className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Room types
            </Link>
          ) : null}
          {canViewStaffPage(activeRole) ? (
            <Link
              href="/staff"
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Staff &amp; invitations
            </Link>
          ) : null}
          {canViewSettingsPage(activeRole) ? (
            <Link
              href="/settings"
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Settings
            </Link>
          ) : null}
          {canViewAuditLogsPage(activeRole) ? (
            <Link
              href="/audit-logs"
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Audit logs
            </Link>
          ) : null}
          <Link
            href="/onboarding"
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            New organization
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

      <section className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Organization
          </p>
          <p className="mt-2 text-lg font-semibold text-slate-900">{activeOrg.name}</p>
          <p className="mt-1 font-mono text-xs text-slate-500">{activeOrg.slug}</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Active Property
          </p>
          {activeProperty ? (
            <>
              <p className="mt-2 text-lg font-semibold text-slate-900">
                {activeProperty.name}
              </p>
              <p className="mt-1 text-xs text-slate-600">
                <span className="font-mono">{activeProperty.code}</span> &middot;{" "}
                {activeProperty.timezone} &middot; {activeProperty.currency_code}
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-amber-800">
              No active property assigned, or your assigned property is currently
              deactivated. Contact an organization administrator.
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Staff Role
          </p>
          <p className="mt-2 inline-flex rounded-full bg-slate-900 px-3 py-1 font-mono text-xs font-medium text-white">
            {activeRole}
          </p>
          <p className="mt-2 text-xs text-slate-500">
            Verified from staff_memberships
          </p>
        </div>
      </section>

      {canSwitch ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="text-base font-semibold text-slate-900">
            Switch active organization / property
          </h2>
          <form
            action={switchTenantAction}
            className="mt-4 flex flex-wrap items-end gap-4"
          >
            <div>
              <label
                htmlFor="orgId"
                className="block text-xs font-medium text-slate-600"
              >
                Organization
              </label>
              <select
                id="orgId"
                name="orgId"
                defaultValue={activeOrg.id}
                className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {availableOrgs.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
              </select>
            </div>

            {accessibleProperties.length > 0 ? (
              <div>
                <label
                  htmlFor="propertyId"
                  className="block text-xs font-medium text-slate-600"
                >
                  Property
                </label>
                <select
                  id="propertyId"
                  name="propertyId"
                  defaultValue={activeProperty?.id ?? ""}
                  className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  {accessibleProperties.map((prop) => (
                    <option key={prop.id} value={prop.id}>
                      {prop.name} ({prop.code})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Switch
            </button>
          </form>
        </section>
      ) : null}
    </div>
  );
}

export default function DashboardPage() {
  return (
    <main className="min-h-screen bg-slate-50">
      <Suspense
        fallback={
          <div className="mx-auto max-w-4xl px-4 py-10">
            <p className="text-sm text-slate-500">Loading dashboard...</p>
          </div>
        }
      >
        <DashboardContent />
      </Suspense>
    </main>
  );
}
