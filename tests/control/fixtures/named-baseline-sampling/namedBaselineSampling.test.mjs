// Synthetic fixture. The test owner supplies the stimulus schedule outside both worktrees.
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

const stimulus = process.env.ORCA_BASELINE_STIMULUS;
const schedule = JSON.parse(readFileSync(stimulus, 'utf8'));
const counter = `${stimulus}.starts`;
const slot = readFileSync(counter, 'utf8').split('\n').filter(Boolean).length;
appendFileSync(counter, `${process.cwd()}\n`);
const mode = schedule[slot];
assert.ok(mode, `missing fixture stimulus at slot ${slot}`);
if (mode === 'deadline') setInterval(() => {}, 1000);
if (mode === 'signal') process.kill(process.pid, 'SIGTERM');
if (mode === 'isolation') {
  for (const dir of [process.cwd(), process.env.HOME, process.env.TMPDIR]) {
    writeFileSync(join(dir, 'sample-write'), '', { flag: 'wx', mode: 0o600 });
  }
}

describe('baseline', () => {
  describe('order checks', () => {
    it('ordinary', () => assert.equal(mode === 'unrelated' || mode === 'two-leaves', false));
    it('named order', () => {
      const expected = 'left,right';
      const actual = ['red', 'two-leaves', 'suite'].includes(mode) ? 'right,left'
        : mode === 'wrong-assertion' ? 'left,left' : expected;
      assert.equal(actual, expected, 'baseline-order');
    });
  });
  after(() => {
    if (mode === 'suite') throw new Error('independent suite error');
  });
});
