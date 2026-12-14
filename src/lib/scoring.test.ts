import { describe, expect, it } from "vitest";
import { PRICE_PACKAGES, scoreSummary } from "./scoring";

describe("scoreSummary", () => {
  it("calculates proportional provisional points and caps each category", () => {
    expect(scoreSummary(250, 20)).toEqual({
      votePoints: 10,
      ticketPoints: 15,
      provisionalPoints: 25,
      voteProgress: 50,
    });
    expect(scoreSummary(1000, 100)).toEqual({
      votePoints: 20,
      ticketPoints: 30,
      provisionalPoints: 50,
      voteProgress: 100,
    });
  });

  it("does not produce negative points for invalid counters", () => {
    expect(scoreSummary(-1, -1)).toEqual({
      votePoints: 0,
      ticketPoints: 0,
      provisionalPoints: 0,
      voteProgress: 0,
    });
  });

  it("lists the user-confirmed M-Pesa packages", () => {
    expect(PRICE_PACKAGES.map(({ votes, price }) => [votes, price])).toEqual([
      [1, 500],
      [10, 3000],
      [25, 5000],
      [150, 20000],
      [500, 100000],
    ]);
  });
});
