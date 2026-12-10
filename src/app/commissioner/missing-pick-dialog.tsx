"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { LoaderCircle, Save, X } from "lucide-react";
import { isValidTiebreaker, TIEBREAKER_MATCHUP_ID, type MissingPickGame } from "@/lib/commissioner-missing-picks";
import styles from "./commissioner.module.css";

const gameTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric",
  hour: "numeric", minute: "2-digit", timeZoneName: "short",
});

type Reply = {
  games?: MissingPickGame[];
  missingCount?: number | null;
  refreshInMs?: number | null;
  note?: string;
  error?: string;
  saved?: { team: string; game: string };
  tiebreaker?: { startsAt: string } | null;
  savedTiebreaker?: number;
};

export function MissingPickDialog({ bracket, bowl, accessToken, onCountChange, onClose }: {
  bracket: { id: string; displayName: string };
  bowl: boolean;
  accessToken: () => Promise<string | null>;
  onCountChange: (bracketId: string, count: number | null) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [games, setGames] = useState<MissingPickGame[]>([]);
  const [missingCount, setMissingCount] = useState<number | null>(null);
  const [tiebreaker, setTiebreaker] = useState<Reply["tiebreaker"]>(null);
  const [total, setTotal] = useState("");
  const [revision, setRevision] = useState(0);
  const [refreshAt, setRefreshAt] = useState<number | null>(null);
  const [matchupId, setMatchupId] = useState("");
  const [pickId, setPickId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const bracketId = bracket.id;
  const endpoint = `/api/commissioner/missing-picks?pool=${bowl ? "z-bowl" : "zmm"}&bracketId=${encodeURIComponent(bracketId)}`;
  const game = games.find((item) => item.matchupId === matchupId);
  const editingTiebreaker = matchupId === TIEBREAKER_MATCHUP_ID && Boolean(tiebreaker);
  const startsAt = editingTiebreaker ? tiebreaker?.startsAt : game?.startsAt;
  const canSave = editingTiebreaker ? /^\d+$/.test(total) && isValidTiebreaker(Number(total)) : Boolean(game && pickId);

  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);

  useEffect(() => {
    if (refreshAt === null || saving) return;
    const timer = window.setTimeout(() => {
      setRefreshAt(null);
      setRevision((value) => value + 1);
    }, Math.min(2_147_483_647, Math.max(0, refreshAt - Date.now())));
    return () => window.clearTimeout(timer);
  }, [refreshAt, saving]);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const token = await accessToken();
        if (controller.signal.aborted) return;
        if (!token) throw new Error("Please sign in again.");
        const response = await fetch(endpoint, { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } });
        const reply: Reply = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error(reply.error ?? "Could not load eligible games.");
        setGames(reply.games ?? []);
        setMissingCount(reply.missingCount ?? null);
        onCountChange(bracketId, reply.missingCount ?? null);
        setRefreshAt(typeof reply.refreshInMs === "number" ? Date.now() + reply.refreshInMs : null);
        setTiebreaker(reply.tiebreaker ?? null);
        setNote(reply.note ?? "");
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load eligible games.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [accessToken, bracketId, endpoint, onCountChange, revision]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !canSave || !confirmed) return;
    setSaving(true);
    setStatus("");
    setError("");
    try {
      const token = await accessToken();
      if (!token) throw new Error("Please sign in again.");
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(editingTiebreaker ? { matchupId, tiebreakerTotal: Number(total) } : { matchupId, pickId }),
      });
      const reply: Reply = await response.json();
      if (!response.ok || (!reply.saved && reply.savedTiebreaker === undefined)) {
        throw new Error(reply.error ?? "Could not save this change.");
      }
      setStatus(reply.saved
        ? `Saved ${reply.saved.team} for ${bracket.displayName}.`
        : `Saved tiebreaker: ${reply.savedTiebreaker} total points.`);
      setGames(reply.games ?? []);
      setMissingCount(reply.missingCount ?? null);
      onCountChange(bracketId, reply.missingCount ?? null);
      setRefreshAt(typeof reply.refreshInMs === "number" ? Date.now() + reply.refreshInMs : null);
      setTiebreaker(reply.tiebreaker ?? null);
      setMatchupId("");
      setPickId("");
      setTotal("");
      setConfirmed(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save this pick.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog className={styles.missingPickDialog} ref={dialog}
      aria-labelledby="missing-pick-title"
      onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
      <div className={styles.missingPickHeader}>
        <div>
          <h2 id="missing-pick-title">Fill missing pick</h2>
          <p>{bracket.displayName}</p>
        </div>
        <button type="button" title="Close" aria-label="Close missing pick" className={styles.editAccountButton}
          disabled={saving} onClick={onClose}><X size={16} aria-hidden="true" /></button>
      </div>
      {!loading && !error && missingCount !== null && (
        <p aria-live="polite"><strong>Total missing picks: {missingCount}</strong></p>
      )}
      <p>{bowl
        ? "Fill blank picks before the game starts. Playoff matchups use the teams picked to advance in this bracket."
        : "Only blank picks for confirmed games that haven’t started can be filled."} Existing picks and tiebreakers can’t be overwritten.</p>
      {status && <p className={styles.missingPickStatus} role="status">{status}</p>}
      {error && <p className={styles.relinkError} role="alert">{error}</p>}
      {loading ? <p role="status">Checking upcoming games…</p> : !games.length && !tiebreaker && !error && (
        <p>{missingCount === 0 ? "No missing picks for upcoming games." : note}</p>
      )}
      {(games.length > 0 || tiebreaker) && !loading && (
        <form className={styles.missingPickForm} onSubmit={save}>
          <label>
            Matchup
            <select required disabled={saving} value={matchupId} onChange={(event) => {
              setMatchupId(event.target.value); setPickId(""); setTotal(""); setConfirmed(false);
            }}>
              <option value="">Choose a matchup</option>
              {games.map((item) => <option key={item.matchupId} value={item.matchupId}>{item.label}</option>)}
              {tiebreaker && <option value={TIEBREAKER_MATCHUP_ID}>Championship tiebreaker</option>}
            </select>
          </label>
          {startsAt && <p>Starts {gameTime.format(new Date(startsAt))}</p>}
          {editingTiebreaker && (
            <label>
              Predicted championship total points
              <input required inputMode="numeric" pattern="[0-9]+" placeholder="0" disabled={saving}
                value={total} onChange={(event) => { setTotal(event.target.value); setConfirmed(false); }} />
            </label>
          )}
          {game && (
            <label>
              Player’s pick
              <select disabled={saving} required value={pickId} onChange={(event) => {
                setPickId(event.target.value); setConfirmed(false);
              }}>
                <option value="">Choose a team</option>
                {game.options.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
              </select>
            </label>
          )}
          {(game || editingTiebreaker) && (
            <label className={styles.missingPickConfirm}>
              <input type="checkbox" disabled={saving || !canSave} checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
              {editingTiebreaker ? "I confirmed this tiebreaker with the player." : "I confirmed this pick with the player."}
            </label>
          )}
          <button type="submit" className={styles.missingPickSubmit} disabled={saving || !canSave || !confirmed}>
            {saving ? <LoaderCircle size={16} aria-hidden="true" /> : <Save size={16} aria-hidden="true" />}
            {saving ? "Saving…" : editingTiebreaker ? "Save tiebreaker" : "Save pick"}
          </button>
        </form>
      )}
      {error && <button type="button" className={styles.missingPickAction} disabled={saving || loading} onClick={() => {
        setError(""); setLoading(true); setMatchupId(""); setPickId(""); setTotal(""); setConfirmed(false); setRevision((value) => value + 1);
      }}>Refresh available picks</button>}
    </dialog>
  );
}
