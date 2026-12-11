export interface AuthErrorLike {
  status?: number;
  code?: string | null;
  message?: string | null;
}

export function isRateLimitAuthError(error: AuthErrorLike): boolean {
  const code = (error.code ?? "").toLowerCase();
  const msg = error.message ?? "";
  return (
    error.status === 429 ||
    code === "rate_limit" ||
    code === "over_email_send_rate_limit" ||
    code === "over_request_rate_limit" ||
    /rate.?limit|too many/i.test(code) ||
    /rate.?limit|too many/i.test(msg)
  );
}

export function formatAuthEmailError(error: {
  status?: number;
  code?: string;
  message: string;
}): string {
  if (isRateLimitAuthError(error)) {
    return "Too many emails, please wait a few minutes.";
  }
  return error.message;
}

export type CallbackErrorKind = "otp_expired" | "rate_limit" | "auth_error";

export function classifyCallbackError(params: {
  error?: string | null;
  errorCode?: string | null;
  errorDescription?: string | null;
  status?: number;
}): { kind: CallbackErrorKind; message: string } {
  const code = (params.errorCode ?? "").toLowerCase();
  const err = (params.error ?? "").toLowerCase();
  const desc = params.errorDescription ?? "";

  if (
    isRateLimitAuthError({
      status: params.status,
      code: params.errorCode,
      message: desc || params.error,
    })
  ) {
    return {
      kind: "rate_limit",
      message: "Too many emails, please wait a few minutes.",
    };
  }

  if (
    code === "otp_expired" ||
    err === "access_denied" ||
    /otp.?expired|expired|already.?used|invalid/i.test(desc)
  ) {
    return {
      kind: "otp_expired",
      message: "This link expired or was already used",
    };
  }

  return {
    kind: "auth_error",
    message: desc || params.error || "Authentication failed.",
  };
}
