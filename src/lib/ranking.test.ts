import { describe, expect, it } from "vitest";
import { rankByDiscipline } from "./ranking";

describe("rankByDiscipline", () => {
  it("keeps disciplines independent and leaves equal scores tied", () => {
    const ranks = rankByDiscipline([
      { id: "eloquence-a", discipline: "eloquence", points: 40 },
      { id: "eloquence-b", discipline: "eloquence", points: 40 },
      { id: "eloquence-c", discipline: "eloquence", points: 20 },
      { id: "slam-a", discipline: "slam", points: 20 },
    ]);

    expect([...ranks.entries()]).toEqual([
      ["eloquence-a", 1],
      ["eloquence-b", 1],
      ["eloquence-c", 3],
      ["slam-a", 1],
    ]);
  });
});
