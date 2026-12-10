import { NextResponse } from "next/server";
import {
  getServerAuthClient,
  getSupabaseAdmin,
  isServerAuthConfigured,
} from "@/lib/supabase-server";
import { isCommissionerUser } from "@/lib/commissioner";
import { commissionerMissingCount, loadCommissionerPickSeason, type CommissionerPickEntry } from "@/lib/commissioner-missing-pick-state";

export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const accountSearchLimit = 8;

type CommissionerUser = {
  id: string;
};

type AuthorizationResult =
  | { user: CommissionerUser; response?: never }
  | { user?: never; response: NextResponse };

type BracketRow = CommissionerPickEntry & {
  id: string;
  user_id: string | null;
  created_at: string;
  season_year: number;
  display_name: string;
  is_primary: boolean;
};

type BowlEntryRow = CommissionerPickEntry & {
  id: string;
  user_id: string | null;
  created_at: string;
  display_name: string;
  season_key: string;
  zbowl_seasons: { season_year: number; is_practice: boolean };
};

type PaymentBracket = BracketRow & { seasonLabel?: string };

type ProfileRow = {
  user_id: string;
  username: string;
};

type AccountMatch = { id: string; username: string; email: string | null; rank: number };

function accountMatchRank(value: string, query: string) {
  const normalized = value.toLowerCase();
  if (normalized === query) return 0;
  if (normalized.startsWith(query)) return 1;
  return normalized.includes(query) ? 2 : Infinity;
}

type PaymentRow = {
  bracket_id: string;
  is_paid: boolean;
  amount_cents: number;
  payment_method: string | null;
  note: string | null;
  paid_at: string | null;
  marked_by: string | null;
  updated_at: string;
};

function jsonError(error: string, status: number) {
  return NextResponse.json(
    { error },
    { status, headers: noStoreHeaders },
  );
}

function paymentPool(request: Request) {
  const pool = new URL(request.url).searchParams.get("pool");
  if (pool === "z-bowl") return { pool, brackets: "zbowl_entries", payments: "zbowl_entry_payments" } as const;
  if (pool === null || pool === "zmm") return { pool: "zmm", brackets: "brackets", payments: "bracket_payments" } as const;
  return null;
}

async function authorizeCommissioner(
  request: Request,
): Promise<AuthorizationResult> {
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice(7).trim()
    : "";
  const auth = getServerAuthClient();

  if (!token || !auth) {
    return {
      response: jsonError("Please sign in again.", 401),
    };
  }

  const { data, error } = await auth.auth.getUser(token);
  if (error || !data.user) {
    return {
      response: jsonError("Please sign in again.", 401),
    };
  }

  if (!isCommissionerUser(data.user)) {
    return {
      response: jsonError("Commissioner access is required.", 403),
    };
  }

  return { user: { id: data.user.id } };
}

