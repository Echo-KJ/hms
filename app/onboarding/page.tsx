import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { signOutAction } from "@/app/auth/actions";
import { OnboardingForm } from "@/components/onboarding/onboarding-form";
import { getTenantContext } from "@/lib/auth/tenant-context";

async function OnboardingContent() {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in");
  }

  const user = ctx.user;
  const hasExistingOrg = ctx.status === "ready";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">
            Set up your hotel organization
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Signed in as <span className="font-medium text-slate-900">{user.email}</span>
          </p>
        </div>

        <div className="flex items-center gap-3">
          {hasExistingOrg ? (
            <Link
              href="/dashboard"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Back to dashboard
            </Link>
          ) : null}
          <form action={signOutAction}>
            <button
              type="submit"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Sign out
            </button>
          </form>
        </div>
      </div>

      <OnboardingForm emailConfirmed={Boolean(user.email_confirmed_at)} />
    </div>
  );
}

export default function OnboardingPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-8 shadow-xs">
        <Suspense fallback={<p className="text-sm text-slate-500">Loading...</p>}>
          <OnboardingContent />
        </Suspense>
      </div>
    </main>
  );
}
