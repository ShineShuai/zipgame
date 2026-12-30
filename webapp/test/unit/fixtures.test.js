// The frozen test inputs still agree with their builders. Tests read them instead of running the
// generators (made() in test/fixtures/made.js, tools.test.js), so without this check a generator
// change could leave them stale unseen. puzzles.json is compared with what its builder makes now,
// step-ratings.json only with its own rows: new ratings in tools/ratings.json do not fail it.
// If it fails: npm run fixtures:puzzles (or fixtures:step-ratings), look at the diff, commit it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SLOW } from '../harness.js';

const builder = name => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));

for (const [name, script] of [
  ['puzzles.json', 'build-puzzles.mjs'],
  ['step-ratings.json', 'build-step-ratings.mjs'],
]) {
  test(`fixtures: ${name} passes ${script} --check`, SLOW, () => {
    const run = spawnSync(process.execPath, [builder(script), '--check'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  });
}
