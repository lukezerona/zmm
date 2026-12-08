import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { automaticScoreboardDays, buildSchedule, dayRange, easternDay, fetchScoreboards, mapLimited, scoreboardChanges, type Game } from "./scoreboard.ts";
import { buildOfficialCfpMap, discoveryScoreboardDays, discoverySeason, loadOfficialBracket } from "./discovery.ts";
import { maybeAlertBowlSync } from "./email-alert.ts";

const response = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const cleanKey = (value: unknown) => typeof value === "string" && /^[a-z0-9-]{1,64}$/.test(value) ? value : "";

const handler = {
  fetch: withSupabase({ auth: ["secret"] }, async (request, context) => {
    if (request.method !== "POST") return response({ error: "Use POST." }, 405);
    const admin = context.supabaseAdmin;
    const input = await request.json().catch(() => null);
    if (!input || typeof input !== "object" || Array.isArray(input)) return response({ error: "Invalid JSON request." }, 400);
    const mode = input.mode ?? "auto";
    if (!["load", "sync", "auto", "discover"].includes(mode)) return response({ error: "Unknown mode." }, 400);
    let activeKey = cleanKey(input.seasonKey);

    async function readGames(key: string): Promise<Game[]> {
      const result = await admin.from("zbowl_games").select("*").eq("season_key", key);
      if (result.error) throw result.error;
      return result.data as Game[];
    }

    async function loadDay(day: string): Promise<unknown> {
      const { data, error } = await admin.rpc("fetch_zbowl_espn_scoreboard", { p_day: day });
      if (error) throw new Error(error.message);
      return data;
    }

    async function refresh(games: Game[], days: string[]) {
      const events = await fetchScoreboards(days, loadDay);
      const changes = scoreboardChanges(games, events);
      const counts = await mapLimited(changes, 6, async ({ game, values }) => {
        const result = await admin.from("zbowl_games").update(values)
          .eq("season_key", game.season_key).eq("game_key", game.game_key).eq("status", game.status)
          .select("game_key");
        if (result.error) throw result.error;
        return result.data.length;
      });
      return { days: days.length, matched: games.filter((game) => game.espn_event_id && events.has(game.espn_event_id)).length,
        updated: counts.reduce((sum, count) => sum + count, 0) };
    }

    try {
      if (mode === "discover") {
        const now = new Date();
        const year = discoverySeason(now);
        if (year === null) return response({ mode, state: "offseason" });
        const existing = await admin.from("zbowl_seasons").select("season_key")
          .eq("season_year", year).eq("published", true).eq("is_practice", false).limit(1);
        if (existing.error) throw existing.error;
        if (existing.data.length) return response({ mode, year, state: "already-published" });

        const official = await loadOfficialBracket(year);
        if (!official) return response({ mode, year, state: "waiting-for-cfp-bracket" });
        const seasonKey = `${year}-espn`;
        activeKey = seasonKey;
        const feed = await fetchScoreboards(discoveryScoreboardDays(year), loadDay);
        const events = new Map([...feed].filter(([, event]) => event.seasonYear === year));
        let schedule: Game[];
        try {
          schedule = buildSchedule(seasonKey, buildOfficialCfpMap(seasonKey, official, events), events);
        } catch (err) {
          return response({ mode, year, state: "waiting-for-confirmed-schedule", reason: (err as Error).message });
        }
        const rows = schedule.map((game) => ({ ...game, status: events.get(game.espn_event_id!)?.status ?? "scheduled" }));
        const upcoming = rows.filter((game) => game.status !== "canceled");
        const deadline = new Date(Math.min(...upcoming.map((game) => Date.parse(game.kickoff_at))));
        if (!upcoming.length || deadline <= now || upcoming.some((game) => game.status !== "scheduled")) {
          return response({ mode, year, state: "too-late-to-open" });
        }
        const summary = { mode, year, seasonKey, deadline: deadline.toISOString(),
          bowls: rows.filter((game) => game.round_number === 0).length,
          playoff: rows.filter((game) => game.round_number > 0).length };
        if (input.dryRun === true) return response({ ...summary, state: "ready", dryRun: true });
        const published = await admin.rpc("publish_discovered_zbowl_season", { p_year: year, p_games: rows });
        if (published.error) throw published.error;
        return response({ ...summary, state: published.data });
      }

      if (mode === "auto") {
        const now = new Date();
        const active = await admin.rpc("get_zbowl_espn_season", { p_now: now.toISOString() });
        if (active.error) throw active.error;
        if (!active.data) return response({ mode, state: "offseason", days: 0, matched: 0, updated: 0 });
        activeKey = active.data;
        const games = await readGames(active.data);
        const days = automaticScoreboardDays(games, now);
        if (!days.length) return response({ mode, state: "no-games-today", season: active.data, days: 0, matched: 0, updated: 0 });
        return response({ mode, state: "in-season", season: active.data, ...await refresh(games, days) });
      }

      const key = cleanKey(input.seasonKey);
      if (!key) return response({ error: "A valid seasonKey is required." }, 400);
      const season = await admin.from("zbowl_seasons").select("season_key,season_year,published,is_practice").eq("season_key", key).maybeSingle();
      if (season.error) throw season.error;
      if (!season.data || season.data.is_practice) return response({ error: "An ESPN season is required; practice replays are protected." }, 409);

      if (mode === "sync") {
        const games = await readGames(key);
        const days = [...new Set(games.map((game) => easternDay(new Date(game.kickoff_at))))];
        return response({ mode, season: key, ...await refresh(games, days) });
      }

      if (season.data.published) return response({ error: "Unpublish the season before importing its schedule." }, 409);
      const sourceKey = cleanKey(input.templateSeasonKey) || key;
      if (cleanKey(input.templateSeasonKey) && sourceKey !== key) {
        const source = await admin.from("zbowl_seasons").select("season_year").eq("season_key", sourceKey).maybeSingle();
        if (source.error) throw source.error;
        if (source.data?.season_year !== season.data.season_year) return response({ error: "The CFP map must be for the same season." }, 409);
      }
      let days: string[];
      try { days = dayRange(input.startDate ?? "", input.endDate ?? ""); }
      catch { return response({ error: "Provide an inclusive range of 1–45 calendar days in YYYYMMDD format." }, 400); }
      const count = await admin.from("zbowl_entries").select("id", { count: "exact", head: true }).eq("season_key", key);
      if (count.error) throw count.error;
      if (count.count !== 0) return response({ error: "This season has entries. Use score sync instead." }, 409);
      const [template, existing, events] = await Promise.all([readGames(sourceKey), sourceKey === key ? Promise.resolve([]) : readGames(key), fetchScoreboards(days, loadDay)]);
      const games = buildSchedule(key, template, events);
      const results = scoreboardChanges(games, events);
      const changes = new Map(results.map(({ game, values }) => [game.game_key, values]));
      const rows = games.map((game) => ({ ...game, ...changes.get(game.game_key) }));
      const retained = new Set(rows.map((game) => game.game_key));
      if ((sourceKey === key ? template : existing).some((game) => !retained.has(game.game_key))) return response({ error: "Import omitted games already in this season. No writes were made." }, 409);
      const unscored = rows.filter((game) => game.espn_event_id && events.get(game.espn_event_id)?.status === "final" && game.status !== "final");
      if (unscored.length) return response({ error: "Final scores could not be matched to the bracket.", games: unscored.map((game) => game.game_key) }, 409);
      const kickoff = new Date(Math.min(...rows.map((game) => Date.parse(game.kickoff_at)))).toISOString();
      if (input.dryRun !== true) {
        const write = await admin.from("zbowl_games").upsert(rows, { onConflict: "season_key,game_key" });
        if (write.error) throw write.error;
        const deadline = await admin.from("zbowl_seasons").update({ entries_lock_at: kickoff }).eq("season_key", key).eq("published", false);
        if (deadline.error) throw deadline.error;
      }
      return response({ mode, season: key, dryRun: input.dryRun === true, days: days.length,
        bowls: rows.filter((game) => game.round_number === 0).length,
        playoff: rows.filter((game) => game.round_number > 0).length,
        finals: rows.filter((game) => game.status === "final").length, kickoff });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error);
      console.error("Z-Bowl ESPN sync failed:", mode, detail);
      try {
        await maybeAlertBowlSync(admin, { mode, seasonKey: activeKey, detail, dryRun: input.dryRun === true });
      } catch (alertError) {
        console.error("Z-Bowl commissioner alert could not be delivered:", alertError instanceof Error ? alertError.message : alertError);
      }
      return response({ error: detail }, 502);
    }
  }),
};

export default handler;
