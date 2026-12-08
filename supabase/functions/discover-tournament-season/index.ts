import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { currentSeason, discoverSeason, NCAA_FUTURE_DATES_URL, type Season, seasonAction } from "./calendar.ts";
import { coversEspnField, easternDay, type EspnField, fetchEspnField, mayWatchEspn, recoverSeason } from "./espn.ts";

const SOURCE = "mens-college-basketball";

const handler = {
  fetch: withSupabase({ auth: ["secret"] }, async (req, ctx) => {
    if (req.method !== "POST") {
      return Response.json({ error: "Method not allowed." }, { status: 405, headers: { Allow: "POST" } });
    }
    try {
      const body = req.body ? await req.json() : {};
      const mode = body?.mode ?? "sync";
      const now = new Date();
      const today = easternDay(now);
      const year = mode === "preview" ? body.seasonYear ?? currentSeason(today) : currentSeason(today);
      if (!["sync", "preview", "espn", "espn-preview"].includes(mode) ||
        !Number.isInteger(year) || year < 2000 || year > 2100) {
        return Response.json({ error: "Unknown discovery mode or invalid preview season year." }, { status: 400 });
      }

      async function loadScoreboard(dateScope: string): Promise<unknown> {
        const { data, error } = await ctx.supabaseAdmin.rpc("fetch_espn_scoreboard", { p_date_scope: dateScope });
        if (error) throw new Error(`Could not read ESPN for ${dateScope}: ${error.message}`);
        return data;
      }

      if (mode === "espn-preview") {
        const date = body.scanDate ?? today;
        const time = typeof date === "string" ? Date.parse(`${date}T00:00:00Z`) : NaN;
        if (!/^20\d{2}-(03|04)-\d{2}$/.test(date) || !Number.isFinite(time) ||
          new Date(time).toISOString().slice(0, 10) !== date) {
          return Response.json({ error: "Use a valid March or April scanDate (YYYY-MM-DD)." }, { status: 400 });
        }
        const field = await fetchEspnField(date, Number(date.slice(0, 4)), loadScoreboard);
        return Response.json({ status: field ? "preview" : "waiting_for_espn", field });
      }
      if (mode === "espn" && !/^\d{4}-(03|04)-/.test(today)) {
        return Response.json({ status: "outside_espn_watch_window" });
      }

      let season: Season | null = null;
      if (mode === "sync" || mode === "preview") {
        const response = await fetch(NCAA_FUTURE_DATES_URL, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) throw new Error(`NCAA calendar returned HTTP ${response.status}.`);
        season = discoverSeason(await response.text(), year);
        if (!season) {
          console.warn(`NCAA has not published a usable men's Opening Round and Final Four schedule for ${year}.`);
          return Response.json({ status: "unpublished", seasonYear: year, source: NCAA_FUTURE_DATES_URL });
        }
        if (mode === "preview") return Response.json({ status: "preview", season, source: NCAA_FUTURE_DATES_URL });
      }

      const { data: config, error: configError } = await ctx.supabaseAdmin.from("espn_sync_config")
        .select("season_year,tournament_start,tournament_end,enabled,lifecycle_override,entry_deadline_override,updated_at")
        .eq("source", SOURCE).single();
      if (configError) throw new Error(`Could not read tournament configuration: ${configError.message}`);

      let field: EspnField | null = null;
      let action: string;
      if (mode === "espn") {
        if (!mayWatchEspn(config, year, today)) return Response.json({ status: "configuration_preserved" });

        if (config.season_year === year && today >= config.tournament_start) {
          const { data: imported, error } = await ctx.supabaseAdmin.from("espn_games")
            .select("starts_at")
            .eq("season_year", year).eq("round_code", "ROUND_OF_64")
            .order("starts_at").limit(33);
          if (error) throw new Error(`Could not read the imported ESPN field: ${error.message}`);
          if (imported.length === 32 && Date.parse(imported[0].starts_at) <= now.getTime() &&
            coversEspnField(config, today, {
              firstDay: easternDay(new Date(imported[0].starts_at)),
              lastDay: easternDay(new Date(imported[31].starts_at)),
            })) return Response.json({ status: "handed_off_to_live_sync" });
        }

        field = await fetchEspnField(today, year, loadScoreboard);
        if (!field) return Response.json({ status: "waiting_for_espn", seasonYear: year });
        season = recoverSeason(config, year, today, field);
        if (!season) return Response.json({ status: "espn_confirmed", field });
        action = config.season_year < year ? "espn_rollover" : "espn_window_corrected";
      } else {
        if (!season) throw new Error("Missing verified NCAA calendar.");
        action = seasonAction(config, season, today);
        if (action !== "rollover" && action !== "refresh") return Response.json({ status: action, season });
      }

      // Match the configuration we read so a concurrent finalization or
      // commissioner override can't be overwritten by this job.
      const { data: updated, error: updateError } = await ctx.supabaseAdmin.from("espn_sync_config")
        .update({ ...season, enabled: true, updated_at: new Date().toISOString() })
        .eq("source", SOURCE).eq("season_year", config.season_year).eq("updated_at", config.updated_at)
        .eq("tournament_start", config.tournament_start).eq("tournament_end", config.tournament_end)
        .eq("enabled", config.enabled).is("lifecycle_override", null).is("entry_deadline_override", null)
        .select("season_year").maybeSingle();
      if (updateError) throw new Error(`Could not save the tournament calendar: ${updateError.message}`);
      return Response.json({ status: updated ? action : "configuration_changed", season, ...(field ? { field } : {}) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown tournament calendar error.";
      console.error("[discover-tournament-season]", message);
      return Response.json({ error: message }, { status: 500 });
    }
  }),
};

export default handler;
