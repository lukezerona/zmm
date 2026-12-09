import { createRequestAuthClient, digestSetupMailboxCode, getSupabaseAdmin } from "@/lib/supabase-server";

export const runtime = "nodejs";

const unavailable = "We couldn’t send a verification code. Try again in a minute.";

function respond(body: { ok: true } | { error: string }, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    return respond({ error: "Invalid request." }, 403);
  }
  const token = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (!token) return respond({ error: "Open your invitation or request a new setup link." }, 401);

  const auth = createRequestAuthClient();
  const admin = getSupabaseAdmin();
  if (!auth || !admin) return respond({ error: unavailable }, 503);

  try {
    const session = await auth.auth.getUser(token);
    const user = session.data.user;
    if (session.error || !user?.email || !user.invited_at || !user.email_confirmed_at) {
      return respond({ error: "Open your invitation or request a new setup link." }, 401);
    }

    const digest = digestSetupMailboxCode(user.id, user.email, `smtp-pending:${token}`);
    if (!digest) return respond({ error: unavailable }, 503);

    // A service-only database function checks identity, eligibility and the
    // resend limits before a message can be sent from any app instance.
    const { data, error } = await admin.rpc("issue_player_setup_mailbox_code", {
      candidate_user: user.id, candidate_email: user.email, candidate_digest: digest,
    } as never);
    if (error) return respond({ error: unavailable }, 503);
    if (data === "rate_limited") {
      return respond({ error: "Too many code requests. Use the most recent code you received or wait before trying again." }, 429);
    }
    if (data !== "issued") {
      return respond({ error: "This invitation is no longer available for account setup." }, 409);
    }

    const allowedOrigin = new URL(request.url).origin === "http://localhost:3000"
      ? "http://localhost:3000"
      : "https://zeronagames.vercel.app";
    const { error: sendError } = await auth.auth.signInWithOtp({
      email: user.email,
      options: {
        shouldCreateUser: false,
        emailRedirectTo: new URL("/accept-invite?setup-code=1", allowedOrigin).href,
      },
    });
    if (!sendError) return respond({ ok: true });
    console.error("[auth] Could not send the setup code via Supabase Auth", { code: sendError.code });
    if (sendError.status === 429) {
      return respond({ error: "Wait a minute before requesting another code." }, 429);
    }
    return respond({ error: unavailable }, 503);
  } catch {
    return respond({ error: unavailable }, 503);
  }
}
