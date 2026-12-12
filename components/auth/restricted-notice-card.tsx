import Link from "next/link";
import { signOutAction } from "@/app/auth/actions";

export function RestrictedNoticeCard({
  eyebrow,
  title,
  description,
  tone = "slate",
}: {
  eyebrow: string;
  title: string;
  description: string;
  tone?: "slate" | "amber";
}) {
  const borderClass =
    tone === "amber" ? "border-amber-200" : "border-slate-200";
  const eyebrowClass =
    tone === "amber" ? "text-amber-800" : "text-slate-500";

  return (
    <div className="mx-auto max-w-xl px-4 py-16">
      <div
        className={`space-y-4 rounded-2xl border ${borderClass} bg-white p-8 shadow-xs`}
      >
        <p
          className={`text-xs font-medium uppercase tracking-wider ${eyebrowClass}`}
        >
          {eyebrow}
        </p>
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        <p className="text-sm text-slate-600">{description}</p>
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Link
            href="/dashboard"
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            Back to dashboard
          </Link>
          <form action={signOutAction}>
            <button
              type="submit"
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Sign out
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
