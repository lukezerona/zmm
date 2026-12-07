"use client";

import { type FormEvent, useEffect, useState, useSyncExternalStore } from "react";
import { CheckCircle2, LoaderCircle, LockKeyhole } from "lucide-react";
import { ZeronaGamesLogo } from "@/components/game-branding";
import {
  isRecoveryCode,
  isValidRecoveryPassword,
  MAX_RECOVERY_PASSWORD_LENGTH,
  MIN_RECOVERY_PASSWORD_LENGTH,
  RECOVERY_LINK_REQUIRED,
} from "@/lib/password-recovery";
import { requireFreshSignInAfterRecovery } from "@/lib/supabase";
import styles from "./reset.module.css";

const subscribeToPageUrl = (notify: () => void) => {
  window.addEventListener("popstate", notify);
  return () => window.removeEventListener("popstate", notify);
};
const getResetCode = () => new URLSearchParams(window.location.search).get("code");
const getServerResetCode = () => null;

export default function ResetPasswordPage() {
  const code = useSyncExternalStore(subscribeToPageUrl, getResetCode, getServerResetCode);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [complete, setComplete] = useState(false);
  const [message, setMessage] = useState("");
  const ready = isRecoveryCode(code);

  useEffect(() => {
    // Discard auth fragments from old links without adopting them.
    if (window.location.hash) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }, []);

  async function updatePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || loading) return;

    setMessage("");
    if (!isValidRecoveryPassword(password)) {
      setMessage("Use at least 6 characters. Your password can’t be blank.");
      return;
    }
    if (password !== confirmPassword) {
      setMessage("The passwords don’t match.");
      return;
    }

    setLoading(true);
    try {
      const response = await fetch("/api/auth/recover/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, password }),
      });
      const result = await response.json();
      if (!response.ok || result.ok !== true) {
        setMessage(typeof result.error === "string" ? result.error : RECOVERY_LINK_REQUIRED);
        return;
      }

      await requireFreshSignInAfterRecovery();
      window.history.replaceState(null, "", "/reset-password");
      setPassword("");
      setConfirmPassword("");
      setComplete(true);
    } catch {
      setMessage("We couldn't finish the password reset. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const returnToSignIn = () => window.location.replace("/");

  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <ZeronaGamesLogo className={styles.logo} />
        {complete ? (
          <div className={styles.complete}>
            <CheckCircle2 size={44} />
            <h1>Password updated</h1>
            <p>Sign in to Zerona Games with your new password.</p>
            <button type="button" onClick={returnToSignIn}>Return to sign in</button>
          </div>
        ) : (
          <>
            <div className={styles.icon}><LockKeyhole size={24} /></div>
            <h1>Choose a new password</h1>
            {ready ? (
              <>
                <p>Make it something memorable and at least 6 characters long.</p>
                <form onSubmit={updatePassword}>
                  <label htmlFor="password">New password</label>
                  <input
                    id="password"
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    minLength={MIN_RECOVERY_PASSWORD_LENGTH}
                    maxLength={MAX_RECOVERY_PASSWORD_LENGTH}
                    required
                  />
                  <label htmlFor="confirm">Confirm password</label>
                  <input
                    id="confirm"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    minLength={MIN_RECOVERY_PASSWORD_LENGTH}
                    maxLength={MAX_RECOVERY_PASSWORD_LENGTH}
                    required
                  />
                  {message && <span className={styles.message} role="alert">{message}</span>}
                  <button type="submit" disabled={loading}>
                    {loading ? <><LoaderCircle size={17} /> Updating…</> : "Update password"}
                  </button>
                </form>
              </>
            ) : (
              <div className={styles.complete}>
                <p>{RECOVERY_LINK_REQUIRED}</p>
                <button type="button" onClick={returnToSignIn}>Return to sign in</button>
              </div>
            )}
          </>
        )}
      </section>
    </main>
  );
}
