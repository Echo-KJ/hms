import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SignUpForm } from "@/components/auth/sign-up-form";
import { sanitizeNextPath } from "@/lib/auth/next-path";
import { getTenantContext } from "@/lib/auth/tenant-context";

async function SignUpGuard({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const params = await searchParams;
  const safeNext = sanitizeNextPath(params.next);

  const ctx = await getTenantContext();
  if (ctx.status !== "unauthenticated") {
    if (safeNext && safeNext.startsWith("/invite/")) {
      redirect(safeNext);
    }
    if (ctx.status === "no_membership") {
      redirect("/onboarding");
    }
    redirect("/dashboard");
  }
  return <SignUpForm nextPath={safeNext} />;
}

export default function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Create your HMS account</h1>
        <p className="mt-1 text-sm text-slate-600">
          After confirming your email, you can set up your hotel organization.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-slate-500">Loading...</p>}>
        <SignUpGuard searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
