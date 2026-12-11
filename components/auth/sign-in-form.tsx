"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import {
  resendConfirmationAction,
  signInAction,
  type AuthActionState,
} from "@/app/auth/actions";
import type { CallbackErrorKind } from "@/lib/auth/errors";
import {
  forgotPasswordSchema,
  signInSchema,
  toFieldErrors,
  type FieldErrors,
} from "@/lib/validation/auth";

const initialState: AuthActionState = { status: "idle" };

export function SignInForm({
  initialError,
  initialErrorKind,
  nextPath,
}: {
  initialError?: string;
  initialErrorKind?: CallbackErrorKind;
  nextPath?: string | null;
}) {
  const [state, formAction, isPending] = useActionState(signInAction, initialState);
  const [resendState, resendFormAction, isResending] = useActionState(
    resendConfirmationAction,
    initialState
  );
  const [clientErrors, setClientErrors] = useState<FieldErrors>({});
  const [resendClientErrors, setResendClientErrors] = useState<FieldErrors>({});
  const [email, setEmail] = useState("");

  const fieldErrors =
    Object.keys(clientErrors).length > 0 ? clientErrors : state.fieldErrors ?? {};
  const resendFieldErrors =
    Object.keys(resendClientErrors).length > 0
      ? resendClientErrors
      : resendState.fieldErrors ?? {};

  const loginError =
    state.status === "error"
      ? state.message
      : initialErrorKind !== "otp_expired"
        ? initialError
        : undefined;

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    const fd = new FormData(e.currentTarget);
    const parsed = signInSchema.safeParse({
      email: fd.get("email"),
      password: fd.get("password"),
    });
    if (!parsed.success) {
      e.preventDefault();
      setClientErrors(toFieldErrors(parsed.error));
      return;
    }
    setClientErrors({});
  }

  function handleResendSubmit(e: React.FormEvent<HTMLFormElement>) {
    const fd = new FormData(e.currentTarget);
    const parsed = forgotPasswordSchema.safeParse({
      email: fd.get("email"),
    });
    if (!parsed.success) {
      e.preventDefault();
      setResendClientErrors(toFieldErrors(parsed.error));
      return;
    }
    setResendClientErrors({});
  }

  return (
    <div className="space-y-5">
      {initialErrorKind === "otp_expired" ? (
        <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900">
          <p role="alert" className="font-medium">
            This link expired or was already used
          </p>
          <form
            action={resendFormAction}
            onSubmit={handleResendSubmit}
            className="space-y-2.5"
            noValidate
          >
            {nextPath ? <input type="hidden" name="next" value={nextPath} /> : null}
            <div>
              <label
                htmlFor="resend-email"
                className="block text-xs font-medium text-amber-900"
              >
                Email for confirmation link
              </label>
              <input
                id="resend-email"
                name="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@hotel.com"
                required
                className="mt-1 block w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              {resendFieldErrors.email?.[0] ? (
                <p className="mt-1 text-xs text-red-700">
                  {resendFieldErrors.email[0]}
                </p>
              ) : null}
            </div>
            <button
              type="submit"
              disabled={isResending}
              className="w-full rounded-lg bg-amber-900 px-3 py-2 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-60"
            >
              {isResending ? "Sending..." : "Resend confirmation"}
            </button>
            {resendState.status === "error" && resendState.message ? (
              <p role="alert" className="text-xs text-red-700">
                {resendState.message}
              </p>
            ) : null}
            {resendState.status === "success" && resendState.message ? (
              <p role="status" className="text-xs text-emerald-800">
                {resendState.message}
              </p>
            ) : null}
          </form>
        </div>
      ) : null}

      <form action={formAction} onSubmit={handleSubmit} className="space-y-4" noValidate>
        {nextPath ? <input type="hidden" name="next" value={nextPath} /> : null}
        {loginError ? (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
          >
            {loginError}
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
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.email?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.email[0]}</p>
          ) : null}
        </div>

        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="password" className="block text-sm font-medium text-slate-700">
              Password
            </label>
            <Link
              href="/auth/forgot-password"
              className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
            >
              Forgot password?
            </Link>
          </div>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
          />
          {fieldErrors.password?.[0] ? (
            <p className="mt-1 text-xs text-red-600">{fieldErrors.password[0]}</p>
          ) : null}
        </div>

        <button
          type="submit"
          disabled={isPending}
          className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
        >
          {isPending ? "Signing in..." : "Sign in"}
        </button>

        <p className="text-center text-sm text-slate-600">
          Need an account?{" "}
          <Link
            href={
              nextPath
                ? `/auth/sign-up?next=${encodeURIComponent(nextPath)}`
                : "/auth/sign-up"
            }
            className="font-medium text-slate-900 underline"
          >
            Sign up
          </Link>
        </p>
      </form>
    </div>
  );
}
