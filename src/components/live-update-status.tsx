import { RefreshCw } from "lucide-react";
import styles from "./live-update-status.module.css";

const statusLabels = {
  connecting: "Connecting live updates…",
  connected: "Live updates connected",
  updating: "Updating...",
  reconnecting: "Reconnecting live updates…",
  offline: "Waiting for connection…",
  failed: "Couldn’t refresh",
  archived: "Archived results",
  final: "Final results",
};

export type LiveUpdateState = keyof typeof statusLabels;

export function LiveUpdateStatus({
  state,
  label,
}: {
  state: LiveUpdateState;
  label?: string;
}) {
  return (
    <span className={styles.status} data-state={state} role="status">
      {state === "archived" || state === "final" ? null : (
        <i className={styles.dot} aria-hidden="true" />
      )}
      <span>{state === "updating" ? statusLabels.updating : label ?? statusLabels[state]}</span>
    </span>
  );
}

export function LiveRefreshButton({
  className,
  refreshing,
  disabled = false,
  onRefresh,
  size = 15,
  label = "Refresh tournament data",
}: {
  className?: string;
  refreshing: boolean;
  disabled?: boolean;
  onRefresh: () => void;
  size?: number;
  label?: string;
}) {
  return (
    <button
      className={className}
      type="button"
      onClick={onRefresh}
      disabled={refreshing || disabled}
      aria-label={label}
      title={label}
    >
      <RefreshCw
        className={refreshing ? styles.spinning : undefined}
        size={size}
        aria-hidden="true"
      />
    </button>
  );
}
