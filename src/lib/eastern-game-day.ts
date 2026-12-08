const easternDateParts = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
});
const easternDayLabel = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric",
});

/** Times before 6 a.m. Eastern belong to the previous evening's slate. */
export function easternGameDayKey(time: number) {
  const parts = Object.fromEntries(easternDateParts.formatToParts(time).map(({ type, value }) => [type, value]));
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) - (Number(parts.hour) < 6 ? 1 : 0)))
    .toISOString().slice(0, 10);
}

export function formatEasternGameDay(day: string) {
  return easternDayLabel.format(new Date(`${day}T12:00:00Z`));
}
