"use client";

import Image from "next/image";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  AlertTriangle,
  Check,
  CircleDollarSign,
  CirclePlus,
  Eye,
  LoaderCircle,
  LogOut,
  MailCheck,
  Pencil,
  Save,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Unlink,
  Users,
  WalletCards,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { LiveRefreshButton, LiveUpdateStatus } from "@/components/live-update-status";
import { BOWL_GAMES_PATH, MARCH_MADNESS_PATH, resolveCommissionerReturnDestination, type CommissionerGame } from "@/lib/tournament-navigation";
import { OverflowName } from "../zmm/overflow-name";
import { MissingPickDialog } from "./missing-pick-dialog";
import styles from "./commissioner.module.css";

type CommissionerBracket = {
  id: string;
  accountId: string | null;
  createdAt: string;
  seasonYear: number;
  seasonLabel?: string;
  displayName: string;
  isPrimary: boolean;
  isUnassigned: boolean;
  missingPickCount: number | null;
  username: string;
  email: string | null;
  isPaid: boolean;
  amountCents: number;
  paymentMethod: string;
  note: string;
  paidAt: string | null;
  updatedAt: string | null;
};

type RelinkAccount = {
  id: string;
  username: string;
  email: string | null;
};

type RelinkSearch = { query: string; accounts?: RelinkAccount[]; error?: string };
type AccountEditMode = "edit" | "unlink" | "delete-bracket";

type PaymentDraft = {
  isPaid: boolean;
  amount: string;
  paymentMethod: string;
  note: string;
};

type PaymentFilter = "all" | "paid" | "unpaid";

type LaunchEmailPreview = {
  subject: string;
  textContent: string;
  htmlContent: string;
};

type TournamentLaunchStatus = {
  ready: boolean;
  issues: string[];
  seasonYear: number;
  entryDeadline: string | null;
  fieldReadyAt: string | null;
  commissionerNotifiedAt: string | null;
  approvedAt: string | null;
  launchStartedAt: string | null;
  launchCompletedAt: string | null;
  approvalToken?: string | null;
  deliveryEnabled?: boolean;
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  lastError: string | null;
  fieldChangedAfterLaunchAt: string | null;
  summary: {
    gameCount: number;
    regions: { region: string; games: number }[];
    finalFourPairings: string[];
  } | null;
  familyPreview: LaunchEmailPreview | null;
};

function draftFromBracket(bracket: CommissionerBracket): PaymentDraft {
  return {
    isPaid: bracket.isPaid,
    amount: (bracket.amountCents / 100).toFixed(2),
    paymentMethod: bracket.paymentMethod,
    note: bracket.note,
  };
}

function paidDate(value: string | null) {
  if (!value) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(value));
}

