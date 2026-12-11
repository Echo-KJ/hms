"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { forgotPasswordAction, type AuthActionState } from "@/app/auth/actions";
import {
  forgotPasswordSchema,
  toFieldErrors,
  type FieldErrors,
} from "@/lib/validation/auth";

const initialState: AuthActionState = { status: "idle" };

export function ForgotPasswordForm() {
  const [state, formAction, isPending] = useActionState(
    forgotPasswordAction,
    initialState
  );
  const [clientErrors, setClientErrors] = useState<FieldErrors>({});

  const fieldErrors =
    Object.keys(clientErrors).length > 0 ? clientErrors : state.fieldErrors ?? {};

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    const fd = new FormData(e.currentTarget);
    const parsed = forgotPasswordSchema.safeParse({
      email: fd.get("email"),
    });
    if (!parsed.success) {
      e.preventDefault();
      setClientErrors(toFieldErrors(parsed.error));
      return;
    }
    setClientErrors({});
  }

  return (
    <form action={formAction} onSubmit={handleSubmit} className="space-y-4" noValidate>
      {state.status === "error" && state.message ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
        >
          {state.message}
        </div>
      ) : null}

      {state.status === "success" && state.message ? (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800"
        >
          {state.message}
        </div>
      ) : null}

      <div>
        <label htmlFor="email" className="block text-sm font-medium text-slate-700">
          Email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
        />
        {fieldErrors.email?.[0] ? (
          <p className="mt-1 text-xs text-red-600">{fieldErrors.email[0]}</p>
        ) : null}
      </div>

      <button
        type="submit"
        disabled={isPending}
        className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
      >
        {isPending ? "Sending link..." : "Send reset link"}
      </button>

      <p className="text-center text-sm text-slate-600">
        <Link href="/auth/sign-in" className="font-medium text-slate-900 underline">
          Back to sign in
        </Link>
      </p>
    </form>
  );
}
