"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { resetPasswordAction, type AuthActionState } from "@/app/auth/actions";
import {
  resetPasswordSchema,
  toFieldErrors,
  type FieldErrors,
} from "@/lib/validation/auth";

const initialState: AuthActionState = { status: "idle" };

export function ResetPasswordForm() {
  const [state, formAction, isPending] = useActionState(
    resetPasswordAction,
    initialState
  );
  const [clientErrors, setClientErrors] = useState<FieldErrors>({});

  const fieldErrors =
    Object.keys(clientErrors).length > 0 ? clientErrors : state.fieldErrors ?? {};

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    const fd = new FormData(e.currentTarget);
    const parsed = resetPasswordSchema.safeParse({
      password: fd.get("password"),
      confirmPassword: fd.get("confirmPassword"),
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

      <div>
        <label htmlFor="password" className="block text-sm font-medium text-slate-700">
          New password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
        />
        {fieldErrors.password?.[0] ? (
          <p className="mt-1 text-xs text-red-600">{fieldErrors.password[0]}</p>
        ) : null}
      </div>

      <div>
        <label
          htmlFor="confirmPassword"
          className="block text-sm font-medium text-slate-700"
        >
          Confirm new password
        </label>
        <input
          id="confirmPassword"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
        />
        {fieldErrors.confirmPassword?.[0] ? (
          <p className="mt-1 text-xs text-red-600">{fieldErrors.confirmPassword[0]}</p>
        ) : null}
      </div>

      <button
        type="submit"
        disabled={isPending}
        className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
      >
        {isPending ? "Updating password..." : "Update password"}
      </button>

      <p className="text-center text-sm text-slate-600">
        <Link href="/auth/sign-in" className="font-medium text-slate-900 underline">
          Back to sign in
        </Link>
      </p>
    </form>
  );
}
