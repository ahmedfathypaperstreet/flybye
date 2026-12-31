/**
 * Flights are stored as exact moments. People read and type them as the clock
 * at the airport, wherever their own computer thinks it is.
 */

/** The airport's time zone; the browser's own if it's missing or unknown here. */
export function zoneOf(airport: { timezone: string | null } | null | undefined): string {
  try {
    if (airport?.timezone) {
      return new Intl.DateTimeFormat("en-US", { timeZone: airport.timezone }).resolvedOptions().timeZone;
    }
  } catch {
    // An older browser that doesn't know this zone.
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** A moment as the airport's clock shows it, in the form date inputs use. */
export function toWallTime(moment: Date | string, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(moment));
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get("year").padStart(4, "0")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/** The moment when the airport's clock shows this date input value. */
export function fromWallTime(wall: string, zone: string): Date {
  const asUtc = Date.parse(`${wall}Z`);
  const offsetAt = (ms: number) => Date.parse(`${toWallTime(new Date(ms), zone)}Z`) - Math.floor(ms / 60_000) * 60_000;
  // The first guess can land on the wrong side of a clock change; the second can't.
  return new Date(asUtc - offsetAt(asUtc - offsetAt(asUtc)));
}

/** "Jan 2, 2027 · 23:29 EST" */
export function formatAt(moment: string, zone: string): string {
  const date = new Date(moment);
  const day = date.toLocaleDateString("en-US", { timeZone: zone, month: "short", day: "numeric", year: "numeric" });
  const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" })
    .formatToParts(date).find((p) => p.type === "timeZoneName")!.value;
  return `${day} · ${toWallTime(date, zone).slice(11)} ${name}`;
}
