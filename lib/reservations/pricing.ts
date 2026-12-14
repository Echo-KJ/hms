export const BILLING_TAX_LABEL = "before tax" as const;
export const HOURS_PER_STAY_DAY = 24;
export const MS_PER_STAY_DAY = HOURS_PER_STAY_DAY * 60 * 60 * 1000;

export interface RoomChargeInput {
  days: number;
  ratePer24hPaise: number;
  extraAdultRatePaise: number;
  extraChildRatePaise: number;
  baseOccupancySnapshot: number;
  adults: number;
  children: number;
}

export interface RoomChargeBreakdown {
  days: number;
  baseRoomChargePaise: number;
  extraAdults: number;
  extraChildren: number;
  extraAdultChargePaise: number;
  extraChildChargePaise: number;
  per24hTotalPaise: number;
  totalBeforeTaxPaise: number;
  taxLabel: typeof BILLING_TAX_LABEL;
}

function assertNonNegativeSafeInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative safe integer`);
  }
}

/**
 * Computes the pre-tax room charge in exact integer paise from immutable snapshot rates.
 * Base occupancy covers adults first, then remaining base slots cover children;
 * guests exceeding base occupancy incur daily extra adult / child rates.
 */
export function computeRoomChargePaise(
  input: RoomChargeInput
): RoomChargeBreakdown {
  if (!Number.isSafeInteger(input.days) || input.days < 1 || input.days > 90) {
    throw new Error("days must be an integer between 1 and 90");
  }
  assertNonNegativeSafeInt(input.ratePer24hPaise, "ratePer24hPaise");
  assertNonNegativeSafeInt(input.extraAdultRatePaise, "extraAdultRatePaise");
  assertNonNegativeSafeInt(input.extraChildRatePaise, "extraChildRatePaise");
  if (
    !Number.isSafeInteger(input.baseOccupancySnapshot) ||
    input.baseOccupancySnapshot < 1
  ) {
    throw new Error("baseOccupancySnapshot must be a positive integer");
  }
  assertNonNegativeSafeInt(input.adults, "adults");
  assertNonNegativeSafeInt(input.children, "children");
  if (input.adults < 1 && input.children < 1) {
    throw new Error("At least 1 occupant is required");
  }

  const extraAdults = Math.max(0, input.adults - input.baseOccupancySnapshot);
  const remainingBaseSlots = Math.max(
    0,
    input.baseOccupancySnapshot - input.adults
  );
  const extraChildren = Math.max(0, input.children - remainingBaseSlots);

  const per24hTotalPaise =
    input.ratePer24hPaise +
    extraAdults * input.extraAdultRatePaise +
    extraChildren * input.extraChildRatePaise;

  const baseRoomChargePaise = input.days * input.ratePer24hPaise;
  const extraAdultChargePaise =
    input.days * extraAdults * input.extraAdultRatePaise;
  const extraChildChargePaise =
    input.days * extraChildren * input.extraChildRatePaise;
  const totalBeforeTaxPaise = input.days * per24hTotalPaise;

  assertNonNegativeSafeInt(totalBeforeTaxPaise, "totalBeforeTaxPaise");

  return {
    days: input.days,
    baseRoomChargePaise,
    extraAdults,
    extraChildren,
    extraAdultChargePaise,
    extraChildChargePaise,
    per24hTotalPaise,
    totalBeforeTaxPaise,
    taxLabel: BILLING_TAX_LABEL,
  };
}

/**
 * Sums pre-tax integer paise across all rooms in a reservation.
 */
export function computeReservationTotalBeforeTaxPaise(
  rooms: readonly Omit<RoomChargeInput, "days">[],
  days: number
): { totalBeforeTaxPaise: number; taxLabel: typeof BILLING_TAX_LABEL } {
  let total = 0;
  for (const room of rooms) {
    total += computeRoomChargePaise({ ...room, days }).totalBeforeTaxPaise;
  }
  assertNonNegativeSafeInt(total, "totalBeforeTaxPaise");
  return { totalBeforeTaxPaise: total, taxLabel: BILLING_TAX_LABEL };
}

/**
 * Computes exact rolling-24h departure and turnaround-padded allocation end timestamps in UTC ISO,
 * invariant across local calendar DST transitions.
 */
export function computeRolling24hWindow(
  arrivalIso: string,
  days: number,
  turnaroundMinutes = 0
): {
  arrivalAtIso: string;
  departureAtIso: string;
  allocationEndsAtIso: string;
} {
  if (!Number.isSafeInteger(days) || days < 1 || days > 90) {
    throw new Error("days must be an integer between 1 and 90");
  }
  if (
    !Number.isSafeInteger(turnaroundMinutes) ||
    turnaroundMinutes < 0 ||
    turnaroundMinutes > 240
  ) {
    throw new Error("turnaroundMinutes must be an integer between 0 and 240");
  }
  const arrivalMs = Date.parse(arrivalIso);
  if (Number.isNaN(arrivalMs)) {
    throw new Error("arrivalIso must be a valid ISO timestamp");
  }

  const departureMs = arrivalMs + days * MS_PER_STAY_DAY;
  const allocationEndsMs = departureMs + turnaroundMinutes * 60_000;

  return {
    arrivalAtIso: new Date(arrivalMs).toISOString(),
    departureAtIso: new Date(departureMs).toISOString(),
    allocationEndsAtIso: new Date(allocationEndsMs).toISOString(),
  };
}

export function formatPaiseBeforeTax(
  paise: number,
  currencyCode = "INR"
): string {
  assertNonNegativeSafeInt(paise, "paise");
  const major = (paise / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const symbol = currencyCode === "INR" ? "₹" : `${currencyCode} `;
  return `${symbol}${major} (${BILLING_TAX_LABEL})`;
}
