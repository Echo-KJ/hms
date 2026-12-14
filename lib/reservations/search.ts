/**
 * Escapes SQL LIKE/ILIKE wildcard characters (`\`, `%`, `_`) so user search terms
 * are matched literally without wildcard expansion or raw filter string interpolation.
 */
export function escapeLikeWildcards(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Strips whitespace/punctuation and normalizes 10-digit Indian mobile numbers (and 91/+91 variants)
 * into `+91XXXXXXXXXX`. Non-10-digit international formats are returned cleanly trimmed.
 */
export function normalizeIndianMobile(input: string): {
  normalized: string;
  lookupVariants: string[];
  digitsOnly: string;
} {
  const trimmed = input.trim();
  const digitsOnly = trimmed.replace(/\D/g, "");

  let tenDigits: string | null = null;
  if (digitsOnly.length === 10) {
    tenDigits = digitsOnly;
  } else if (digitsOnly.length === 11 && digitsOnly.startsWith("0")) {
    tenDigits = digitsOnly.slice(1);
  } else if (digitsOnly.length === 12 && digitsOnly.startsWith("91")) {
    tenDigits = digitsOnly.slice(2);
  }

  if (tenDigits && tenDigits.length === 10) {
    const plus91 = `+91${tenDigits}`;
    return {
      normalized: plus91,
      lookupVariants: Array.from(
        new Set([plus91, tenDigits, `91${tenDigits}`, `0${tenDigits}`])
      ),
      digitsOnly,
    };
  }

  const collapsed = trimmed.replace(/\s+/g, " ");
  return {
    normalized: collapsed,
    lookupVariants: collapsed ? [collapsed] : [],
    digitsOnly,
  };
}

/**
 * Prepares safe, parameterized search tokens for reservation listing (code, guest name, mobile).
 * Never returns a raw PostgREST `.or()` filter expression string.
 */
export function buildReservationSearchPlan(rawQuery: string | null | undefined): {
  trimmed: string;
  codeLikePattern: string | null;
  nameLikePattern: string | null;
  mobileLikePattern: string | null;
  mobileVariants: string[];
} {
  const trimmed = (rawQuery ?? "").trim().slice(0, 80);
  if (!trimmed) {
    return {
      trimmed: "",
      codeLikePattern: null,
      nameLikePattern: null,
      mobileLikePattern: null,
      mobileVariants: [],
    };
  }

  const upperClean = trimmed.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const codeLikePattern =
    upperClean.length >= 2 && upperClean.length <= 8
      ? `%${escapeLikeWildcards(upperClean)}%`
      : null;

  const nameLikePattern = `%${escapeLikeWildcards(trimmed)}%`;

  const mobileNorm = normalizeIndianMobile(trimmed);
  const mobileLikePattern =
    mobileNorm.digitsOnly.length >= 3
      ? `%${escapeLikeWildcards(mobileNorm.digitsOnly)}%`
      : null;

  return {
    trimmed,
    codeLikePattern,
    nameLikePattern,
    mobileLikePattern,
    mobileVariants: mobileNorm.lookupVariants,
  };
}