export async function GET(request: Request) {
  if (!isServerAuthConfigured()) {
    return jsonError("Commissioner tools are temporarily unavailable.", 503);
  }

  const authorization = await authorizeCommissioner(request);
  if (authorization.response) return authorization.response;
  const pool = paymentPool(request);
  if (!pool) return jsonError("Unknown tournament pool.", 400);

  const admin = getSupabaseAdmin();
  if (!admin) {
    return jsonError("Commissioner tools are temporarily unavailable.", 503);
  }

  try {
    const [bracketsResult, profilesResult, paymentsResult, usersResult] =
      await Promise.all([
        pool.pool === "z-bowl"
          ? admin.from(pool.brackets).select("id, user_id, created_at, display_name, season_key, picks, tiebreaker_total, zbowl_seasons!inner(season_year, is_practice)").order("display_name")
          : admin.from(pool.brackets).select("id, user_id, created_at, season_year, display_name, is_primary, picks, tiebreaker_total").order("season_year", { ascending: false }).order("display_name"),
        admin.from("profiles").select("user_id, username"),
        admin
          .from(pool.payments)
          .select(
            "bracket_id, is_paid, amount_cents, payment_method, note, paid_at, marked_by, updated_at",
          ),
        admin.auth.admin.listUsers({ page: 1, perPage: 1000 }),
      ]);

    if (
      bracketsResult.error ||
      profilesResult.error ||
      paymentsResult.error ||
      usersResult.error
    ) {
      console.error("[commissioner] Payment list failed", {
        brackets: bracketsResult.error?.message,
        profiles: profilesResult.error?.message,
        payments: paymentsResult.error?.message,
        users: usersResult.error?.message,
      });
      return jsonError("Payment information could not be loaded.", 500);
    }

    const profiles = new Map(
      (profilesResult.data as ProfileRow[]).map((profile) => [
        profile.user_id,
        profile.username,
      ]),
    );
    const emails = new Map(
      usersResult.data.users.map((user) => [user.id, user.email ?? null]),
    );
    const payments = new Map(
      (paymentsResult.data as PaymentRow[]).map((payment) => [
        payment.bracket_id,
        payment,
      ]),
    );

    const paymentBrackets: PaymentBracket[] = pool.pool === "z-bowl"
      ? (bracketsResult.data as unknown as BowlEntryRow[]).map(({ zbowl_seasons: season, ...entry }) => ({
          ...entry,
          season_year: season.season_year,
          is_primary: false,
          seasonLabel: `${season.season_year}–${String(season.season_year + 1).slice(-2)}${season.is_practice ? " · Practice" : ""}`,
        })).sort((a, b) => b.season_year - a.season_year)
      : bracketsResult.data as BracketRow[];

    const seasonRef = (bracket: PaymentBracket) => pool.pool === "z-bowl" ? bracket.season_key : bracket.season_year;
    const seasonRefs = new Set(paymentBrackets.map(seasonRef));
    const inspections = new Map(await Promise.all([...seasonRefs].map(async (key) => {
      try {
        return [key, await loadCommissionerPickSeason(admin, pool.pool, key)] as const;
      } catch (error) {
        console.warn("[commissioner] Missing-pick totals unavailable for one season", key, error);
        return [key, null] as const;
      }
    })));
    const brackets = paymentBrackets.map((bracket) => {
      const payment = payments.get(bracket.id);
      const inspect = inspections.get(seasonRef(bracket));
      return {
        id: bracket.id,
        accountId: bracket.user_id,
        createdAt: bracket.created_at,
        seasonYear: bracket.season_year,
        seasonLabel: bracket.seasonLabel,
        displayName: bracket.display_name,
        isPrimary: bracket.is_primary,
        isUnassigned: bracket.user_id === null,
        missingPickCount: inspect ? commissionerMissingCount(inspect(bracket)) : null,
        username: bracket.user_id ? profiles.get(bracket.user_id) ?? "unknown" : "unassigned",
        email: bracket.user_id ? emails.get(bracket.user_id) ?? null : null,
        isPaid: payment?.is_paid ?? false,
        amountCents: payment?.amount_cents ?? 1000,
        paymentMethod: payment?.payment_method ?? "",
        note: payment?.note ?? "",
        paidAt: payment?.paid_at ?? null,
        updatedAt: payment?.updated_at ?? null,
      };
    });

    return NextResponse.json(
      { brackets },
      { headers: noStoreHeaders },
    );
  } catch (error) {
    console.error("[commissioner] Payment list request failed", {
      message: error instanceof Error ? error.message : "Unknown error",
    });
    return jsonError("Payment information could not be loaded.", 500);
  }
}

// Account lookup is read-only. Keep the search term out of the URL and never
// send the full Auth user list to the browser.
export async function POST(request: Request) {
  const authorization = await authorizeCommissioner(request);
  if (authorization.response) return authorization.response;
  if (!paymentPool(request)) return jsonError("Unknown tournament pool.", 400);

  const admin = getSupabaseAdmin();
  if (!admin) return jsonError("Commissioner tools are temporarily unavailable.", 503);

  const body: { query?: unknown } | null = await request.json().catch(() => null);
  const input = typeof body?.query === "string" ? body.query.trim().toLowerCase() : "";
  const usernameOnly = input.startsWith("@");
  const query = usernameOnly ? input.slice(1) : input;
  if (query.length < 2 || query.length > 254 || /\s/.test(query)) {
    return jsonError("Enter at least two characters of the email or username.", 400);
  }

  const matches: AccountMatch[] = [];
  const perPage = 100;
  for (let page = 1; ; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) return jsonError("Account search could not be completed. Try again.", 500);
    const users = new Map(data.users.map((user) => [user.id, user.email ?? null]));
    if (users.size === 0) break;

    const profiles = await admin.from("profiles").select("user_id, username").in("user_id", [...users.keys()]);
    if (profiles.error) return jsonError("Account search could not be completed. Try again.", 500);
    for (const profile of profiles.data as ProfileRow[]) {
      if (!profile.username || !users.has(profile.user_id)) continue;
      const email = users.get(profile.user_id) ?? null;
      const rank = Math.min(
        accountMatchRank(profile.username, query),
        usernameOnly ? Infinity : accountMatchRank(email ?? "", query),
      );
      if (Number.isFinite(rank) && !matches.some(({ id }) => id === profile.user_id)) {
        matches.push({ id: profile.user_id, username: profile.username, email, rank });
      }
    }
    matches.sort((a, b) => a.rank - b.rank || a.username.localeCompare(b.username) || a.id.localeCompare(b.id));
    matches.splice(accountSearchLimit);
    if (data.users.length < perPage) break;
  }

  return NextResponse.json({
    accounts: matches.map(({ id, username, email }) => ({ id, username, email })),
  }, { headers: noStoreHeaders });
}

