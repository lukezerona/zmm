"use client";

import { ArrowLeft, CalendarDays, House, LoaderCircle, PanelRightOpen, Printer } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import EntryDeadlineCountdown from "@/components/entry-deadline-countdown";
import { GameLoadingScreen } from "@/components/game-loading-screen";
import type { LiveUpdateState } from "@/components/live-update-status";
import { tournamentReturnHref } from "@/lib/auth-navigation";
import { isCommissionerUser } from "@/lib/commissioner";
import { supabase } from "@/lib/supabase";
import { BOWL_GAMES_PATH, BOWL_HISTORY_PATH, BOWL_PICKS_PATH, BOWL_SIGN_IN_PATH, BOWL_START_PATH, getBowlHistoryPath, getBowlSpreadsheetPath } from "@/lib/tournament-navigation";
import { getTournamentStartingPath } from "@/lib/tournament-preference";
import { areZBowlPicksOpen, buildZBowlLeaderboard, deriveZBowlBoard, deriveZBowlResults, getConfirmedZBowlPlayoffMatchups, getZBowlPickOutcomes, isZBowlLocked, type ZBowlGame, type ZBowlSeason, type ZBowlStandings } from "@/lib/zbowl";
import { archivedBowlSeasons, bowlSeasonGames, bowlStandings, currentBowlSeason } from "./bowl-games-data";
import { BowlGamesHeader } from "./bowl-games-header";
import type { AccountSignOutScope } from "../zmm/account-menu";
import { BowlGamesGameDay } from "./bowl-games-game-day";
import { BowlGamesLeaderboard, BowlGamesStandingsPreview } from "./bowl-games-leaderboard";
import { BowlGamesSpreadsheet } from "./bowl-games-spreadsheet";
import { BowlResultCard } from "./bowl-games-result-card";
import { PlayoffBracket } from "./playoff-bracket";
import { PrintableBowlBracket } from "./printable-bowl-bracket";
import { PrintBracketDialog, type PrintBracketMode } from "../bracket/print-bracket-dialog";
import { TournamentHistorySummary } from "../zmm/tournament-history-summary";
import { useMobileTournamentViewport } from "../zmm/use-mobile-tournament-viewport";
import { MOBILE_TOURNAMENT_TABS, useMobileTournamentSwipe, type MobileTournamentView } from "../zmm/use-mobile-tournament-swipe";
import zmm from "../zmm/march-madness.module.css";
import spreadsheet from "../zmm/spreadsheet/spreadsheet.module.css";
import styles from "./bowl-games.module.css";

const readOnly = () => {};
const emptyStandings: ZBowlStandings = { locked: false, entries: [] };
const master = "master";
const FALLBACK_POLL_MS = 30_000;
const LIVE_REFRESH_DEBOUNCE_MS = 1_000;
const STANDINGS_HIDDEN_KEY = "zbowl:leaderboard-collapsed";
const MOBILE_HISTORY_TABS = [["bracket", "Bracket"], ["leaderboard", "Leaderboard"]] as const;
const mobileActiveStyles = {
  games: zmm.mobileGamesActive,
  leaderboard: zmm.mobileLeaderboardActive,
  bracket: zmm.mobileBracketActive,
};

