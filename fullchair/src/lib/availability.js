// Pure availability engine. No database access here, so it is easy to test.
//
// A slot is free only if:
//  - it sits fully inside working hours for that weekday,
//  - it does not touch a break or a time-off block,
//  - it keeps the worker's breathing space (buffer) away from every other booking, before and after,
//  - it starts after the minimum notice (for today).

/** Subtract a list of [start,end) blocks from a list of [start,end) intervals. */
export function subtractIntervals(intervals, blocks) {
  let out = intervals.map((i) => [i[0], i[1]]);
  for (const [bs, be] of blocks) {
    const next = [];
    for (const [s, e] of out) {
      if (be <= s || bs >= e) { next.push([s, e]); continue; }
      if (bs > s) next.push([s, bs]);
      if (be < e) next.push([be, e]);
    }
    out = next;
  }
  return out.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
}

/** Merge overlapping intervals. */
export function mergeIntervals(list) {
  const sorted = list.map((i) => [i[0], i[1]]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [s, e] of sorted) {
    if (out.length && s <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], e);
    else out.push([s, e]);
  }
  return out;
}

/** True if [start, end) would clash with an existing booking once the buffer is applied on both sides. */
export function clashes(start, end, appointments, buffer) {
  return appointments.some((a) => start < a.end_min + buffer && a.start_min < end + buffer);
}

/**
 * @param {object} p
 * @param {Array<{start_min:number,end_min:number}>} p.hours      working hours for that weekday
 * @param {Array<{start_min:number,end_min:number}>} p.breaks     recurring breaks for that weekday
 * @param {Array<{start_min:number,end_min:number}>} p.timeOff    time off on that date
 * @param {Array<{start_min:number,end_min:number}>} p.appointments active bookings that date
 * @param {number} p.duration  minutes the booking needs (sum of services)
 * @param {number} p.buffer    breathing space between clients, minutes
 * @param {number} p.step      slot grid, minutes
 * @param {number|null} p.earliest  earliest start minute allowed (null = no limit; Infinity = none allowed)
 * @returns {number[]} free start minutes
 */
export function computeSlots({ hours, breaks = [], timeOff = [], appointments = [], duration, buffer = 0, step = 15, earliest = null }) {
  if (!duration || duration <= 0) return [];
  if (earliest === Infinity) return [];
  const working = subtractIntervals(
    mergeIntervals(hours.map((h) => [h.start_min, h.end_min])),
    [...breaks, ...timeOff].map((b) => [b.start_min, b.end_min]),
  );
  const slots = [];
  for (const [s, e] of working) {
    let t = s;
    if (earliest !== null && t < earliest) t = s + Math.ceil((earliest - s) / step) * step;
    for (; t + duration <= e; t += step) {
      if (!clashes(t, t + duration, appointments, buffer)) slots.push(t);
    }
  }
  return [...new Set(slots)].sort((a, b) => a - b);
}

/** Is a specific start inside working time (ignoring other bookings)? Used for manual worker bookings. */
export function withinWorkingTime({ hours, breaks = [], timeOff = [] }, start, end) {
  const working = subtractIntervals(
    mergeIntervals(hours.map((h) => [h.start_min, h.end_min])),
    [...breaks, ...timeOff].map((b) => [b.start_min, b.end_min]),
  );
  return working.some(([s, e]) => start >= s && end <= e);
}

/** Pick up to n slots spread across the day (for AI replies). */
export function spreadPick(slots, n) {
  if (slots.length <= n) return slots.slice();
  if (n <= 1) return n === 1 ? [slots[0]] : [];
  const out = [];
  for (let i = 0; i < n; i++) out.push(slots[Math.round((i * (slots.length - 1)) / (n - 1))]);
  return [...new Set(out)];
}

/** Slots nearest to a wanted minute. */
export function nearest(slots, wanted, n) {
  return slots.slice().sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted) || a - b).slice(0, n).sort((a, b) => a - b);
}