export async function PUT(request: Request) {
  const authorization = await authorizeCommissioner(request);
  if (authorization.response) return authorization.response;

  const pool = paymentPool(request);
  const admin = getSupabaseAdmin();
  if (!pool) return jsonError("Unknown tournament pool.", 400);
  if (!admin) return jsonError("Commissioner tools are temporarily unavailable.", 503);

  const body: { bracketId?: unknown; accountId?: unknown; expectedOwnerId?: unknown; username?: unknown; email?: unknown } | null =
    await request.json().catch(() => null);
  const bracketId = typeof body?.bracketId === "string" ? body.bracketId : "";
  const accountId = typeof body?.accountId === "string" ? body.accountId : "";
  const expectedOwnerId = body?.expectedOwnerId;
  if (!uuidPattern.test(bracketId) || !uuidPattern.test(accountId) ||
      (expectedOwnerId !== null && (typeof expectedOwnerId !== "string" || !uuidPattern.test(expectedOwnerId))) ||
      typeof body?.username !== "string" || !body.username || body.username.length > 64 ||
      (body.email !== null && (typeof body.email !== "string" || body.email.length > 254))) {
    return jsonError("Find the account and confirm the bracket link first.", 400);
  }
  if (expectedOwnerId === accountId) return jsonError("This bracket is already linked to that account.", 409);

  const account = await admin.from("profiles").select("user_id, username").eq("user_id", accountId).maybeSingle();
  if (account.error) return jsonError("The account could not be looked up. Try again.", 500);
  const profile = account.data as ProfileRow | null;
  if (!profile) return jsonError("The account is no longer available.", 409);

  const owner = await admin.auth.admin.getUserById(profile.user_id);
  if (owner.error || !owner.data.user) return jsonError("The account is no longer available.", 409);
  if (profile.username !== body.username || (owner.data.user.email ?? null) !== body.email) {
    return jsonError("The account details changed. Find the account again before linking it.", 409);
  }

  const update = admin.from(pool.brackets)
    .update({ user_id: profile.user_id } as never)
    .eq("id", bracketId);
  const updated = await (expectedOwnerId === null
    ? update.is("user_id", null)
    : update.eq("user_id", expectedOwnerId))
    .select(pool.pool === "zmm" ? "id, is_primary" : "id")
    .maybeSingle();

  if (updated.error?.code === "23505") {
    return jsonError("This account already has a bracket with that name or a bracket was linked at the same time. No changes were made.", 409);
  }
  if (updated.error?.code === "23503") return jsonError("The account is no longer available.", 409);
  if (updated.error) return jsonError("The bracket could not be relinked. Try again.", 500);
  const linked = updated.data as { id: string; is_primary?: boolean } | null;
  if (!linked) return jsonError("This bracket’s linked account changed. Refresh before updating it.", 409);

  return NextResponse.json({
    username: profile.username,
    email: owner.data.user.email ?? null,
    isPrimary: linked.is_primary === true,
  }, { headers: noStoreHeaders });
}

export async function DELETE(request: Request) {
  const authorization = await authorizeCommissioner(request);
  if (authorization.response) return authorization.response;

  const pool = paymentPool(request);
  const admin = getSupabaseAdmin();
  if (!pool) return jsonError("Unknown tournament pool.", 400);
  if (!admin) return jsonError("Commissioner tools are temporarily unavailable.", 503);

  const body: { action?: unknown; bracketId?: unknown; expectedOwnerId?: unknown } | null =
    await request.json().catch(() => null);
  const action = body?.action;
  const bracketId = body?.bracketId;
  const expectedOwnerId = body?.expectedOwnerId;
  if ((action !== "unlink" && action !== "delete-bracket") ||
      typeof bracketId !== "string" || !uuidPattern.test(bracketId) ||
      (expectedOwnerId !== null &&
        (typeof expectedOwnerId !== "string" || !uuidPattern.test(expectedOwnerId))) ||
      (action === "unlink" && expectedOwnerId === null)) {
    return jsonError("Choose a bracket and confirm the action first.", 400);
  }

  const deleting = action === "delete-bracket";
  const table = admin.from(pool.brackets);
  // Only the explicit delete action removes the bracket and its dependent records.
  const change = (deleting ? table.delete() : table.update({ user_id: null } as never)).eq("id", bracketId);
  const { data, error } = await (expectedOwnerId === null
    ? change.is("user_id", null)
    : change.eq("user_id", expectedOwnerId))
    .select("id")
    .maybeSingle();

  if (error) return jsonError(deleting ? "The bracket could not be deleted. Try again." : "The account could not be disconnected. Try again.", 500);
  if (!data) return jsonError("This bracket or its linked account changed. Refresh before continuing.", 409);
  return NextResponse.json(deleting ? { deleted: true } : { unlinked: true }, { headers: noStoreHeaders });
}

