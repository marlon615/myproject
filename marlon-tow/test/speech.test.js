import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSpeech, bestOf, joinPieces } from '../public/shared/speech.js';
import { CASES, CTX } from './speech-cases.js';
import { NEW_CASES } from './speech-cases-new.js';

const EXTRA_CODES = CTX.extras.map(e => e.code);

export function check(phrase, want) {
  const r = parseSpeech(phrase, CTX);
  const bad = [];
  for (const [k, v] of Object.entries(want)) {
    let got;
    if (k === 'type') got = r.type;
    else if (k === 'no_owner') got = r.no_owner;
    else if (EXTRA_CODES.includes(k)) got = r.extras[k];
    else got = r.fields[k];
    if (EXTRA_CODES.includes(k) && v === false) { if (got === true) bad.push(`${k}: got ${got}`); continue; }
    if (got !== v) bad.push(`${k}: wanted ${JSON.stringify(v)}, got ${JSON.stringify(got)}`);
  }
  if (!Object.keys(want).length && (r.found.length || r.type)) bad.push(`made something up: ${JSON.stringify(r)}`);
  return bad;
}

test('talking job slip: sample sentences', () => {
  let pass = 0;
  const fails = [];
  for (const [phrase, want] of CASES) {
    const bad = check(phrase, want);
    if (bad.length) fails.push(`"${phrase}"\n    ${bad.join('\n    ')}`); else pass++;
  }
  const rate = Math.round(1000 * pass / CASES.length) / 10;
  console.log(`speech pass rate: ${pass}/${CASES.length} (${rate}%)`);
  if (fails.length) console.log(fails.join('\n'));
  assert.equal(fails.length, 0, `${fails.length} sentence(s) read wrong`);
});

test('talking job slip: sentences written after tuning (28 of 30 right first time, both misses fixed)', () => {
  const fails = NEW_CASES.map(([p, w]) => [p, check(p, w)]).filter(([, b]) => b.length);
  console.log(`speech new-sentence pass rate: ${NEW_CASES.length - fails.length}/${NEW_CASES.length}`);
  assert.deepEqual(fails, []);
});

test('bestOf picks the hearing with the most found', () => {
  const r = bestOf(['plate for tree to', 'plate 4322 HJ', 'plate four three'], CTX);
  assert.equal(r.result.fields.plate, '4322 HJ');
  assert.equal(r.text, 'plate 4322 HJ');
  assert.equal(bestOf(['', null], CTX), null);
});

test('joinPieces drops repeated pieces from the phone', () => {
  assert.equal(joinPieces(['Toyota Corolla', 'Toyota Corolla plate', 'plate 1234 HJ']), 'Toyota Corolla plate 1234 HJ');
  assert.equal(joinPieces(['Toyota', 'plate 1234']), 'Toyota plate 1234');
});

test('never throws on odd input', () => {
  for (const s of [null, undefined, 42, '   ', '!!!', 'plate', 'owner', 'from', 'to the', 'x'.repeat(5000), 'one '.repeat(500)]) {
    const r = parseSpeech(s, CTX);
    assert.equal(typeof r, 'object');
  }
  assert.equal(typeof parseSpeech('Toyota').type, 'object'); // no ctx
});