export function CommissionerPanel({ game, returnTo }: { game: CommissionerGame; returnTo?: string | string[] }) {
  const router = useRouter();
  const [brackets, setBrackets] = useState<CommissionerBracket[]>([]);
  const [drafts, setDrafts] = useState<Record<string, PaymentDraft>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PaymentFilter>("all");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [relinkingId, setRelinkingId] = useState<string | null>(null);
  const [accountEditMode, setAccountEditMode] = useState<AccountEditMode>("edit");
  const [relinkQuery, setRelinkQuery] = useState("");
  const [relinkSearch, setRelinkSearch] = useState<RelinkSearch | null>(null);
  const [relinkAccount, setRelinkAccount] = useState<RelinkAccount | null>(null);
  const [relinkError, setRelinkError] = useState("");
  const [relinkBusy, setRelinkBusy] = useState(false);
  const [launchStatus, setLaunchStatus] =
    useState<TournamentLaunchStatus | null>(null);
  const [launchLoading, setLaunchLoading] = useState(true);
  const [launchSending, setLaunchSending] = useState(false);
  const [launchMessage, setLaunchMessage] = useState("");
  const [showLaunchPreview, setShowLaunchPreview] = useState(false);
  const [missingPickBracket, setMissingPickBracket] = useState<CommissionerBracket | null>(null);
  const updateMissingPickCount = useCallback((bracketId: string, missingPickCount: number | null) => {
    setBrackets((current) => current.map((bracket) => bracket.id === bracketId && bracket.missingPickCount !== missingPickCount
      ? { ...bracket, missingPickCount } : bracket));
  }, []);
  const returnDestination = resolveCommissionerReturnDestination(returnTo, game);
  const isBowl = game === "bowl-games";
  const sportName = isBowl ? "Zerona Bowl Games" : "Zerona March Madness";
  const paymentsEndpoint = isBowl ? "/api/commissioner/payments?pool=z-bowl" : "/api/commissioner/payments";
  const launchEndpoint = isBowl ? "/api/commissioner/launch?pool=z-bowl" : "/api/commissioner/launch";
  const shortName = isBowl ? "Z-Bowl" : "ZMM";
  const lookup = relinkQuery.trim().toLowerCase();
  const canSearch = lookup.replace(/^@/, "").length >= 2;
  const currentMatches = relinkSearch?.query === lookup ? relinkSearch : null;

  const accessToken = useCallback(async () => {
    const client = supabase;
    if (!client) return null;

    const refreshResult = await client.auth.refreshSession();
    if (refreshResult.data.session?.access_token) {
      return refreshResult.data.session.access_token;
    }

    const sessionResult = await client.auth.getSession();
    return sessionResult.data.session?.access_token ?? null;
  }, []);

  function startAccountEdit(bracket: CommissionerBracket, mode: AccountEditMode) {
    if (relinkingId === bracket.id && accountEditMode === mode) {
      setRelinkingId(null);
      return;
    }
    setRelinkQuery("");
    setRelinkSearch(null);
    setRelinkAccount(null);
    setRelinkError("");
    setAccountEditMode(mode);
    setRelinkingId(bracket.id);
  }

  useEffect(() => {
    if (!relinkingId || accountEditMode !== "edit" || relinkAccount || !canSearch) return;
    const abort = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const token = (await supabase?.auth.getSession())?.data.session?.access_token;
        if (!token) throw new Error("Please sign in again.");
        if (abort.signal.aborted) return;
        const response = await fetch(paymentsEndpoint, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ query: lookup }),
          signal: abort.signal,
        });
        const data = await response.json() as Omit<RelinkSearch, "query">;
        if (!response.ok || !Array.isArray(data.accounts)) {
          throw new Error(data.error || "Account search could not be completed.");
        }
        if (!abort.signal.aborted) setRelinkSearch({ query: lookup, accounts: data.accounts });
      } catch (error) {
        if (!abort.signal.aborted) setRelinkSearch({
          query: lookup,
          error: error instanceof Error ? error.message : "Account search could not be completed.",
        });
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [relinkingId, accountEditMode, relinkAccount, canSearch, lookup, paymentsEndpoint]);

  function updateBracketRow(bracket: CommissionerBracket, change: Partial<CommissionerBracket> | null) {
    setBrackets((previous) => {
      const replacementPrimary = !isBowl && bracket.isPrimary && bracket.accountId !== null
        ? previous.filter((entry) => entry.id !== bracket.id &&
          entry.accountId === bracket.accountId && entry.seasonYear === bracket.seasonYear)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0]?.id
        : undefined;
      return previous.filter((entry) => change !== null || entry.id !== bracket.id)
        .map((entry) => entry.id === bracket.id
        ? { ...entry, ...change }
        : entry.id === replacementPrimary ? { ...entry, isPrimary: true } : entry);
    });
  }

  async function relinkBracket(bracket: CommissionerBracket) {
    if (!relinkAccount || relinkBusy || accountEditMode !== "edit" ||
        relinkingId !== bracket.id || relinkAccount.id === bracket.accountId) return;
    setRelinkBusy(true);
    setRelinkError("");
    try {
      const token = await accessToken();
      if (!token) throw new Error("Please sign in again.");
      const response = await fetch(paymentsEndpoint, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          bracketId: bracket.id,
          accountId: relinkAccount.id,
          expectedOwnerId: bracket.accountId,
          username: relinkAccount.username,
          email: relinkAccount.email,
        }),
      });
      const data = await response.json() as Pick<CommissionerBracket, "username" | "email" | "isPrimary"> & { error?: string };
      if (!response.ok) throw new Error(data.error || "The bracket could not be relinked.");
      updateBracketRow(bracket, { accountId: relinkAccount.id, username: data.username,
        email: data.email, isPrimary: data.isPrimary, isUnassigned: false });
      setRelinkingId(null);
    } catch (error) {
      setRelinkError(error instanceof Error ? error.message : "The bracket could not be relinked.");
    } finally {
      setRelinkBusy(false);
    }
  }

  async function removeBracketOrOwner(bracket: CommissionerBracket, action: "unlink" | "delete-bracket") {
    const deleting = action === "delete-bracket";
    if ((!deleting && !bracket.accountId) || relinkBusy || savingId === bracket.id ||
        accountEditMode !== action || relinkingId !== bracket.id) return;
    const failure = deleting ? "The bracket could not be deleted." : "The account could not be disconnected.";
    setRelinkBusy(true);
    setRelinkError("");
    try {
      const token = await accessToken();
      if (!token) throw new Error("Please sign in again.");
      const response = await fetch(paymentsEndpoint, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action, bracketId: bracket.id, expectedOwnerId: bracket.accountId }),
      });
      const data = await response.json() as { deleted?: boolean; unlinked?: boolean; error?: string };
      if (!response.ok || !(deleting ? data.deleted : data.unlinked)) throw new Error(data.error || failure);
      if (deleting) {
        updateBracketRow(bracket, null);
        setDrafts((previous) => {
          const remaining = { ...previous };
          delete remaining[bracket.id];
          return remaining;
        });
      } else {
        updateBracketRow(bracket, { accountId: null, username: "unassigned", email: null,
          isPrimary: false, isUnassigned: true });
      }
      setRelinkingId(null);
    } catch (error) {
      setRelinkError(error instanceof Error ? error.message : failure);
    } finally {
      setRelinkBusy(false);
    }
  }

  const loadPayments = useCallback(
    async () => {
      const client = supabase;
      if (!client) {
        router.replace("/");
        return;
      }

      setError("");

      try {
        const token = await accessToken();
        if (!token) {
          router.replace("/");
          return;
        }

        const response = await fetch(paymentsEndpoint, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const payload = (await response.json()) as {
          brackets?: CommissionerBracket[];
          error?: string;
        };

        if (response.status === 401) {
          router.replace("/");
          return;
        }
        if (response.status === 403) {
          setForbidden(true);
          return;
        }
        if (!response.ok || !payload.brackets) {
          throw new Error(payload.error || "Payment information could not be loaded.");
        }

        setForbidden(false);
        setBrackets(payload.brackets);
        setDrafts(
          Object.fromEntries(
            payload.brackets.map((bracket) => [
              bracket.id,
              draftFromBracket(bracket),
            ]),
          ),
        );
      } catch (loadError) {
        setError(
          loadError instanceof Error
            ? loadError.message
            : "Payment information could not be loaded.",
        );
      } finally {
        setLoading(false);
      }
    },
    [accessToken, paymentsEndpoint, router],
  );

  const loadLaunchStatus = useCallback(async () => {
    setLaunchLoading(true);
    setLaunchMessage("");

    try {
      const token = await accessToken();
      if (!token) {
        router.replace("/");
        return;
      }
      const response = await fetch(launchEndpoint, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const payload = (await response.json()) as TournamentLaunchStatus & {
        error?: string;
      };
      if (response.status === 401) {
        router.replace("/");
        return;
      }
      if (response.status === 403) {
        setForbidden(true);
        return;
      }
      if (!response.ok || typeof payload.ready !== "boolean") {
        throw new Error(
          payload.error || "Tournament email status could not be loaded.",
        );
      }
      setLaunchStatus(payload);
    } catch (loadError) {
      setLaunchMessage(
        loadError instanceof Error
          ? loadError.message
          : "Tournament email status could not be loaded.",
      );
    } finally {
      setLaunchLoading(false);
    }
  }, [accessToken, launchEndpoint, router]);

  useEffect(() => {
    const initialLoad = window.setTimeout(() => {
      void Promise.all([loadPayments(), loadLaunchStatus()]);
    }, 0);
    return () => window.clearTimeout(initialLoad);
  }, [loadLaunchStatus, loadPayments]);

  const summary = useMemo(() => {
    const paid = brackets.filter((bracket) => bracket.isPaid).length;
    return {
      total: brackets.length,
      paid,
      unpaid: brackets.length - paid,
    };
  }, [brackets]);

  const visibleBrackets = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return brackets.filter((bracket) => {
      const matchesFilter =
        filter === "all" ||
        (filter === "paid" && bracket.isPaid) ||
        (filter === "unpaid" && !bracket.isPaid);
      const matchesQuery =
        !normalizedQuery ||
        bracket.displayName.toLowerCase().includes(normalizedQuery) ||
        bracket.username.toLowerCase().includes(normalizedQuery) ||
        bracket.email?.toLowerCase().includes(normalizedQuery) ||
        (bracket.seasonLabel ?? String(bracket.seasonYear)).toLowerCase().includes(normalizedQuery);
      return matchesFilter && Boolean(matchesQuery);
    });
  }, [brackets, filter, query]);

  function updateDraft(
    bracketId: string,
    field: keyof PaymentDraft,
    value: string | boolean,
  ) {
    setDrafts((current) => ({
      ...current,
      [bracketId]: {
        ...current[bracketId],
        [field]: value,
      },
    }));
    setSavedId(null);
  }

  async function savePayment(bracketId: string) {
    const draft = drafts[bracketId];
    if (!draft) return;

    if (!/^\d+(?:\.\d{1,2})?$/.test(draft.amount)) {
      setError("Enter the payment amount using dollars and cents.");
      return;
    }

    const amountCents = Math.round(Number(draft.amount) * 100);
    setSavingId(bracketId);
    setSavedId(null);
    setError("");

    try {
      const token = await accessToken();
      if (!token) {
        router.replace("/");
        return;
      }

      const response = await fetch(paymentsEndpoint, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          bracketId,
          isPaid: draft.isPaid,
          amountCents,
          paymentMethod: draft.paymentMethod,
          note: draft.note,
        }),
      });
      const payload = (await response.json()) as {
        payment?: {
          bracketId: string;
          isPaid: boolean;
          amountCents: number;
          paymentMethod: string;
          note: string;
          paidAt: string | null;
          updatedAt: string;
        };
        error?: string;
      };

      if (response.status === 401) {
        router.replace("/");
        return;
      }
      if (response.status === 403) {
        setForbidden(true);
        return;
      }
      if (!response.ok || !payload.payment) {
        throw new Error(payload.error || "Payment information could not be saved.");
      }

      const payment = payload.payment;
      setBrackets((current) =>
        current.map((bracket) =>
          bracket.id === bracketId
            ? {
                ...bracket,
                isPaid: payment.isPaid,
                amountCents: payment.amountCents,
                paymentMethod: payment.paymentMethod,
                note: payment.note,
                paidAt: payment.paidAt,
                updatedAt: payment.updatedAt,
              }
            : bracket,
        ),
      );
      setDrafts((current) => ({
        ...current,
        [bracketId]: {
          isPaid: payment.isPaid,
          amount: (payment.amountCents / 100).toFixed(2),
          paymentMethod: payment.paymentMethod,
          note: payment.note,
        },
      }));
      setSavedId(bracketId);
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Payment information could not be saved.",
      );
    } finally {
      setSavingId(null);
    }
  }

  async function refreshCommissionerTools() {
    setRefreshing(true);
    try {
      await Promise.all([loadPayments(), loadLaunchStatus()]);
    } finally {
      setRefreshing(false);
    }
  }

  async function sendTournamentLaunchEmail() {
    if (!launchStatus?.ready || launchStatus.launchCompletedAt) return;
    const recipients = `${launchStatus.recipientCount} Zerona Games account${launchStatus.recipientCount === 1 ? "" : "s"}`;
    const confirmed = window.confirm(launchStatus.approvedAt
      ? `Retry the ${shortName} opening announcement for unsent recipients? Picks will stay open until the deadline.`
      : launchStatus.deliveryEnabled === false
      ? `Open ${shortName} picks now? Email delivery is paused, so the announcement will not be sent yet.`
      : `Open ${shortName} picks now and send the announcement to ${recipients}? Picks open immediately, even if an email needs to be retried.`);
    if (!confirmed) return;

    setLaunchSending(true);
    setLaunchMessage("");
    try {
      const token = await accessToken();
      if (!token) {
        router.replace("/");
        return;
      }
      const response = await fetch(launchEndpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ approvalToken: launchStatus.approvalToken }),
      });
      const payload = (await response.json()) as TournamentLaunchStatus & {
        error?: string;
      };
      if (response.status === 401) {
        router.replace("/");
        return;
      }
      if (response.status === 403) {
        setForbidden(true);
        return;
      }
      if (!response.ok && response.status !== 207) {
        throw new Error(
          payload.error || "The brackets-open email could not be sent.",
        );
      }
      setLaunchStatus(payload);
      setLaunchMessage(
        payload.deliveryEnabled === false
          ? "Picks are open. The announcement is pending while email delivery is paused."
          : payload.failedCount > 0
          ? `Picks are open. ${payload.sentCount} sent; ${payload.failedCount} still need another attempt.`
          : `Picks are open. Announcement sent to ${payload.sentCount} Zerona Games accounts.`,
      );
    } catch (sendError) {
      setLaunchMessage(
        sendError instanceof Error
          ? sendError.message
          : "The brackets-open email could not be sent.",
      );
    } finally {
      setLaunchSending(false);
    }
  }

  async function signOut() {
    try {
      const result = await supabase?.auth.signOut({ scope: "local" });
      if (result?.error) throw result.error;
    } catch {
      setError("Couldn’t sign out. Please try again.");
      return;
    }
    router.replace("/");
    router.refresh();
  }

  if (loading) {
    return (
      <main className={styles.loading}>
        <LoaderCircle className={styles.spinner} size={30} />
        <span>Opening commissioner tools…</span>
      </main>
    );
  }

  if (forbidden) {
    return (
      <main className={styles.loading}>
        <ShieldCheck size={42} />
        <strong>Commissioner access required</strong>
        <span>This screen is only available to the commissioner.</span>
        <Link href={returnDestination.href}>
          Return to {returnDestination.label}
        </Link>
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <Link className={styles.logoLink} href={isBowl ? BOWL_GAMES_PATH : MARCH_MADNESS_PATH} aria-label={`${sportName} Tournament Central`}>
          <Image
            src={isBowl ? "/zbowl-logo.png" : "/zmm-logo.png"}
            alt={sportName}
            className={isBowl ? undefined : styles.zmmLogo}
            width={isBowl ? 1712 : 855}
            height={isBowl ? 667 : 483}
            sizes={isBowl ? undefined : "(max-width: 680px) 112px, 108px"}
            preload
          />
        </Link>
        <div className={styles.headerActions}>
          <Link href={returnDestination.href}>
            <ArrowLeft size={16} aria-hidden="true" />
            {returnDestination.label}
          </Link>
          <button type="button" onClick={signOut}>
            <LogOut size={16} aria-hidden="true" />
            Sign out
          </button>
        </div>
      </header>

      <section className={styles.hero}>
        <div>
          <span>COMMISSIONER</span>
          <h1>{isBowl ? "Z-Bowl bracket payments" : "Bracket payments"}</h1>
          <p>Record payment status and private collection notes for each bracket.</p>
        </div>
        <div className={styles.heroRefresh}>
          {refreshing ? <LiveUpdateStatus state="updating" /> : null}
          <LiveRefreshButton
            onRefresh={() => void refreshCommissionerTools()}
            refreshing={refreshing}
            disabled={launchLoading}
            label="Refresh commissioner tools"
            size={17}
          />
        </div>
      </section>

      <section
        className={styles.launchPanel}
        id="tournament-launch"
        aria-labelledby="tournament-launch-heading"
      >
        <div className={styles.launchHeading}>
          <div>
            <span>TOURNAMENT EMAIL</span>
            <h2 id="tournament-launch-heading">
              {launchStatus?.seasonYear ?? "Current"} bracket launch
            </h2>
          </div>
          <div
            className={`${styles.launchBadge} ${
              launchStatus?.launchCompletedAt
                ? styles.launchComplete
                : launchStatus?.ready
                ? styles.launchReady
                : ""
            }`}
          >
            <MailCheck size={17} aria-hidden="true" />
            {launchLoading
              ? "Checking"
              : launchStatus?.launchCompletedAt
              ? "Announcement sent"
              : launchStatus?.approvedAt
              ? "Approved · announcement pending"
              : launchStatus?.commissionerNotifiedAt
              ? "Waiting for your approval"
              : launchStatus?.ready
              ? "Field ready"
              : "Waiting for final field"}
          </div>
        </div>

        {launchLoading ? (
          <div className={styles.launchLoading}>
            <LoaderCircle
              className={styles.spinner}
              size={20}
              aria-hidden="true"
            />
            Checking the tournament field and email status…
          </div>
        ) : launchStatus ? (
          <>
            <div className={styles.launchFacts}>
              <div>
                <span>{isBowl ? "Bowl and CFP games" : "First-round games"}</span>
                <strong>{launchStatus.summary?.gameCount ?? "—"}</strong>
              </div>
              <div>
                <span>Family recipients</span>
                <strong>{launchStatus.recipientCount}</strong>
              </div>
              <div>
                <span>Commissioner notified</span>
                <strong>
                  {launchStatus.commissionerNotifiedAt ? "Yes" : "Not yet"}
                </strong>
              </div>
              <div>
                <span>Delivered</span>
                <strong>
                  {launchStatus.sentCount}/{launchStatus.recipientCount}
                </strong>
              </div>
            </div>

            {launchStatus.issues.length > 0 && (
              <div className={styles.launchIssues}>
                <AlertTriangle size={18} aria-hidden="true" />
                <div>
                  <strong>{launchStatus.ready ? "Delivery notice" : "Picks can’t be opened yet."}</strong>
                  <ul>
                    {launchStatus.issues.map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            {launchStatus.ready && !launchStatus.launchCompletedAt && (
              <p className={styles.launchExplanation}>
                {launchStatus.approvedAt
                  ? "Picks stay open until the cutoff. You can retry the announcement without reopening entries."
                  : "Review the field and the family email before opening picks. You can approve here even if the review email hasn’t arrived."}
              </p>
            )}

            {launchStatus.launchCompletedAt && (
              <p className={styles.launchExplanation}>
                The brackets-open announcement has been delivered. {shortName} will not
                send it to the same accounts again.
              </p>
            )}

            {launchMessage && (
              <p className={styles.launchMessage} role="status">
                {launchMessage}
              </p>
            )}

            <div className={styles.launchActions}>
              <button
                type="button"
                onClick={() => setShowLaunchPreview(true)}
                disabled={!launchStatus.familyPreview}
              >
                <Eye size={17} aria-hidden="true" />
                Preview family email
              </button>
              <button
                type="button"
                className={styles.sendLaunchButton}
                onClick={() => void sendTournamentLaunchEmail()}
                disabled={
                  launchSending ||
                  !launchStatus.ready ||
                  Boolean(launchStatus.launchCompletedAt) ||
                  (Boolean(launchStatus.approvedAt) && launchStatus.deliveryEnabled === false)
                }
              >
                {launchSending ? (
                  <LoaderCircle
                    className={styles.spinner}
                    size={17}
                    aria-hidden="true"
                  />
                ) : (
                  <Send size={17} aria-hidden="true" />
                )}
                {launchSending
                  ? "Updating…"
                  : launchStatus.approvedAt
                  ? "Retry announcement"
                  : launchStatus.deliveryEnabled === false
                  ? "Open picks (email paused)"
                  : "Open picks & send announcement"}
              </button>
            </div>
          </>
        ) : (
          <p className={styles.launchMessage}>
            {launchMessage || "Tournament email status is unavailable."}
          </p>
        )}
      </section>

      <section className={styles.summary} aria-label="Payment summary">
        <div>
          <Users size={21} aria-hidden="true" />
          <span>Total brackets</span>
          <strong>{summary.total}</strong>
        </div>
        <div className={styles.paidSummary}>
          <CircleDollarSign size={21} aria-hidden="true" />
          <span>Paid</span>
          <strong>{summary.paid}</strong>
        </div>
        <div className={styles.unpaidSummary}>
          <WalletCards size={21} aria-hidden="true" />
          <span>Unpaid</span>
          <strong>{summary.unpaid}</strong>
        </div>
      </section>

      <section className={styles.workspace}>
        <div className={styles.toolbar}>
          <label className={styles.search}>
            <Search size={16} aria-hidden="true" />
            <span className={styles.srOnly}>Search brackets</span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search bracket, username, or email"
            />
          </label>
          <div className={styles.filters} aria-label="Filter payment status">
            {(["all", "unpaid", "paid"] as PaymentFilter[]).map((option) => (
              <button
                type="button"
                className={filter === option ? styles.activeFilter : undefined}
                onClick={() => setFilter(option)}
                aria-pressed={filter === option}
                key={option}
              >
                {option[0].toUpperCase() + option.slice(1)}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        <div className={styles.list}>
          {visibleBrackets.map((bracket) => {
            const draft = drafts[bracket.id] ?? draftFromBracket(bracket);
            const saving = savingId === bracket.id;
            const saved = savedId === bracket.id;

            return (
              <article
                className={`${styles.paymentRow} ${
                  bracket.isPaid ? styles.paidRow : ""
                }`}
                key={bracket.id}
              >
                <div className={styles.bracketIdentity}>
                  <span>{bracket.seasonLabel ?? bracket.seasonYear}</span>
                  <strong><OverflowName text={bracket.displayName} autoScrollOnMobile /></strong>
                  {bracket.isPrimary && <small>Primary bracket</small>}
                  {(bracket.missingPickCount ?? 0) > 0 && (
                    <button type="button" className={styles.missingPickAction}
                      aria-label={`Fill missing pick for ${bracket.displayName}`}
                      onClick={() => setMissingPickBracket(bracket)}>
                      <CirclePlus size={14} aria-hidden="true" /> Fill missing pick
                    </button>
                  )}
                </div>

                <div className={styles.accountPayment}>
                  <div className={styles.accountSlot}>
                    <div className={styles.account}>
                      {bracket.isUnassigned ? <strong>No account linked</strong> : <>
                        <strong><OverflowName text={`@${bracket.username}`} autoScrollOnMobile /></strong>
                        <span className={styles.accountEmail}>{bracket.email
                          ? <OverflowName text={bracket.email} autoScrollOnMobile />
                          : "No account email"}</span>
                      </>}
                    </div>
                    <button className={styles.editAccountButton} type="button" disabled={relinkBusy}
                      aria-label={`${bracket.isUnassigned ? "Link" : "Edit"} account for ${bracket.displayName}`}
                      aria-expanded={relinkingId === bracket.id && accountEditMode === "edit"}
                      title={bracket.isUnassigned ? "Link account" : "Edit linked account"}
                      onClick={() => startAccountEdit(bracket, "edit")}>
                      <Pencil size={15} aria-hidden="true" />
                    </button>
                    {bracket.accountId ? (
                      <button className={styles.editAccountButton} type="button" disabled={relinkBusy}
                        aria-label={`Unlink account from ${bracket.displayName}`}
                        aria-expanded={relinkingId === bracket.id && accountEditMode === "unlink"}
                        title="Unlink account" onClick={() => startAccountEdit(bracket, "unlink")}>
                        <Unlink size={15} aria-hidden="true" />
                      </button>
                    ) : <span aria-hidden="true" />}
                    <button className={`${styles.editAccountButton} ${styles.deleteBracketButton}`}
                      type="button" disabled={relinkBusy || savingId === bracket.id}
                      aria-label={`Delete bracket for ${bracket.displayName}`}
                      aria-expanded={relinkingId === bracket.id && accountEditMode === "delete-bracket"}
                      title="Delete bracket" onClick={() => startAccountEdit(bracket, "delete-bracket")}>
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </div>
                  <label className={styles.paidToggle}>
                    <input
                      type="checkbox"
                      checked={draft.isPaid}
                      onChange={(event) => updateDraft(bracket.id, "isPaid", event.target.checked)}
                    />
                    <span>{draft.isPaid ? "Paid" : "Unpaid"}</span>
                    {bracket.isPaid && bracket.paidAt && <small>{paidDate(bracket.paidAt)}</small>}
                  </label>
                </div>
                    {relinkingId === bracket.id ? (
                      <div className={`${styles.relinkForm} ${styles.relinkPanel}`}>
                        {accountEditMode === "delete-bracket" ? (
                          <>
                            <p className={styles.relinkReview} role="status">
                              Permanently delete <b>{bracket.displayName}</b>{" "}
                              ({shortName} {bracket.seasonLabel ?? bracket.seasonYear})?
                              <br />This removes the bracket, picks, and payment record. The account stays intact.
                            </p>
                            <button className={styles.confirmDelete} type="button" disabled={relinkBusy || savingId === bracket.id}
                              onClick={() => void removeBracketOrOwner(bracket, "delete-bracket")}>
                              {relinkBusy ? "Deleting…" : "Confirm delete"}
                            </button>
                          </>
                        ) : accountEditMode === "unlink" ? (
                          <>
                            <p className={styles.relinkReview} role="status">
                              Unlink <b>@{bracket.username}</b> from <b>{bracket.displayName}</b>{" "}
                              ({shortName} {bracket.seasonLabel ?? bracket.seasonYear})?
                              <br />The bracket, picks, and payment record will stay intact.
                            </p>
                            <button type="button" disabled={relinkBusy || savingId === bracket.id}
                              onClick={() => void removeBracketOrOwner(bracket, "unlink")}>
                              {relinkBusy ? "Unlinking…" : "Confirm unlink"}
                            </button>
                          </>
                        ) : relinkAccount ? (
                          <>
                            <p className={styles.relinkReview} role="status">
                              {bracket.isUnassigned ? "Link " : "Move "}<b>{bracket.displayName}</b> ({shortName} {bracket.seasonLabel ?? bracket.seasonYear})
                              {!bracket.isUnassigned && <> from <b>@{bracket.username}</b></>}
                              {" "}to{" "}
                              <b>@{relinkAccount.username}</b>
                              {relinkAccount.email && <> ({relinkAccount.email})</>}?
                              <br />Picks and payments won&apos;t change.
                            </p>
                            <button type="button" disabled={relinkBusy} onClick={() => void relinkBracket(bracket)}>
                              {relinkBusy ? "Saving…" : bracket.isUnassigned ? "Confirm link" : "Confirm change"}
                            </button>
                            <button type="button" disabled={relinkBusy} onClick={() => {
                              setRelinkAccount(null);
                              setRelinkError("");
                            }}>Change account</button>
                          </>
                        ) : (
                          <>
                            <label>
                              <span>Search by email or username</span>
                              <input type="search" value={relinkQuery} onChange={(event) => {
                                setRelinkQuery(event.target.value);
                                setRelinkError("");
                              }} placeholder="Start typing an email or username" maxLength={254}
                                autoCapitalize="none" autoComplete="off" spellCheck={false} />
                            </label>
                            {canSearch && (
                              currentMatches?.error ? (
                                <p className={styles.relinkError} role="alert">{currentMatches.error}</p>
                              ) : currentMatches?.accounts?.length ? (
                                <ul className={styles.relinkMatches} aria-label="Matching accounts">
                                  {currentMatches.accounts.map((account) => (
                                    <li key={account.id}>
                                      <button type="button" disabled={account.id === bracket.accountId}
                                        onClick={() => setRelinkAccount(account)}>
                                        <b>@{account.username}</b>
                                        {account.email && <span>{account.email}</span>}
                                        {account.id === bracket.accountId && <span>Current account</span>}
                                      </button>
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <p className={styles.relinkReview} role="status">
                                  {currentMatches ? "No matching accounts." : "Searching…"}
                                </p>
                              )
                            )}
                          </>
                        )}
                        {relinkError && <p className={styles.relinkError} role="alert">{relinkError}</p>}
                        <button type="button" disabled={relinkBusy} onClick={() => setRelinkingId(null)}>Cancel</button>
                      </div>
                    ) : null}
                <label className={styles.field}>
                  <span>Amount</span>
                  <div className={styles.moneyInput}>
                    <i>$</i>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={draft.amount}
                      onChange={(event) =>
                        updateDraft(bracket.id, "amount", event.target.value)
                      }
                      aria-label={`Payment amount for ${bracket.displayName}`}
                    />
                  </div>
                </label>

                <label className={styles.field}>
                  <span>Method</span>
                  <input
                    type="text"
                    list="payment-methods"
                    maxLength={50}
                    value={draft.paymentMethod}
                    onChange={(event) =>
                      updateDraft(
                        bracket.id,
                        "paymentMethod",
                        event.target.value,
                      )
                    }
                    placeholder="Venmo, cash…"
                  />
                </label>

                <label className={`${styles.field} ${styles.noteField}`}>
                  <span>Private note</span>
                  <input
                    type="text"
                    maxLength={500}
                    value={draft.note}
                    onChange={(event) =>
                      updateDraft(bracket.id, "note", event.target.value)
                    }
                    placeholder="Optional collection note"
                  />
                </label>

                <button
                  type="button"
                  className={`${styles.saveButton} ${
                    saved ? styles.savedButton : ""
                  }`}
                  onClick={() => void savePayment(bracket.id)}
                  disabled={saving}
                  aria-label={`Save payment for ${bracket.displayName}`}
                >
                  {saving ? (
                    <LoaderCircle
                      className={styles.spinner}
                      size={17}
                      aria-hidden="true"
                    />
                  ) : saved ? (
                    <Check size={18} aria-hidden="true" />
                  ) : (
                    <Save size={17} aria-hidden="true" />
                  )}
                  {saving ? "Saving" : saved ? "Saved" : "Save"}
                </button>
              </article>
            );
          })}

          {visibleBrackets.length === 0 && (
            <div className={styles.empty}>
              <strong>No brackets match that filter.</strong>
              <span>Try another search or payment status.</span>
            </div>
          )}
        </div>
      </section>

      <datalist id="payment-methods">
        <option value="Venmo" />
        <option value="Zelle" />
        <option value="Cash" />
        <option value="Check" />
        <option value="PayPal" />
      </datalist>

      {missingPickBracket && <MissingPickDialog key={missingPickBracket.id} bracket={missingPickBracket}
        bowl={isBowl} accessToken={accessToken} onCountChange={updateMissingPickCount} onClose={() => setMissingPickBracket(null)} />}

      {showLaunchPreview && launchStatus?.familyPreview && (
        <div
          className={styles.previewBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="launch-preview-title"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setShowLaunchPreview(false);
            }
          }}
        >
          <div className={styles.previewDialog}>
            <div className={styles.previewHeader}>
              <div>
                <span>SUBJECT</span>
                <strong id="launch-preview-title">
                  {launchStatus.familyPreview.subject}
                </strong>
              </div>
              <button
                type="button"
                onClick={() => setShowLaunchPreview(false)}
                aria-label="Close email preview"
              >
                ×
              </button>
            </div>
            <iframe
              title="Brackets-open family email preview"
              srcDoc={launchStatus.familyPreview.htmlContent}
              sandbox=""
            />
          </div>
        </div>
      )}
    </main>
  );
}
