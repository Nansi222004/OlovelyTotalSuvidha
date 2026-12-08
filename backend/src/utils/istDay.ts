/**
 * India Standard Time business day. IST is UTC+05:30 with no daylight saving, so the bounds can
 * be computed with a fixed offset regardless of the server's own time zone (cloud servers run in
 * UTC, where setHours(0,0,0,0) starts "today" at 05:30 IST).
 */
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** [start, end] of the IST calendar day containing `now` (end inclusive, millisecond precision). */
export function istDayBounds(now: Date = new Date()): { start: Date; end: Date } {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  const startUtcMs =
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - IST_OFFSET_MS;
  return { start: new Date(startUtcMs), end: new Date(startUtcMs + DAY_MS - 1) };
}
