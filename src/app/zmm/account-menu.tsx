"use client";

import Link from "next/link";
import { getCommissionerHref, MARCH_MADNESS_HISTORY_PATH, MARCH_MADNESS_PATH } from "@/lib/tournament-navigation";
import { History, LogOut, ShieldCheck, UserRound } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  getTournamentStartingScreen,
  setTournamentStartingScreen,
  subscribeToTournamentStartingScreen,
  type TournamentSport,
} from "@/lib/tournament-preference";
import styles from "./march-madness.module.css";

export type AccountSignOutScope = "local" | "global";

export function AccountMenu({
  profile,
  isCommissioner,
  commissionerReturnTo = MARCH_MADNESS_PATH,
  commissionerShortcutVisible = false,
  canNavigateToCommissioner,
  historyShortcutVisible = true,
  historyHref = MARCH_MADNESS_HISTORY_PATH,
  startingScreenPreferenceVisible = true,
  startingScreenSport = "march-madness",
  onOpenHistory,
  onSignOut,
}: {
  profile: { username: string; user_id?: string };
  isCommissioner?: boolean;
  commissionerReturnTo?: string;
  commissionerShortcutVisible?: boolean;
  canNavigateToCommissioner?: () => boolean;
  historyShortcutVisible?: boolean;
  historyHref?: string | null;
  startingScreenPreferenceVisible?: boolean;
  startingScreenSport?: TournamentSport;
  onOpenHistory?: () => void;
  onSignOut: (scope: AccountSignOutScope) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState(false);
  const subscribeToStartingScreen = useCallback((onChange: () => void) =>
    subscribeToTournamentStartingScreen(onChange, startingScreenSport), [startingScreenSport]);
  const readStartingScreen = useCallback(() => getTournamentStartingScreen(startingScreenSport), [startingScreenSport]);
  const startingScreen = useSyncExternalStore(
    subscribeToStartingScreen,
    readStartingScreen,
    () => "brackets",
  );
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const closeOnOutsideClick = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !menuRef.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);

    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  async function handleSignOut(scope: AccountSignOutScope) {
    if (scope === "global" && !window.confirm("Sign out of Zerona Games on all browsers and devices?")) return;

    setSigningOut(true);
    setSignOutError(false);
    try {
      await onSignOut(scope);
      setOpen(false);
    } catch {
      setSignOutError(true);
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className={styles.accountMenu} ref={menuRef}>
      <button
        className={`${styles.accountTrigger} ${
          open ? styles.accountTriggerOpen : ""
        }`}
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-label="Account menu"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls="account-menu-panel"
      >
        <UserRound size={21} aria-hidden="true" />
      </button>

      {open && (
        <div
          className={styles.accountPanel}
          id="account-menu-panel"
          role="dialog"
          aria-label="Account settings"
        >
          <div className={styles.accountIdentity}>
            <strong>Account</strong>
            <span>@{profile.username}</span>
          </div>

          {startingScreenPreferenceVisible && <fieldset className={styles.startingScreenOptions}>
            <legend>Starting screen</legend>
            <label className={styles.startingScreenOption}>
              <input
                type="radio"
                name={`starting-screen-${startingScreenSport}`}
                value="brackets"
                checked={startingScreen === "brackets"}
                onChange={() => setTournamentStartingScreen("brackets", startingScreenSport)}
              />
              <span>
                <strong>Brackets</strong>
                <small>Open brackets after sign-in</small>
              </span>
            </label>
            <label className={styles.startingScreenOption}>
              <input
                type="radio"
                name={`starting-screen-${startingScreenSport}`}
                value="spreadsheet"
                checked={startingScreen === "spreadsheet"}
                onChange={() => setTournamentStartingScreen("spreadsheet", startingScreenSport)}
              />
              <span>
                <strong>Spreadsheet</strong>
                <small>Open spreadsheet after sign-in</small>
              </span>
            </label>
          </fieldset>}

          {historyShortcutVisible && (historyHref ? (
            <Link
              className={styles.accountHistoryLink}
              href={historyHref}
              prefetch={onOpenHistory ? false : undefined}
              onClick={() => setOpen(false)}
              onNavigate={(event) => {
                if (!onOpenHistory) return;
                event.preventDefault();
                onOpenHistory();
              }}
            >
              <History size={16} aria-hidden="true" />
              History
            </Link>
          ) : (
            <button className={styles.accountHistoryLink} type="button" disabled title="No completed seasons are available yet">
              <History size={16} aria-hidden="true" />
              History
            </button>
          ))}

          {isCommissioner && (
            <Link
              className={`${styles.commissionerLink} ${
                commissionerShortcutVisible
                  ? styles.commissionerMenuMobileOnly
                  : ""
              }`}
              href={getCommissionerHref(commissionerReturnTo)}
              onNavigate={(event) => {
                if (canNavigateToCommissioner?.() === false) event.preventDefault();
              }}
              onClick={() => setOpen(false)}
            >
              <ShieldCheck size={16} aria-hidden="true" />
              Commissioner
            </Link>
          )}

          <button
            className={styles.accountSignOut}
            type="button"
            disabled={signingOut}
            onClick={() => handleSignOut("local")}
          >
            <LogOut size={16} aria-hidden="true" />
            Sign out
          </button>
          <button
            className={styles.accountSignOutEverywhere}
            type="button"
            disabled={signingOut}
            onClick={() => handleSignOut("global")}
          >
            Sign out everywhere
          </button>
          {signOutError && <p className={styles.accountSignOutError} role="alert">Couldn’t sign out. Please try again.</p>}
        </div>
      )}
    </div>
  );
}
