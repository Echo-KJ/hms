import { z } from "zod";

export const SUPPORTED_CURRENCIES = [
  { code: "INR", label: "INR — Indian Rupee" },
  { code: "USD", label: "USD — US Dollar" },
  { code: "EUR", label: "EUR — Euro" },
  { code: "GBP", label: "GBP — British Pound" },
  { code: "AED", label: "AED — UAE Dirham" },
  { code: "SGD", label: "SGD — Singapore Dollar" },
] as const;

export const SUPPORTED_TIMEZONES = [
  "Asia/Kolkata",
  "UTC",
  "Asia/Dubai",
  "Asia/Riyadh",
  "Asia/Qatar",
  "Asia/Muscat",
  "Asia/Kuwait",
  "Asia/Bahrain",
  "Asia/Colombo",
  "Asia/Kathmandu",
  "Asia/Dhaka",
  "Asia/Karachi",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Kuala_Lumpur",
  "Asia/Jakarta",
  "Asia/Ho_Chi_Minh",
  "Asia/Manila",
  "Asia/Hong_Kong",
  "Asia/Shanghai",
  "Asia/Taipei",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Europe/London",
  "Europe/Dublin",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Amsterdam",
  "Europe/Brussels",
  "Europe/Zurich",
  "Europe/Madrid",
  "Europe/Rome",
  "Europe/Vienna",
  "Europe/Athens",
  "Europe/Istanbul",
  "Europe/Stockholm",
  "Europe/Warsaw",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Anchorage",
  "America/Toronto",
  "America/Vancouver",
  "America/Mexico_City",
  "America/Sao_Paulo",
  "America/Argentina/Buenos_Aires",
  "Africa/Cairo",
  "Africa/Johannesburg",
  "Africa/Nairobi",
  "Africa/Casablanca",
  "Africa/Lagos",
  "Australia/Sydney",
  "Australia/Melbourne",
  "Australia/Brisbane",
  "Australia/Perth",
  "Pacific/Auckland",
  "Pacific/Honolulu",
  "Indian/Maldives",
  "Indian/Mauritius",
] as const;

const SUPPORTED_TIMEZONE_SET = new Set<string>(SUPPORTED_TIMEZONES);

export function isSupportedTimezone(timeZone: string): boolean {
  return SUPPORTED_TIMEZONE_SET.has(timeZone);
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
    .refine(isSupportedTimezone, {
      error: "Please select a supported IANA timezone.",
    }),
  currencyCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, {
      error: "Currency must be a 3-letter ISO code (e.g. INR).",
    }),
});
