import { isCommissionerUser } from "@/lib/commissioner";
import { isValidTiebreaker, missingBowlPicks, TIEBREAKER_MATCHUP_ID } from "@/lib/commissioner-missing-picks";
import { commissionerMissingCount, loadCommissionerPickEntry } from "@/lib/commissioner-missing-pick-state";
import { getServerAuthClient, getSupabaseAdmin, isServerAuthConfigured } from "@/lib/supabase-server";
import type { SupabaseClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (data: object, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

async function handle(request: Request, save: boolean) {
  if (!isServerAuthConfigured()) return json({ error: "Commissioner tools are temporarily unavailable." }, 503);
  const token = /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const client = getServerAuthClient();
  const admin: SupabaseClient | null = getSupabaseAdmin();
  if (!token || !client || !admin) return json({ error: "Please sign in again." }, 401);
  const { data: { user }, error } = await client.auth.getUser(token);
  if (error || !user) return json({ error: "Please sign in again." }, 401);
  if (!isCommissionerUser(user)) return json({ error: "Commissioner access is required." }, 403);
  const query = new URL(request.url).searchParams;
  const pool = query.get("pool");
  const entry = query.get("bracketId") ?? "";
  if ((pool !== "zmm" && pool !== "z-bowl") || !uuid.test(entry)) return json({ error: "Choose a valid bracket." }, 400);

  const payload: unknown = save ? await request.json().catch(() => null) : null;
  const values = payload as { matchupId?: unknown; pickId?: unknown; tiebreakerTotal?: unknown } | null;
  const saveTiebreaker = save && values?.matchupId === TIEBREAKER_MATCHUP_ID;
  if (save && !saveTiebreaker && (typeof values?.matchupId !== "string" || typeof values?.pickId !== "string" ||
    values.matchupId.length > 120 || values.pickId.length > 120)) return json({ error: "Choose a game and a team." }, 400);
  if (saveTiebreaker && !isValidTiebreaker(values?.tiebreakerTotal)) return json({ error: "Enter a nonnegative whole number for total points." }, 400);

  try {
    const state = await loadCommissionerPickEntry(admin, pool, entry);
    if (!state) return json({ error: "This bracket was not found." }, 404);
    const tiebreaker = state.tiebreaker ? { startsAt: state.tiebreaker.startsAt } : null;
    const totalMissing = commissionerMissingCount(state);
    const refreshInMs = state.nextStartAt === undefined ? null : Math.max(100, state.nextStartAt - Date.now() + 75);
    if (!save) return json({ games: state.games, note: state.note, missingCount: totalMissing, tiebreaker, refreshInMs });
    if (saveTiebreaker) {
      if (!state.tiebreaker) return json({ error: "The tiebreaker is already filled or no longer available." }, 409);
      const { error } = await admin.rpc("fill_commissioner_tiebreaker", {
        p_pool: pool, p_entry_id: entry, p_total: values?.tiebreakerTotal,
        p_game_id: state.tiebreaker.gameId, p_expected_start: state.tiebreaker.startsAt, p_actor_id: user.id,
      });
      if (error?.code === "23514") return json({ error: "The tiebreaker is already filled or the championship schedule changed." }, 409);
      if (error?.code === "42501") return json({ error: "Commissioner access is required." }, 403);
      if (error) throw error;
      return json({ savedTiebreaker: values?.tiebreakerTotal, games: state.games, missingCount: state.missingCount, tiebreaker: null, refreshInMs });
    }
    const game = state.games.find((game) => game.matchupId === values?.matchupId);
    const pick = game?.options.find((option) => option.id === values?.pickId);
    if (!game || !pick) return json({ error: "That blank pick is no longer available. Refresh the list." }, 409);
    const result = await admin.rpc("fill_commissioner_missing_pick", {
      p_pool: pool,
      p_entry_id: entry,
      p_matchup_key: game.matchupId,
      p_pick_id: pick.id,
      p_game_id: game.gameId,
      p_expected_start: game.startsAt,
      p_expected_picks: state.picks,
      p_actor_id: user.id,
    });
    if (result.error) {
      if (["23514", "40001"].includes(result.error.code)) return json({ error: "That pick could not be saved. The bracket or game changed; refresh the list." }, 409);
      if (result.error.code === "42501") return json({ error: "Commissioner access is required." }, 403);
      throw result.error;
    }
    // The new pick may complete a subsequent matchup immediately.
    const games = state.bowlSchedule
      ? missingBowlPicks(state.bowlSchedule, { ...state.picks, [game.matchupId]: pick.id }, Date.now())
      : state.games.filter(({ matchupId }) => matchupId !== game.matchupId);
    const missingCount = totalMissing === null ? null : Math.max(0, totalMissing - 1);
    return json({ saved: { team: pick.name, game: game.label }, games, missingCount, tiebreaker, refreshInMs });
  } catch (error) {
    console.error("[commissioner missing picks]", error);
    return json({ error: "Could not load or save the missing picks. Try again." }, 500);
  }
}

export function GET(request: Request) { return handle(request, false); }
export function POST(request: Request) { return handle(request, true); }
