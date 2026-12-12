import { z } from "zod";

export const ROOM_TYPE_CODE_REGEX = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;
export const ROOM_NUMBER_REGEX = /^[A-Za-z0-9][A-Za-z0-9 _/.-]{0,19}$/;
export const ROOM_FLOOR_REGEX = /^[A-Za-z0-9][A-Za-z0-9 _/.-]{0,19}$/;
export const ROOM_WING_REGEX = /^[A-Za-z0-9][A-Za-z0-9 _/.-]{0,39}$/;

export const MAX_RATE_PAISE = 100_000_000; // ₹10,00,000 per night
export const MAX_BULK_ROOMS = 100;
export const MAX_ALLOCATION_DAYS = 366;

export const ROOM_STATUSES = [
  "available",
  "dirty",
  "cleaning",
  "cleaned",
  "inspected",
] as const;
export type RoomStatus = (typeof ROOM_STATUSES)[number];

export const INITIAL_ROOM_STATUSES = ["dirty", "available"] as const;
export type InitialRoomStatus = (typeof INITIAL_ROOM_STATUSES)[number];

export const BLOCK_TYPES = ["out_of_service", "out_of_order"] as const;
export type RoomBlockType = (typeof BLOCK_TYPES)[number];

function emptyToNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function nullableRegexString(
  regex: RegExp,
  maxLen: number,
  errorMessage: string
) {
  return z.preprocess(
    emptyToNull,
    z
      .string()
      .max(maxLen, { error: errorMessage })
      .regex(regex, { error: errorMessage })
      .nullable()
  );
}

/**
 * Parses a decimal rupee input ("4500", "4500.50", or number) into exact integer paise
 * using string arithmetic to avoid IEEE-754 rounding drift.
 */
export function parseRupeesToPaise(input: unknown): number | null {
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input < 0) return null;
    return parseRupeesToPaise(input.toFixed(2));
  }
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return null;
  }
  const [wholePart, fracPart = ""] = trimmed.split(".");
  const whole = Number.parseInt(wholePart, 10);
  const paise = Number.parseInt(fracPart.padEnd(2, "0"), 10);
  const total = whole * 100 + paise;
  if (!Number.isSafeInteger(total) || total < 0 || total > MAX_RATE_PAISE) {
    return null;
  }
  return total;
}

export const rupeesToPaiseField = (label: string) =>
  z.preprocess(
    (val) => parseRupeesToPaise(val),
    z
      .number({
        error: `${label} must be a valid non-negative rupee amount (max 2 decimals, up to ₹10,00,000).`,
      })
      .int()
      .min(0)
      .max(MAX_RATE_PAISE)
  );

export const amenitiesSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, { error: "Amenity items cannot be blank." })
      .max(40, { error: "Each amenity must be 40 characters or fewer." })
  )
  .max(30, { error: "At most 30 amenities are allowed per room type." });

export const roomTypeSchema = z
  .object({
    code: z
      .string()
      .trim()
      .transform((s) => s.toUpperCase())
      .pipe(
        z
          .string()
          .regex(ROOM_TYPE_CODE_REGEX, {
            error:
              "Code must be 1-20 uppercase letters, digits, hyphens, or underscores.",
          })
      ),
    name: z
      .string()
      .trim()
      .min(1, { error: "Room type name is required." })
      .max(80, { error: "Room type name must be 80 characters or fewer." }),
    description: z.preprocess(
      emptyToNull,
      z
        .string()
        .max(500, { error: "Description must be 500 characters or fewer." })
        .nullable()
    ),
    baseOccupancy: z.coerce
      .number()
      .int()
      .min(1, { error: "Base occupancy must be at least 1." })
      .max(20, { error: "Base occupancy cannot exceed 20." }),
    maxOccupancy: z.coerce
      .number()
      .int()
      .min(1, { error: "Max occupancy must be at least 1." })
      .max(20, { error: "Max occupancy cannot exceed 20." }),
    maxAdults: z.coerce
      .number()
      .int()
      .min(1, { error: "Max adults must be at least 1." })
      .max(20, { error: "Max adults cannot exceed 20." }),
    maxChildren: z.coerce
      .number()
      .int()
      .min(0, { error: "Max children cannot be negative." })
      .max(20, { error: "Max children cannot exceed 20." }),
    baseRatePaise: rupeesToPaiseField("Base rate"),
    extraAdultRatePaise: rupeesToPaiseField("Extra adult rate"),
    extraChildRatePaise: rupeesToPaiseField("Extra child rate"),
    amenities: amenitiesSchema.default([]),
  })
  .superRefine((val, ctx) => {
    if (val.maxOccupancy < val.baseOccupancy) {
      ctx.addIssue({
        code: "custom",
        path: ["maxOccupancy"],
        message: "Max occupancy must be greater than or equal to base occupancy.",
      });
    }
    if (val.maxAdults > val.maxOccupancy) {
      ctx.addIssue({
        code: "custom",
        path: ["maxAdults"],
        message: "Max adults cannot exceed max occupancy.",
      });
    }
    if (val.maxChildren > val.maxOccupancy) {
      ctx.addIssue({
        code: "custom",
        path: ["maxChildren"],
        message: "Max children cannot exceed max occupancy.",
      });
    }
  });

