/**
 * Escapes SQL LIKE/ILIKE wildcard characters (`\`, `%`, `_`) so user search terms
 * are matched literally without wildcard expansion or raw filter string interpolation.
 */
export function escapeLikeWildcards(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export const GUEST_MOBILE_ERROR_MESSAGE =
  "Enter a 10-digit Indian mobile number starting with 6, 7, 8 or 9, or an international number starting with +";

/**
 * Strips spaces, dashes, and an optional leading 0 (for local numbers).
 * - Accepts 10 Indian digits starting with 6-9 (or 91 + 10 digits, or +91 + 10 digits) -> +91XXXXXXXXXX
 * - Accepts other countries ONLY with a leading + and 8 to 15 digits (never +91 with wrong length)
 * - Rejects letters, invalid characters, and wrong lengths by returning null.
 */
export function parseAndNormalizeGuestMobile(input: string): {
  normalized: string;
  isIndian: boolean;
  lookupDigits: string;
} | null {
  const compacted = input.trim().replace(/[\s-]+/g, "");
  if (!compacted || !/^\+?[0-9]+$/.test(compacted)) {
    return null;
  }

  if (compacted.startsWith("+")) {
    if (compacted.startsWith("+91")) {
      const national = compacted.slice(3);
      if (!/^[6-9][0-9]{9}$/.test(national)) {
        return null;
      }
      return {
        normalized: `+91${national}`,
        isIndian: true,
        lookupDigits: national,
      };
    }

    const intlDigits = compacted.slice(1);
    if (!/^[1-9][0-9]{7,14}$/.test(intlDigits)) {
      return null;
    }
    return {
      normalized: `+${intlDigits}`,
      isIndian: false,
      lookupDigits: intlDigits,
    };
  }

  const strippedZero = compacted.startsWith("0")
    ? compacted.slice(1)
    : compacted;

  if (/^[6-9][0-9]{9}$/.test(strippedZero)) {
    return {
      normalized: `+91${strippedZero}`,
      isIndian: true,
      lookupDigits: strippedZero,
    };
  }

  const match91 = /^91([6-9][0-9]{9})$/.exec(strippedZero);
  if (match91) {
    const national = match91[1];
    return {
      normalized: `+91${national}`,
      isIndian: true,
      lookupDigits: national,
    };
  }

  return null;
}

/**
 * Normalizes a full guest mobile input using `parseAndNormalizeGuestMobile` and
 * builds search variants + safe digit extraction for parameterized lookup.
 */
export function normalizeIndianMobile(input: string): {
  normalized: string;
  isValid: boolean;
  lookupVariants: string[];
  digitsOnly: string;
} {
  const trimmed = input.trim();
  const parsed = parseAndNormalizeGuestMobile(trimmed);

  if (parsed) {
    if (parsed.isIndian) {
      const ten = parsed.lookupDigits;
      return {
        normalized: parsed.normalized,
        isValid: true,
        lookupVariants: Array.from(
          new Set([parsed.normalized, ten, `91${ten}`, `0${ten}`])
        ),
        digitsOnly: ten,
      };
    }
    return {
      normalized: parsed.normalized,
      isValid: true,
      lookupVariants: [parsed.normalized],
      digitsOnly: parsed.lookupDigits,
    };
  }

  const collapsed = trimmed.replace(/\s+/g, " ");
  const digitsOnly = trimmed.replace(/\D/g, "");
  return {
    normalized: collapsed,
    isValid: false,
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
