import { describe, expect, it } from "vitest";
import {
  forgotPasswordSchema,
  resetPasswordSchema,
  signInSchema,
  signUpSchema,
  toFieldErrors,
} from "@/lib/validation/auth";
import {
  isSupportedTimezone,
  onboardingSchema,
  SUPPORTED_TIMEZONES,
} from "@/lib/validation/onboarding";

describe("Auth Zod schemas", () => {
  it("validates signUpSchema and normalizes email + fullName", () => {
    const ok = signUpSchema.safeParse({
      fullName: "  Asha Rao  ",
      email: "  Asha@Hotel.IN ",
      password: "Password1",
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data).toEqual({
        fullName: "Asha Rao",
        email: "asha@hotel.in",
        password: "Password1",
      });
    }

    const bad = signUpSchema.safeParse({
      fullName: "A",
      email: "not-an-email",
      password: "short",
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      const errs = toFieldErrors(bad.error);
      expect(errs.fullName?.[0]).toMatch(/at least 2/i);
      expect(errs.email?.[0]).toMatch(/valid email/i);
      expect(errs.password?.[0]).toMatch(/at least 8/i);
    }
  });

  it("requires at least one letter and one number in signUpSchema password", () => {
    const noDigit = signUpSchema.safeParse({
      fullName: "Asha Rao",
      email: "asha@hotel.in",
      password: "onlyletters",
    });
    expect(noDigit.success).toBe(false);

    const noLetter = signUpSchema.safeParse({
      fullName: "Asha Rao",
      email: "asha@hotel.in",
      password: "12345678",
    });
    expect(noLetter.success).toBe(false);
  });

  it("validates signInSchema", () => {
    expect(
      signInSchema.safeParse({ email: "user@example.com", password: "x" }).success
    ).toBe(true);
    expect(
      signInSchema.safeParse({ email: "bad", password: "" }).success
    ).toBe(false);
  });

  it("validates forgotPasswordSchema", () => {
    expect(
      forgotPasswordSchema.safeParse({ email: "  OWNER@Stay.in " }).success
    ).toBe(true);
    expect(forgotPasswordSchema.safeParse({ email: "bad" }).success).toBe(false);
  });

  it("validates resetPasswordSchema and checks password confirmation match", () => {
    const mismatch = resetPasswordSchema.safeParse({
      password: "Password1",
      confirmPassword: "Password2",
    });
    expect(mismatch.success).toBe(false);
    if (!mismatch.success) {
      const errs = toFieldErrors(mismatch.error);
      expect(errs.confirmPassword?.[0]).toMatch(/do not match/i);
    }

    const ok = resetPasswordSchema.safeParse({
      password: "Password1",
      confirmPassword: "Password1",
    });
    expect(ok.success).toBe(true);
  });
});

describe("Onboarding Zod schema", () => {
  it("validates onboarding fields and normalizes slug, code, and currency", () => {
    const ok = onboardingSchema.safeParse({
      orgName: "  Sunrise Hospitality ",
      orgSlug: " Sunrise-Group ",
      propertyName: "Sunrise Goa",
      propertyCode: " goa_01 ",
      timezone: "Asia/Kolkata",
      currencyCode: "inr",
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data).toEqual({
        orgName: "Sunrise Hospitality",
        orgSlug: "sunrise-group",
        propertyName: "Sunrise Goa",
        propertyCode: "GOA_01",
        timezone: "Asia/Kolkata",
        currencyCode: "INR",
      });
    }
  });

  it("rejects invalid slug, propertyCode, timezone, and currencyCode", () => {
    const bad = onboardingSchema.safeParse({
      orgName: "Hotel",
      orgSlug: "bad slug!",
      propertyName: "Prop",
      propertyCode: "a b",
      timezone: "Mars/Olympus_Mons",
      currencyCode: "RUPEE",
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      const errs = toFieldErrors(bad.error);
      expect(errs.orgSlug).toBeDefined();
      expect(errs.propertyCode).toBeDefined();
      expect(errs.timezone).toBeDefined();
      expect(errs.currencyCode).toBeDefined();
    }
  });

  it("uses a fixed, deduplicated SUPPORTED_TIMEZONES list containing Asia/Kolkata and valid IANA zones", () => {
    expect(new Set(SUPPORTED_TIMEZONES).size).toBe(SUPPORTED_TIMEZONES.length);
    expect(SUPPORTED_TIMEZONES).toContain("Asia/Kolkata");
    expect(SUPPORTED_TIMEZONES).toContain("UTC");
    expect(isSupportedTimezone("Asia/Kolkata")).toBe(true);
    expect(isSupportedTimezone("Invalid/Zone")).toBe(false);
    expect(isSupportedTimezone("")).toBe(false);
    for (const tz of SUPPORTED_TIMEZONES) {
      expect(() => Intl.DateTimeFormat(undefined, { timeZone: tz })).not.toThrow();
    }
  });
});
