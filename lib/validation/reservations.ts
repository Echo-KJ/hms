import { z } from "zod";
import {
  GUEST_MOBILE_ERROR_MESSAGE,
  parseAndNormalizeGuestMobile,
} from "@/lib/reservations/search";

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
  mobile: z.string().transform((val, ctx) => {
    const parsed = parseAndNormalizeGuestMobile(val);
    if (!parsed) {
      ctx.addIssue({
        code: "custom",
        message: GUEST_MOBILE_ERROR_MESSAGE,
      });
      return z.NEVER;
    }
    return parsed.normalized;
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

export const STAY_GUEST_KINDS = ["adult", "child"] as const;
export type StayGuestKind = (typeof STAY_GUEST_KINDS)[number];

export const ROOM_OCCUPANCY_STATES = [
  "vacant",
  "reserved_today",
  "occupied",
  "due_out_today",
  "overdue",
] as const;
export type RoomOccupancyState = (typeof ROOM_OCCUPANCY_STATES)[number];

export const staySettingsSchema = z.object({
  stayPolicy: z.literal("rolling_24h", {
    error: "Only rolling 24-hour stay policy is currently supported.",
  }),
  turnaroundMinutes: z.coerce
    .number()
    .int({ error: "Turnaround minutes must be a whole number." })
    .min(0, { error: "Turnaround buffer cannot be negative." })
    .max(240, { error: "Turnaround buffer cannot exceed 240 minutes." }),
  releaseRoomOnEarlyCheckout: z.boolean().default(false),
});

function optionalIdTypeSchema() {
  return z.preprocess(
    (v) => (v === undefined ? undefined : emptyToNull(v)),
    z
      .enum(GUEST_ID_TYPES, {
        error: "Select a valid government ID type.",
      })
      .nullable()
      .optional()
  );
}

function optionalIdLast4Schema() {
  return z.preprocess(
    (v) => {
      if (v === undefined) return undefined;
      const clean = emptyToNull(v);
      return clean === null ? null : clean.toUpperCase();
    },
    z
      .string()
      .regex(GUEST_ID_LAST4_REGEX, {
        error: "Enter only the last 4 alphanumeric characters of the ID.",
      })
      .nullable()
      .optional()
  );
}

export const stayGuestInputSchema = z
  .object({
    id: z.string().uuid({ error: "Invalid stay guest id." }).optional(),
    fullName: z
      .string()
      .trim()
      .min(1, { error: "Guest full name is required." })
      .max(120, { error: "Guest name must be at most 120 characters." }),
    guestKind: z.enum(STAY_GUEST_KINDS, {
      error: "Guest must be adult or child.",
    }),
    isPrimary: z.boolean().default(false),
    isActive: z.boolean().default(true),
    idType: optionalIdTypeSchema(),
    idLast4: optionalIdLast4Schema(),
  })
  .refine(
    (g) => !(g.isPrimary && g.guestKind !== "adult"),
    { error: "Primary stay guest must be an adult." }
  )
  .refine(
    (g) => {
      const hasType = g.idType != null;
      const hasLast4 = g.idLast4 != null;
      return hasType === hasLast4;
    },
    { error: "Both ID type and last 4 characters are required together." }
  );

export const checkInRoomAssignmentSchema = z
  .object({
    reservationRoomId: z
      .string()
      .uuid({ error: "Invalid reservation room id." }),
    roomId: z.string().uuid({ error: "Select a valid room." }).optional(),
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
    stayGuests: z
      .array(stayGuestInputSchema)
      .min(1, { error: "At least one named adult is required per room." }),
  })
  .refine(
    (r) =>
      r.stayGuests.filter((g) => g.isActive && g.guestKind === "adult")
        .length >= 1,
    { error: "At least one named active adult is required per room." }
  )
  .refine(
    (r) =>
      r.stayGuests.filter((g) => g.isActive && g.guestKind === "adult")
        .length <= r.adults &&
      r.stayGuests.filter((g) => g.isActive && g.guestKind === "child")
        .length <= r.children,
    { error: "Stay guest list exceeds confirmed adults or children count." }
  );

export const checkInReservationSchema = z
  .object({
    reservationId: z.string().uuid({ error: "Invalid reservation id." }),
    idempotencyKey: z
      .string()
      .trim()
      .min(MIN_IDEMPOTENCY_KEY_LEN, {
        error: "Invalid check-in submission key.",
      })
      .max(MAX_IDEMPOTENCY_KEY_LEN, {
        error: "Invalid check-in submission key.",
      }),
    primaryIdType: optionalIdTypeSchema(),
    primaryIdLast4: optionalIdLast4Schema(),
    allowDirtyOverride: z.boolean().default(false),
    allowMissingIdOverride: z.boolean().default(false),
    allowEarlyCheckinOverride: z.boolean().default(false),
    keepPlannedDueOut: z.boolean().default(false),
    overrideReason: nullableTrimmedString(300, "Override reason"),
    roomAssignments: z.array(checkInRoomAssignmentSchema).default([]),
  })
  .refine(
    (v) => (v.primaryIdType != null) === (v.primaryIdLast4 != null),
    { error: "Provide both ID type and last 4 characters for the primary guest." }
  )
  .refine(
    (v) =>
      !(
        v.allowDirtyOverride ||
        v.allowMissingIdOverride ||
        v.allowEarlyCheckinOverride ||
        v.keepPlannedDueOut
      ) || Boolean(v.overrideReason),
    { error: "An override reason is required when overriding check-in rules." }
  );

export const updateStayGuestsSchema = z.object({
  reservationRoomId: z
    .string()
    .uuid({ error: "Invalid reservation room id." }),
  guests: z
    .array(stayGuestInputSchema)
    .min(1, { error: "At least one guest entry is required." })
    .refine(
      (list) =>
        list.filter((g) => g.isActive && g.guestKind === "adult").length >= 1,
      { error: "At least one active adult guest is required in the room." }
    ),
  note: nullableTrimmedString(300, "Guest update note"),
});

export const checkOutReservationSchema = z.object({
  reservationId: z.string().uuid({ error: "Invalid reservation id." }),
  idempotencyKey: z
    .string()
    .trim()
    .min(MIN_IDEMPOTENCY_KEY_LEN, {
      error: "Invalid check-out submission key.",
    })
    .max(MAX_IDEMPOTENCY_KEY_LEN, {
      error: "Invalid check-out submission key.",
    }),
});
