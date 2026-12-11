import { z } from "zod";

export const SUPPORTED_CURRENCIES = [
  { code: "INR", label: "INR — Indian Rupee" },
  { code: "USD", label: "USD — US Dollar" },
  { code: "EUR", label: "EUR — Euro" },
  { code: "GBP", label: "GBP — British Pound" },
  { code: "AED", label: "AED — UAE Dirham" },
  { code: "SGD", label: "SGD — Singapore Dollar" },
] as const;

export function isValidIanaTimezone(timeZone: string): boolean {
  if (!timeZone || !timeZone.trim()) {
    return false;
  }
  try {
    Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function getSupportedTimezones(): string[] {
  const base =
    typeof Intl.supportedValuesOf === "function"
      ? [...Intl.supportedValuesOf("timeZone")]
      : ["Asia/Kolkata", "UTC"];

  for (const requiredZone of ["Asia/Kolkata", "UTC"]) {
    if (!base.includes(requiredZone) && isValidIanaTimezone(requiredZone)) {
      base.push(requiredZone);
    }
  }

  return base.sort((a, b) => a.localeCompare(b));
}

export const onboardingSchema = z.object({
  orgName: z
    .string()
    .trim()
    .min(2, { error: "Organization name must be at least 2 characters." })
    .max(120, { error: "Organization name must be at most 120 characters." }),
  orgSlug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, { error: "Organization slug must be at least 2 characters." })
    .max(60, { error: "Organization slug must be at most 60 characters." })
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
      error: "Slug must use lowercase letters, numbers, and single hyphens only.",
    }),
  propertyName: z
    .string()
    .trim()
    .min(2, { error: "Property name must be at least 2 characters." })
    .max(120, { error: "Property name must be at most 120 characters." }),
  propertyCode: z
    .string()
    .trim()
    .toUpperCase()
    .min(2, { error: "Property code must be at least 2 characters." })
    .max(16, { error: "Property code must be at most 16 characters." })
    .regex(/^[A-Z0-9_-]+$/, {
      error: "Property code may contain uppercase letters, numbers, underscores, and hyphens.",
    }),
  timezone: z
    .string()
    .trim()
    .min(1, { error: "Please select a timezone." })
    .refine(isValidIanaTimezone, {
      error: "Please select a valid IANA timezone.",
    }),
  currencyCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, {
      error: "Currency must be a 3-letter ISO code (e.g. INR).",
    }),
});
