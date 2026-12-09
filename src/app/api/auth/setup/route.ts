import { createRequestAuthClient, digestSetupMailboxCode, getSupabaseAdmin } from "@/lib/supabase-server";
import { isSetupMailboxCode, normalizeSetupUsername, setupMailboxCodeLength, validatePlayerAccount } from "@/lib/player-account-setup";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };
const setupUnavailable = "We couldn’t finish setting up your account. Please try again.";
const invalidSession = "Open your invitation or request a new setup link.";
const taken = "That username is already taken. Choose another one. Nothing was saved.";
const invalidCode = "That verification code is incorrect, expired, or has too many attempts. Use the latest code or request a new one.";

function respond(body: { ok: true } | { error: string; code?: string }, status = 200) {
  return Response.json(body, { status, headers: noStore });
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    return respond({ error: "Invalid request." }, 403);
  }

  const token = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (!token) return respond({ error: invalidSession }, 401);

  const auth = createRequestAuthClient();
  const admin = getSupabaseAdmin();
  if (!auth || !admin) return respond({ error: setupUnavailable }, 503);

  const body = await request.json().catch(() => null);
  const username = normalizeSetupUsername(typeof body?.username === "string" ? body.username : "");
  const password = typeof body?.password === "string" ? body.password : "";
  const confirmation = typeof body?.confirmation === "string" ? body.confirmation : "";
  const validation = validatePlayerAccount(username, password, confirmation);
  if (validation) return respond({ error: validation }, 400);
  const mailboxCode = typeof body?.mailboxCode === "string" ? body.mailboxCode.trim() : "";
  if (!isSetupMailboxCode(mailboxCode)) {
    return respond({ error: `Enter the ${setupMailboxCodeLength}-digit code sent to the email address on your invitation.` }, 400);
  }

  try {
    const session = await auth.auth.getUser(token);
    const user = session.data.user;
    if (session.error || !user?.email || !user.invited_at || !user.email_confirmed_at) {
      return respond({ error: invalidSession }, 401);
    }

    const profile = await admin.from("profiles").select("user_id").eq("user_id", user.id).maybeSingle();
    if (profile.error) return respond({ error: setupUnavailable }, 503);
    if (profile.data) {
      return respond({ error: "This account is already set up. Sign in to continue.", code: "setup_complete" }, 409);
    }

    const pending = digestSetupMailboxCode(user.id, user.email, `smtp-pending:${token}`);
    const digest = digestSetupMailboxCode(user.id, user.email, `smtp-verified:${token}:${mailboxCode}`);
    if (!pending || !digest) return respond({ error: setupUnavailable }, 503);
    const proofDetails = {
      candidate_user: user.id, candidate_email: user.email, pending_digest: pending, proof_digest: digest,
    };
    const attempt = await admin.rpc("advance_player_setup_smtp_code", {
      ...proofDetails, verified_issued_at: null,
    } as never);
    if (attempt.error) return respond({ error: setupUnavailable }, 503);
    const attemptState: unknown = attempt.data;
    if (typeof attemptState !== "string" || attemptState === "invalid") {
      return respond({ error: invalidCode }, 400);
    }
    if (attemptState !== "verified") {
      const proof = await auth.auth.verifyOtp({ type: "email", email: user.email, token: mailboxCode });
      if (proof.error || proof.data.user?.id !== user.id || proof.data.user?.email !== user.email) {
        return respond({ error: invalidCode }, 400);
      }
      // The OTP Auth session stays in this request. The verified proof is
      // consumed transactionally with the username and password instead.
      const marked = await admin.rpc("advance_player_setup_smtp_code", {
        ...proofDetails, verified_issued_at: attemptState,
      } as never);
      if (marked.error) return respond({ error: setupUnavailable }, 503);
      const markedState: unknown = marked.data;
      if (markedState !== "verified") return respond({ error: invalidCode }, 400);
    }

    // Auth updates these attributes in one transaction. The database trigger
    // consumes the code and creates the profile in that transaction.
    const { error } = await admin.auth.admin.updateUserById(user.id, {
      password,
      app_metadata: { zerona_setup_username: username, zerona_setup_mailbox_proof: digest },
    });
    if (!error) return respond({ ok: true });

    if (error.code === "weak_password" || error.code === "validation_failed") {
      return respond({ error: "That password wasn’t accepted. Choose a different password. Nothing was saved." }, 400);
    }

    // Supabase may wrap SQL uniqueness errors in a generic Auth error.
    // Check the resulting profile and username rather than expose SQL details.
    const [own, existing] = await Promise.all([
      admin.from("profiles").select("user_id").eq("user_id", user.id).maybeSingle(),
      admin.from("profiles").select("user_id").eq("username", username).maybeSingle(),
    ]);
    if (own.data) {
      return respond({ error: "This account is already set up. Sign in to continue.", code: "setup_complete" }, 409);
    }
    if (existing.data) return respond({ error: taken }, 409);
    console.error("[auth] Account setup could not complete", { code: error.code });
    return respond({ error: setupUnavailable }, 503);
  } catch {
    return respond({ error: setupUnavailable }, 503);
  }
}
