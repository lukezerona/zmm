import { getServerAuthClient, getSupabaseAdmin } from "@/lib/supabase-server";

export const runtime = "nodejs";

const generic =
  "If that email has an unfinished invitation, we’ll send a fresh setup link. Check your inbox and spam folder.";
const noStore = { "Cache-Control": "no-store" };

function reply() {
  return Response.json({ message: generic }, { headers: noStore });
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  if (origin && url.origin !== origin) return reply();

  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply();

  const admin = getSupabaseAdmin();
  const auth = getServerAuthClient();
  if (!admin || !auth) return reply();

  try {
    const { data: eligible, error } = await admin.rpc("can_resume_invited_player_setup", {
      candidate_email: email,
    } as never);
    if (error) {
      console.error("[auth] Could not check setup-link eligibility", { code: error.code });
      return reply();
    }
    if (eligible !== true) return reply();

    // Do not build links from an arbitrary Host header. Local development is
    // allowed on the known Dev origin; public links use the canonical website.
    const allowedOrigin = url.origin === "http://localhost:3000"
      ? url.origin
      : "https://zeronagames.vercel.app";
    const { error: sendError } = await auth.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: false,
        emailRedirectTo: new URL("/accept-invite", allowedOrigin).href,
      },
    });
    if (sendError) console.error("[auth] Could not send a setup link", { code: sendError.code });
  } catch {
    console.error("[auth] Could not request a setup link");
  }
  return reply();
}
