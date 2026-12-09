import "server-only";

import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

let adminClient: ReturnType<typeof createClient> | null = null;
let authClient: ReturnType<typeof createRequestAuthClient> = null;

function getSupabaseUrl() {
  return process.env.NEXT_PUBLIC_SUPABASE_URL;
}

function getPublishableKey() {
  return (
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  );
}

function getSecretKey() {
  return (
    process.env.SUPABASE_SECRET_KEY ??
    process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

export function digestSetupMailboxCode(accountId: string, email: string, code: string) {
  const secret = getSecretKey();
  return secret
    ? createHmac("sha256", secret)
      .update("zerona-games/invited-email-code/v1\n")
      .update(JSON.stringify([accountId, email.trim().toLowerCase(), code]))
      .digest("hex")
    : null;
}

export function isServerAuthConfigured() {
  return Boolean(getSupabaseUrl() && getPublishableKey() && getSecretKey());
}

export const RECOVERY_COOKIE = "zmm-recovery-proof";
const RECOVERY_COOKIE_AGE = 60 * 60;
const RECOVERY_STORAGE_KEY = "zmm-recovery";
const verifierKey = `${RECOVERY_STORAGE_KEY}-code-verifier`;

export function recoveryCookieOptions(origin: URL) {
  return {
    httpOnly: true,
    secure: origin.protocol === "https:",
    sameSite: "strict" as const,
    path: "/api/auth/recover",
    maxAge: RECOVERY_COOKIE_AGE,
  };
}

export function createPasswordRecoveryClient(proof?: string) {
  const url = getSupabaseUrl();
  const key = getPublishableKey();
  const secret = getSecretKey();
  if (!url || !key || !secret) return null;

  // Keep the PKCE verifier opaque to the browser. The recovery session itself
  // is never serialized to the cookie, process cache, or response.
  const sealKey = createHmac("sha256", secret)
    .update("zerona-games/recovery-proof/v1")
    .digest();
  const storage = new Map<string, string>();
  if (proof && /^[a-zA-Z0-9_-]{1,512}$/.test(proof)) {
    try {
      const sealed = Buffer.from(proof, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", sealKey, sealed.subarray(0, 12));
      decipher.setAuthTag(sealed.subarray(12, 28));
      const { verifier, expiresAt } = JSON.parse(
        Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString(),
      );
      if (typeof verifier === "string" && expiresAt > Date.now()) {
        storage.set(verifierKey, verifier);
      }
    } catch {
      // Invalid or expired proof: fail closed before contacting Auth.
    }
  }

  const canExchangeCode = storage.has(verifierKey);
  let issuedVerifier: string | undefined;
  const { auth } = createClient(url, key, {
    auth: {
      flowType: "pkce",
      storageKey: RECOVERY_STORAGE_KEY,
      persistSession: true, // Persist into this request-local storage only.
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storage: {
        getItem: (name) => storage.get(name) ?? null,
        setItem(name, value) {
          storage.set(name, value);
          if (name === verifierKey) issuedVerifier = value;
        },
        removeItem(name) { storage.delete(name); },
      },
    },
  });

  return {
    auth,
    canExchangeCode,
    issueProof() {
      if (!issuedVerifier) return null;
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", sealKey, iv);
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify({
          verifier: issuedVerifier,
          expiresAt: Date.now() + RECOVERY_COOKIE_AGE * 1000,
        })),
        cipher.final(),
      ]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
    },
  };
}

export function getSupabaseAdmin() {
  const supabaseUrl = getSupabaseUrl();
  const secretKey = getSecretKey();

  if (!supabaseUrl || !secretKey) return null;

  if (!adminClient) {
    adminClient = createClient(supabaseUrl, secretKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
    });
  }

  return adminClient;
}

export function createRequestAuthClient() {
  const supabaseUrl = getSupabaseUrl();
  const publishableKey = getPublishableKey();

  if (!supabaseUrl || !publishableKey) return null;

  return createClient(supabaseUrl, publishableKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}

export function getServerAuthClient() {
  authClient ??= createRequestAuthClient();

  return authClient;
}

export async function invokeSecretEdgeFunction<T>(
  functionName: string,
  body: Record<string, unknown>,
) {
  const supabaseUrl = getSupabaseUrl();
  const secretKey = getSecretKey();

  if (!supabaseUrl || !secretKey) {
    throw new Error("Server authentication is not configured.");
  }

  const response = await fetch(
    `${supabaseUrl.replace(/\/$/, "")}/functions/v1/${functionName}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: secretKey,
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(240_000),
    },
  );
  const payload = (await response.json()) as T & { error?: string };
  return { response, payload };
}

export async function resolveEmailForIdentifier(identifier: string) {
  const normalizedIdentifier = identifier.trim().toLowerCase();

  // Keep email sign-in available as a quiet migration path for existing users.
  if (normalizedIdentifier.includes("@")) return normalizedIdentifier;

  const admin = getSupabaseAdmin();
  if (!admin) throw new Error("Server authentication is not configured.");

  const { data: profileData, error: profileError } = await admin
    .from("profiles")
    .select("user_id")
    .eq("username", normalizedIdentifier)
    .maybeSingle();

  if (profileError) {
    console.error("[auth] Username lookup failed", {
      code: profileError.code,
      message: profileError.message,
    });
    throw new Error("Username lookup is unavailable.");
  }

  const profile = profileData as { user_id: string } | null;
  if (!profile) return null;

  const { data, error: userError } = await admin.auth.admin.getUserById(
    profile.user_id,
  );

  if (userError) {
    console.error("[auth] Auth user lookup failed", {
      message: userError.message,
    });
    throw new Error("User lookup is unavailable.");
  }

  return data.user?.email?.toLowerCase() ?? null;
}
