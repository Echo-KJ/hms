import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SignInForm } from "@/components/auth/sign-in-form";
import { classifyCallbackError } from "@/lib/auth/errors";
import { getTenantContext } from "@/lib/auth/tenant-context";

async function SignInContent({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    error_code?: string;
    error_description?: string;
  }>;
}) {
  const ctx = await getTenantContext();
  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }
  if (ctx.status === "ready") {
    redirect("/dashboard");
  }

  const params = await searchParams;
  const hasError = Boolean(params.error || params.error_code || params.error_description);
  const classified = hasError
    ? classifyCallbackError({
        error: params.error,
        errorCode: params.error_code,
        errorDescription: params.error_description,
      })
    : null;

  return (
    <SignInForm
      initialError={classified?.message}
      initialErrorKind={classified?.kind}
    />
  );
}

export default function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    error_code?: string;
    error_description?: string;
  }>;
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
