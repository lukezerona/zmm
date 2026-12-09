"use client";

import { ZmmHeaderBrand } from "@/components/game-branding";
import { tournamentReturnHref } from "@/lib/auth-navigation";
import { getCommissionerHref, getMarchMadnessHistoryPath, getMarchMadnessSpreadsheetPath, MARCH_MADNESS_PATH, MARCH_MADNESS_PICKS_PATH } from "@/lib/tournament-navigation";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  CalendarDays,
  House,
  LoaderCircle,
  PanelRightClose,
  PanelRightOpen,
  ShieldCheck,
  Trophy,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { isCommissionerUser } from "@/lib/commissioner";
import { getTournamentLifecycle } from "@/lib/tournament-lifecycle";
import {
  EspnGameRow,
  PickMap,
  TournamentModel,
  TournamentRegionPairingRow,
} from "../../bracket/bracket-types";
import { buildTournamentModel, sanitizePicks } from "../../bracket/bracket-utils";
import { AccountMenu, type AccountSignOutScope } from "../account-menu";
import { Leaderboard } from "../leaderboard";
import { TournamentBracketViewer } from "../tournament-bracket-viewer";
import { TournamentHistorySummary } from "../tournament-history-summary";
import {
  PoolBracket,
  PoolProfile,
  TournamentGame,
} from "../tournament-types";
import { buildLeaderboard } from "../tournament-utils";
import { useMobileTournamentSwipe } from "../use-mobile-tournament-swipe";
import { useMobileTournamentViewport } from "../use-mobile-tournament-viewport";
import { TournamentViewSwitcher } from "../view-switcher";
import styles from "../march-madness.module.css";

const ESPN_GAME_SELECT =
  "espn_event_id, region, round_code, round_number, starts_at, broadcast, status_state, status_description, status_detail, completed, period, clock, home_team_id, home_team_name, home_team_seed, home_score, home_winner, away_team_id, away_team_name, away_team_seed, away_score, away_winner";
const TOURNAMENT_ROUND_CODES = [
  "PLAY_IN",
  "ROUND_OF_64",
  "ROUND_OF_32",
  "SWEET_16",
  "ELITE_8",
  "FINAL_FOUR",
  "CHAMPIONSHIP",
];

type RawBracket = Omit<PoolBracket, "picks"> & { picks: unknown };
type ChampionshipSeason = {
  season_year: number;
  completed: boolean;
};
const MOBILE_HISTORY_TABS = [
  ["bracket", "Bracket"],
  ["leaderboard", "Leaderboard"],
] as const;
type MobileHistoryView = (typeof MOBILE_HISTORY_TABS)[number][0];

function pickMap(value: unknown): PickMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

