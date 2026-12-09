"use client";

import { Check, Clock3, Copy, LoaderCircle, LockKeyhole, MapPin, Pencil, Plus, Printer, Save, Trash2, TriangleAlert, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { usePickAutosave, usePickEdits } from "@/lib/use-pick-autosave";
import { flushSync } from "react-dom";
import { GameLoadingScreen } from "@/components/game-loading-screen";
import { tournamentReturnHref } from "@/lib/auth-navigation";
import { isCommissionerUser } from "@/lib/commissioner";
import { formatEntryCountdown } from "@/lib/entry-countdown";
import { supabase } from "@/lib/supabase";
import { BOWL_GAMES_PATH, BOWL_HISTORY_PATH, BOWL_PICKS_PATH, BOWL_SIGN_IN_PATH } from "@/lib/tournament-navigation";
import { getBowlStartingEntryPath } from "@/lib/tournament-preference";
import {
  areZBowlPicksOpen, changeZBowlPick, deriveZBowlBoard, getZBowlMissingPicks, isZBowlLocked, isZBowlTiebreakValid, scoreZBowlEntry, zbowlMaxPoints,
  type ZBowlEntry, type ZBowlGame, type ZBowlSeason,
  type ZBowlTeam,
} from "@/lib/zbowl";
import styles from "./bowl-games.module.css";
import { bowlSeasonGames, currentBowlSeason, ZBOWL_ENTRY_FIELDS } from "./bowl-games-data";
import { BowlGamesHeader } from "./bowl-games-header";
import type { AccountSignOutScope } from "../zmm/account-menu";
import { PlayoffBracket } from "./playoff-bracket";
import { PrintableBowlBracket } from "./printable-bowl-bracket";
import { PrintBracketDialog, type PrintBracketMode } from "../bracket/print-bracket-dialog";
import bracketStyles from "../bracket/bracket.module.css";

const KICKOFF = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", month: "short", day: "numeric",
  hour: "numeric", minute: "2-digit", timeZoneName: "short",
});
const NEW_ENTRY = "new";
const VENMO_PROFILE_URL = "https://venmo.com/u/Luke-Zerona";

type Schedule = { season: ZBowlSeason; games: ZBowlGame[] };
type Editor = { id: string | null; name: string; picks: Record<string, string>; tiebreak: string };
type DisplayMatchup = ReturnType<typeof deriveZBowlBoard>["board"][number];
const readEditor = (entry: ZBowlEntry): Editor => ({
  id: entry.id, name: entry.display_name, picks: entry.picks,
  tiebreak: entry.tiebreaker_total?.toString() ?? "",
});

