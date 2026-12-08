import { deriveZBowlBoard, getZBowlPickOutcomes, layoutZBowlPlayoff, zbowlRoundLabel, type ZBowlGame, type ZBowlPicks, type ZBowlTeam } from "@/lib/zbowl";
import type { PrintBracketMode } from "../bracket/print-bracket-dialog";
import { getBracketPrintDevice } from "../bracket/print-device";
import styles from "./printable-bowl-bracket.module.css";

function teamLabel(team: ZBowlTeam | null) {
  if (!team) return "";
  return [team.seed ? `#${team.seed}` : "", team.name, team.record ? `(${team.record})` : ""].filter(Boolean).join(" ");
}

function PickLabel({ team, incorrect }: { team: ZBowlTeam | null; incorrect: boolean }) {
  const label = teamLabel(team);
  return incorrect ? <s className={styles.incorrectPick}>{label}</s> : label;
}

export function PrintableBowlBracket({ games, picks, mode, seasonLabel, entryName, tiebreak, printDevice = getBracketPrintDevice() }: {
  games: ZBowlGame[]; picks: ZBowlPicks; mode: PrintBracketMode;
  seasonLabel: string; entryName: string; tiebreak: string;
  printDevice?: "phone" | "desktop";
}) {
  const isBlank = mode === "blank";
  const phone = printDevice === "phone";
  const { board, picks: printablePicks } = deriveZBowlBoard(games, isBlank ? {} : picks);
  const outcomes = getZBowlPickOutcomes(games, printablePicks);
  const { positions } = layoutZBowlPlayoff(games);
  const playoff = board.filter(({ game }) => game.round_number > 0);
  const bowls = board.filter(({ game }) => game.round_number === 0);
  const rounds = [...new Set(playoff.map(({ game }) => game.round_number))];
  const final = playoff.find(({ game }) => game.is_championship);

  return (
    <div className={styles.printRoot} data-print-device={printDevice}>
      {rounds.length > 0 && (
        <section className={`${styles.sheet} ${styles.playoffSheet}`}>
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
                      {[top, bottom].map((team, index) => {
                        const selected = Boolean(team && team.id === winner?.id);
                        return (
                          <div className={styles.team} key={index}>
                            <i aria-hidden="true">{selected ? "✓" : ""}</i>
                            <span><PickLabel team={team} incorrect={selected && outcomes.get(game.game_key) === "incorrect"} /></span>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
          <footer className={styles.footer}>
            <span>National champion: <b><PickLabel team={final?.winner ?? null}
              incorrect={Boolean(final && outcomes.get(final.game.game_key) === "incorrect")} /></b></span>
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
            <thead><tr><th scope="col">Bowl</th>{phone ? <th scope="col">Matchup</th>
              : <><th scope="col">First team</th><th scope="col">Second team</th></>}<th scope="col">Pick</th></tr></thead>
            <tbody>
              {bowls.map(({ game, top, bottom, winner }) => (
                <tr key={game.game_key}>
                  <td>{game.title}</td>
                  {phone ? <td className={styles.bowlMatchup}><span>{teamLabel(top)}</span><span>{teamLabel(bottom)}</span></td>
                    : <><td>{teamLabel(top)}</td><td>{teamLabel(bottom)}</td></>}
                  <td><PickLabel team={winner} incorrect={outcomes.get(game.game_key) === "incorrect"} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