export default function HistoryPage() {
  const router = useRouter();
  const isMobileTournamentViewport = useMobileTournamentViewport();
  const mountedRef = useRef(true);
  const mobileBracketTabRef = useRef<HTMLButtonElement>(null);
  const [userId, setUserId] = useState("");
  const [isCommissioner, setIsCommissioner] = useState(false);
  const [profile, setProfile] = useState<PoolProfile | null>(null);
  const [profiles, setProfiles] = useState<PoolProfile[]>([]);
  const [brackets, setBrackets] = useState<PoolBracket[]>([]);
  const [selectedBracketId, setSelectedBracketId] = useState<string | null>(null);
  const [leaderboardCollapsed, setLeaderboardCollapsed] = useState(false);
  const [games, setGames] = useState<TournamentGame[]>([]);
  const [model, setModel] = useState<TournamentModel | null>(null);
  const [historyYears, setHistoryYears] = useState<number[]>([]);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [createBracketAvailable, setCreateBracketAvailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingSeason, setLoadingSeason] = useState(false);
  const [error, setError] = useState("");
  const [mobileHistoryView, setMobileHistoryView] =
    useState<MobileHistoryView>("bracket");
  const {
    workspaceRef: mobileWorkspaceRef,
    tabBarRef: mobileTabBarRef,
    handlers: mobileSwipeHandlers,
    resetSwipe: resetMobileSwipe,
  } = useMobileTournamentSwipe({
    tabs: MOBILE_HISTORY_TABS,
    activeView: mobileHistoryView,
    onSwipe: setMobileHistoryView,
    keepWorkspacePosition: true,
  });

  const loadSeason = useCallback(async (seasonYear: number) => {
    const client = supabase;
    if (!client) return false;

    const [profilesResult, bracketsResult, gamesResult, pairingResult] =
      await Promise.all([
        client
          .from("profiles")
          .select("user_id, username")
          .order("username"),
        client
          .from("brackets")
          .select(
            "id, user_id, season_year, display_name, is_primary, picks, tiebreaker_total, created_at, updated_at",
          )
          .eq("season_year", seasonYear),
        client
          .from("espn_games")
          .select(ESPN_GAME_SELECT)
          .eq("season_year", seasonYear)
          .in("round_code", TOURNAMENT_ROUND_CODES),
        client
          .from("tournament_region_pairings")
          .select(
            "season_year, left_top_region, left_bottom_region, right_top_region, right_bottom_region",
          )
          .eq("season_year", seasonYear)
          .maybeSingle(),
      ]);

    if (
      profilesResult.error ||
      bracketsResult.error ||
      gamesResult.error ||
      pairingResult.error ||
      !pairingResult.data
    ) {
      console.error("[history] Could not load season", {
        profiles: profilesResult.error?.message,
        brackets: bracketsResult.error?.message,
        games: gamesResult.error?.message,
        pairing: pairingResult.error?.message,
      });
      if (mountedRef.current) {
        setError(`The ${seasonYear} tournament history is unavailable.`);
      }
      return false;
    }

    try {
      const loadedGames = gamesResult.data as TournamentGame[];
      const tournament = buildTournamentModel(
        loadedGames as EspnGameRow[],
        seasonYear,
        pairingResult.data as TournamentRegionPairingRow,
      );
      const loadedBrackets = (bracketsResult.data as RawBracket[]).map(
        (bracket) => ({
          ...bracket,
          picks: sanitizePicks(tournament, pickMap(bracket.picks)),
        }),
      );
      const loadedProfiles = profilesResult.data as PoolProfile[];
      if (!mountedRef.current) return false;
      setSelectedYear(seasonYear);
      setSelectedBracketId(null);
      setProfiles(loadedProfiles);
      setBrackets(loadedBrackets);
      setGames(loadedGames);
      setModel(tournament);
      setError("");
      return true;
    } catch (loadError) {
      console.error("[history] Tournament model failed", loadError);
      if (mountedRef.current) {
        setError(`The ${seasonYear} tournament bracket is unavailable.`);
      }
      return false;
    }
  }, []);

  const loadHistory = useCallback(async () => {
    const client = supabase;
    if (!client) {
      router.replace("/");
      return;
    }

    const { data: userData } = await client.auth.getUser();
    if (!userData.user) {
      router.replace(tournamentReturnHref("/", getMarchMadnessHistoryPath() + window.location.search));
      return;
    }

    try {
      const lifecycle = await getTournamentLifecycle(client);
      const [profilesResult, seasonsResult] = await Promise.all([
        client
          .from("profiles")
          .select("user_id, username")
          .order("username"),
        client
          .from("espn_games")
          .select("season_year, completed")
          .eq("round_code", "CHAMPIONSHIP")
          .eq("completed", true)
          .order("season_year", { ascending: false }),
      ]);

      if (profilesResult.error || seasonsResult.error) {
        throw profilesResult.error ?? seasonsResult.error;
      }

      const loadedProfiles = profilesResult.data as PoolProfile[];
      const currentProfile = loadedProfiles.find(
        (candidate) => candidate.user_id === userData.user.id,
      );
      if (!currentProfile) {
        router.replace(tournamentReturnHref("/accept-invite", getMarchMadnessHistoryPath() + window.location.search));
        return;
      }

      const years = [
        ...new Set(
          (seasonsResult.data as ChampionshipSeason[])
            .map((season) => season.season_year)
            .filter(
              (year) =>
                year !==
                (lifecycle.configuredSeasonYear ?? lifecycle.seasonYear),
            ),
        ),
      ].sort((a, b) => b - a);

      if (!mountedRef.current) return;
      setUserId(userData.user.id);
      setIsCommissioner(isCommissionerUser(userData.user));
      setProfile(currentProfile);
      setProfiles(loadedProfiles);
      setHistoryYears(years);
      setCreateBracketAvailable(lifecycle.phase === "picks_open");

      if (years.length > 0) {
        const requestedYear = Number(
          new URLSearchParams(window.location.search).get("season"),
        );
        const initialYear = years.includes(requestedYear)
          ? requestedYear
          : years[0];
        await loadSeason(initialYear);
      }
    } catch (loadError) {
      console.error("[history] Could not load tournament history", loadError);
      if (mountedRef.current) {
        setError("Tournament history is temporarily unavailable.");
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [loadSeason, router]);

  useEffect(() => {
    mountedRef.current = true;
    const timer = window.setTimeout(() => void loadHistory(), 0);
    return () => {
      mountedRef.current = false;
      window.clearTimeout(timer);
    };
  }, [loadHistory]);

  const leaderboard = useMemo(
    () =>
      model
        ? buildLeaderboard(model, games, profiles, brackets)
        : {
            rows: [],
            championshipComplete: false,
            championshipTotal: null,
            pot: 0,
          },
    [brackets, games, model, profiles],
  );
  const championship = games.find((game) => game.round_number === 6);
  const champion = championship
    ? championship.home_winner
      ? championship.home_team_name
      : championship.away_winner
        ? championship.away_team_name
        : "To be determined"
    : "To be determined";
  const championshipScore =
    championship?.home_score !== null &&
    championship?.home_score !== undefined &&
    championship.away_score !== null
      ? `${championship.home_score}–${championship.away_score}`
      : "—";

  async function signOut(scope: AccountSignOutScope) {
    const result = await supabase?.auth.signOut({ scope });
    if (result?.error) throw result.error;
    router.replace("/");
    router.refresh();
  }

  async function chooseYear(year: number) {
    resetMobileSwipe();
    setLoadingSeason(true);
    const loaded = await loadSeason(year);
    if (loaded) {
      router.replace(getMarchMadnessHistoryPath(year), { scroll: false });
    }
    if (mountedRef.current) setLoadingSeason(false);
  }

  function showMobileHistoryView(
    view: MobileHistoryView,
    scrollTarget: "page-top" | "results" = "page-top",
  ) {
    resetMobileSwipe();
    setMobileHistoryView(view);
    window.requestAnimationFrame(() => {
      if (scrollTarget === "results") {
        document
          .getElementById("history-results")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      } else {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    });
  }

  function openMobileStandingBracket(bracketId: string) {
    setSelectedBracketId(bracketId);
    showMobileHistoryView("bracket", "results");
    mobileBracketTabRef.current?.focus({ preventScroll: true });
  }

  if (loading) {
    return (
      <main className={styles.loading}>
        <LoaderCircle className={styles.spinner} size={30} />
        <span>Opening tournament history…</span>
      </main>
    );
  }

  if (error || !profile) {
    return (
      <main className={styles.loading}>
        <Trophy size={38} />
        <strong>Tournament history unavailable</strong>
        <span>{error || "Please try again shortly."}</span>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            setError("");
            void loadHistory();
          }}
        >
          Try again
        </button>
      </main>
    );
  }

  const historyHref = getMarchMadnessHistoryPath(selectedYear);

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <ZmmHeaderBrand className={styles.headerBrand} />
        <TournamentViewSwitcher
          activeView="brackets"
          spreadsheetAvailable={selectedYear !== null}
          bracketsHref={historyHref}
          spreadsheetHref={getMarchMadnessSpreadsheetPath(selectedYear)}
        />
        <div className={styles.headerUserActions}>
          {isCommissioner && (
            <Link
              className={styles.headerCommissionerButton}
              href={getCommissionerHref(historyHref)}
            >
              <ShieldCheck size={16} aria-hidden="true" />
              Commissioner
            </Link>
          )}
          <AccountMenu
            profile={profile}
            isCommissioner={isCommissioner}
            commissionerReturnTo={historyHref}
            commissionerShortcutVisible
            historyShortcutVisible={false}
            onSignOut={signOut}
          />
        </div>
      </header>

      {isMobileTournamentViewport && historyYears.length > 0 && (
        <nav
          className={`${styles.mobileTournamentTabs} ${styles.mobileHistoryTabs}`}
          aria-label="Tournament history sections"
          ref={mobileTabBarRef}
          {...mobileSwipeHandlers}
        >
          {MOBILE_HISTORY_TABS.map(([view, label]) => (
            <button
              type="button"
              key={view}
              ref={view === "bracket" ? mobileBracketTabRef : undefined}
              className={
                mobileHistoryView === view
                  ? styles.mobileTournamentTabActive
                  : ""
              }
              onClick={() => showMobileHistoryView(view)}
              aria-current={
                mobileHistoryView === view ? "page" : undefined
              }
            >
              {label}
            </button>
          ))}
        </nav>
      )}

      <div
        className={styles.historySwipeHeader}
        {...(isMobileTournamentViewport ? mobileSwipeHandlers : {})}
      >
        <section className={styles.historyHero} id="top">
          <h1>Tournament history</h1>
          <div className={styles.historyControls}>
            <Link className={styles.historyAction} href={MARCH_MADNESS_PATH} draggable={!isMobileTournamentViewport}>
              <House size={17} aria-hidden="true" />
              Back to current
            </Link>
            {historyYears.length > 0 && (
              <label className={styles.historyYearPicker}>
                <span>Season</span>
                <select
                  value={selectedYear ?? ""}
                  onChange={(event) =>
                    void chooseYear(Number(event.target.value))
                  }
                  disabled={loadingSeason}
                  data-tournament-swipe-select
                >
                  {historyYears.map((year) => (
                    <option value={year} key={year}>
                      {year}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {createBracketAvailable && (
              <Link className={styles.historyAction} href={MARCH_MADNESS_PICKS_PATH} draggable={!isMobileTournamentViewport}>
                <ArrowLeft size={17} aria-hidden="true" />
                Back to create bracket
              </Link>
            )}
          </div>
        </section>

        {historyYears.length > 0 && !loadingSeason && model && selectedYear !== null && (
          <TournamentHistorySummary
            seasonYear={selectedYear}
            champion={champion}
            championshipScore={championshipScore}
            bracketCount={brackets.length}
            poolWinner={leaderboard.rows[0]?.displayName ?? "—"}
          />
        )}
      </div>

      {historyYears.length === 0 ? (
        <section className={styles.historyEmpty}>
          <CalendarDays size={34} aria-hidden="true" />
          <span>NO COMPLETED PAST SEASONS YET</span>
          <h2>The archive begins after this tournament.</h2>
          <p>
            Once a future season starts, the completed {new Date().getFullYear()}{" "}
            tournament will appear here automatically with its brackets,
            standings, and final outcomes.
          </p>
        </section>
      ) : loadingSeason || !model || selectedYear === null ? (
        <section className={styles.historyEmpty}>
          <LoaderCircle className={styles.spinner} size={30} />
          <strong>Loading the selected season…</strong>
        </section>
      ) : (
        <>
          <section
            id="history-results"
            className={`${styles.tournamentWorkspace} ${
              isMobileTournamentViewport ? styles.mobileSwipeWorkspace : ""
            } ${
              leaderboardCollapsed ? styles.tournamentWorkspaceCollapsed : ""
            } ${
              mobileHistoryView === "bracket"
                ? styles.mobileBracketActive
                : styles.mobileLeaderboardActive
            }`}
            aria-label={`${selectedYear} brackets and final standings`}
            ref={mobileWorkspaceRef}
            {...(isMobileTournamentViewport ? mobileSwipeHandlers : {})}
          >
            <div
              className={styles.bracketPane}
              data-tournament-swipe-panel="bracket"
              data-tournament-swipe-active={mobileHistoryView === "bracket" || undefined}
              inert={isMobileTournamentViewport && mobileHistoryView !== "bracket"}
            >
              {leaderboardCollapsed && (
                <div className={styles.showLeaderboardBar}>
                  <button
                    type="button"
                    onClick={() => setLeaderboardCollapsed(false)}
                    aria-expanded="false"
                    aria-controls="history-leaderboard"
                  >
                    <PanelRightOpen size={16} aria-hidden="true" />
                    Show leaderboard
                  </button>
                </div>
              )}
              <TournamentBracketViewer
                model={model}
                games={games}
                brackets={brackets}
                currentUserId={userId}
                leaderboardRows={leaderboard.rows}
                selectedBracketId={selectedBracketId}
                onSelectBracket={setSelectedBracketId}
              />
            </div>
            <aside
              id="history-leaderboard"
              className={`${styles.leaderboardPane} ${leaderboardCollapsed ? styles.leaderboardPaneCollapsed : ""}`}
              data-tournament-swipe-panel="leaderboard"
              data-tournament-swipe-active={mobileHistoryView === "leaderboard" || undefined}
              inert={isMobileTournamentViewport && mobileHistoryView !== "leaderboard"}
            >
              <Leaderboard
                headingLabel={`FINAL ${selectedYear} RESULTS`}
                actions={
                  <button
                    type="button"
                    onClick={() => setLeaderboardCollapsed(true)}
                    aria-expanded="true"
                    aria-controls="history-leaderboard"
                    aria-label="Minimize leaderboard"
                  >
                    <PanelRightClose size={15} aria-hidden="true" />
                    Hide
                  </button>
                }
                rows={leaderboard.rows}
                currentUserId={userId}
                seasonYear={selectedYear}
                selectedBracketId={selectedBracketId}
                onSelectBracket={
                  isMobileTournamentViewport
                    ? openMobileStandingBracket
                    : setSelectedBracketId
                }
              />
              <p className={styles.payoutNote}>
                Final standings include championship tiebreaker rules.
              </p>
            </aside>
          </section>
        </>
      )}
    </main>
  );
}
