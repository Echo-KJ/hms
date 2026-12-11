import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SignInForm } from "@/components/auth/sign-in-form";
import { getTenantContext } from "@/lib/auth/tenant-context";

async function SignInContent({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const ctx = await getTenantContext();
  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }
  if (ctx.status === "ready") {
    redirect("/dashboard");
  }

  const params = await searchParams;
  return <SignInForm initialError={params.error} />;
}

export default function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Sign in to HMS</h1>
        <p className="mt-1 text-sm text-slate-600">
          Enter your work email and password to continue.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-slate-500">Loading...</p>}>
        <SignInContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
