import { describe, expect, it } from "vitest";
import {
  canTogglePropertyActive,
  canViewAuditLogsPage,
  canViewSettingsPage,
} from "@/lib/staff/permissions";
import { toFieldErrors } from "@/lib/validation/auth";
import {
  hotelSettingsSchema,
  propertyProfileSchema,
  togglePropertyActiveSchema,
} from "@/lib/validation/settings";

const PROP_ID = "00000000-0000-4000-8000-000000000021";

describe("Day 7 Settings & Property Zod schemas", () => {
  it("normalizes empty hotel_settings strings to null and validates GSTIN, prefixes, and date_format", () => {
    const cleared = hotelSettingsSchema.safeParse({
      legalName: "   ",
      gstin: "",
      checkInTime: "",
      checkOutTime: "",
      cancellationCutoffHours: "",
      invoicePrefix: " ",
      receiptPrefix: "",
      dateFormat: "DD/MM/YYYY",
      expectedUpdatedAt: "2026-12-11T10:00:00.123456+00:00",
    });
    expect(cleared.success).toBe(true);
    if (cleared.success) {
      expect(cleared.data).toEqual({
        legalName: null,
        gstin: null,
        checkInTime: null,
        checkOutTime: null,
        cancellationCutoffHours: null,
        invoicePrefix: null,
        receiptPrefix: null,
        dateFormat: "DD/MM/YYYY",
        stayPolicy: "rolling_24h",
        turnaroundMinutes: 0,
        releaseRoomOnEarlyCheckout: false,
        expectedUpdatedAt: "2026-12-11T10:00:00.123456+00:00",
      });
    }

    const normalized = hotelSettingsSchema.safeParse({
      legalName: "  Sunrise Hotels Pvt Ltd ",
      gstin: " 27aabcu9603r1zm ",
      checkInTime: "14:00",
      checkOutTime: "11:00",
      cancellationCutoffHours: "24",
      invoicePrefix: " goa-inv ",
      receiptPrefix: " goa_rcp ",
      dateFormat: "YYYY-MM-DD",
      releaseRoomOnEarlyCheckout: "on",
      expectedUpdatedAt: "",
    });
    expect(normalized.success).toBe(true);
    if (normalized.success) {
      expect(normalized.data.gstin).toBe("27AABCU9603R1ZM");
      expect(normalized.data.invoicePrefix).toBe("GOA-INV");
      expect(normalized.data.receiptPrefix).toBe("GOA_RCP");
      expect(normalized.data.cancellationCutoffHours).toBe(24);
      expect(normalized.data.releaseRoomOnEarlyCheckout).toBe(true);
      expect(normalized.data.expectedUpdatedAt).toBeNull();
    }

    const bad = hotelSettingsSchema.safeParse({
      legalName: "L".repeat(151),
      gstin: "BAD-GSTIN",
      checkInTime: "25:00",
      checkOutTime: "11:00",
      cancellationCutoffHours: "-1",
      invoicePrefix: "-BAD",
      receiptPrefix: "TOOLONG1234567890",
      dateFormat: "YYYY/MM/DD",
      stayPolicy: "fixed_checkout",
      turnaroundMinutes: "241",
      expectedUpdatedAt: "not-a-timestamp",
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      const errs = toFieldErrors(bad.error);
      expect(errs.legalName?.[0]).toBeDefined();
      expect(errs.gstin?.[0]).toMatch(/format check only/i);
      expect(errs.checkInTime?.[0]).toBeDefined();
      expect(errs.cancellationCutoffHours?.[0]).toBeDefined();
      expect(errs.invoicePrefix?.[0]).toBeDefined();
      expect(errs.receiptPrefix?.[0]).toBeDefined();
      expect(errs.dateFormat?.[0]).toBeDefined();
      expect(errs.stayPolicy?.[0]).toMatch(/rolling 24-hour/i);
      expect(errs.turnaroundMinutes?.[0]).toMatch(/0 and 240/i);
      expect(errs.expectedUpdatedAt?.[0]).toBeDefined();
    }
  });

  it("normalizes empty property fields to null and rejects 3-letter country codes, bad emails, and overlong text", () => {
    const ok = propertyProfileSchema.safeParse({
      name: "  Sunrise Goa  ",
      addressLine1: "",
      city: "   ",
      state: "Goa",
      postalCode: "",
      countryCode: "in",
      phone: " ",
      email: "  Desk@Sunrise.IN ",
      expectedUpdatedAt: "2026-12-11T10:00:00.000000+00:00",
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data).toEqual({
        name: "Sunrise Goa",
        addressLine1: null,
        city: null,
        state: "Goa",
        postalCode: null,
        countryCode: "IN",
        phone: null,
        email: "desk@sunrise.in",
        expectedUpdatedAt: "2026-12-11T10:00:00.000000+00:00",
      });
    }

    const bad = propertyProfileSchema.safeParse({
      name: "",
      addressLine1: "A".repeat(201),
      city: "C".repeat(101),
      state: "S".repeat(101),
      postalCode: "P".repeat(21),
      countryCode: "IND",
      phone: "1".repeat(31),
      email: "bad-email",
      expectedUpdatedAt: "bad",
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      const errs = toFieldErrors(bad.error);
      expect(errs.name?.[0]).toBeDefined();
      expect(errs.countryCode?.[0]).toMatch(/2-letter/i);
      expect(errs.email?.[0]).toBeDefined();
      expect(errs.addressLine1?.[0]).toBeDefined();
      expect(errs.city?.[0]).toBeDefined();
      expect(errs.state?.[0]).toBeDefined();
      expect(errs.postalCode?.[0]).toBeDefined();
      expect(errs.phone?.[0]).toBeDefined();
    }

    expect(
      togglePropertyActiveSchema.safeParse({
        propertyId: PROP_ID,
        nextIsActive: "false",
        expectedUpdatedAt: "2026-12-11T10:00:00Z",
      }).success
    ).toBe(true);
  });

  it("enforces role visibility and property deactivation permissions for Day 7", () => {
    expect(canViewSettingsPage("owner")).toBe(true);
    expect(canViewSettingsPage("org_admin")).toBe(true);
    expect(canViewSettingsPage("property_manager")).toBe(true);
    expect(canViewSettingsPage("front_desk")).toBe(false);
    expect(canViewSettingsPage("housekeeping")).toBe(false);
    expect(canViewSettingsPage("accounting")).toBe(false);

    expect(canViewAuditLogsPage("owner")).toBe(true);
    expect(canViewAuditLogsPage("org_admin")).toBe(true);
    expect(canViewAuditLogsPage("property_manager")).toBe(true);
    expect(canViewAuditLogsPage("front_desk")).toBe(false);
    expect(canViewAuditLogsPage("housekeeping")).toBe(false);
    expect(canViewAuditLogsPage("accounting")).toBe(false);

    expect(canTogglePropertyActive("owner")).toBe(true);
    expect(canTogglePropertyActive("org_admin")).toBe(true);
    expect(canTogglePropertyActive("property_manager")).toBe(false);
    expect(canTogglePropertyActive("front_desk")).toBe(false);
  });
});
