import { type NextRequest, NextResponse } from "next/server";
import { isRecoveryCode, isValidRecoveryPassword, RECOVERY_LINK_REQUIRED } from "@/lib/password-recovery";
import { createPasswordRecoveryClient, RECOVERY_COOKIE, recoveryCookieOptions } from "@/lib/supabase-server";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const origin = new URL(request.url);
  let usedProof = false;

  function respond(status: number, error?: string) {
    const response = NextResponse.json(error ? { error } : { ok: true }, {
      status,
      headers: { "Cache-Control": "no-store" },
    });
    if (usedProof) {
      response.cookies.set(RECOVERY_COOKIE, "", { ...recoveryCookieOptions(origin), maxAge: 0 });
    }
    return response;
  }

  if (request.headers.get("origin") !== origin.origin) return respond(403, RECOVERY_LINK_REQUIRED);
  const proof = request.cookies.get(RECOVERY_COOKIE)?.value;
  if (!proof) return respond(400, RECOVERY_LINK_REQUIRED);

  let body: { code?: unknown; password?: unknown } | null;
  try {
    body = await request.json();
  } catch {
    return respond(400, RECOVERY_LINK_REQUIRED);
  }
  if (!isRecoveryCode(body?.code)) return respond(400, RECOVERY_LINK_REQUIRED);
  if (!isValidRecoveryPassword(body?.password)) {
    return respond(400, "Enter a new password that is at least 6 characters and isn't blank.");
  }

  const recovery = createPasswordRecoveryClient(proof);
  if (!recovery?.canExchangeCode) return respond(400, RECOVERY_LINK_REQUIRED);

  try {
    const { data, error } = await recovery.auth.exchangeCodeForSession(body.code);
    if (error || !data.session) return respond(400, RECOVERY_LINK_REQUIRED);
    usedProof = true;

    // The sealed verifier was generated only by resetPasswordForEmail.
    // Reject an unexpected redirect type when the SDK exposes it.
    if ("redirectType" in data && data.redirectType !== "recovery") {
      return respond(400, RECOVERY_LINK_REQUIRED);
    }
    const update = await recovery.auth.updateUser({ password: body.password });
    if (update.error) {
      return respond(400, update.error.code === "same_password"
        ? `Choose a password different from your current one. ${RECOVERY_LINK_REQUIRED}`
        : `We couldn't update your password. ${RECOVERY_LINK_REQUIRED}`);
    }

    return respond(200);
  } catch {
    return respond(500, `We couldn't finish the password reset. ${RECOVERY_LINK_REQUIRED}`);
  } finally {
    if (usedProof) {
      try {
        // End the isolated session; don't affect sign-ins on other devices here.
        const { error } = await recovery.auth.signOut({ scope: "local" });
        if (error) console.error("[auth] Recovery session cleanup failed", { code: error.code });
      } catch {
        console.error("[auth] Recovery session cleanup failed");
      }
    }
  }
}
