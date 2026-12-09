"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  LoaderCircle,
  LockKeyhole,
  UserRound,
} from "lucide-react";
import { ZeronaGamesLogo } from "@/components/game-branding";
import { RETURN_TO_SIGN_IN_SESSION_KEY, safeTournamentReturnPath, tournamentReturnHref } from "@/lib/auth-navigation";
import { isSetupMailboxCode, minimumPasswordLength, normalizeSetupUsername, setupMailboxCodeLength, validatePlayerAccount } from "@/lib/player-account-setup";
import { supabase } from "@/lib/supabase";
import styles from "./invite.module.css";

export default function AcceptInvitePage() {
  const router = useRouter();
  const [userId, setUserId] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [checking, setChecking] = useState(true);
  const [loading, setLoading] = useState(false);
  const [complete, setComplete] = useState(false);
  const [message, setMessage] = useState("");
  const [setupEmail, setSetupEmail] = useState("");
  const [requestNewLink, setRequestNewLink] = useState(false);
  const [requestingLink, setRequestingLink] = useState(false);
  const [linkMessage, setLinkMessage] = useState("");
  const [mailboxCode, setMailboxCode] = useState("");
  const [sendingCode, setSendingCode] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [codeStatus, setCodeStatus] = useState("");

  function requestedDestination() {
    return safeTournamentReturnPath(new URLSearchParams(window.location.search).get("next"));
  }

  useEffect(() => {
    async function loadInvitation() {
      if (new URLSearchParams(window.location.search).get("request-link") === "1") {
        setRequestNewLink(true);
        setMessage("Enter the email address from your invitation.");
        setChecking(false);
        return;
      }

      if (!supabase) {
        setMessage("Account setup is temporarily unavailable. Please try again later.");
        setChecking(false);
        return;
      }

      const { data } = await supabase.auth.getSession();
      if (!data.session) {
        setMessage("This invitation has expired or already been used. If you haven’t finished setting up your account, request a new link below.");
        setChecking(false);
        return;
      }

      const { data: profile, error } = await supabase
        .from("profiles")
        .select("user_id")
        .eq("user_id", data.session.user.id)
        .maybeSingle();

      if (error) {
        setMessage("Account setup is temporarily unavailable. Please try again later.");
        setChecking(false);
        return;
      }

      if (profile) {
        router.replace(requestedDestination() ?? "/");
        return;
      }

      setUserId(data.session.user.id);
      setChecking(false);
    }

    void loadInvitation();
  }, [router]);

  function returnToSignIn() {
    window.sessionStorage.setItem(RETURN_TO_SIGN_IN_SESSION_KEY, "true");
    router.replace(tournamentReturnHref("/", requestedDestination()));
  }

  function continueToTournament() {
    router.replace(requestedDestination() ?? "/");
  }

  async function requestSetupLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (requestingLink) return;
    setRequestingLink(true);
    setLinkMessage("");
    try {
      const response = await fetch("/api/auth/setup/resend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: setupEmail }),
      });
      if (!response.ok) throw new Error("Setup link request failed");
      const result = await response.json() as { message: string };
      setLinkMessage(result.message);
    } catch {
      setLinkMessage("We couldn’t request a setup link. Please try again in a moment.");
    } finally {
      setRequestingLink(false);
    }
  }

  async function sendMailboxCode() {
    if (sendingCode || loading || !supabase || !userId) return;
    setSendingCode(true);
    setCodeStatus("");
    setMessage("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || session.user.id !== userId) {
        setUserId("");
        setMessage("Your setup session expired. Request a new setup link below.");
        return;
      }
      const response = await fetch("/api/auth/setup/code", {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const result = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !result.ok) {
        if (response.status === 401) setUserId("");
        setMessage(result.error ?? "We couldn’t send a verification code. Try again in a minute.");
        return;
      }
      setCodeSent(true);
      setMailboxCode("");
      setCodeStatus("Code sent. Check the inbox for the original invitation. The code is valid for 10 minutes.");
    } catch {
      setMessage("We couldn’t send a verification code. Try again in a minute.");
    } finally {
      setSendingCode(false);
    }
  }

  async function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || sendingCode) return;
    setMessage("");

    if (!supabase || !userId) {
      setMessage("Open this page from the invitation link in your email.");
      return;
    }

    const normalizedUsername = normalizeSetupUsername(username);
    const validation = validatePlayerAccount(normalizedUsername, password, confirmPassword);
    if (validation) {
      setMessage(validation);
      return;
    }
    if (!isSetupMailboxCode(mailboxCode)) {
      setMessage(`Enter the ${setupMailboxCodeLength}-digit verification code sent to the email address on your invitation.`);
      return;
    }

    setLoading(true);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || session.user.id !== userId) {
        setUserId("");
        setMessage("Your setup session expired. Request a new setup link below.");
        return;
      }
      const response = await fetch("/api/auth/setup", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ username: normalizedUsername, password, confirmation: confirmPassword, mailboxCode }),
      });
      const result = await response.json() as { ok?: boolean; error?: string; code?: string };
      if (result.code === "setup_complete") {
        continueToTournament();
        return;
      }
      if (!response.ok || result.ok !== true) {
        if (response.status === 401) setUserId("");
        setMessage(result.error ?? "We couldn’t finish setting up your account. Please try again.");
        return;
      }
      setPassword("");
      setConfirmPassword("");
      setMailboxCode("");
      setComplete(true);
    } catch {
      setMessage("We couldn’t confirm that your account was saved. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className={styles.page}>
      <section className={styles.card}>
        {!checking && userId && !complete && (
          <button
            type="button"
            className={styles.backButton}
            onClick={returnToSignIn}
          >
            <ArrowLeft size={17} aria-hidden="true" />
            Back to sign in
          </button>
        )}

        <ZeronaGamesLogo className={styles.logo} />

        {checking ? (
          <div className={styles.checking}>
            <LoaderCircle size={26} />
            <p>Opening your invitation…</p>
          </div>
        ) : requestNewLink || !userId ? (
          <div className={styles.invalid}>
            <LockKeyhole size={42} />
            <h1>{requestNewLink ? "Request a new setup link" : "Invitation unavailable"}</h1>
            <p>{message}</p>
            <form className={styles.requestSetupForm} onSubmit={requestSetupLink}>
              <label htmlFor="setup-email">Invitation email address</label>
              <input
                id="setup-email"
                name="email"
                type="email"
                autoComplete="email"
                value={setupEmail}
                onChange={(event) => setSetupEmail(event.target.value)}
                maxLength={254}
                required
              />
              <button type="submit" disabled={requestingLink}>
                {requestingLink ? "Requesting link…" : "Send me a new setup link"}
              </button>
              {linkMessage && <p role="status">{linkMessage}</p>}
            </form>
            <button type="button" onClick={returnToSignIn}>
              Return to sign in
            </button>
          </div>
        ) : complete ? (
          <div className={styles.complete}>
            <CheckCircle2 size={46} />
            <h1>You’re on the roster</h1>
            <p>Your Zerona Games account is ready. Sign in next time with the username <strong>{username.trim().toLowerCase()}</strong>.</p>
            <button type="button" onClick={continueToTournament}>
              Continue to Zerona Games
            </button>
          </div>
        ) : (
          <>
            <div className={styles.icon}><UserRound size={24} /></div>
            <h1>Set up your account</h1>
            <p>Choose the username and password you will use to sign in.</p>

            <form onSubmit={createAccount}>
              <label htmlFor="username">Username</label>
              <div className={styles.inputWrap}>
                <UserRound size={17} aria-hidden="true" />
                <input
                  id="username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="charlie"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  maxLength={24}
                  required
                />
              </div>
              <span className={styles.hint}>3–24 characters. Usernames are not case-sensitive.</span>

              <label htmlFor="password">Password</label>
              <div className={styles.inputWrap}>
                <LockKeyhole size={17} aria-hidden="true" />
                <input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  aria-describedby="password-hint"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  minLength={minimumPasswordLength}
                  required
                />
                <button type="button" className={styles.passwordToggle}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-controls="password" onClick={() => setShowPassword((visible) => !visible)}>
                  {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </div>
              <span id="password-hint" className={styles.hint}>At least {minimumPasswordLength} characters.</span>

              <label htmlFor="confirm-password">Confirm password</label>
              <div className={styles.inputWrap}>
                <LockKeyhole size={17} aria-hidden="true" />
                <input
                  id="confirm-password"
                  name="confirmPassword"
                  type={showConfirmPassword ? "text" : "password"}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  minLength={minimumPasswordLength}
                  required
                />
                <button type="button" className={styles.passwordToggle}
                  aria-label={showConfirmPassword ? "Hide password confirmation" : "Show password confirmation"}
                  aria-controls="confirm-password" onClick={() => setShowConfirmPassword((visible) => !visible)}>
                  {showConfirmPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </div>

              <label htmlFor="setup-mailbox-code">Email verification code</label>
              <span className={styles.hint} id="mailbox-code-hint">We send this {setupMailboxCodeLength}-digit code only to the address on the original invitation.</span>
              <div className={styles.codeControls}>
                <input
                  id="setup-mailbox-code"
                  name="mailboxCode"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  aria-describedby="mailbox-code-hint"
                  value={mailboxCode}
                  onChange={(event) => setMailboxCode(event.target.value.replace(/[^0-9]/g, "").slice(0, setupMailboxCodeLength))}
                  maxLength={setupMailboxCodeLength}
                  required
                />
                <button type="button" onClick={sendMailboxCode} disabled={sendingCode || loading}>
                  {sendingCode ? "Sending…" : codeSent ? "Send a new code" : "Send code"}
                </button>
              </div>
              {codeStatus && <span className={styles.codeStatus} role="status">{codeStatus}</span>}
              {message && <span className={styles.message} role="alert">{message}</span>}

              <button type="submit" disabled={loading || sendingCode}>
                {loading ? <><LoaderCircle className={styles.spinner} size={18} /> Creating account…</> : "Create my account"}
              </button>
            </form>
          </>
        )}
      </section>
    </main>
  );
}
