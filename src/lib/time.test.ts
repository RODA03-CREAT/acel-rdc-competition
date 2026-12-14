import { describe, expect, it } from "vitest";
import { dateTimeInZone, localDateTimeInZone } from "./time";

describe("competition scheduling time zones", () => {
  it("converts Kinshasa local times to the corresponding UTC instant", () => {
    expect(localDateTimeInZone("2026-07-14T10:30", "Africa/Kinshasa")).toBe("2026-07-14T09:30:00.000Z");
  });

  it("formats saved instants back into the configured local time", () => {
    expect(dateTimeInZone("2026-07-14T09:30:00.000Z", "Africa/Kinshasa")).toBe("2026-07-14T10:30");
  });

  it("rejects nonexistent local times during a daylight-saving transition", () => {
    expect(() => localDateTimeInZone("2026-03-08T02:30", "America/New_York")).toThrow("n’existe pas");
  });
});
