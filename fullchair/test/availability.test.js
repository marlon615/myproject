import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSlots, withinWorkingTime, clashes, subtractIntervals, spreadPick, nearest } from '../src/lib/availability.js';

const hours = [{ start_min: 540, end_min: 1080 }]; // 9 AM to 6 PM

test('slots fill the working day on the step grid', () => {
  const s = computeSlots({ hours, duration: 60, step: 30 });
  assert.equal(s[0], 540);
  assert.equal(s.at(-1), 1020); // last 1-hour start is 5 PM
  assert.ok(s.every((m) => (m - 540) % 30 === 0));
});

test('no slot runs past closing time', () => {
  const s = computeSlots({ hours, duration: 120, step: 15 });
  assert.equal(s.at(-1), 960);
  assert.ok(s.every((m) => m + 120 <= 1080));
});

test('breaks are never booked over', () => {
  const s = computeSlots({ hours, breaks: [{ start_min: 720, end_min: 780 }], duration: 45, step: 15 });
  for (const m of s) assert.ok(m + 45 <= 720 || m >= 780, `slot ${m} overlaps lunch`);
  assert.ok(s.includes(675)); // 11:15 to 12:00 just fits
  assert.ok(s.includes(780));
  assert.ok(!s.includes(690));
});

test('time off blocks the slot', () => {
  const s = computeSlots({ hours, timeOff: [{ start_min: 0, end_min: 1440 }], duration: 30, step: 15 });
  assert.deepEqual(s, []);
  const part = computeSlots({ hours, timeOff: [{ start_min: 540, end_min: 720 }], duration: 30, step: 15 });
  assert.equal(part[0], 720);
});

test('existing clients block their time plus breathing space on both sides', () => {
  const appts = [{ start_min: 600, end_min: 660 }]; // 10 to 11
  const s = computeSlots({ hours, appointments: appts, duration: 30, buffer: 15, step: 15 });
  // Before: must end by 9:45 (600 - 15). After: may start at 11:15.
  assert.ok(s.includes(555));
  assert.ok(!s.includes(570));
  assert.ok(!s.includes(660));
  assert.ok(s.includes(675));
  for (const m of s) assert.ok(!clashes(m, m + 30, appts, 15));
});

test('zero buffer lets clients sit back to back', () => {
  const s = computeSlots({ hours, appointments: [{ start_min: 600, end_min: 660 }], duration: 60, buffer: 0, step: 60 });
  assert.ok(s.includes(540));
  assert.ok(s.includes(660));
});

test('combined services need one long free run', () => {
  // Hair 2h + makeup 1h = 3h. Busy 12:00-13:00 leaves 9-12 (3h) and 13-18.
  const s = computeSlots({ hours, appointments: [{ start_min: 720, end_min: 780 }], duration: 180, buffer: 0, step: 30 });
  assert.ok(s.includes(540));
  assert.ok(!s.includes(570));
  assert.ok(s.includes(780));
  assert.equal(s.at(-1), 900);
});

test('earliest start (same-day notice) and closed days', () => {
  assert.equal(computeSlots({ hours, duration: 30, step: 15, earliest: 1000 })[0], 1005);
  assert.deepEqual(computeSlots({ hours, duration: 30, step: 15, earliest: Infinity }), []);
});

test('split shifts work', () => {
  const s = computeSlots({ hours: [{ start_min: 540, end_min: 720 }, { start_min: 840, end_min: 1200 }], duration: 60, step: 60 });
  assert.deepEqual(s.slice(0, 4), [540, 600, 660, 840]);
});

test('withinWorkingTime checks hours, breaks and time off', () => {
  const day = { hours, breaks: [{ start_min: 720, end_min: 780 }], timeOff: [{ start_min: 960, end_min: 1080 }] };
  assert.equal(withinWorkingTime(day, 540, 600), true);
  assert.equal(withinWorkingTime(day, 700, 760), false);
  assert.equal(withinWorkingTime(day, 1000, 1030), false);
  assert.equal(withinWorkingTime(day, 500, 560), false);
});

test('interval helpers', () => {
  assert.deepEqual(subtractIntervals([[0, 100]], [[20, 30]]), [[0, 20], [30, 100]]);
  assert.equal(spreadPick([1, 2, 3, 4, 5, 6, 7, 8, 9], 3).length, 3);
  assert.deepEqual(nearest([540, 600, 660, 720], 650, 2), [600, 660]);
  assert.deepEqual(spreadPick([540, 600, 660], 1), [540]);
});
