import { deriveZBowlBoard, layoutZBowlPlayoff, zbowlRoundLabel, type ZBowlGame, type ZBowlPicks, type ZBowlTeam } from "@/lib/zbowl";
import type { PrintBracketMode } from "../bracket/print-bracket-dialog";
import styles from "./printable-bowl-bracket.module.css";

function teamLabel(team: ZBowlTeam | null) {
  if (!team) return "";
  return [team.seed ? `#${team.seed}` : "", team.name, team.record ? `(${team.record})` : ""].filter(Boolean).join(" ");
}

export function PrintableBowlBracket({ games, picks, mode, seasonLabel, entryName, tiebreak }: {
  games: ZBowlGame[]; picks: ZBowlPicks; mode: PrintBracketMode;
  seasonLabel: string; entryName: string; tiebreak: string;
}) {
  const isBlank = mode === "blank";
  const { board } = deriveZBowlBoard(games, isBlank ? {} : picks);
  const { positions } = layoutZBowlPlayoff(games);
  const playoff = board.filter(({ game }) => game.round_number > 0);
  const bowls = board.filter(({ game }) => game.round_number === 0);
  const rounds = [...new Set(playoff.map(({ game }) => game.round_number))];
  const final = playoff.find(({ game }) => game.is_championship);

  return (
    <div className={styles.printRoot}>
      {rounds.length > 0 && (
        <section className={styles.sheet}>
          <header className={styles.heading}>
            <div><p>Zerona Bowl Games · {seasonLabel}</p><h1>College Football Playoff</h1></div>
            <div className={styles.name}>Name: <span>{isBlank ? "" : entryName}</span></div>
          </header>
          <div className={styles.rounds} style={{ gridTemplateColumns: `repeat(${rounds.length}, minmax(0, 1fr))` }}>
            {rounds.map((round) => (
              <section key={round}>
                <h2>{zbowlRoundLabel(round, rounds.at(-1) ?? round)}</h2>
                <div className={styles.slots}>
                  {playoff.filter(({ game }) => game.round_number === round).map(({ game, top, bottom, winner }) => (
                    <div className={styles.game} key={game.game_key} style={{ top: `${(positions.get(game.game_key) ?? 0.5) * 100}%` }}>
                      {[top, bottom].map((team, index) => (
                        <div className={styles.team} key={index}>
                          <i aria-hidden="true">{team && team.id === winner?.id ? "✓" : ""}</i>
                          <span>{teamLabel(team)}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
          <footer className={styles.footer}>
            <span>National champion: <b>{teamLabel(final?.winner ?? null)}</b></span>
            <span>Championship total points: <b>{isBlank ? "" : tiebreak}</b></span>
          </footer>
        </section>
      )}
      {bowls.length > 0 && (
        <section className={styles.sheet}>
          <header className={styles.heading}>
            <div><p>Zerona Bowl Games · {seasonLabel}</p><h1>Non-playoff bowl picks</h1></div>
            <div className={styles.name}>Name: <span>{isBlank ? "" : entryName}</span></div>
          </header>
          <table className={styles.bowlTable}>
            <thead><tr><th>Bowl</th><th>First team</th><th>Second team</th><th>Pick</th></tr></thead>
            <tbody>
              {bowls.map(({ game, top, bottom, winner }) => (
                <tr key={game.game_key}><td>{game.title}</td><td>{teamLabel(top)}</td><td>{teamLabel(bottom)}</td><td>{teamLabel(winner)}</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