export async function PATCH(request: Request) {
  if (!isServerAuthConfigured()) {
    return jsonError("Commissioner tools are temporarily unavailable.", 503);
  }

  const authorization = await authorizeCommissioner(request);
  if (authorization.response) return authorization.response;
  const pool = paymentPool(request);
  if (!pool) return jsonError("Unknown tournament pool.", 400);

  let body: {
    bracketId?: unknown;
    isPaid?: unknown;
    amountCents?: unknown;
    paymentMethod?: unknown;
    note?: unknown;
  };

  try {
    body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonError("Invalid payment update.", 400);
    }
  } catch {
    return jsonError("Invalid payment update.", 400);
  }

  const bracketId =
    typeof body.bracketId === "string" ? body.bracketId.trim() : "";
  const amountCents = body.amountCents;
  const isPaid = body.isPaid;
  const paymentMethod =
    typeof body.paymentMethod === "string"
      ? body.paymentMethod.trim()
      : "";
  const note = typeof body.note === "string" ? body.note.trim() : "";

  if (
    !uuidPattern.test(bracketId) ||
    typeof isPaid !== "boolean" ||
    typeof amountCents !== "number" ||
    !Number.isInteger(amountCents) ||
    amountCents < 0 ||
    amountCents > 10_000_000 ||
    paymentMethod.length > 50 ||
    note.length > 500
  ) {
    return jsonError("Invalid payment update.", 400);
  }

  const admin = getSupabaseAdmin();
  if (!admin) {
    return jsonError("Commissioner tools are temporarily unavailable.", 503);
  }

  try {
    const [bracketResult, existingResult] = await Promise.all([
      admin
        .from(pool.brackets)
        .select("id")
        .eq("id", bracketId)
        .maybeSingle(),
      admin
        .from(pool.payments)
        .select("paid_at")
        .eq("bracket_id", bracketId)
        .maybeSingle(),
    ]);

    if (bracketResult.error || !bracketResult.data) {
      return jsonError("That bracket no longer exists.", 404);
    }
    if (existingResult.error) {
      console.error("[commissioner] Existing payment lookup failed", {
        message: existingResult.error.message,
      });
      return jsonError("Payment information could not be saved.", 500);
    }

    const now = new Date().toISOString();
    const paidAt = isPaid
      ? ((existingResult.data as { paid_at: string | null } | null)?.paid_at ??
        now)
      : null;

    const paymentPayload = {
      bracket_id: bracketId,
      is_paid: isPaid,
      amount_cents: amountCents,
      payment_method: paymentMethod || null,
      note: note || null,
      paid_at: paidAt,
      marked_by: authorization.user.id,
      updated_at: now,
    };

    const { data: savedPaymentData, error } = await admin
      .from(pool.payments)
      .upsert(
        paymentPayload as never,
        { onConflict: "bracket_id" },
      )
      .select(
        "bracket_id, is_paid, amount_cents, payment_method, note, paid_at, updated_at",
      )
      .single();
    const data = savedPaymentData as Omit<PaymentRow, "marked_by"> | null;

    if (error || !data) {
      console.error("[commissioner] Payment update failed", {
        message: error?.message,
      });
      return jsonError("Payment information could not be saved.", 500);
    }

    return NextResponse.json(
      {
        payment: {
          bracketId: data.bracket_id,
          isPaid: data.is_paid,
          amountCents: data.amount_cents,
          paymentMethod: data.payment_method ?? "",
          note: data.note ?? "",
          paidAt: data.paid_at,
          updatedAt: data.updated_at,
        },
      },
      { headers: noStoreHeaders },
    );
  } catch (error) {
    console.error("[commissioner] Payment update request failed", {
      message: error instanceof Error ? error.message : "Unknown error",
    });
    return jsonError("Payment information could not be saved.", 500);
  }
}
