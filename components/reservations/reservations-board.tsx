"use client";

import Link from "next/link";
import { useState } from "react";
import { formatPaiseBeforeTax } from "@/lib/reservations/pricing";

export type ReservationViewFilter =
  | "today"
  | "arrivals"
  | "departures"
  | "in_house"
  | "upcoming"
  | "reserved"
  | "closed";

export interface ReservationListItem {
  id: string;
  reservationCode: string;
  bookingSource: string;
  status: string;
  arrivalAt: string;
  departureAt: string;
  checkedInAt: string | null;
  dueOutAt: string | null;
  checkedOutAt: string | null;
  arrivalLabel: string;
  departureLabel: string;
  checkedInLabel: string | null;
  dueOutLabel: string | null;
  checkedOutLabel: string | null;
  days: number;
  guestName: string;
  guestMobile: string;
  roomNumbers: string[];
  totalBeforeTaxPaise: number;
  currencyCode: string;
  isTodayArrival: boolean;
  isTodayDeparture: boolean;
  isUpcoming: boolean;
  isOverdue: boolean;
}

const STATUS_BADGE: Record<string, string> = {
  reserved: "border-emerald-200 bg-emerald-50 text-emerald-800",
  checked_in: "border-sky-200 bg-sky-50 text-sky-900",
  checked_out: "border-indigo-200 bg-indigo-50 text-indigo-800",
  cancelled: "border-slate-200 bg-slate-100 text-slate-700",
  no_show: "border-amber-200 bg-amber-50 text-amber-900",
};

function matchesView(
  item: ReservationListItem,
  view: ReservationViewFilter
): boolean {
  switch (view) {
    case "arrivals":
      return item.isTodayArrival;
    case "departures":
      return item.isTodayDeparture;
    case "in_house":
      return item.status === "checked_in";
    case "upcoming":
      return item.isUpcoming;
    case "reserved":
      return item.status === "reserved";
    case "closed":
      return (
        item.status === "checked_out" ||
        item.status === "cancelled" ||
        item.status === "no_show"
      );
    case "today":
    default:
      return (
        item.isTodayArrival ||
        item.isTodayDeparture ||
        item.isOverdue ||
        item.status === "checked_in"
      );
  }
}

