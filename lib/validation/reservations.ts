import { z } from "zod";

export const BOOKING_SOURCES = ["phone", "walk_in"] as const;
export type BookingSource = (typeof BOOKING_SOURCES)[number];

export const RESERVATION_STATUSES_2B1 = [
  "reserved",
  "cancelled",
  "no_show",
] as const;
export type ReservationStatus2b1 = (typeof RESERVATION_STATUSES_2B1)[number];

export const GUEST_ID_TYPES = [
  "aadhaar",
  "passport",
  "driving_licence",
  "voter_id",
  "pan",
  "other",
] as const;
export type GuestIdType = (typeof GUEST_ID_TYPES)[number];

export const STAY_POLICIES = ["rolling_24h"] as const;
export type StayPolicy = (typeof STAY_POLICIES)[number];

export const RESERVATION_CODE_REGEX = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/;
export const GUEST_MOBILE_REGEX = /^[0-9+\-\s()]{6,20}$/;
export const GUEST_ID_LAST4_REGEX = /^[A-Z0-9]{4}$/;
export const MIN_IDEMPOTENCY_KEY_LEN = 16;
export const MAX_IDEMPOTENCY_KEY_LEN = 128;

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

export const guestSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(1, { error: "Guest full name is required." })
    .max(120, { error: "Guest name must be at most 120 characters." }),
  mobile: z
    .string()
    .trim()
    .regex(GUEST_MOBILE_REGEX, {
      error: "Mobile number must be 6-20 phone characters.",
    })
    .refine((v) => v.replace(/\D/g, "").length >= 6, {
      error: "Mobile number must contain at least 6 digits.",
    }),
  email: z.preprocess(
    (val) => {
      const s = emptyToNull(val);
      return s === null ? null : s.toLowerCase();
    },
    z
      .string()
      .max(254, { error: "Email must be at most 254 characters." })
      .email({ error: "Enter a valid guest email address." })
      .nullable()
  ),
  city: nullableTrimmedString(80, "City"),
  companyName: nullableTrimmedString(120, "Company name"),
  notes: nullableTrimmedString(500, "Guest notes"),
});

export const guestIdentitySchema = z.object({
  idType: z.enum(GUEST_ID_TYPES, {
    error: "Select a valid government ID type.",
  }),
  idLast4: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .refine((s) => GUEST_ID_LAST4_REGEX.test(s), {
      error: "Enter only the last 4 alphanumeric characters of the ID.",
    }),
});

export const reservationRoomInputSchema = z.object({
  roomId: z.string().uuid({ error: "Select a valid room." }),
  adults: z.coerce
    .number()
    .int({ error: "Adults must be a whole number." })
    .min(1, { error: "At least 1 adult is required per room." })
    .max(20, { error: "Adults per room cannot exceed 20." }),
  children: z.coerce
    .number()
    .int({ error: "Children must be a whole number." })
    .min(0, { error: "Children cannot be negative." })
    .max(20, { error: "Children per room cannot exceed 20." }),
});

export const createReservationSchema = z.object({
  guestId: z.string().uuid({ error: "Select or create a guest first." }),
  bookingSource: z.enum(BOOKING_SOURCES, {
    error: "Booking source must be phone or walk-in.",
  }),
  arrivalAt: z
    .string()
    .trim()
    .refine((v) => !Number.isNaN(Date.parse(v)), {
      error: "Enter a valid arrival date and time.",
    }),
  days: z.coerce
    .number()
    .int({ error: "Stay days must be a whole number." })
    .min(1, { error: "Stay length must be at least 1 day (24 hours)." })
    .max(90, { error: "Stay length cannot exceed 90 days." }),
  rooms: z
    .array(reservationRoomInputSchema)
    .min(1, { error: "Select at least one room." })
    .max(25, { error: "A single reservation can include at most 25 rooms." })
    .refine(
      (rooms) => new Set(rooms.map((r) => r.roomId)).size === rooms.length,
      { error: "Each room can only be selected once." }
    ),
  idempotencyKey: z
    .string()
    .trim()
    .min(MIN_IDEMPOTENCY_KEY_LEN, {
      error: "Invalid booking submission key.",
    })
    .max(MAX_IDEMPOTENCY_KEY_LEN, {
      error: "Invalid booking submission key.",
    }),
  specialRequests: nullableTrimmedString(500, "Special requests"),
  internalNotes: nullableTrimmedString(500, "Internal notes"),
});

export const cancelReservationSchema = z.object({
  reservationId: z.string().uuid({ error: "Invalid reservation id." }),
  reason: z
    .string()
    .trim()
    .min(1, { error: "Cancellation reason is required." })
    .max(300, { error: "Cancellation reason must be at most 300 characters." }),
});

export const markNoShowSchema = z.object({
  reservationId: z.string().uuid({ error: "Invalid reservation id." }),
  reason: nullableTrimmedString(300, "No-show reason"),
});

export const staySettingsSchema = z.object({
  stayPolicy: z.literal("rolling_24h", {
    error: "Only rolling 24-hour stay policy is currently supported.",
  }),
  turnaroundMinutes: z.coerce
    .number()
    .int({ error: "Turnaround minutes must be a whole number." })
    .min(0, { error: "Turnaround buffer cannot be negative." })
    .max(240, { error: "Turnaround buffer cannot exceed 240 minutes." }),
});
