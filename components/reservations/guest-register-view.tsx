"use client";

import Link from "next/link";

export interface DailyRegisterEntry {
  reservationId: string;
  reservationCode: string;
  primaryGuestName: string;
  mobile: string;
  roomNumbers: string[];
  adults: number;
  children: number;
  checkedInLabel: string;
  checkedOutLabel: string | null;
  stayGuests: Array<{
    id: string;
    fullName: string;
    guestKind: "adult" | "child";
    isPrimary: boolean;
    idType: string | null;
    idLast4: string | null;
  }>;
}

export function GuestRegisterView({
  orgName,
  propertyName,
  propertyCode,
  timezone,
  selectedDate,
  entries,
}: {
  orgName: string;
  propertyName: string;
  propertyCode: string;
  timezone: string;
  selectedDate: string;
  entries: DailyRegisterEntry[];
}) {
  return (
    <div className="register-print-root mx-auto max-w-6xl space-y-5 px-4 py-6 sm:py-8">
      {/* Screen-only toolbar */}
      <div className="print:hidden flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            {orgName} · {propertyName} ({propertyCode})
          </p>
          <h1 className="mt-1 text-2xl font-semibold text-slate-900">
            Daily Guest Register
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Times shown in 12-hour <span className="font-mono">{timezone}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <form
            method="get"
            action="/reservations/register"
            className="flex flex-wrap items-center gap-2"
          >
            <label htmlFor="registerDate" className="sr-only">
              Register date
            </label>
            <input
              id="registerDate"
              name="date"
              type="date"
              defaultValue={selectedDate}
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            />
            <button
              type="submit"
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Load date
            </button>
          </form>

          <button
            type="button"
            onClick={() => window.print()}
            className="min-h-11 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
          >
            Print A4 landscape
          </button>

          <Link
            href="/reservations"
            className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Back to reservations
          </Link>
        </div>
      </div>

      {/* Print sheet */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              {propertyName} ({propertyCode}) — Daily Guest Register
            </h2>
            <p className="text-xs text-slate-600">
              {orgName} · Date: <span className="font-mono font-semibold">{selectedDate}</span> · Timezone: {timezone}
            </p>
          </div>
          <p className="text-xs text-slate-600">
            Total stays recorded: <span className="font-semibold">{entries.length}</span>
          </p>
        </div>

        {entries.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-500">
            No checked-in or checked-out stays overlap {selectedDate}.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="register-print-table min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 font-semibold uppercase tracking-wide text-slate-700">
                <tr>
                  <th className="px-3 py-2.5">S.No</th>
                  <th className="px-3 py-2.5">Booking</th>
                  <th className="px-3 py-2.5">Guest Name(s)</th>
                  <th className="px-3 py-2.5">Mobile</th>
                  <th className="px-3 py-2.5">ID Type &amp; Last 4</th>
                  <th className="px-3 py-2.5">Room(s)</th>
                  <th className="px-3 py-2.5">Persons</th>
                  <th className="px-3 py-2.5">Actual Check-In</th>
                  <th className="px-3 py-2.5">Actual Check-Out</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {entries.map((entry, idx) => (
                  <tr key={entry.reservationId} className="align-top">
                    <td className="px-3 py-2.5 font-mono text-slate-700">
                      {idx + 1}
                    </td>
                    <td className="px-3 py-2.5 font-mono font-semibold text-slate-900">
                      <Link
                        href={`/reservations/${entry.reservationId}`}
                        className="hover:underline print:no-underline"
                      >
                        {entry.reservationCode}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 text-slate-900">
                      {entry.stayGuests.length > 0 ? (
                        <ul className="space-y-0.5">
                          {entry.stayGuests.map((sg) => (
                            <li key={sg.id}>
                              <span className="font-medium">{sg.fullName}</span>{" "}
                              <span className="text-[11px] text-slate-500">
                                ({sg.isPrimary ? "Primary adult" : sg.guestKind})
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="font-medium">
                          {entry.primaryGuestName}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-slate-800">
                      {entry.mobile}
                    </td>
                    <td className="px-3 py-2.5 text-slate-800">
                      {entry.stayGuests.length > 0 ? (
                        <ul className="space-y-0.5">
                          {entry.stayGuests.map((sg) => (
                            <li key={sg.id}>
                              {sg.idType && sg.idLast4 ? (
                                <span className="font-mono">
                                  {sg.idType.replace("_", " ")} ••••{sg.idLast4}
                                </span>
                              ) : sg.guestKind === "adult" ? (
                                <span className="inline-block rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                  ID missing
                                </span>
                              ) : (
                                <span className="text-slate-400">Child</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="inline-block rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          ID missing
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-slate-900">
                      {entry.roomNumbers.join(", ") || "—"}
                    </td>
                    <td className="px-3 py-2.5 text-slate-800">
                      {entry.adults}A
                      {entry.children > 0 ? `, ${entry.children}C` : ""}
                    </td>
                    <td className="px-3 py-2.5 text-slate-800">
                      {entry.checkedInLabel}
                    </td>
                    <td className="px-3 py-2.5 text-slate-800">
                      {entry.checkedOutLabel ?? "In house"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <footer className="mt-5 border-t border-slate-200 pt-3 text-xs text-slate-600">
          Confirm with the hotel and local rules whether a printed register is accepted.
        </footer>
      </div>
    </div>
  );
}
