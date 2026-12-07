export const MIN_RECOVERY_PASSWORD_LENGTH = 6;
export const MAX_RECOVERY_PASSWORD_LENGTH = 1024;
export const RECOVERY_LINK_REQUIRED =
  "Request a new password reset link from sign-in, then open it in the same browser.";

export function isValidRecoveryPassword(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= MIN_RECOVERY_PASSWORD_LENGTH &&
    value.length <= MAX_RECOVERY_PASSWORD_LENGTH &&
    value.trim().length > 0
  );
}

export function isRecoveryCode(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{16,256}$/.test(value);
}