export const createRoomSchema = z.object({
  roomTypeId: z.uuid({ error: "Please select a valid room type." }),
  roomNumber: z
    .string()
    .trim()
    .regex(ROOM_NUMBER_REGEX, {
      error:
        "Room number must be 1-20 characters starting with a letter/digit (allowed: A-Z, 0-9, space, _, /, ., -).",
    }),
  floor: nullableRegexString(
    ROOM_FLOOR_REGEX,
    20,
    "Floor must be 1-20 characters (letters, digits, space, _, /, ., -)."
  ),
  wing: nullableRegexString(
    ROOM_WING_REGEX,
    40,
    "Wing must be 1-40 characters (letters, digits, space, _, /, ., -)."
  ),
  notes: z.preprocess(
    emptyToNull,
    z
      .string()
      .max(500, { error: "Notes must be 500 characters or fewer." })
      .nullable()
  ),
  initialStatus: z.enum(INITIAL_ROOM_STATUSES, {
    error: "Initial status must be dirty or available.",
  }),
});

export function formatBulkRoomNumber(
  prefix: string | null,
  num: number,
  padWidth: number
): string {
  const numPart =
    padWidth > 0 ? String(num).padStart(padWidth, "0") : String(num);
  return `${prefix ?? ""}${numPart}`;
}

export const bulkCreateRoomsSchema = z
  .object({
    roomTypeId: z.uuid({ error: "Please select a valid room type." }),
    floor: nullableRegexString(
      ROOM_FLOOR_REGEX,
      20,
      "Floor must be 1-20 characters (letters, digits, space, _, /, ., -)."
    ),
    prefix: nullableRegexString(
      ROOM_NUMBER_REGEX,
      20,
      "Prefix must start with a letter/digit and be 1-20 valid characters."
    ),
    startNumber: z.coerce
      .number()
      .int({ error: "Start number must be an integer." })
      .min(0, { error: "Start number cannot be negative." }),
    endNumber: z.coerce
      .number()
      .int({ error: "End number must be an integer." })
      .min(0, { error: "End number cannot be negative." }),
    padWidth: z.coerce
      .number()
      .int()
      .min(0, { error: "Pad width must be between 0 and 5." })
      .max(5, { error: "Pad width must be between 0 and 5." })
      .default(0),
    wing: nullableRegexString(
      ROOM_WING_REGEX,
      40,
      "Wing must be 1-40 characters (letters, digits, space, _, /, ., -)."
    ),
    initialStatus: z.enum(INITIAL_ROOM_STATUSES, {
      error: "Initial status must be dirty or available.",
    }),
  })
  .superRefine((val, ctx) => {
    if (val.endNumber < val.startNumber) {
      ctx.addIssue({
        code: "custom",
        path: ["endNumber"],
        message: "End number must be greater than or equal to start number.",
      });
      return;
    }
    const count = val.endNumber - val.startNumber + 1;
    if (count > MAX_BULK_ROOMS) {
      ctx.addIssue({
        code: "custom",
        path: ["endNumber"],
        message: `At most ${MAX_BULK_ROOMS} rooms can be created in one batch.`,
      });
      return;
    }
    const lastGenerated = formatBulkRoomNumber(
      val.prefix,
      val.endNumber,
      val.padWidth
    );
    if (
      lastGenerated.length > 20 ||
      !ROOM_NUMBER_REGEX.test(lastGenerated)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["prefix"],
        message:
          "Generated room numbers must be 20 characters or fewer and match the room number format.",
      });
    }
  });

export const transitionRoomStatusSchema = z
  .object({
    roomId: z.uuid({ error: "Invalid room identifier." }),
    expectedStatus: z.enum(ROOM_STATUSES),
    toStatus: z.enum(ROOM_STATUSES),
    note: z.preprocess(
      emptyToNull,
      z
        .string()
        .max(300, { error: "Note must be 300 characters or fewer." })
        .nullable()
    ),
  })
  .superRefine((val, ctx) => {
    if (val.expectedStatus === val.toStatus) {
      ctx.addIssue({
        code: "custom",
        path: ["toStatus"],
        message: "Target status must differ from current status.",
      });
    }
  });

