const HOUR_MS = 60 * 60 * 1000;

export type HourlyScorePoint = {
  hour: number;
  votes: number;
  tickets: number;
};

type ScoreLedgerItem = {
  kind: "votes" | "tickets";
  delta: number;
  createdAt: string;
};

export function buildHourlyScoreHistory(
  entries: readonly ScoreLedgerItem[],
  now = Date.now(),
  hours = 24,
): HourlyScorePoint[] {
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
    throw new RangeError("The hourly history must contain between 1 and 168 buckets.");
  }

  const lastHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const firstHour = lastHour - (hours - 1) * HOUR_MS;
  const totals = { votes: 0, tickets: 0 };
  const hourlyChanges = new Map<number, { votes: number; tickets: number }>();

  for (const entry of entries) {
    const timestamp = Date.parse(entry.createdAt);
    if (!Number.isFinite(timestamp) || timestamp > now) continue;

    if (timestamp < firstHour) {
      totals[entry.kind] += entry.delta;
      continue;
    }

    const hour = Math.floor(timestamp / HOUR_MS) * HOUR_MS;
    const change = hourlyChanges.get(hour) ?? { votes: 0, tickets: 0 };
    change[entry.kind] += entry.delta;
    hourlyChanges.set(hour, change);
  }

  return Array.from({ length: hours }, (_, index) => {
    const hour = firstHour + index * HOUR_MS;
    const change = hourlyChanges.get(hour);
    if (change) {
      totals.votes += change.votes;
      totals.tickets += change.tickets;
    }
    return { hour, votes: totals.votes, tickets: totals.tickets };
  });
}
