"use client";

import Link from "next/link";
import type { AvailabilityCellState } from "@/lib/reservations/availability";

export interface AvailabilityRoomRow {
  roomId: string;
  roomNumber: string;
  roomTypeCode: string;
  roomTypeName: string;
  floor: string | null;
  cells: AvailabilityCellState[];
}

export function AvailabilityGrid({
  rows,
  dateHeaders,
  dayCount,
  startDateKey,
  todayDateKey,
  prevStartKey,
  nextStartKey,
  canBook,
}: {
  rows: AvailabilityRoomRow[];
  dateHeaders: Array<{ dateKey: string; label: string }>;
  dayCount: 7 | 14;
  startDateKey: string;
  todayDateKey: string;
  prevStartKey: string;
  nextStartKey: string;
  canBook: boolean;
}) {
  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/reservations/availability?start=${prevStartKey}&days=${dayCount}`}
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            ← Prev {dayCount}d
          </Link>
          <Link
            href={`/reservations/availability?start=${todayDateKey}&days=${dayCount}`}
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Today
          </Link>
          <Link
            href={`/reservations/availability?start=${nextStartKey}&days=${dayCount}`}
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Next {dayCount}d →
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/reservations/availability?start=${startDateKey}&days=7`}
            className={`inline-flex min-h-11 items-center rounded-lg border px-3.5 py-2 text-sm font-medium ${
              dayCount === 7
                ? "border-slate-900 bg-slate-900 text-white"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            7 Days
          </Link>
          <Link
            href={`/reservations/availability?start=${startDateKey}&days=14`}
            className={`inline-flex min-h-11 items-center rounded-lg border px-3.5 py-2 text-sm font-medium ${
              dayCount === 14
                ? "border-slate-900 bg-slate-900 text-white"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            14 Days
          </Link>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded border border-emerald-300 bg-emerald-50" />
          Free {canBook ? "(tap to book)" : ""}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded border border-sky-300 bg-sky-100" />
          Reserved (tap for detail)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded border border-amber-300 bg-amber-100" />
          Blocked (OOS / OOO)
        </span>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-xs">
          <p className="text-sm font-medium text-slate-900">
            No active rooms configured yet.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Add active rooms under Rooms to see them on the availability grid.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-xs">
          <table className="min-w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50">
                <th className="sticky left-0 z-20 min-w-[130px] border-r border-slate-200 bg-slate-50 px-3 py-3 font-semibold text-slate-800">
                  Room
                </th>
                {dateHeaders.map((h) => (
                  <th
                    key={h.dateKey}
                    className={`min-w-[105px] border-r border-slate-100 px-2.5 py-3 text-center font-medium ${
                      h.dateKey === todayDateKey
                        ? "bg-slate-200/70 text-slate-950"
                        : "text-slate-700"
                    }`}
                  >
                    <div>{h.label}</div>
                    <div className="font-mono text-[10px] text-slate-500">
                      {h.dateKey}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {rows.map((row) => (
                <tr key={row.roomId}>
                  <td className="sticky left-0 z-10 border-r border-slate-200 bg-white px-3 py-2.5 align-middle">
                    <p className="font-semibold text-slate-900">
                      {row.roomNumber}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {row.roomTypeCode}
                      {row.floor ? ` · Fl ${row.floor}` : ""}
                    </p>
                  </td>
                  {row.cells.map((cell) => {
                    if (cell.kind === "reserved") {
                      return (
                        <td
                          key={cell.dateKey}
                          className="border-r border-slate-100 p-1.5 align-middle"
                        >
                          <Link
                            href={`/reservations/${cell.reservationId}`}
                            className="flex min-h-11 flex-col justify-center rounded-lg border border-sky-200 bg-sky-50 px-2 py-1.5 text-sky-900 hover:bg-sky-100"
                          >
                            <span className="font-mono text-[11px] font-semibold">
                              {cell.reservationCode}
                            </span>
                            <span className="truncate text-[10px]">
                              {cell.guestName}
                            </span>
                          </Link>
                        </td>
                      );
                    }

                    if (cell.kind === "blocked") {
                      return (
                        <td
                          key={cell.dateKey}
                          className="border-r border-slate-100 p-1.5 align-middle"
                        >
                          <div
                            title={cell.reason ?? undefined}
                            className="flex min-h-11 flex-col justify-center rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-amber-900"
                          >
                            <span className="font-semibold">Blocked</span>
                            <span className="truncate text-[10px]">
                              {cell.blockType === "out_of_order" ? "OOO" : "OOS"}
                            </span>
                          </div>
                        </td>
                      );
                    }

                    return (
                      <td
                        key={cell.dateKey}
                        className="border-r border-slate-100 p-1.5 align-middle"
                      >
                        {canBook ? (
                          <Link
                            href={`/reservations/new?roomId=${row.roomId}&arrivalDate=${cell.dateKey}`}
                            className="flex min-h-11 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50/70 px-2 py-1.5 font-medium text-emerald-800 hover:bg-emerald-100"
                          >
                            Free
                          </Link>
                        ) : (
                          <div className="flex min-h-11 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50/50 px-2 py-1.5 font-medium text-emerald-800">
                            Free
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
