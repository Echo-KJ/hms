"use client";

import { useActionState } from "react";
import {
  acceptInvitationAction,
  type AcceptInviteActionState,
} from "@/app/invite/[token]/actions";

const initialState: AcceptInviteActionState = { status: "idle" };

export function AcceptInviteCard({
  token,
  userEmail,
}: {
  token: string;
  userEmail: string;
}) {
  const [state, formAction, isPending] = useActionState(
    acceptInvitationAction,
    initialState
  );

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
        Signed in as{" "}
        <span className="font-medium text-slate-900">{userEmail}</span>. Accept
        only if the invitation was sent to this email address.
      </div>

      {state.status === "error" && state.message ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
        >
          {state.message}
        </div>
      ) : null}

      <form action={formAction}>
        <input type="hidden" name="token" value={token} />
        <button
          type="submit"
          disabled={isPending}
          className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
        >
          {isPending ? "Accepting invitation..." : "Accept invitation"}
        </button>
      </form>
    </div>
  );
}
