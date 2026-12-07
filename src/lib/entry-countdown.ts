export function formatEntryCountdown(milliseconds: number) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1_000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor(totalSeconds / 3_600) % 24;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  const daysAndHours = days > 0 ? `${days}d ${hours}h ` : hours > 0 ? `${hours}h ` : "";

  return `${daysAndHours}${minutes}m ${seconds}s`;
}