export const createRoomBlockSchema = z
  .object({
    roomId: z.uuid({ error: "Invalid room identifier." }),
    blockType: z.enum(BLOCK_TYPES, {
      error: "Block type must be Out of service or Out of order.",
    }),
    startsAt: z
      .string()
      .refine((s) => !Number.isNaN(Date.parse(s)), {
        error: "Start time must be a valid timestamp.",
      }),
    endsAt: z
      .string()
      .refine((s) => !Number.isNaN(Date.parse(s)), {
        error: "End time must be a valid timestamp.",
      }),
    reason: z
      .string()
      .trim()
      .min(1, { error: "A reason is required when blocking a room." })
      .max(300, { error: "Reason must be 300 characters or fewer." }),
  })
  .superRefine((val, ctx) => {
    const startMs = Date.parse(val.startsAt);
    const endMs = Date.parse(val.endsAt);
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) return;

    if (endMs <= startMs) {
      ctx.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: "End time must be after start time.",
      });
      return;
    }

    const maxDurationMs = MAX_ALLOCATION_DAYS * 24 * 60 * 60 * 1000;
    if (endMs - startMs > maxDurationMs) {
      ctx.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: `Block duration cannot exceed ${MAX_ALLOCATION_DAYS} days.`,
      });
    }
  });

export const releaseRoomBlockSchema = z.object({
  allocationId: z.uuid({ error: "Invalid allocation identifier." }),
  releaseNote: z.preprocess(
    emptyToNull,
    z
      .string()
      .max(300, { error: "Release note must be 300 characters or fewer." })
      .nullable()
  ),
});

export function parseAmenitiesInput(
  raw: FormDataEntryValue | FormDataEntryValue[] | null
): string[] {
  if (raw === null) return [];
  if (Array.isArray(raw)) {
    return raw
      .filter((v): v is string => typeof v === "string")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  if (typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => (typeof v === "string" ? v.trim() : String(v)));
      }
    } catch {
      // fall back to delimiter parsing
    }
  }
  return trimmed
    .split(/[,\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export const roomTypeEditSchema = z
  .object({
    roomTypeId: z.uuid({ error: "Invalid room type identifier." }),
    name: z
      .string()
      .trim()
      .min(1, { error: "Room type name is required." })
      .max(80, { error: "Room type name must be 80 characters or fewer." }),
    description: z.preprocess(
      emptyToNull,
      z
        .string()
        .max(500, { error: "Description must be 500 characters or fewer." })
        .nullable()
    ),
    baseOccupancy: z.coerce
      .number()
      .int()
      .min(1, { error: "Base occupancy must be at least 1." })
      .max(20, { error: "Base occupancy cannot exceed 20." }),
    maxOccupancy: z.coerce
      .number()
      .int()
      .min(1, { error: "Max occupancy must be at least 1." })
      .max(20, { error: "Max occupancy cannot exceed 20." }),
    maxAdults: z.coerce
      .number()
      .int()
      .min(1, { error: "Max adults must be at least 1." })
      .max(20, { error: "Max adults cannot exceed 20." }),
    maxChildren: z.coerce
      .number()
      .int()
      .min(0, { error: "Max children cannot be negative." })
      .max(20, { error: "Max children cannot exceed 20." }),
    baseRatePaise: rupeesToPaiseField("Base rate"),
    extraAdultRatePaise: rupeesToPaiseField("Extra adult rate"),
    extraChildRatePaise: rupeesToPaiseField("Extra child rate"),
    amenities: amenitiesSchema.default([]),
  })
  .superRefine((val, ctx) => {
    if (val.maxOccupancy < val.baseOccupancy) {
      ctx.addIssue({
        code: "custom",
        path: ["maxOccupancy"],
        message: "Max occupancy must be greater than or equal to base occupancy.",
      });
    }
    if (val.maxAdults > val.maxOccupancy) {
      ctx.addIssue({
        code: "custom",
        path: ["maxAdults"],
        message: "Max adults cannot exceed max occupancy.",
      });
    }
    if (val.maxChildren > val.maxOccupancy) {
      ctx.addIssue({
        code: "custom",
        path: ["maxChildren"],
        message: "Max children cannot exceed max occupancy.",
      });
    }
  });

export const updateRoomSchema = z.object({
  roomId: z.uuid({ error: "Invalid room identifier." }),
  roomTypeId: z.uuid({ error: "Please select a valid room type." }),
  roomNumber: z
    .string()
    .trim()
    .regex(ROOM_NUMBER_REGEX, {
      error:
        "Room number must be 1-20 characters starting with a letter/digit (allowed: A-Z, 0-9, space, _, /, ., -).",
    }),
  floor: nullableRegexString(
    ROOM_FLOOR_REGEX,
    20,
    "Floor must be 1-20 characters (letters, digits, space, _, /, ., -)."
  ),
  wing: nullableRegexString(
    ROOM_WING_REGEX,
    40,
    "Wing must be 1-40 characters (letters, digits, space, _, /, ., -)."
  ),
  notes: z.preprocess(
    emptyToNull,
    z
      .string()
      .max(500, { error: "Notes must be 500 characters or fewer." })
      .nullable()
  ),
});

export const toggleActiveByIdSchema = z.object({
  id: z.uuid({ error: "Invalid record identifier." }),
  nextIsActive: z.preprocess(
    (v) => (v === "true" ? true : v === "false" ? false : v),
    z.boolean({ error: "Invalid active status value." })
  ),
});
