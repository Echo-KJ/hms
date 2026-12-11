"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { signInAction, type AuthActionState } from "@/app/auth/actions";
import { signInSchema, toFieldErrors, type FieldErrors } from "@/lib/validation/auth";

const initialState: AuthActionState = { status: "idle" };

export function SignInForm({ initialError }: { initialError?: string }) {
  const [state, formAction, isPending] = useActionState(signInAction, initialState);
  const [clientErrors, setClientErrors] = useState<FieldErrors>({});

  const fieldErrors =
    Object.keys(clientErrors).length > 0 ? clientErrors : state.fieldErrors ?? {};
  const bannerError =
    state.status === "error" ? state.message : initialError;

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

  return (
    <form action={formAction} onSubmit={handleSubmit} className="space-y-4" noValidate>
      {bannerError ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
        >
          {bannerError}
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
        <Link href="/auth/sign-up" className="font-medium text-slate-900 underline">
          Sign up
        </Link>
      </p>
    </form>
  );
}
