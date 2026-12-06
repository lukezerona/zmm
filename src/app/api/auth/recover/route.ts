import { NextResponse } from "next/server";
import { getServerAuthClient } from "@/lib/supabase-server";

export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const genericResponse = {
  message: "If that account exists, a reset link will be sent.",
};

export async function POST(request: Request) {
  const auth = getServerAuthClient();
  if (!auth) {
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
    const redirectTo = `${new URL(request.url).origin}/reset-password`;
    const { error } = await auth.auth.resetPasswordForEmail(email, {
      redirectTo,
    });
    if (error) {
      console.error("[auth] Recovery email request failed", {
        message: error.message,
      });
    }
  } catch (error) {
    console.error("[auth] Recovery email request failed", {
      message: error instanceof Error ? error.message : "Unknown error",
    });
  }

  // Return the same response for known and unknown addresses.
  return NextResponse.json(genericResponse, { headers: noStoreHeaders });
}
