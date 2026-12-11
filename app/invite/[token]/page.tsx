import Link from "next/link";
import { Suspense } from "react";
import { signOutAction } from "@/app/auth/actions";
import { AcceptInviteCard } from "@/components/invite/accept-invite-card";
import { INVITE_TOKEN_REGEX } from "@/lib/staff/tokens";
import { createSupabaseServerClient } from "@/lib/supabase/server";

async function InviteContent({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  if (!INVITE_TOKEN_REGEX.test(token)) {
    return (
      <div className="space-y-4">
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
        >
          This invitation link is invalid or malformed.
        </div>
        <Link
          href="/auth/sign-in"
          className="inline-flex rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          Go to sign in
        </Link>
      </div>
    );
  }

  const invitePath = `/invite/${token}`;
  const encodedNext = encodeURIComponent(invitePath);

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          Sign in or create an account using the exact email address your
          administrator invited, then return here to accept your invitation.
        </p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <Link
            href={`/auth/sign-in?next=${encodedNext}`}
            className="flex-1 rounded-lg bg-slate-900 px-4 py-2.5 text-center text-sm font-medium text-white hover:bg-slate-800"
          >
            Sign in to accept
          </Link>
          <Link
            href={`/auth/sign-up?next=${encodedNext}`}
            className="flex-1 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-center text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Create account
          </Link>
        </div>
      </div>
    );
  }

  if (!user.email_confirmed_at) {
    return (
      <div className="space-y-4">
        <div
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900"
        >
          Please confirm your email address ({user.email}) before accepting this
          invitation.
        </div>
        <form action={signOutAction}>
          <input type="hidden" name="next" value={invitePath} />
          <button
            type="submit"
            className="w-full rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Use a different account
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <AcceptInviteCard token={token} userEmail={user.email ?? "signed-in user"} />
      <form action={signOutAction}>
        <input type="hidden" name="next" value={invitePath} />
        <button
          type="submit"
          className="w-full rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Sign in with a different email
        </button>
      </form>
    </div>
  );
}

export default function InviteAcceptPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md space-y-6 rounded-2xl border border-slate-200 bg-white p-8 shadow-xs">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            Hotel HMS Invitation
          </p>
          <h1 className="mt-1 text-xl font-semibold text-slate-900">
            Accept staff invitation
          </h1>
        </div>
        <Suspense fallback={<p className="text-sm text-slate-500">Loading invitation...</p>}>
          <InviteContent params={params} />
        </Suspense>
      </div>
    </main>
  );
}
