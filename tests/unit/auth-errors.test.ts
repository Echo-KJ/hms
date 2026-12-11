import { describe, expect, it } from "vitest";
import { classifyCallbackError, formatAuthEmailError } from "@/lib/auth/errors";

describe("Auth callback and rate-limit error mapping", () => {
  it("maps otp_expired and access_denied to expired-link message", () => {
    expect(
      classifyCallbackError({
        error: "access_denied",
        errorCode: "otp_expired",
        errorDescription: "Email link is invalid or has expired",
      })
    ).toEqual({
      kind: "otp_expired",
      message: "This link expired or was already used",
    });

    expect(
      classifyCallbackError({
        error: "access_denied",
      })
    ).toEqual({
      kind: "otp_expired",
      message: "This link expired or was already used",
    });
  });

  it("maps rate-limit errors cleanly", () => {
    expect(
      classifyCallbackError({
        errorCode: "over_email_send_rate_limit",
        errorDescription: "Email rate limit exceeded",
      })
    ).toEqual({
      kind: "rate_limit",
      message: "Too many emails, please wait a few minutes.",
    });

    expect(
      classifyCallbackError({
        errorCode: "rate_limit",
      })
    ).toEqual({
      kind: "rate_limit",
      message: "Too many emails, please wait a few minutes.",
    });

    expect(
      formatAuthEmailError({
        status: 429,
        code: "over_email_send_rate_limit",
        message: "For security purposes, you can only request this after 60 seconds.",
      })
    ).toBe("Too many emails, please wait a few minutes.");
  });
});
