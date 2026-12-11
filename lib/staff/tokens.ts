import crypto from "node:crypto";

export const INVITE_TOKEN_REGEX = /^[A-Za-z0-9_-]{43}$/;
export const INVITE_EXPIRY_DAYS = 7;

export function hashInviteToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function generateInviteToken(): {
  rawToken: string;
  tokenHash: string;
} {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  return {
    rawToken,
    tokenHash: hashInviteToken(rawToken),
  };
}

export function computeInviteExpiryIso(now: Date = new Date()): string {
  return new Date(now.getTime() + INVITE_EXPIRY_DAYS * 86_400_000).toISOString();
}