export function ReservationsBoard({
  items,
  initialView,
  searchQuery,
  todayDateKey,
  timezone,
  canCheckIn,
}: {
  items: ReservationListItem[];
  initialView: ReservationViewFilter;
  searchQuery: string;
  todayDateKey: string;
  timezone: string;
  canCheckIn: boolean;
}) {
  const [view, setView] = useState<ReservationViewFilter>(initialView);

  const counts = {
    today: items.filter(
      (i) =>
        i.isTodayArrival ||
        i.isTodayDeparture ||
        i.isOverdue ||
        i.status === "checked_in"
    ).length,
    arrivals: items.filter((i) => i.isTodayArrival).length,
    departures: items.filter((i) => i.isTodayDeparture).length,
    in_house: items.filter((i) => i.status === "checked_in").length,
    upcoming: items.filter((i) => i.isUpcoming).length,
    reserved: items.filter((i) => i.status === "reserved").length,
    closed: items.filter(
      (i) =>
        i.status === "checked_out" ||
        i.status === "cancelled" ||
        i.status === "no_show"
    ).length,
  };

  // When searching, show all matching records unless the user picks a specific filter tab
  const visibleItems =
    searchQuery.trim() && view === "today"
      ? items
      : items.filter((item) => matchesView(item, view));

  const tabs: Array<{ key: ReservationViewFilter; label: string; count: number }> = [
    { key: "today", label: "Today & In-House", count: counts.today },
    { key: "arrivals", label: "Today's Arrivals", count: counts.arrivals },
    { key: "departures", label: "Today's Departures", count: counts.departures },
    { key: "in_house", label: "Checked In", count: counts.in_house },
    { key: "upcoming", label: "Upcoming", count: counts.upcoming },
    { key: "reserved", label: "All Reserved", count: counts.reserved },
    { key: "closed", label: "Checked Out / Closed", count: counts.closed },
  ];

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <form
          method="get"
          action="/reservations"
          className="flex flex-col gap-3 sm:flex-row sm:items-center"
        >
          <input type="hidden" name="view" value={view} />
          <div className="flex-1">
            <label htmlFor="reservationSearch" className="sr-only">
              Search by reservation code, guest name, or mobile
            </label>
            <input
              id="reservationSearch"
              name="q"
              type="search"
              defaultValue={searchQuery}
              placeholder="Search by booking code, guest name, or mobile..."
              className="min-h-11 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="min-h-11 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Search
            </button>
            {searchQuery.trim() ? (
              <Link
                href="/reservations"
                className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Clear
              </Link>
            ) : null}
          </div>
        </form>

        <p className="mt-2 text-xs text-slate-500">
          Property calendar date: <span className="font-mono">{todayDateKey}</span> ({timezone})
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          {tabs.map((tab) => {
            const active = view === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setView(tab.key)}
                className={`min-h-11 rounded-lg border px-3.5 py-2 text-sm font-medium transition ${
                  active
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            );
          })}
        </div>
      </section>

      {visibleItems.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-xs">
          <p className="text-sm font-medium text-slate-900">
            No matching reservations found.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Try switching filter tabs or clearing your search query.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Mobile card layout */}
          <div className="grid gap-3 md:hidden">
            {visibleItems.map((item) => (
              <div
                key={item.id}
                className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-sm font-semibold text-slate-900">
                      {item.reservationCode}
                    </p>
                    <p className="mt-0.5 text-sm font-medium text-slate-900">
                      {item.guestName}
                    </p>
                    <p className="text-xs text-slate-600">{item.guestMobile}</p>
                  </div>
                  <div className="flex flex-wrap justify-end gap-1.5">
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize ${
                        STATUS_BADGE[item.status] ?? STATUS_BADGE.cancelled
                      }`}
                    >
                      {item.status.replace("_", " ")}
                    </span>
                    {item.isOverdue ? (
                      <span className="rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-700">
                        Overdue
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="mt-3 space-y-1 text-xs text-slate-600">
                  <p>
                    Rooms:{" "}
                    <span className="font-medium text-slate-900">
                      {item.roomNumbers.join(", ") || "—"}
                    </span>{" "}
                    · {item.days}d ({item.bookingSource === "walk_in" ? "Walk-in" : "Phone"})
                  </p>
                  {item.checkedInLabel ? (
                    <p>Checked in: {item.checkedInLabel}</p>
                  ) : (
                    <p>Planned in: {item.arrivalLabel}</p>
                  )}
                  {item.checkedOutLabel ? (
                    <p>Checked out: {item.checkedOutLabel}</p>
                  ) : (
                    <p>
                      {item.dueOutLabel
                        ? `Due out: ${item.dueOutLabel}`
                        : `Planned out: ${item.departureLabel}`}
                    </p>
                  )}
                  <p className="font-medium text-slate-900">
                    {formatPaiseBeforeTax(
                      item.totalBeforeTaxPaise,
                      item.currencyCode
                    )}
                  </p>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {canCheckIn && item.status === "reserved" ? (
                    <Link
                      href={`/reservations/${item.id}#check-in`}
                      className="inline-flex min-h-11 items-center rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
                    >
                      Check in
                    </Link>
                  ) : null}
                  {canCheckIn && item.status === "checked_in" ? (
                    <Link
                      href={`/reservations/${item.id}#check-out`}
                      className="inline-flex min-h-11 items-center rounded-lg bg-sky-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-800"
                    >
                      Check out
                    </Link>
                  ) : null}
                  <Link
                    href={`/reservations/${item.id}`}
                    className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Open
                  </Link>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop table layout */}
          <div className="hidden overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-xs md:block">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-medium uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3">Code</th>
                  <th className="px-4 py-3">Guest</th>
                  <th className="px-4 py-3">Rooms</th>
                  <th className="px-4 py-3">Arrival / Departure</th>
                  <th className="px-4 py-3">Total (Before Tax)</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleItems.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                      {item.reservationCode}
                      <span className="mt-0.5 block font-sans text-xs font-normal text-slate-500">
                        {item.bookingSource === "walk_in" ? "Walk-in" : "Phone"} ·{" "}
                        {item.days}d
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-900">{item.guestName}</p>
                      <p className="text-xs text-slate-600">{item.guestMobile}</p>
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-800">
                      {item.roomNumbers.join(", ") || "—"}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      <p>
                        {item.checkedInLabel ? "In (actual):" : "In:"}{" "}
                        {item.checkedInLabel ?? item.arrivalLabel}
                      </p>
                      <p className="mt-0.5">
                        {item.checkedOutLabel
                          ? `Out (actual): ${item.checkedOutLabel}`
                          : item.dueOutLabel
                            ? `Due out: ${item.dueOutLabel}`
                            : `Out: ${item.departureLabel}`}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-slate-900">
                      {formatPaiseBeforeTax(
                        item.totalBeforeTaxPaise,
                        item.currencyCode
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize ${
                            STATUS_BADGE[item.status] ?? STATUS_BADGE.cancelled
                          }`}
                        >
                          {item.status.replace("_", " ")}
                        </span>
                        {item.isOverdue ? (
                          <span className="rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-700">
                            Overdue
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-2">
                        {canCheckIn && item.status === "reserved" ? (
                          <Link
                            href={`/reservations/${item.id}#check-in`}
                            className="inline-flex min-h-11 items-center rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                          >
                            Check in
                          </Link>
                        ) : null}
                        {canCheckIn && item.status === "checked_in" ? (
                          <Link
                            href={`/reservations/${item.id}#check-out`}
                            className="inline-flex min-h-11 items-center rounded-lg bg-sky-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-800"
                          >
                            Check out
                          </Link>
                        ) : null}
                        <Link
                          href={`/reservations/${item.id}`}
                          className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Open
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
