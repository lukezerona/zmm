import { NextResponse } from "next/server";
import {
  createPasswordRecoveryClient,
  RECOVERY_COOKIE,
  recoveryCookieOptions,
} from "@/lib/supabase-server";

export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const genericResponse = {
  message: "If that account exists, a reset link will be sent.",
};

export async function POST(request: Request) {
  const origin = new URL(request.url);
  if (request.headers.has("origin") && request.headers.get("origin") !== origin.origin) {
    return NextResponse.json(genericResponse, { headers: noStoreHeaders });
  }

  const recovery = createPasswordRecoveryClient();
  if (!recovery) {
    return NextResponse.json(
      { error: "Password recovery is temporarily unavailable." },
      { status: 503, headers: noStoreHeaders },
    );
  }

  let body: { email?: unknown } | null;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(genericResponse, { headers: noStoreHeaders });
  }

  const email =
    typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";

  if (email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email)) {
    return NextResponse.json(genericResponse, { headers: noStoreHeaders });
  }

  try {
    const redirectTo = new URL("/reset-password", origin).href;
    const { error } = await recovery.auth.resetPasswordForEmail(email, {
      redirectTo,
    });
    if (error) {
      console.error("[auth] Recovery email request failed", {
        code: error.code,
      });
    }
  } catch (error) {
    console.error("[auth] Recovery email request failed", {
      name: error instanceof Error ? error.name : undefined,
    });
  }

  // Return the same response for known and unknown addresses.
  const response = NextResponse.json(genericResponse, { headers: noStoreHeaders });
  const proof = recovery.issueProof();
  if (proof) response.cookies.set(RECOVERY_COOKIE, proof, recoveryCookieOptions(origin));
  return response;
}
