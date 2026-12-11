import { redirect } from "next/navigation";
import { Suspense } from "react";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { getTenantContext } from "@/lib/auth/tenant-context";

async function ForgotPasswordGuard() {
  const ctx = await getTenantContext();
  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }
  if (ctx.status === "ready") {
    redirect("/dashboard");
  }
  return <ForgotPasswordForm />;
}

export default function ForgotPasswordPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Forgot password</h1>
        <p className="mt-1 text-sm text-slate-600">
          Enter your email to receive a password reset link.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-slate-500">Loading...</p>}>
        <ForgotPasswordGuard />
      </Suspense>
    </div>
  );
}
