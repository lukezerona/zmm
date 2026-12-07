import { createClient } from "@supabase/supabase-js";
import { RETURN_TO_SIGN_IN_SESSION_KEY } from "./auth-navigation";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

// Keep the SDK's existing storage key so ordinary sign-ins survive upgrades.
const storageKey = supabaseUrl
  ? `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`
  : undefined;

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!, {
      auth: {
        persistSession: true,
        storageKey,
        autoRefreshToken: true,
        // Never adopt a legacy recovery session, but leave invitations alone.
        detectSessionInUrl: (url, params) =>
          !/^\/reset-password\/?$/.test(url.pathname) &&
          params.type !== "recovery" &&
          Boolean(params.access_token || params.error || params.error_description || params.error_code),
      },
    })
  : null;

export async function requireFreshSignInAfterRecovery() {
  try {
    await supabase?.auth.signOut({ scope: "local" });
  } catch {
    // The password was already updated. Still discard this browser's saved session.
  } finally {
    try {
      if (storageKey) window.localStorage.removeItem(storageKey);
    } catch {
      // A full navigation drops memory-only sessions when storage is unavailable.
    }
    try {
      window.sessionStorage.setItem(RETURN_TO_SIGN_IN_SESSION_KEY, "true");
    } catch {
      // Local session removal remains in effect if session storage is unavailable.
    }
  }
}
