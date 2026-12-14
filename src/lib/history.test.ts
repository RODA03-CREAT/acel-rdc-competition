import { describe, expect, it } from "vitest";
import { buildHourlyScoreHistory } from "./history";

describe("buildHourlyScoreHistory", () => {
  it("builds cumulative hourly totals with the prior balance and corrections", () => {
    const now = Date.parse("2026-12-14T12:34:00.000Z");
    const history = buildHourlyScoreHistory([
      { kind: "votes", delta: 10, createdAt: "2026-12-14T09:00:00.000Z" },
      { kind: "tickets", delta: 4, createdAt: "2026-12-14T09:59:59.000Z" },
      { kind: "votes", delta: 3, createdAt: "2026-12-14T10:42:00.000Z" },
      { kind: "tickets", delta: 6, createdAt: "2026-12-14T11:10:00.000Z" },
      { kind: "votes", delta: -2, createdAt: "2026-12-14T12:02:00.000Z" },
      { kind: "tickets", delta: 99, createdAt: "2026-12-14T12:55:00.000Z" },
    ], now, 3);

    expect(history).toEqual([
      { hour: Date.parse("2026-12-14T10:00:00.000Z"), votes: 13, tickets: 4 },
      { hour: Date.parse("2026-12-14T11:00:00.000Z"), votes: 13, tickets: 10 },
      { hour: Date.parse("2026-12-14T12:00:00.000Z"), votes: 11, tickets: 10 },
    ]);
  });

  it("fills empty hours and rejects invalid ranges", () => {
    const history = buildHourlyScoreHistory([], Date.parse("2026-12-14T12:34:00.000Z"), 2);

    expect(history).toEqual([
      { hour: Date.parse("2026-12-14T11:00:00.000Z"), votes: 0, tickets: 0 },
      { hour: Date.parse("2026-12-14T12:00:00.000Z"), votes: 0, tickets: 0 },
    ]);
    expect(() => buildHourlyScoreHistory([], Date.now(), 0)).toThrow(RangeError);
  });
});
