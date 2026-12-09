export const minimumPasswordLength = 6;
export const setupUsernamePattern = /^[a-z0-9][a-z0-9_.-]{2,23}$/;
// Match the Email OTP Length configured in production Supabase Auth.
export const setupMailboxCodeLength = 8;

export function isSetupMailboxCode(code: string) {
  return code.length === setupMailboxCodeLength && /^[0-9]+$/.test(code);
}

export function normalizeSetupUsername(value: string) {
  return value.trim().toLowerCase();
}

export function validatePlayerAccount(username: string, password: string, confirmation: string) {
  if (!setupUsernamePattern.test(username)) {
    return "Use 3–24 letters, numbers, periods, dashes, or underscores for your username.";
  }
  if (password.length < minimumPasswordLength || !password.trim()) {
    return `Use a password with at least ${minimumPasswordLength} characters that isn’t blank.`;
  }
  if (password.length > 1024) return "Choose a shorter password.";
  if (password !== confirmation) return "The passwords don’t match.";
  return null;
}
