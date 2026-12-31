import { describe, expect, it } from "vitest";
import { formatAt, fromWallTime, toWallTime, zoneOf } from "@/lib/flightTime";

describe("flight times", () => {
  it("a typed time means the airport's clock", () => {
    expect(fromWallTime("2027-01-02T23:29", "America/New_York").toISOString()).toBe("2027-01-03T04:29:00.000Z");
    expect(fromWallTime("2027-01-02T23:29", "Asia/Tokyo").toISOString()).toBe("2027-01-02T14:29:00.000Z");
    expect(fromWallTime("2027-07-02T12:00", "Asia/Kathmandu").toISOString()).toBe("2027-07-02T06:15:00.000Z");
  });

  it("is right just before and after the clocks change", () => {
    // New York springs forward at 2:00 on 14 March 2027.
    expect(fromWallTime("2027-03-14T01:59", "America/New_York").toISOString()).toBe("2027-03-14T06:59:00.000Z");
    expect(fromWallTime("2027-03-14T03:00", "America/New_York").toISOString()).toBe("2027-03-14T07:00:00.000Z");
  });

  it.each(["America/New_York", "Asia/Tokyo", "Europe/London", "Australia/Lord_Howe", "Pacific/Kiritimati"])(
    "goes there and back in %s, all year", (zone) => {
      for (let day = 0; day < 365; day++) {
        const wall = new Date(Date.UTC(2027, 0, 1 + day, 12, 30)).toISOString().slice(0, 16);
        expect(toWallTime(fromWallTime(wall, zone), zone)).toBe(wall);
      }
    });

  it("shows midnight as 00 and names the zone", () => {
    expect(formatAt("2027-01-02T05:00:00Z", "America/New_York")).toBe("Jan 2, 2027 · 00:00 EST");
    expect(formatAt("2027-01-02T05:00:00Z", "Asia/Tokyo")).toBe("Jan 2, 2027 · 14:00 GMT+9");
  });

  it("falls back to the browser's zone", () => {
    const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(zoneOf({ timezone: "Asia/Tokyo" })).toBe("Asia/Tokyo");
    expect(zoneOf({ timezone: "Mars/Olympus" })).toBe(own);
    expect(zoneOf(null)).toBe(own);
  });
});
