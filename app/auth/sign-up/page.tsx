import { redirect } from "next/navigation";
import { Suspense } from "react";
import { SignUpForm } from "@/components/auth/sign-up-form";
import { getTenantContext } from "@/lib/auth/tenant-context";

async function SignUpGuard() {
  const ctx = await getTenantContext();
  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }
  if (ctx.status === "ready") {
    redirect("/dashboard");
  }
  return <SignUpForm />;
}

export default function SignUpPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Create your HMS account</h1>
        <p className="mt-1 text-sm text-slate-600">
          After confirming your email, you can set up your hotel organization.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-slate-500">Loading...</p>}>
        <SignUpGuard />
      </Suspense>
    </div>
  );
}
