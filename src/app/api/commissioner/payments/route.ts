import { NextResponse } from "next/server";
import {
  getServerAuthClient,
  getSupabaseAdmin,
  isServerAuthConfigured,
} from "@/lib/supabase-server";
import { isCommissionerUser } from "@/lib/commissioner";

export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type CommissionerUser = {
  id: string;
};

type AuthorizationResult =
  | { user: CommissionerUser; response?: never }
  | { user?: never; response: NextResponse };

type BracketRow = {
  id: string;
  user_id: string | null;
  season_year: number;
  display_name: string;
  is_primary: boolean;
};

type BowlEntryRow = {
  id: string;
  user_id: string | null;
  display_name: string;
  zbowl_seasons: { season_year: number; is_practice: boolean };
};

type PaymentBracket = BracketRow & { seasonLabel?: string };

type ProfileRow = {
  user_id: string;
  username: string;
};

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
          ? admin.from(pool.brackets).select("id, user_id, display_name, zbowl_seasons!inner(season_year, is_practice)").order("display_name")
          : admin.from(pool.brackets).select("id, user_id, season_year, display_name, is_primary").order("season_year", { ascending: false }).order("display_name"),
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

    const brackets = paymentBrackets.map((bracket) => {
      const payment = payments.get(bracket.id);
      return {
        id: bracket.id,
        seasonYear: bracket.season_year,
        seasonLabel: bracket.seasonLabel,
        displayName: bracket.display_name,
        isPrimary: bracket.is_primary,
        isUnassigned: bracket.user_id === null,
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

export async function PUT(request: Request) {
  const authorization = await authorizeCommissioner(request);
  if (authorization.response) return authorization.response;

  const pool = paymentPool(request);
  const admin = getSupabaseAdmin();
  if (!pool) return jsonError("Unknown tournament pool.", 400);
  if (!admin) return jsonError("Commissioner tools are temporarily unavailable.", 503);

  const body: { bracketId?: unknown; username?: unknown } = await request.json().catch(() => null);
  const bracketId = typeof body?.bracketId === "string" ? body.bracketId : "";
  const username = typeof body?.username === "string" ? body.username.trim().replace(/^@/, "").toLowerCase() : "";
  if (!uuidPattern.test(bracketId) || !username || username.length > 64) {
    return jsonError("Enter the account username and choose a saved bracket.", 400);
  }

  const account = await admin.from("profiles").select("user_id, username").eq("username", username).maybeSingle();
  if (account.error) return jsonError("The account could not be looked up. Try again.", 500);
  const profile = account.data as ProfileRow | null;
  if (!profile) return jsonError("No completed account matches that username.", 404);

  const owner = await admin.auth.admin.getUserById(profile.user_id);
  if (owner.error || !owner.data.user) return jsonError("The account is no longer available.", 409);

  const updated = await admin.from(pool.brackets)
    .update({ user_id: profile.user_id } as never)
    .eq("id", bracketId)
    .is("user_id", null)
    .select(pool.pool === "zmm" ? "id, is_primary" : "id")
    .maybeSingle();

  if (updated.error?.code === "23505") {
    return jsonError("This account already has a bracket with that name or a bracket was linked at the same time. No changes were made.", 409);
  }
  if (updated.error?.code === "23503") return jsonError("The account is no longer available.", 409);
  if (updated.error) return jsonError("The bracket could not be relinked. Try again.", 500);
  const linked = updated.data as { id: string; is_primary?: boolean } | null;
  if (!linked) return jsonError("This bracket is no longer available to relink.", 409);

  return NextResponse.json({
    username: profile.username,
    email: owner.data.user.email ?? null,
    isPrimary: linked.is_primary === true,
  }, { headers: noStoreHeaders });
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