function BowlMatchup({ matchup, locked, onPick, showMissing }: {
  matchup: DisplayMatchup; locked: boolean; onPick: (key: string, id: string) => void; showMissing: boolean;
}) {
  const { game, top, bottom, winner } = matchup;
  const pickButton = (team: ZBowlTeam | null, source: string | null) => (
    <button
      type="button"
      className={styles.team}
      disabled={!team || locked || game.status === "canceled"}
      aria-pressed={Boolean(team && team.id === winner?.id)}
      aria-label={team ? `Pick ${team.name} to win${team.record ? `, record ${team.record}` : ""}` : undefined}
      onClick={() => { if (team) onPick(game.game_key, team.id); }}
    >
      {team?.seed && <span className={styles.seed}>#{team.seed}</span>}
      <span className={styles.bowlTeamName}>
        {team?.name ?? (source ? "Awaiting your pick" : "TBD")}
        {team?.record && <> <small>({team.record})</small></>}
      </span>
      {team && team.id === winner?.id && <Check size={15} aria-hidden="true" />}
    </button>
  );

  return (
    <article className={styles.matchup} aria-label={game.title} data-missing={showMissing && !winner && game.status !== "canceled"}>
      <div className={styles.gameInfo}>
        <strong>{game.title}</strong>
        <div className={game.venue ? styles.venueMeta : undefined}>
          <div className={styles.scheduleMeta}>
            <time dateTime={game.kickoff_at}>{KICKOFF.format(new Date(game.kickoff_at))}</time>
            {game.broadcast && <span>{game.broadcast}</span>}
          </div>
          {game.venue && <span className={styles.venue}><MapPin size={12} aria-hidden="true" /><span>{game.venue}</span></span>}
        </div>
      </div>
      <div className={styles.teams}>
        {pickButton(top, game.top_from)}
        {pickButton(bottom, game.bottom_from)}
      </div>
    </article>
  );
}

export default function BowlGamesPage() {
  const router = useRouter();
  const leaving = useRef(false);
  const [username, setUsername] = useState("");
  const [isCommissioner, setIsCommissioner] = useState(false);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [entries, setEntries] = useState<ZBowlEntry[]>([]);
  const [draft, setDraft] = useState<Editor | null>(null);
  const [baseline, setBaseline] = useState<Editor | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean; warning?: boolean; paymentReminder?: boolean } | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const [saving, setSaving] = useState(false);
  const [saveSucceeded, setSaveSucceeded] = useState(false);
  const edits = usePickEdits();
  const [familyBusy, setFamilyBusy] = useState(false);
  const [deletingEntry, setDeletingEntry] = useState(false);
  const [familyAction, setFamilyAction] = useState<"rename" | "add" | null>(null);
  const [familyName, setFamilyName] = useState("");
  const [showPrintOptions, setShowPrintOptions] = useState(false);
  const [printMode, setPrintMode] = useState<PrintBracketMode | null>(null);
  const [tab, setTab] = useState<"bowls" | "playoff">("bowls");
  const [showMissing, setShowMissing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let canceled = false;
    async function load() {
      const db = supabase;
      if (!db) throw new Error("No connection");
      const auth = await db.auth.getUser();
      if (canceled) return;
      if (!auth.data.user) {
        router.replace(`${BOWL_SIGN_IN_PATH}&view=picks`);
        return;
      }
      const [profile, seasons] = await Promise.all([
        db.from("profiles").select("username").eq("user_id", auth.data.user.id).maybeSingle(),
        currentBowlSeason(db),
      ]);
      if (canceled) return;
      if (profile.error || seasons.error) throw new Error("Could not load pool");
      if (!profile.data) {
        router.replace(tournamentReturnHref("/accept-invite", BOWL_PICKS_PATH));
        return;
      }
      setUsername(profile.data.username);
      setIsCommissioner(isCommissionerUser(auth.data.user));
      const season = seasons.data;
      if (!season) {
        setLoadState("empty");
        return;
      }
      if (isZBowlLocked(season, Date.now())) {
        router.replace(getBowlStartingEntryPath());
        return;
      }
      if (!areZBowlPicksOpen(season, Date.now())) {
        router.replace(BOWL_GAMES_PATH);
        return;
      }
      const [games, ownEntries] = await Promise.all([
        bowlSeasonGames(db, season.season_key),
        db.from("zbowl_entries").select(ZBOWL_ENTRY_FIELDS).eq("season_key", season.season_key)
          .eq("user_id", auth.data.user.id).order("created_at").order("id"),
      ]);
      if (canceled) return;
      if (games.error || ownEntries.error) throw new Error("Could not load picks");
      const saved = ownEntries.data as ZBowlEntry[];
      const initial = readEditor(saved[0] ?? {
        id: null, display_name: profile.data.username, picks: {}, tiebreaker_total: null,
      });
      setSchedule({ season, games: games.data });
      setEntries(saved);
      setDraft(initial);
      setBaseline(initial);
      setNow(Date.now());
      setLoadState("ready");
    }
    void load().catch(() => { if (!canceled) setLoadState("error"); });
    return () => { canceled = true; };
  }, [router]);

  useEffect(() => {
    if (!schedule) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    document.addEventListener("visibilitychange", syncClock);
    function syncClock() { setNow(Date.now()); }
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", syncClock); };
  }, [schedule]);

  const locked = !schedule || isZBowlLocked(schedule.season, now);
  const cutoffReached = schedule !== null && locked;
  const dirty = draft !== baseline;
  const editingBusy = familyBusy || deletingEntry;
  const busy = saving || editingBusy;
  const selectedEntryIndex = entries.findIndex((entry) => entry.id === draft?.id);
  const canDeleteEntry = selectedEntryIndex > 0;
  useEffect(() => {
    if (!cutoffReached) return;
    const timer = window.setTimeout(() => router.replace(getBowlStartingEntryPath()), 2_000);
    return () => window.clearTimeout(timer);
  }, [cutoffReached, router]);

  useEffect(() => {
    if (!dirty || cutoffReached) return;
    function warn(event: BeforeUnloadEvent) {
      if (leaving.current) return;
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, cutoffReached]);

  const derived = useMemo(() => deriveZBowlBoard(schedule?.games ?? [], draft?.picks ?? {}), [schedule, draft?.picks]);
  const missing = useMemo(() => getZBowlMissingPicks(derived.board, draft?.tiebreak ?? ""), [derived.board, draft?.tiebreak]);
  const bowlsNeedAttention = showMissing && missing.bowls > 0;
  const playoffNeedsAttention = showMissing && (missing.playoff > 0 || missing.tiebreak);
  const bowls = derived.board.filter((matchup) => matchup.game.round_number === 0);
  const saveState = locked ? "locked" : saving ? "saving" : saveSucceeded && !dirty ? "saved" : "idle";
  const expected = derived.board.filter(({ game }) => game.status !== "canceled").length;
  const selected = Object.keys(derived.picks).length;
  const finishedCount = schedule?.games.filter((game) => game.status === "final").length ?? 0;
  const playoffPoints = zbowlMaxPoints(schedule?.games.filter((game) => game.round_number > 0) ?? []);
  const autosave = usePickAutosave({
    enabled: Boolean(supabase && schedule && draft && !locked && !busy && !familyAction && dirty &&
      (draft.id || selected > 0 || isZBowlTiebreakValid(draft.tiebreak))),
    revision: edits.revision,
    deadline: schedule?.season.entries_lock_at ?? null,
    save,
  });

  function allowLeaving() {
    return !busy && (!dirty || window.confirm("This bracket has unsaved changes. Leave and discard them?"));
  }

  function allowLeavingPage() {
    if (!allowLeaving()) return false;
    leaving.current = true;
    return true;
  }

  function switchEntry(id: string) {
    if (!allowLeaving()) return;
    const entry = entries.find((candidate) => candidate.id === id);
    if (!entry) return;
    const next = readEditor(entry);
    setDraft(next);
    setBaseline(next);
    setMessage(null);
    setShowMissing(false);
    setSaveSucceeded(false);
    setFamilyAction(null);
  }

  function openFamilyAction(action: "rename" | "add") {
    if (!draft || locked || busy) return;
    setFamilyAction(familyAction === action ? null : action);
    setFamilyName(action === "rename" ? draft.name : "");
    setMessage(null);
  }

  async function submitFamilyAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const db = supabase;
    if (!db || !schedule || !draft || !familyAction || busy) return;
    if (isZBowlLocked(schedule.season, Date.now())) {
      setNow(Date.now());
      setMessage({ error: true, text: "Entries are locked. Your brackets weren’t changed." });
      return;
    }
    const displayName = familyName.trim();
    if (displayName.length < 1 || displayName.length > 60) {
      setMessage({ error: true, text: "Enter a display name between 1 and 60 characters." });
      return;
    }
    if (familyAction === "rename" && !draft.id) {
      edits.markEdited();
      setDraft({ ...draft, name: displayName });
      setSaveSucceeded(false);
      setFamilyAction(null);
      return;
    }
    const copy = familyAction === "add" && (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "copy";
    if (copy && draft.tiebreak && !isZBowlTiebreakValid(draft.tiebreak)) {
      setMessage({ error: true, text: "Enter a nonnegative whole-number tiebreaker before copying." });
      return;
    }
    if (familyAction === "add" && !allowLeaving()) return;
    setFamilyBusy(true);
    setMessage(null);
    try {
      const result = familyAction === "rename" && draft.id
        ? await db.from("zbowl_entries").update({ display_name: displayName }).eq("id", draft.id)
          .eq("season_key", schedule.season.season_key).select(ZBOWL_ENTRY_FIELDS).single()
        : await db.from("zbowl_entries").insert({
          season_key: schedule.season.season_key,
          display_name: displayName, picks: copy ? derived.picks : {},
          tiebreaker_total: copy && draft.tiebreak ? Number(draft.tiebreak) : null,
        }).select(ZBOWL_ENTRY_FIELDS).single();
      if (result.error || !result.data) {
        setMessage({ error: true, text: result.error?.code === "23505"
          ? "You already have a bracket with that display name."
          : "Your bracket couldn’t be updated. Please try again." });
        return;
      }
      const saved = result.data as ZBowlEntry;
      const next = readEditor(saved);
      setEntries((old) => familyAction === "rename" ? old.map((entry) => entry.id === saved.id ? saved : entry) : [...old, saved]);
      setBaseline(next);
      setDraft(familyAction === "rename" && dirty ? { ...draft, name: next.name } : next);
      setSaveSucceeded(false);
      setFamilyAction(null);
      if (familyAction === "add") setShowMissing(false);
      setMessage({ text: familyAction === "rename" ? "Display name updated." : copy ? "Bracket copied." : "Blank bracket created." });
    } catch {
      setMessage({ error: true, text: "Your bracket couldn’t be updated. Please try again." });
    } finally {
      setFamilyBusy(false);
    }
  }

  async function deleteEntry() {
    const db = supabase;
    if (!db || !schedule || !draft?.id || !canDeleteEntry || busy) return;
    if (isZBowlLocked(schedule.season, Date.now())) {
      setNow(Date.now());
      setMessage({ error: true, text: "Entries are locked. Your brackets weren’t changed." });
      return;
    }
    if (!window.confirm(`Delete ${draft.name}’s bracket and discard any unsaved changes to it? This cannot be undone.`)) return;

    setDeletingEntry(true);
    setMessage(null);
    try {
      const { data: deleted, error } = await db.from("zbowl_entries").delete()
        .eq("id", draft.id).eq("season_key", schedule.season.season_key).select("id").maybeSingle();
      if (error || !deleted) {
        const lockPassed = isZBowlLocked(schedule.season, Date.now());
        setNow(Date.now());
        setMessage({ error: true, text: lockPassed || /picks are locked/i.test(error?.message ?? "")
          ? "Entries are locked. Your bracket wasn’t deleted."
          : "We couldn’t delete this bracket. Refresh and try again." });
        return;
      }

      const remaining = entries.filter((entry) => entry.id !== deleted.id);
      const primary = readEditor(remaining[0]);
      setEntries(remaining);
      setDraft(primary);
      setBaseline(primary);
      setShowMissing(false);
      setSaveSucceeded(false);
      setFamilyAction(null);
      setMessage({ text: "Extra bracket deleted." });
    } catch {
      setMessage({ error: true, text: "We couldn’t delete this bracket. Refresh and try again." });
    } finally {
      setDeletingEntry(false);
    }
  }

  function pick(gameKey: string, teamId: string) {
    if (!schedule || locked || editingBusy) return;
    edits.markEdited();
    setDraft((old) => old && ({ ...old, picks: changeZBowlPick(schedule.games, old.picks, gameKey, teamId) }));
    setSaveSucceeded(false);
    setMessage(null);
  }

  function changeTiebreaker(tiebreak: string) {
    if (locked || editingBusy) return;
    edits.markEdited();
    setDraft((old) => old && ({ ...old, tiebreak }));
    setSaveSucceeded(false);
    setMessage(null);
  }

  async function save() {
    const db = supabase;
    if (!db || !schedule || !draft || busy || leaving.current) return;
    if (isZBowlLocked(schedule.season, Date.now())) {
      setNow(Date.now());
      setMessage({ error: true, text: "Picks are locked. Your changes weren’t saved." });
      return;
    }
    const name = draft.name.trim();
    const tiebreaker = draft.tiebreak === "" ? null : Number(draft.tiebreak);
    const missingCount = missing.bowls + missing.playoff;
    const incomplete = missingCount > 0 || missing.tiebreak;
    setShowMissing(incomplete);
    if (!name || (tiebreaker !== null && !isZBowlTiebreakValid(draft.tiebreak))) {
      setMessage({ error: true, text: "Enter a display name and use a nonnegative whole number for total points." });
      return;
    }
    if (!autosave.begin()) return;
    const revision = edits.latest.current;
    setSaving(true);
    setSaveSucceeded(false);
    setMessage(null);
    try {
      const values = { display_name: name, picks: derived.picks, tiebreaker_total: tiebreaker };
      const result = draft.id
        ? await db.from("zbowl_entries").update(values).eq("id", draft.id).select(ZBOWL_ENTRY_FIELDS).single()
        : await db.from("zbowl_entries").insert({ ...values, season_key: schedule.season.season_key }).select(ZBOWL_ENTRY_FIELDS).single();
      if (result.error || !result.data) {
        const lockPassed = isZBowlLocked(schedule.season, Date.now());
        setNow(Date.now());
        setMessage({
          error: true,
          text: lockPassed || /picks are locked/i.test(result.error?.message ?? "")
            ? "Picks are locked. Your changes weren’t saved."
            : result.error?.code === "23505" ? "You already have an entry with that display name."
              : "Your picks couldn’t be saved. Please try again.",
        });
        return;
      }
      const saved = result.data as ZBowlEntry;
      setEntries((old) => old.some((entry) => entry.id === saved.id)
        ? old.map((entry) => entry.id === saved.id ? saved : entry) : [...old, saved]);
      const next = readEditor(saved);
      const newerEdits = revision !== edits.latest.current;
      setDraft((current) => newerEdits && current ? { ...current, id: next.id } : next);
      setBaseline(next);
      if (newerEdits) return;
      setSaveSucceeded(true);
      setMessage(incomplete ? {
        warning: true,
        text: `Draft saved. Still needed: ${[
          missingCount > 0 ? `${missingCount} pick${missingCount === 1 ? "" : "s"}` : "",
          missing.tiebreak ? "the championship tiebreaker" : "",
        ].filter(Boolean).join(" and ")}.`,
      } : { text: "Bracket complete. All picks and your tiebreaker are saved.",
        paymentReminder: !schedule.season.is_practice });
    } catch {
      setMessage({ error: true, text: "Your picks couldn’t be saved. Please try again." });
    } finally {
      autosave.end();
      setSaving(false);
    }
  }

  async function signOut(scope: AccountSignOutScope) {
    if (!allowLeavingPage()) return;
    try {
      const result = await supabase?.auth.signOut({ scope });
      if (result?.error) throw result.error;
    } catch (error) {
      leaving.current = false;
      throw error;
    }
    router.replace(BOWL_SIGN_IN_PATH);
  }

  function printBracket(mode: PrintBracketMode) {
    flushSync(() => {
      setShowPrintOptions(false);
      setPrintMode(mode);
    });
    window.print();
  }

  const score = schedule && draft && finishedCount ? scoreZBowlEntry(schedule.games, {
    id: draft.id, display_name: draft.name, picks: draft.picks,
    tiebreaker_total: draft.tiebreak ? Number(draft.tiebreak) : null,
  }) : null;

  if (loadState === "loading") return <GameLoadingScreen game="bowl-games" />;
  if (cutoffReached) {
    return (
      <main className={styles.page}>
        <div className={styles.content}>
          <section className={styles.panel}>
            <p role="status">Entries are locked. {dirty && !saving
              ? "Some changes weren’t saved before the cutoff. " : ""}Opening your results view…</p>
          </section>
        </div>
      </main>
    );
  }

  const deadline = schedule?.season.entries_lock_at;
  const remaining = deadline ? Date.parse(deadline) - now : 0;
  const urgent = remaining < 86_400_000;
  const CountdownIcon = urgent ? TriangleAlert : Clock3;
  const countdown = deadline && !locked ? (
    <time className={`${bracketStyles.entryCountdown}${urgent ? ` ${bracketStyles.entryCountdownUrgent}` : ""}`}
      dateTime={deadline} title={KICKOFF.format(new Date(deadline))}>
      <CountdownIcon size={16} aria-hidden="true" />
      <span className={bracketStyles.entryCountdownCopy}>
        <span>Entries lock in</span> <strong>{formatEntryCountdown(remaining)}</strong>
      </span>
    </time>
  ) : null;
  const saveButtonLabel = saveState === "saved" ? "Bracket saved"
    : saveState === "saving" ? "Saving bracket" : locked ? "Entries locked" : "Save picks";

  return (
    <>
    <main className={`${bracketStyles.page} ${printMode ? styles.hidePicksOnPrint : ""}`}>
      <BowlGamesHeader username={username} view="picks" isCommissioner={isCommissioner} allowLeaving={allowLeavingPage}
        onOpenHistory={() => { if (allowLeavingPage()) router.push(BOWL_HISTORY_PATH); }} onSignOut={signOut} />

        {loadState !== "ready" || !schedule || !draft ? (
          <section className={`${styles.content} ${styles.panel}`}>
            <h1>Zerona Bowl Games</h1>
            <p role="status">{loadState === "empty" ? "The bowl schedule hasn’t been published yet." : "Bowl Games is temporarily unavailable."}</p>
            {loadState === "error" && <button className={styles.secondary} type="button" onClick={() => window.location.reload()}>Retry</button>}
          </section>
        ) : (
          <>
            <div className={bracketStyles.hero}>
              <span className={`${bracketStyles.kicker} ${styles.editorSeason}`}>{schedule.season.label}</span>
            </div>
            <div className={bracketStyles.controlArea}>
              {countdown && <div className={bracketStyles.mobileEntryCountdown}>{countdown}</div>}
              <section className={bracketStyles.identityCard} aria-label="Family bracket">
                <div className={bracketStyles.bracketSelector}>
                <label htmlFor="bowl-family-bracket">FAMILY BRACKET</label>
                {familyAction === "rename" ? (
                  <form className={bracketStyles.renameBracketForm} onSubmit={submitFamilyAction}>
                    <input id="bowl-family-bracket" value={familyName} onChange={(event) => setFamilyName(event.target.value)} aria-label="Family bracket name"
                      autoFocus required maxLength={60} disabled={busy || locked} />
                    <button type="submit" aria-label="Save bracket name" disabled={busy || locked}><Check size={17} aria-hidden="true" /></button>
                    <button type="button" aria-label="Cancel bracket name change" onClick={() => setFamilyAction(null)} disabled={busy}><X size={17} aria-hidden="true" /></button>
                  </form>
                ) : (
                  <div className={bracketStyles.bracketSelectorRow}>
                    <select id="bowl-family-bracket" aria-label="Choose a family bracket" value={draft.id ?? NEW_ENTRY} onChange={(event) => switchEntry(event.target.value)} disabled={busy}>
                      {!draft.id && <option value={NEW_ENTRY}>{draft.name.trim() || "New entry"} (unsaved)</option>}
                      {entries.map((entry, index) => <option key={entry.id} value={entry.id ?? ""}>
                        {entry.display_name}{index === 0 ? " (Primary)" : ""}
                      </option>)}
                    </select>
                    <button className={bracketStyles.bracketIconButton} type="button" aria-label="Rename this bracket" title="Rename this bracket"
                      onClick={() => openFamilyAction("rename")} disabled={locked || busy}><Pencil size={15} aria-hidden="true" /></button>
                    <button className={bracketStyles.bracketIconButton} type="button" aria-label="Add another family bracket" title="Add another family bracket"
                      onClick={() => openFamilyAction("add")} aria-expanded={familyAction === "add"} disabled={locked || busy || !draft.id}><Plus size={17} aria-hidden="true" /></button>
                    {canDeleteEntry && (
                      <button className={`${bracketStyles.bracketIconButton} ${bracketStyles.deleteBracketButton}`} type="button"
                        aria-label={`Delete ${draft.name} bracket`} title="Delete this extra bracket"
                        onClick={() => void deleteEntry()} disabled={locked || busy}>
                        {deletingEntry ? <LoaderCircle className={bracketStyles.spinner} size={17} aria-hidden="true" /> : <Trash2 size={17} aria-hidden="true" />}
                      </button>
                    )}
                  </div>
                )}
                </div>
                {familyAction === "add" && (
                  <form className={bracketStyles.addBracketForm} onSubmit={submitFamilyAction}>
                    <input aria-label="New bracket display name" placeholder="Family member display name" value={familyName}
                      onChange={(event) => setFamilyName(event.target.value)} autoFocus required maxLength={60} disabled={busy || locked} />
                    <button type="submit" value="blank" disabled={busy || locked}><Plus size={15} aria-hidden="true" /> Create blank</button>
                    <button type="submit" value="copy" disabled={busy || locked}><Copy size={15} aria-hidden="true" /> Copy current</button>
                  </form>
                )}
              </section>

              <section className={`${bracketStyles.bracketToolbar} ${bracketStyles.inlineMobileToolbar}`} aria-label="Bracket progress">
                <div className={bracketStyles.progressCopy}>
                  <span>{selected} of {expected} picks complete{score && ` · ${score.points} pts`}</span>
                  <div className={bracketStyles.progressTrack} role="progressbar" aria-label="Picks complete"
                    aria-valuenow={selected} aria-valuemax={Math.max(1, expected)}>
                    <i style={{ width: `${(selected / Math.max(1, expected)) * 100}%` }} />
                  </div>
                  {countdown && <div className={styles.desktopEntryCountdown}>{countdown}</div>}
                  <span className={bracketStyles.autosaveStatus} role="status">{saving ? "Saving…" : dirty ? "Unsaved changes" : draft.id
                    ? (missing.bowls || missing.playoff || missing.tiebreak ? "Saved · Incomplete" : "Saved · Bracket complete")
                    : ""}</span>
                </div>
                <div className={bracketStyles.toolbarActions}>
                  <button className={bracketStyles.printButton} type="button" onClick={() => setShowPrintOptions(true)} aria-label="Print bracket" title="Print bracket">
                    <Printer size={18} aria-hidden="true" />
                  </button>
                  <button className={saveState === "saved" ? bracketStyles.saveSuccessButton : undefined} type="button"
                    onClick={save} disabled={saveState !== "idle" || busy} aria-label={saveButtonLabel} title={saveButtonLabel}>
                    {saveState === "saving" ? <LoaderCircle className={bracketStyles.spinner} size={18} aria-hidden="true" />
                      : saveState === "saved" ? <Check size={20} strokeWidth={3} aria-hidden="true" />
                        : saveState === "locked" ? <LockKeyhole size={18} aria-hidden="true" />
                          : <Save size={18} aria-hidden="true" />}
                  </button>
                </div>
              </section>

              {message && <p className={styles.notice} data-error={Boolean(message.error)} data-warning={Boolean(message.warning)}
                data-payment-reminder={message.paymentReminder || undefined} role={message.error || message.warning ? "alert" : "status"}>
                {message.paymentReminder ? (
                  <>
                    Bracket complete. Please send the $10 entry fee on Venmo to{" "}
                    <a href={VENMO_PROFILE_URL} target="_blank" rel="noopener noreferrer">@Luke-Zerona</a>.
                  </>
                ) : message.text}
              </p>}
            </div>

            <div className={bracketStyles.bracketIntro}>
              <h1>{locked ? "Your Bowl Games picks" : "Make your bowl picks"}</h1>
              {schedule.season.is_practice && <p className={styles.caption}>Practice matchups · No production entries</p>}
            </div>

            <section className={`${styles.panel} ${styles.editorMatches}`} aria-label="Z-Bowl picks">
              <div className={styles.tabs} aria-label="Pick view">
                <button type="button" aria-pressed={tab === "bowls"} data-missing={bowlsNeedAttention}
                  aria-label={bowlsNeedAttention ? `Bowl Games, ${missing.bowls} missing ${missing.bowls === 1 ? "pick" : "picks"}` : undefined}
                  onClick={() => setTab("bowls")}>
                  Bowl Games {bowlsNeedAttention && <span className={styles.missingBadge} aria-hidden="true">{missing.bowls}</span>}
                </button>
                <button type="button" aria-pressed={tab === "playoff"} data-missing={playoffNeedsAttention}
                  aria-label={playoffNeedsAttention ? `Playoff Bracket, ${[
                    missing.playoff > 0 ? `${missing.playoff} missing ${missing.playoff === 1 ? "pick" : "picks"}` : "",
                    missing.tiebreak ? "missing tiebreaker" : "",
                  ].filter(Boolean).join(" and ")}` : undefined}
                  onClick={() => setTab("playoff")}>
                  Playoff Bracket {playoffNeedsAttention && <span className={styles.missingBadge} aria-hidden="true">{missing.playoff + Number(missing.tiebreak)}</span>}
                </button>
              </div>
              {tab === "bowls" ? (
                <>
                  <h2>Non-playoff bowls</h2>
                  <p className={styles.caption}>Pick each winner · 1 point per game</p>
                  <div className={styles.bowlGrid}>{bowls.map((item) =>
                    <BowlMatchup key={item.game.game_key} matchup={item} locked={locked || editingBusy} onPick={pick} showMissing={showMissing} />,
                  )}</div>
                </>
              ) : (
                <>
                  <h2>College Football Playoff</h2>
                  <p className={styles.caption}>{playoffPoints} possible playoff points</p>
                  <PlayoffBracket matchups={derived.board} tiebreak={draft.tiebreak} showMissing={showMissing}
                    readOnly={locked || editingBusy} onPick={pick}
                    onTiebreakChange={changeTiebreaker} />
                </>
              )}
            </section>
          </>
        )}
      <PrintBracketDialog open={showPrintOptions} onClose={() => setShowPrintOptions(false)} onSelect={printBracket} />
    </main>
    {printMode && schedule && draft && <PrintableBowlBracket mode={printMode} games={schedule.games} picks={derived.picks}
      seasonLabel={schedule.season.label} entryName={draft.name} tiebreak={draft.tiebreak} />}
    </>
  );
}
