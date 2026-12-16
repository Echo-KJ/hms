import { z } from "zod";

export const GSTIN_REGEX =
  /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export const DOC_PREFIX_REGEX = /^[A-Z0-9][A-Z0-9_-]{0,15}$/;

export const ALLOWED_DATE_FORMATS = [
  "DD/MM/YYYY",
  "MM/DD/YYYY",
  "YYYY-MM-DD",
] as const;

export type AllowedDateFormat = (typeof ALLOWED_DATE_FORMATS)[number];

const TIME_24H_REGEX = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const COUNTRY_CODE_REGEX = /^[A-Z]{2}$/;
const ISO_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;

function emptyToNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function nullableTrimmedString(maxLen: number, label: string) {
  return z.preprocess(
    emptyToNull,
    z
      .string()
      .max(maxLen, { error: `${label} must be at most ${maxLen} characters.` })
      .nullable()
  );
}

function nullableUpperPatternString(
  regex: RegExp,
  maxLen: number,
  errorMessage: string
) {
  return z.preprocess(
    (val) => {
      const s = emptyToNull(val);
      return s === null ? null : s.toUpperCase();
    },
    z
      .string()
      .max(maxLen, { error: errorMessage })
      .regex(regex, { error: errorMessage })
      .nullable()
  );
}

export const hotelSettingsSchema = z.object({
  legalName: nullableTrimmedString(150, "Legal name"),
  gstin: nullableUpperPatternString(
    GSTIN_REGEX,
    15,
    "GSTIN must be a valid 15-character uppercase GSTIN (format check only)."
  ),
  checkInTime: z.preprocess(
    emptyToNull,
    z
      .string()
      .regex(TIME_24H_REGEX, {
        error: "Check-in time must be a valid 24-hour time (HH:MM).",
      })
      .nullable()
  ),
  checkOutTime: z.preprocess(
    emptyToNull,
    z
      .string()
      .regex(TIME_24H_REGEX, {
        error: "Check-out time must be a valid 24-hour time (HH:MM).",
      })
      .nullable()
  ),
  cancellationCutoffHours: z.preprocess(
    (val) => emptyToNull(val),
    z
      .string()
      .regex(/^\d+$/, {
        error: "Cancellation cutoff must be a non-negative whole number.",
      })
      .transform((v) => Number.parseInt(v, 10))
      .refine((n) => n >= 0 && n <= 8760, {
        error: "Cancellation cutoff must be between 0 and 8760 hours.",
      })
      .nullable()
  ),
  invoicePrefix: nullableUpperPatternString(
    DOC_PREFIX_REGEX,
    16,
    "Invoice prefix must be 1-16 chars (A-Z, 0-9, -, _) starting with A-Z or 0-9."
  ),
  receiptPrefix: nullableUpperPatternString(
    DOC_PREFIX_REGEX,
    16,
    "Receipt prefix must be 1-16 chars (A-Z, 0-9, -, _) starting with A-Z or 0-9."
  ),
  dateFormat: z.enum(ALLOWED_DATE_FORMATS, {
    error: "Please select a supported date format.",
  }),
  stayPolicy: z.preprocess(
    (val) => {
      if (val === null || val === undefined) return "rolling_24h";
      if (typeof val === "string" && val.trim().length === 0) return "rolling_24h";
      return typeof val === "string" ? val.trim() : val;
    },
    z.literal("rolling_24h", {
      error: "Only rolling 24-hour stay policy is currently selectable.",
    })
  ),
  turnaroundMinutes: z.preprocess(
    (val) => {
      if (val === null || val === undefined) return "0";
      if (typeof val === "string" && val.trim().length === 0) return "0";
      return typeof val === "string" ? val.trim() : String(val);
    },
    z
      .string()
      .regex(/^\d+$/, {
        error: "Turnaround buffer must be a non-negative whole number of minutes.",
      })
      .transform((v) => Number.parseInt(v, 10))
      .refine((n) => n >= 0 && n <= 240, {
        error: "Turnaround buffer must be between 0 and 240 minutes.",
      })
  ),
  releaseRoomOnEarlyCheckout: z.preprocess(
    (v) => v === true || v === "true" || v === "on",
    z.boolean()
  ),
  expectedUpdatedAt: z.preprocess(
    emptyToNull,
    z
      .string()
      .regex(ISO_TIMESTAMP_REGEX, { error: "Invalid settings version timestamp." })
      .nullable()
  ),
});

export const propertyProfileSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: "Property name is required." })
    .max(120, { error: "Property name must be at most 120 characters." }),
  addressLine1: nullableTrimmedString(200, "Address line 1"),
  city: nullableTrimmedString(100, "City"),
  state: nullableTrimmedString(100, "State"),
  postalCode: nullableTrimmedString(20, "Postal code"),
  countryCode: nullableUpperPatternString(
    COUNTRY_CODE_REGEX,
    2,
    "Country code must be a 2-letter ISO code (e.g. IN)."
  ),
  phone: nullableTrimmedString(30, "Phone"),
  email: z.preprocess(
    (val) => {
      const s = emptyToNull(val);
      return s === null ? null : s.toLowerCase();
    },
    z
      .string()
      .max(254, { error: "Email must be at most 254 characters." })
      .pipe(z.email({ error: "Please enter a valid property email address." }))
      .nullable()
  ),
  expectedUpdatedAt: z
    .string()
    .trim()
    .regex(ISO_TIMESTAMP_REGEX, { error: "Invalid property version timestamp." }),
});

export const togglePropertyActiveSchema = z.object({
  propertyId: z.uuid({ error: "Invalid property identifier." }),
  nextIsActive: z.enum(["true", "false"]).transform((v) => v === "true"),
  expectedUpdatedAt: z
    .string()
    .trim()
    .regex(ISO_TIMESTAMP_REGEX, { error: "Invalid property version timestamp." }),
});
