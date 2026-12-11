import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getTenantContext } from "@/lib/auth/tenant-context";

async function HomeRedirector() {
  const ctx = await getTenantContext();

  if (ctx.status === "unauthenticated") {
    redirect("/auth/sign-in");
  }

  if (ctx.status === "no_membership") {
    redirect("/onboarding");
  }

  redirect("/dashboard");
  return null;
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center p-6">
          <p className="text-sm text-slate-500">Loading...</p>
        </main>
      }
    >
      <HomeRedirector />
    </Suspense>
  );
}
