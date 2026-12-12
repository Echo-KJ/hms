import { describe, expect, it } from "vitest";
import {
  canManageRoomBlocks,
  canManageRoomInventory,
  canTransitionRoomStatus,
  canViewRoomTypesPage,
  getAllowedNextRoomStatuses,
} from "@/lib/rooms/permissions";

describe("Phase 2a Room Permissions & Transition Helpers", () => {
  it("restricts inventory & block management to owner, org_admin, and property_manager", () => {
    for (const role of ["owner", "org_admin", "property_manager"] as const) {
      expect(canManageRoomInventory(role)).toBe(true);
      expect(canManageRoomBlocks(role)).toBe(true);
    }

    for (const role of ["front_desk", "housekeeping", "accounting"] as const) {
      expect(canManageRoomInventory(role)).toBe(false);
      expect(canManageRoomBlocks(role)).toBe(false);
    }

    expect(canViewRoomTypesPage("housekeeping")).toBe(false);
    expect(canViewRoomTypesPage("front_desk")).toBe(true);
    expect(canViewRoomTypesPage("accounting")).toBe(true);
  });

  it("matches exact cleaning cycle transition permissions per role", () => {
    expect(getAllowedNextRoomStatuses("housekeeping", "dirty")).toEqual(["cleaning"]);
    expect(getAllowedNextRoomStatuses("housekeeping", "cleaning")).toEqual(["cleaned"]);
    expect(getAllowedNextRoomStatuses("housekeeping", "cleaned")).toEqual([]);
    expect(getAllowedNextRoomStatuses("housekeeping", "inspected")).toEqual([]);
    expect(getAllowedNextRoomStatuses("housekeeping", "available")).toEqual([]);

    expect(getAllowedNextRoomStatuses("front_desk", "dirty")).toEqual([]);
    expect(getAllowedNextRoomStatuses("front_desk", "cleaning")).toEqual([]);
    expect(getAllowedNextRoomStatuses("front_desk", "cleaned")).toEqual(["inspected"]);
    expect(getAllowedNextRoomStatuses("front_desk", "inspected")).toEqual(["available"]);
    expect(getAllowedNextRoomStatuses("front_desk", "available")).toEqual(["dirty"]);

    for (const role of ["owner", "org_admin", "property_manager"] as const) {
      expect(canTransitionRoomStatus(role, "dirty", "cleaning")).toBe(true);
      expect(canTransitionRoomStatus(role, "cleaning", "cleaned")).toBe(true);
      expect(canTransitionRoomStatus(role, "cleaned", "inspected")).toBe(true);
      expect(canTransitionRoomStatus(role, "inspected", "available")).toBe(true);
      expect(canTransitionRoomStatus(role, "available", "dirty")).toBe(true);
      expect(canTransitionRoomStatus(role, "dirty", "available")).toBe(false);
    }

    for (const status of ["dirty", "cleaning", "cleaned", "inspected", "available"] as const) {
      expect(getAllowedNextRoomStatuses("accounting", status)).toEqual([]);
    }
  });
});