export function BowlGamesOverview({ view, requestedSeasonYear = null, useStartingScreen = false }: {
  view: "central" | "history" | "spreadsheet";
  requestedSeasonYear?: number | null;
  useStartingScreen?: boolean;
}) {
  const router = useRouter();
  const mobileViewport = useMobileTournamentViewport();
  const isCentral = view === "central";
  const isHistory = view === "history";
  const mobileCentral = isCentral && mobileViewport;
  const mobileSections = mobileViewport && (isCentral || isHistory);
  const mobileTabs = isHistory ? MOBILE_HISTORY_TABS : MOBILE_TOURNAMENT_TABS;
  const [centralTab, setCentralTab] = useState<MobileTournamentView>("games");
  const [historyTab, setHistoryTab] = useState<MobileTournamentView>("bracket");
  const mobileView = isHistory ? historyTab : centralTab;
  const setMobileView = isHistory ? setHistoryTab : setCentralTab;
  const bracketTabRef = useRef<HTMLButtonElement>(null);
  const { workspaceRef, tabBarRef, handlers: mobileSwipe, resetSwipe } = useMobileTournamentSwipe({
    tabs: mobileTabs,
    activeView: mobileView,
    onSwipe: setMobileView,
    nestedCarouselSelector: `.${zmm.mobilePeekingGameTrack}`,
    keepWorkspacePosition: isHistory,
  });
  const requiresExactSeason = view === "spreadsheet" && requestedSeasonYear !== null;
  const isArchive = view === "history" || requiresExactSeason;
  const [username, setUsername] = useState("");
  const [isCommissioner, setIsCommissioner] = useState(false);
  const [seasons, setSeasons] = useState<ZBowlSeason[]>([]);
  const [seasonKey, setSeasonKey] = useState("");
  const [snapshot, setSnapshot] = useState<{ key: string; games: ZBowlGame[]; standings: ZBowlStandings; updatedAt: Date } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [archives, setArchives] = useState<ZBowlSeason[]>([]);
  const [backToCurrentHref, setBackToCurrentHref] = useState<string | null>(null);
  const [historyPicksDeadline, setHistoryPicksDeadline] = useState<string | null>(null);
  const [selected, setSelected] = useState(master);
  const [showPrintOptions, setShowPrintOptions] = useState(false);
  const [printJob, setPrintJob] = useState<ComponentProps<typeof PrintableBowlBracket> | null>(null);
  const [elapsedDeadline, setElapsedDeadline] = useState<string>();
  const [standingsHidden, setStandingsHidden] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const refreshStandingsRef = useRef<(() => Promise<boolean>) | null>(null);
  const selectedSeasonRef = useRef("");
  const season = seasons.find((candidate) => candidate.season_key === seasonKey);
  const deadline = season?.entries_lock_at;
  const hidePickLinkAtCutoff = useCallback(() => setElapsedDeadline(deadline), [deadline]);
  const active = snapshot?.key === seasonKey ? snapshot : null;
  const championshipFinal = active?.games.some((game) => game.is_championship && game.status === "final") ?? false;

  useEffect(() => {
    const lockAt = Date.parse(historyPicksDeadline ?? "");
    if (!Number.isFinite(lockAt)) return;
    let timer: number;
    function checkDeadline() {
      const remaining = lockAt - Date.now();
      if (remaining <= 0) setHistoryPicksDeadline(null);
      else timer = window.setTimeout(checkDeadline, Math.min(remaining, 2_147_483_647));
    }
    timer = window.setTimeout(checkDeadline, Math.min(Math.max(0, lockAt - Date.now()), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [historyPicksDeadline]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      try { setStandingsHidden(window.localStorage.getItem(STANDINGS_HIDDEN_KEY) === "true"); }
      catch { /* The leaderboard remains visible if browser storage is unavailable. */ }
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  function updateStandingsHidden(hidden: boolean) {
    setStandingsHidden(hidden);
    try { window.localStorage.setItem(STANDINGS_HIDDEN_KEY, String(hidden)); }
    catch { /* Keep the current view even without persistent storage. */ }
  }

  async function refreshStandings() {
    const refresh = refreshStandingsRef.current;
    if (!refresh || refreshing) return;
    await refresh();
  }

  useEffect(() => {
    const client = supabase;
    let canceled = false;
    let refreshId = 0;
    let metadataChannel: ReturnType<NonNullable<typeof supabase>["channel"]> | undefined;
    let metadataTimer: number | undefined;
    let waitingForOpening = false;

    function selectSeason(available: ZBowlSeason[]) {
      setSeasons(available);
      const requested = available.find((item) => item.season_year === requestedSeasonYear);
      const chosen = requested ?? (requiresExactSeason ? undefined : available[0]);
      waitingForOpening = Boolean(chosen && !chosen.is_practice && !chosen.picks_approved &&
        !isZBowlLocked(chosen, Date.now()));
      const key = chosen?.season_key ?? "";
      if (key !== selectedSeasonRef.current) {
        selectedSeasonRef.current = key;
        setSelected(master);
        setSeasonKey(key);
      }
    }

    async function refreshCurrentSeason() {
      if (!client || document.hidden || !navigator.onLine) return;
      const id = ++refreshId;
      try {
        const [current, archived] = await Promise.all([currentBowlSeason(client), archivedBowlSeasons(client)]);
        if (canceled || id !== refreshId || current.error) return;
        setArchives(archived);
        selectSeason(current.data ? [current.data] : []);
      } catch { /* A metadata outage should not blank the current results. */ }
    }
    function refreshMetadata() { void refreshCurrentSeason(); }

    async function load() {
      if (!client) throw new Error("Not connected");
      const { data } = await client.auth.getUser();
      if (canceled) return;
      const requested = view === "spreadsheet" ? getBowlSpreadsheetPath(requestedSeasonYear)
        : isHistory ? getBowlHistoryPath(requestedSeasonYear)
        : useStartingScreen ? BOWL_START_PATH : BOWL_GAMES_PATH;
      if (!data.user) {
        router.replace(tournamentReturnHref("/", requested));
        return;
      }
      const [profile, current, archived] = await Promise.all([
        client.from("profiles").select("username").eq("user_id", data.user.id).maybeSingle(),
        currentBowlSeason(client),
        archivedBowlSeasons(client).catch((error) => {
          if (isArchive) throw error;
          return [];
        }),
      ]);
      if (canceled) return;
      if (profile.error) throw profile.error;
      if (!isArchive && current.error) throw current.error;
      if (!profile.data) {
        router.replace(tournamentReturnHref("/accept-invite", requested));
        return;
      }
      setUsername(profile.data.username);
      setIsCommissioner(isCommissionerUser(data.user));
      selectedSeasonRef.current = "";
      selectSeason(isArchive ? archived : current.data ? [current.data] : []);
      setArchives(archived);
      const currentLocked = Boolean(current.data && isZBowlLocked(current.data, Date.now()));
      if (requiresExactSeason) {
        setBackToCurrentHref(!current.error && current.data
          ? (currentLocked ? getBowlSpreadsheetPath() : BOWL_GAMES_PATH)
          : null);
      }
      setHistoryPicksDeadline(isHistory && current.data && areZBowlPicksOpen(current.data, Date.now())
        ? current.data.entries_lock_at : null);
      setLoading(false);
      if (!isArchive) {
        metadataChannel = client.channel("zbowl-published-seasons")
          .on("postgres_changes", { event: "*", schema: "public", table: "zbowl_seasons" }, refreshMetadata)
          .subscribe((status) => { if (status === "SUBSCRIBED") refreshMetadata(); });
        metadataTimer = window.setInterval(() => { if (waitingForOpening) refreshMetadata(); }, 30_000);
        document.addEventListener("visibilitychange", refreshMetadata);
        window.addEventListener("focus", refreshMetadata);
        window.addEventListener("online", refreshMetadata);
      }
    }
    void load().catch(() => {
      if (!canceled) {
        setError("Bowl Games is temporarily unavailable.");
        setLoading(false);
      }
    });
    return () => {
      canceled = true;
      document.removeEventListener("visibilitychange", refreshMetadata);
      window.removeEventListener("focus", refreshMetadata);
      window.removeEventListener("online", refreshMetadata);
      window.clearInterval(metadataTimer);
      if (client && metadataChannel) void client.removeChannel(metadataChannel);
    };
  }, [isArchive, isHistory, requestedSeasonYear, requiresExactSeason, router, useStartingScreen, view]);

  useEffect(() => {
    const client = supabase;
    if (!client || !seasonKey) return;
    let canceled = false;
    let inFlight: Promise<boolean> | null = null;
    let queued = false, loaded = false;
    let poll: number | undefined, debounce: number | undefined;
    async function fetchGames(background: boolean) {
      if (!client || canceled) return false;
      if (background) setRefreshing(true);
      try {
        const [games, standings] = await Promise.all([
          bowlSeasonGames(client, seasonKey), bowlStandings(client, seasonKey),
        ]);
        if (canceled) return false;
        if (games.error) throw games.error;
        setSnapshot({ key: seasonKey, games: games.data ?? [], standings, updatedAt: new Date() });
        loaded = true;
        setError("");
        setRefreshFailed(false);
        return true;
      } catch {
        if (!canceled && !loaded && !background) setError("This schedule or leaderboard couldn’t be loaded. Please try again.");
        if (!canceled && background) setRefreshFailed(true);
        return false;
      } finally {
        if (!canceled) setRefreshing(false);
      }
    }
    function loadGames(background = false) {
      if (inFlight) { queued = true; return inFlight; }
      const request = fetchGames(background);
      inFlight = request;
      void request.then(() => {
        inFlight = null;
        if (queued && !canceled) { queued = false; refreshVisible(); }
      });
      return request;
    }
    function refreshVisible() { if (!document.hidden && navigator.onLine) void loadGames(true); }
    function scheduleRefresh() {
      if (document.hidden || !navigator.onLine) return;
      window.clearTimeout(debounce);
      debounce = window.setTimeout(refreshVisible, LIVE_REFRESH_DEBOUNCE_MS);
    }
    function stopPolling() { window.clearInterval(poll); poll = undefined; }
    function syncVisibility() {
      if (document.hidden || !navigator.onLine) {
        stopPolling();
        window.clearTimeout(debounce);
        return;
      }
      if (poll === undefined) poll = window.setInterval(refreshVisible, FALLBACK_POLL_MS);
      scheduleRefresh();
    }
    refreshStandingsRef.current = () => loadGames(true);
    void loadGames();
    const watchLive = !isArchive && !championshipFinal;
    const channel = watchLive ? client.channel(`zbowl-scores:${seasonKey}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "zbowl_games", filter: `season_key=eq.${seasonKey}` }, scheduleRefresh)
      .subscribe((status) => { if (!canceled && status === "SUBSCRIBED") scheduleRefresh(); }) : undefined;
    const untilLock = deadline ? Date.parse(deadline) - Date.now() : 0;
    const lockTimer = watchLive && untilLock > 0 && untilLock < 2_147_483_000
      ? window.setTimeout(refreshVisible, untilLock + 400) : undefined;
    if (watchLive) {
      document.addEventListener("visibilitychange", syncVisibility);
      window.addEventListener("online", syncVisibility);
      window.addEventListener("offline", syncVisibility);
      window.addEventListener("focus", syncVisibility);
      if (!document.hidden && navigator.onLine) poll = window.setInterval(refreshVisible, FALLBACK_POLL_MS);
    }
    return () => {
      canceled = true;
      refreshStandingsRef.current = null;
      stopPolling();
      window.clearTimeout(debounce);
      window.clearTimeout(lockTimer);
      document.removeEventListener("visibilitychange", syncVisibility);
      window.removeEventListener("online", syncVisibility);
      window.removeEventListener("offline", syncVisibility);
      window.removeEventListener("focus", syncVisibility);
      if (channel) void client.removeChannel(channel);
    };
  }, [championshipFinal, deadline, isArchive, seasonKey]);

  const standings = active?.standings ?? emptyStandings;
  const liveUpdateState: LiveUpdateState = refreshing ? "updating" :
    refreshFailed ? "failed" : isArchive || championshipFinal ? "final" : "connected";
  const loadingStandings = Boolean(seasonKey && !active);
  useEffect(() => {
    if (!useStartingScreen || loading || loadingStandings || error) return;
    router.replace(getTournamentStartingPath("bowl-games", standings.locked));
  }, [error, loading, loadingStandings, router, standings.locked, useStartingScreen]);

  const beforeCutoff = Boolean(active && deadline && !standings.locked && elapsedDeadline !== deadline);
  const picksOpen = beforeCutoff && (season?.is_practice === true || season?.picks_approved === true);
  const awaitingApproval = beforeCutoff && !picksOpen;
  const showPicksLink = view === "central" && picksOpen && !error;
  const redirectToPicks = view === "spreadsheet" && !isArchive && picksOpen && !error;
  const redirectToPreview = view === "spreadsheet" && !isArchive && awaitingApproval && !error;
  useEffect(() => {
    if (redirectToPicks) router.replace(BOWL_PICKS_PATH);
    else if (redirectToPreview) router.replace(BOWL_GAMES_PATH);
  }, [redirectToPicks, redirectToPreview, router]);

  const rows = useMemo(() => buildZBowlLeaderboard(active?.games ?? [], standings), [active?.games, standings]);
  const selectedEntry = standings.locked && selected !== master ? standings.entries.find((entry) => entry.id === selected) : undefined;
  const selectedId = selectedEntry?.id ?? master;
  const masterBoard = useMemo(() => deriveZBowlResults(active?.games ?? []), [active?.games]);
  const archivedFinal = view === "history" ? masterBoard.find(({ game }) => game.is_championship && game.status === "final") : undefined;
  const finalGame = archivedFinal?.game;
  const championshipScore = finalGame?.top_score != null && finalGame.bottom_score != null
    ? `${finalGame.top_score}–${finalGame.bottom_score}` : "—";
  const confirmedMatchups = useMemo(() => getConfirmedZBowlPlayoffMatchups(masterBoard), [masterBoard]);
  const { board, pickOutcomes, championship } = useMemo(() => {
    const games = active?.games ?? [];
    if (selectedEntry) {
      const picks = deriveZBowlBoard(games, selectedEntry.picks ?? {});
      return { board: picks.board, pickOutcomes: getZBowlPickOutcomes(games, picks.picks), championship: selectedEntry.tiebreaker_total };
    }
    const final = games.find((game) => game.is_championship && game.status === "final");
    return { board: masterBoard, pickOutcomes: undefined, championship: final?.total_score };
  }, [active?.games, masterBoard, selectedEntry]);
  const bowls = board.filter(({ game }) => game.round_number === 0);

  function showMobileView(nextView: MobileTournamentView, scrollToResults = false) {
    resetSwipe();
    setMobileView(nextView);
    window.requestAnimationFrame(() => {
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (isHistory && scrollToResults) {
        workspaceRef.current?.scrollIntoView({ block: "start", behavior: reduceMotion ? "instant" : "smooth" });
      } else {
        window.scrollTo({ top: 0, behavior: isHistory || reduceMotion ? "instant" : "smooth" });
      }
    });
  }

  function selectLeaderboardBracket(id: string) {
    if (!standings.locked) return;
    setSelected(id);
    if (mobileSections) {
      showMobileView("bracket", isHistory);
      bracketTabRef.current?.focus({ preventScroll: true });
    }
  }

  async function signOut(scope: AccountSignOutScope) {
    const result = await supabase?.auth.signOut({ scope });
    if (result?.error) throw result.error;
    router.replace(BOWL_SIGN_IN_PATH);
  }

  function printBracket(mode: PrintBracketMode) {
    if (!active || !season) return;
    const picks = mode === "current" ? Object.fromEntries(board.flatMap(({ game, winner }) =>
      winner ? [[game.game_key, winner.id]] : [],
    )) : {};
    flushSync(() => {
      setShowPrintOptions(false);
      setPrintJob({ mode, games: active.games, picks, seasonLabel: activeLabel,
        entryName: selectedEntry?.display_name ?? "Master bracket", tiebreak: championship?.toString() ?? "" });
    });
    window.print();
  }

  const activeLabel = season?.label ?? "";
  const practiceNotice = season?.is_practice && standings.locked ? (
    <p className={styles.practiceNotice}><strong>{season.label}</strong> · Example schedule. No official entries are being accepted.</p>
  ) : null;
  const archiveYear = isArchive ? season?.season_year ?? requestedSeasonYear : null;
  const latestArchive = archives[0];
  const historyHref = view === "spreadsheet"
    ? latestArchive ? getBowlSpreadsheetPath(latestArchive.season_year) : null
    : latestArchive || (championshipFinal && !season?.is_practice) ? BOWL_HISTORY_PATH : null;
  const header = <BowlGamesHeader username={username} view={view} isCommissioner={isCommissioner}
    archiveYear={archiveYear} spreadsheetAvailable={isHistory ? Boolean(season) : standings.locked}
    historyHref={historyHref} onSignOut={signOut} />;

  if (loading || redirectToPicks || redirectToPreview || (useStartingScreen && !error)) return <GameLoadingScreen game="bowl-games" />;

  if (view === "spreadsheet") {
    const archiveUnavailable = requiresExactSeason && !season;
    const spreadsheetError = error || (archiveUnavailable ? "That season is not available in the tournament archive yet." : "");
    return (
      <main className={spreadsheet.page}>
        {header}
        {practiceNotice}
        {error || !season || (active && !standings.locked) ? (
          <section className={spreadsheet.sheetPanel}>
            <div className={spreadsheet.sheetToolbar}>
              <p role={spreadsheetError ? "alert" : undefined}>{spreadsheetError || (!season ? "No Bowl Games season is available yet." : "The spreadsheet opens after entries lock.")}</p>
              <Link className={spreadsheet.archiveButton} href={isArchive ? getBowlHistoryPath(archiveUnavailable ? null : archiveYear) : BOWL_GAMES_PATH}>Back to brackets</Link>
            </div>
          </section>
        ) : !active ? <GameLoadingScreen game="bowl-games" /> : (
          <BowlGamesSpreadsheet key={season.season_key} season={season} games={active.games} standings={standings} rows={rows}
            archives={archives} isArchive={isArchive} backToCurrentHref={backToCurrentHref}
            lastUpdated={active.updatedAt} liveUpdateState={liveUpdateState} onRefresh={refreshStandings} />
        )}
      </main>
    );
  }

  const gameDay = isCentral && active ? (
    <BowlGamesGameDay matchups={masterBoard} liveUpdateState={liveUpdateState} mobile={mobileCentral}
      lastUpdated={active.updatedAt} onRefresh={() => void refreshStandings()} entryCutoff={
        deadline && picksOpen ? <EntryDeadlineCountdown key={deadline} deadline={deadline} onExpire={hidePickLinkAtCutoff} /> : null
      } />
  ) : null;

  return (
    <>
    <main className={`${styles.page} ${zmm.page} ${printJob ? styles.hidePicksOnPrint : ""}`}>
      {header}
      {mobileSections && (isHistory ? seasons.length > 0 : Boolean(active)) && !error && (
        <nav className={`${zmm.mobileTournamentTabs}${isHistory ? ` ${zmm.mobileHistoryTabs}` : ""}`}
          aria-label={isHistory ? "Tournament history sections" : "Tournament Central sections"} ref={tabBarRef} {...mobileSwipe}>
          {mobileTabs.map(([tab, label]) => (
            <button key={tab} type="button" ref={tab === "bracket" ? bracketTabRef : undefined}
              className={mobileView === tab ? zmm.mobileTournamentTabActive : undefined}
              aria-current={mobileView === tab ? "page" : undefined} onClick={() => showMobileView(tab)}>
              {label}
            </button>
          ))}
        </nav>
      )}
      <div className={isCentral ? styles.centralContent : styles.historyContent}>
        {isCentral && awaitingApproval && !error && (
          <p className={styles.practiceNotice} role="status">The schedule is ready. Picks open after the commissioner approves it.</p>
        )}
        {isCentral ? !mobileViewport && (
          <section className={zmm.hero}>
            <div><h1>Welcome back, <em>@{username}</em>.</h1></div>
            {showPicksLink && (
              <div className={zmm.heroActions}>
                <Link className={zmm.historyAction} href={BOWL_PICKS_PATH}>
                  <ArrowLeft size={17} aria-hidden="true" /> Back to Bracket Creation
                </Link>
              </div>
            )}
          </section>
        ) : (
          <div className={zmm.historySwipeHeader} {...(mobileSections ? mobileSwipe : {})}>
          <section className={zmm.historyHero}>
            <h1>Bowl Games History</h1>
            <div className={zmm.historyControls}>
              <Link className={zmm.historyAction} href={BOWL_GAMES_PATH} draggable={!mobileSections}>
                <House size={17} aria-hidden="true" />
                Back to current
              </Link>
              {seasons.length > 0 && (
                <label className={zmm.historyYearPicker}>
                  <span>Season</span>
                  <select value={seasonKey} data-tournament-swipe-select onChange={(event) => {
                    const year = seasons.find((item) => item.season_key === event.target.value)?.season_year;
                    if (year !== undefined) {
                      resetSwipe();
                      router.push(getBowlHistoryPath(year), { scroll: false });
                    }
                  }}>
                    {seasons.map((item) => <option key={item.season_key} value={item.season_key}>{item.season_year}</option>)}
                  </select>
                </label>
              )}
              {historyPicksDeadline && (
                <Link className={zmm.historyAction} href={BOWL_PICKS_PATH} draggable={!mobileSections}>
                  <ArrowLeft size={17} aria-hidden="true" /> Back to create bracket
                </Link>
              )}
            </div>
          </section>
          {active && season && !error && (
            <TournamentHistorySummary
              seasonYear={season.season_year}
              champion={archivedFinal?.winner?.name ?? "To be determined"}
              championshipScore={championshipScore}
              bracketCount={standings.entries.length}
              poolWinner={(archivedFinal ? rows.filter((row) => row.rank === 1).map((row) => row.displayName).join(", ") : "") || "—"}
            />
          )}
          </div>
        )}
        {error ? (
          <section className={styles.panel}><p role="alert">{error}</p>
            <button className={styles.secondary} type="button" onClick={() => window.location.reload()}>Try again</button></section>
        ) : !season ? (
          isHistory ? (
            <section className={zmm.historyEmpty}>
              <CalendarDays size={34} aria-hidden="true" />
              <h2>No completed Bowl Games seasons yet</h2>
              <p>Completed seasons will appear here with their brackets, standings, and final results.</p>
            </section>
          ) : <section className={styles.panel}><p>The bowl schedule hasn’t been published yet.</p></section>
        ) : !active ? (
          isHistory ? <section className={zmm.historyEmpty} role="status">
            <LoaderCircle className={zmm.spinner} size={30} aria-hidden="true" /><strong>Loading the selected season…</strong>
          </section> : <p role="status">Loading schedule and leaderboard…</p>
        ) : (
          <>
          {isCentral && !mobileCentral && (
            <>
              {practiceNotice}
              {gameDay}
            </>
          )}
          <section className={`${zmm.tournamentWorkspace} ${styles.resultsWorkspace}${mobileSections
            ? ` ${zmm.mobileSwipeWorkspace} ${mobileActiveStyles[mobileView]}`
            : standingsHidden ? ` ${zmm.tournamentWorkspaceCollapsed}` : ""}`}
            aria-label={isHistory ? `${season.season_year} brackets and final standings` : "Tournament brackets and family standings"}
            ref={mobileSections ? workspaceRef : undefined}
            {...(mobileSections ? mobileSwipe : {})}>
            {mobileCentral && (
              <div className={zmm.mobileGamesPane} data-tournament-swipe-panel="games"
                data-tournament-swipe-active={mobileView === "games" || undefined} inert={mobileView !== "games"}>
                <div className={zmm.mobileTournamentOverview}>
                  {practiceNotice}
                  {gameDay}
                  <BowlGamesStandingsPreview rows={rows} selected={selectedId} locked={standings.locked}
                    viewerUsername={username} onSelect={selectLeaderboardBracket} onViewLeaderboard={() => showMobileView("leaderboard")} />
                </div>
              </div>
            )}
            <div className={zmm.bracketPane}
              data-tournament-swipe-panel={mobileSections ? "bracket" : undefined}
              data-tournament-swipe-active={mobileSections && mobileView === "bracket" || undefined}
              inert={mobileSections && mobileView !== "bracket"}>
            {showPicksLink && (
              <Link className={zmm.mobileBracketCreateLink} href={BOWL_PICKS_PATH}>
                <ArrowLeft size={16} aria-hidden="true" /> Back to Bracket Creation
              </Link>
            )}
            <div className={styles.overviewPanels}>
            {standingsHidden && !mobileSections && (
              <div className={`${zmm.showLeaderboardBar} ${styles.showStandings}`}>
                <button type="button" aria-expanded={false} aria-controls="zbowl-leaderboard-pane" onClick={() => updateStandingsHidden(false)}>
                  <PanelRightOpen size={16} aria-hidden="true" /> Show leaderboard
                </button>
              </div>
            )}
            <section className={zmm.bracketViewer} aria-label="College Football Playoff">
              <header className={zmm.bracketViewerToolbar}>
                <div className={styles.viewerTitle}>
                  <h2 className={zmm.bracketResultsTitle}>Tournament Results</h2>
                </div>
                <div className={zmm.bracketViewerControls}>
                  <label>
                    <span>Choose a bracket</span>
                    <select aria-label="Bracket to view" data-tournament-swipe-select
                      title={!standings.locked ? "Participant brackets are hidden until entries lock" : undefined}
                      disabled={!standings.locked || rows.length === 0} value={selectedId}
                      data-owned-bracket={rows.some((row) => row.id === selectedId && row.isMine) || undefined}
                      onChange={(event) => setSelected(event.target.value)}>
                      <option value={master}>Master bracket</option>
                      {standings.locked && rows.length > 0 && (
                        <optgroup label="Family brackets">
                          {rows.map((row) => (
                            <option key={row.id} value={row.id} data-owned-bracket={row.isMine || undefined}
                              aria-label={row.isMine ? `${row.displayName}, your bracket` : undefined}>
                              {row.displayName}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </label>
                  <button className={zmm.printBracketButton} type="button" aria-label="Print bracket" title="Print bracket" onClick={() => setShowPrintOptions(true)}>
                    <Printer size={17} aria-hidden="true" />
                  </button>
                </div>
              </header>
              <div className={styles.viewerBody}>
                <PlayoffBracket matchups={board} readOnly results showMissing={false} playerOutcomes={pickOutcomes}
                  confirmedMatchups={confirmedMatchups}
                  tiebreak={championship?.toString() ?? ""} onPick={readOnly} onTiebreakChange={readOnly} />
              </div>
            </section>
            <section className={zmm.bracketViewer} aria-label="Non-playoff bowl schedule">
              <header className={zmm.bracketViewerToolbar}>
                <div className={styles.viewerTitle}>
                  <h2 className={zmm.bracketResultsTitle}>Bowl Game Results</h2>
                </div>
              </header>
              <div className={styles.viewerBody}>
                {bowls.length === 0 ? <p>No non-playoff bowls are scheduled.</p> : (
                  <div className={styles.bowlGrid}>
                    {bowls.map((matchup) => <BowlResultCard key={matchup.game.game_key} matchup={matchup}
                      unscheduledText="TBD" hideTbdTeamNames playerBracket={Boolean(selectedEntry)} outcome={pickOutcomes?.get(matchup.game.game_key)} />)}
                  </div>
                )}
              </div>
            </section>
            </div>
            </div>
            <BowlGamesLeaderboard headingLabel={view === "history" ? `FINAL ${season.season_year} RESULTS` : "FAMILY STANDINGS"}
              seasonYear={season.season_year} rows={rows} selected={selectedId} locked={standings.locked} onSelect={selectLeaderboardBracket}
              viewerUsername={username} mobileActive={mobileSections ? mobileView === "leaderboard" : undefined}
              hidden={standingsHidden} onHide={() => updateStandingsHidden(true)} onRefresh={view === "central" ? refreshStandings : undefined}
              showPaymentStatus={view === "central"} liveUpdateState={liveUpdateState} updatedAt={active.updatedAt} />
          </section>
          </>
        )}
      </div>
      <PrintBracketDialog open={showPrintOptions} onClose={() => setShowPrintOptions(false)} onSelect={printBracket}
        description="Both options include the College Football Playoff and non-playoff bowl sheets."
        blankDescription="Print the matchups with no picks filled in"
        currentDescription={selectedEntry ? "Print the selected bracket’s picks" : "Print the master bracket and available results"} />
    </main>
    {printJob && <PrintableBowlBracket {...printJob} />}
    </>
  );
}
