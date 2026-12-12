import { describe, expect, it } from "vitest";
import {
  amenitiesSchema,
  bulkCreateRoomsSchema,
  createRoomBlockSchema,
  createRoomSchema,
  formatBulkRoomNumber,
  parseRupeesToPaise,
  releaseRoomBlockSchema,
  roomTypeSchema,
  transitionRoomStatusSchema,
} from "@/lib/validation/rooms";

const VALID_UUID = "00000000-0000-4000-8000-000000000001";

describe("Phase 2a Room Inventory Zod Schemas", () => {
  it("converts rupee inputs cleanly to exact integer paise and rejects invalid amounts", () => {
    expect(parseRupeesToPaise("0")).toBe(0);
    expect(parseRupeesToPaise("4500")).toBe(450000);
    expect(parseRupeesToPaise("4500.5")).toBe(450050);
    expect(parseRupeesToPaise("1999.99")).toBe(199999);
    expect(parseRupeesToPaise(2500.5)).toBe(250050);

    expect(parseRupeesToPaise("-1")).toBeNull();
    expect(parseRupeesToPaise("10.999")).toBeNull();
    expect(parseRupeesToPaise("abc")).toBeNull();
    expect(parseRupeesToPaise("")).toBeNull();
    expect(parseRupeesToPaise("1000001")).toBeNull();
  });

  it("enforces amenities limit of at most 30 strings of at most 40 characters", () => {
    expect(amenitiesSchema.safeParse(["AC", "WiFi"]).success).toBe(true);
    expect(
      amenitiesSchema.safeParse(Array.from({ length: 30 }, (_, i) => `A${i}`)).success
    ).toBe(true);

    expect(
      amenitiesSchema.safeParse(Array.from({ length: 31 }, (_, i) => `A${i}`)).success
    ).toBe(false);
    expect(amenitiesSchema.safeParse(["X".repeat(41)]).success).toBe(false);
    expect(amenitiesSchema.safeParse(["   "]).success).toBe(false);
    expect(amenitiesSchema.safeParse([123]).success).toBe(false);
  });

  it("validates roomTypeSchema occupancy ordering, uppercase code, and paise conversion", () => {
    const valid = roomTypeSchema.safeParse({
      code: " dlx-king ",
      name: "Deluxe King",
      description: "",
      baseOccupancy: 2,
      maxOccupancy: 3,
      maxAdults: 2,
      maxChildren: 1,
      baseRatePaise: "4500.50",
      extraAdultRatePaise: "1000",
      extraChildRatePaise: "500",
      amenities: ["AC", "Breakfast"],
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.code).toBe("DLX-KING");
      expect(valid.data.description).toBeNull();
      expect(valid.data.baseRatePaise).toBe(450050);
      expect(valid.data.extraAdultRatePaise).toBe(100000);
    }

    const badOcc = roomTypeSchema.safeParse({
      code: "STD",
      name: "Standard",
      baseOccupancy: 4,
      maxOccupancy: 2,
      maxAdults: 2,
      maxChildren: 0,
      baseRatePaise: "2000",
      extraAdultRatePaise: "0",
      extraChildRatePaise: "0",
    });
    expect(badOcc.success).toBe(false);
  });

  it("validates createRoomSchema and bulkCreateRoomsSchema character patterns and bounds", () => {
    const singleOk = createRoomSchema.safeParse({
      roomTypeId: VALID_UUID,
      roomNumber: "G-101/A.1",
      floor: "1",
      wing: "",
      notes: "",
      initialStatus: "dirty",
    });
    expect(singleOk.success).toBe(true);
    if (singleOk.success) {
      expect(singleOk.data.wing).toBeNull();
      expect(singleOk.data.notes).toBeNull();
    }

    expect(
      createRoomSchema.safeParse({
        roomTypeId: VALID_UUID,
        roomNumber: "101@bad",
        floor: null,
        wing: null,
        notes: null,
        initialStatus: "available",
      }).success
    ).toBe(false);

    expect(formatBulkRoomNumber("B-", 5, 2)).toBe("B-05");
    expect(formatBulkRoomNumber(null, 101, 0)).toBe("101");

    const bulkOk = bulkCreateRoomsSchema.safeParse({
      roomTypeId: VALID_UUID,
      floor: "2",
      prefix: "B-",
      startNumber: 1,
      endNumber: 100,
      padWidth: 3,
      wing: "East",
      initialStatus: "dirty",
    });
    expect(bulkOk.success).toBe(true);

    const bulkOver100 = bulkCreateRoomsSchema.safeParse({
      roomTypeId: VALID_UUID,
      floor: "2",
      prefix: null,
      startNumber: 101,
      endNumber: 201,
      padWidth: 0,
      wing: null,
      initialStatus: "dirty",
    });
    expect(bulkOver100.success).toBe(false);

    const bulkOver20Chars = bulkCreateRoomsSchema.safeParse({
      roomTypeId: VALID_UUID,
      floor: "2",
      prefix: "LONG-PREFIX-123456-",
      startNumber: 100,
      endNumber: 105,
      padWidth: 0,
      wing: null,
      initialStatus: "dirty",
    });
    expect(bulkOver20Chars.success).toBe(false);
  });

  it("validates transitionRoomStatusSchema, createRoomBlockSchema, and releaseRoomBlockSchema", () => {
    expect(
      transitionRoomStatusSchema.safeParse({
        roomId: VALID_UUID,
        expectedStatus: "dirty",
        toStatus: "dirty",
        note: "",
      }).success
    ).toBe(false);

    const transOk = transitionRoomStatusSchema.safeParse({
      roomId: VALID_UUID,
      expectedStatus: "dirty",
      toStatus: "cleaning",
      note: "   ",
    });
    expect(transOk.success).toBe(true);
    if (transOk.success) {
      expect(transOk.data.note).toBeNull();
    }

    const start = new Date(Date.now() + 3600_000).toISOString();
    const endValid = new Date(Date.now() + 7200_000).toISOString();
    const endOver366 = new Date(
      Date.now() + 367 * 24 * 3600_000
    ).toISOString();

    expect(
      createRoomBlockSchema.safeParse({
        roomId: VALID_UUID,
        blockType: "out_of_order",
        startsAt: start,
        endsAt: endValid,
        reason: "Plumbing repair",
      }).success
    ).toBe(true);

    expect(
      createRoomBlockSchema.safeParse({
        roomId: VALID_UUID,
        blockType: "out_of_service",
        startsAt: endValid,
        endsAt: start,
        reason: "Reversed",
      }).success
    ).toBe(false);

    expect(
      createRoomBlockSchema.safeParse({
        roomId: VALID_UUID,
        blockType: "out_of_order",
        startsAt: start,
        endsAt: endOver366,
        reason: "Too long",
      }).success
    ).toBe(false);

    const releaseOk = releaseRoomBlockSchema.safeParse({
      allocationId: VALID_UUID,
      releaseNote: "",
    });
    expect(releaseOk.success).toBe(true);
    if (releaseOk.success) {
      expect(releaseOk.data.releaseNote).toBeNull();
    }
  });
});
