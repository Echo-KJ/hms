"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { AuditCursor } from "@/lib/audit/query";

export interface AuditActorOption {
  id: string;
  label: string;
}

export interface AuditPropertyOption {
  id: string;
  label: string;
}

export interface AuditLogRowView {
  id: string;
  createdAtExact: string;
  timestampDisplay: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actorLabel: string;
  propertyLabel: string;
  metadataText: string;
}

interface AuditLogViewerProps {
  isOrgWideViewer: boolean;
  displayTimezone: string;
  filters: {
    from: string;
    to: string;
    actor: string;
    action: string;
    property: string;
  };
  cursorWarning: string | null;
  filterWarning: string | null;
  actorOptions: AuditActorOption[];
  actionOptions: string[];
  propertyOptions: AuditPropertyOption[];
  rows: AuditLogRowView[];
  hasNextPage: boolean;
  nextCursor: AuditCursor | null;
  previousHref: string | null;
  encodedHistoryForNext: string;
}

const METADATA_PREVIEW_LIMIT = 360;

function MetadataBlock({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const isLong = text.length > METADATA_PREVIEW_LIMIT;
  const shown =
    isLong && !expanded ? `${text.slice(0, METADATA_PREVIEW_LIMIT)}...` : text;

  return (
    <div className="space-y-1.5">
      <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-slate-50 p-2.5 font-mono text-[11px] leading-relaxed text-slate-800">
        {shown}
      </pre>
      {isLong ? (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="text-[11px] font-medium text-slate-600 underline hover:text-slate-900"
        >
          {expanded ? "Collapse metadata" : "Show full metadata"}
        </button>
      ) : null}
    </div>
  );
}

export function AuditLogViewer({
  isOrgWideViewer,
  displayTimezone,
  filters,
  cursorWarning,
  filterWarning,
  actorOptions,
  actionOptions,
  propertyOptions,
  rows,
  hasNextPage,
  nextCursor,
  previousHref,
  encodedHistoryForNext,
}: AuditLogViewerProps) {
  const router = useRouter();
  const [isNavigating, startTransition] = useTransition();

  const [from, setFrom] = useState(filters.from);
  const [to, setTo] = useState(filters.to);
  const [actor, setActor] = useState(filters.actor);
  const [action, setAction] = useState(filters.action);
  const [property, setProperty] = useState(filters.property);

  function buildFilterParams(overrides?: {
    cursorTs?: string;
    cursorId?: string;
    hist?: string;
  }) {
    const sp = new URLSearchParams();
    if (from) sp.set("from", from);
    if (to) sp.set("to", to);
    if (actor && actor !== "all") sp.set("actor", actor);
    if (action && action !== "all") sp.set("action", action);
    if (isOrgWideViewer && property && property !== "all") {
      sp.set("property", property);
    }
    if (overrides?.cursorTs && overrides?.cursorId) {
      sp.set("cursorTs", overrides.cursorTs);
      sp.set("cursorId", overrides.cursorId);
    }
    if (overrides?.hist) {
      sp.set("hist", overrides.hist);
    }
    const qs = sp.toString();
    return qs ? `/audit-logs?${qs}` : "/audit-logs";
  }

  function handleFilterSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    startTransition(() => {
      router.push(buildFilterParams());
    });
  }

  function handleReset() {
    setFrom("");
    setTo("");
    setActor("all");
    setAction("all");
    setProperty("all");
    startTransition(() => {
      router.push("/audit-logs");
    });
  }

  function handleNext() {
    if (!hasNextPage || !nextCursor) return;
    startTransition(() => {
      router.push(
        buildFilterParams({
          cursorTs: nextCursor.createdAt,
          cursorId: nextCursor.id,
          hist: encodedHistoryForNext,
        })
      );
    });
  }

  function handlePrevious() {
    if (!previousHref) return;
    startTransition(() => {
      router.push(previousHref);
    });
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Filter events</h2>
            <p className="mt-1 text-xs text-slate-600">
              Date filters use your active property timezone:{" "}
              <span className="font-mono font-medium text-slate-800">
                {displayTimezone}
              </span>
              {isOrgWideViewer
                ? " (applies to organization-wide searches too)."
                : "."}
            </p>
          </div>
          {isNavigating ? (
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
              Loading events...
            </span>
          ) : null}
        </div>

        {cursorWarning ? (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
          >
            {cursorWarning}
          </div>
        ) : null}

        {filterWarning ? (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
          >
            {filterWarning}
          </div>
        ) : null}

        <form
          onSubmit={handleFilterSubmit}
          className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-5"
        >
          <div>
            <label
              htmlFor="audit-from"
              className="block text-xs font-medium text-slate-700"
            >
              From date ({displayTimezone})
            </label>
            <input
              id="audit-from"
              name="from"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="audit-to"
              className="block text-xs font-medium text-slate-700"
            >
              To date ({displayTimezone})
            </label>
            <input
              id="audit-to"
              name="to"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="audit-actor"
              className="block text-xs font-medium text-slate-700"
            >
              Actor
            </label>
            <select
              id="audit-actor"
              name="actor"
              value={actor}
              onChange={(e) => setActor(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
            >
              <option value="all">All visible actors</option>
              {actorOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="audit-action"
              className="block text-xs font-medium text-slate-700"
            >
              Action
            </label>
            <select
              id="audit-action"
              name="action"
              value={action}
              onChange={(e) => setAction(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
            >
              <option value="all">All actions</option>
              {actionOptions.map((act) => (
                <option key={act} value={act}>
                  {act}
                </option>
              ))}
            </select>
          </div>

          {isOrgWideViewer ? (
            <div>
              <label
                htmlFor="audit-property"
                className="block text-xs font-medium text-slate-700"
              >
                Property scope
              </label>
              <select
                id="audit-property"
                name="property"
                value={property}
                onChange={(e) => setProperty(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
              >
                <option value="all">All properties &amp; org events</option>
                <option value="org">Organization-wide only</option>
                {propertyOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-5">
            <button
              type="submit"
              disabled={isNavigating}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {isNavigating ? "Applying..." : "Apply filters"}
            </button>
            <button
              type="button"
              onClick={handleReset}
              disabled={isNavigating}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              Reset
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">
            Audit events ({rows.length})
          </h2>
          <p className="text-xs text-slate-500">
            Timestamps shown in{" "}
            <span className="font-mono">{displayTimezone}</span>
          </p>
        </div>

        {rows.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-200 p-8 text-center">
            <p className="text-sm font-medium text-slate-700">
              No audit log events match your current filters.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Try widening the date range or resetting filters.
            </p>
          </div>
        ) : (
          <>
            <div className="mt-4 hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium uppercase tracking-wider text-slate-500">
                    <th className="py-3 pr-4">When ({displayTimezone})</th>
                    <th className="py-3 pr-4">Action</th>
                    <th className="py-3 pr-4">Actor</th>
                    <th className="py-3 pr-4">Scope</th>
                    <th className="py-3">Details (redacted)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((row) => (
                    <tr key={row.id} className="align-top">
                      <td className="py-3.5 pr-4 whitespace-nowrap text-xs text-slate-700">
                        {row.timestampDisplay}
                      </td>
                      <td className="py-3.5 pr-4">
                        <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 font-mono text-xs font-medium text-slate-800">
                          {row.action}
                        </span>
                        <p className="mt-1 font-mono text-[11px] text-slate-500">
                          {row.entityType}
                          {row.entityId ? ` (${row.entityId.slice(0, 8)}...)` : ""}
                        </p>
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-700">
                        {row.actorLabel}
                      </td>
                      <td className="py-3.5 pr-4 text-xs text-slate-700">
                        {row.propertyLabel}
                      </td>
                      <td className="py-3.5 max-w-md">
                        <MetadataBlock text={row.metadataText} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-4 space-y-3 md:hidden">
              {rows.map((row) => (
                <div
                  key={row.id}
                  className="space-y-2 rounded-xl border border-slate-200 p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 font-mono text-xs font-medium text-slate-800">
                      {row.action}
                    </span>
                    <span className="text-xs text-slate-600">
                      {row.timestampDisplay}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700">
                    Actor: <span className="font-medium">{row.actorLabel}</span>{" "}
                    &middot; {row.propertyLabel}
                  </p>
                  <MetadataBlock text={row.metadataText} />
                </div>
              ))}
            </div>
          </>
        )}

        <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-4">
          <button
            type="button"
            onClick={handlePrevious}
            disabled={!previousHref || isNavigating}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Previous
          </button>
          <button
            type="button"
            onClick={handleNext}
            disabled={!hasNextPage || !nextCursor || isNavigating}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Next
          </button>
        </div>
      </section>
    </div>
  );
}
