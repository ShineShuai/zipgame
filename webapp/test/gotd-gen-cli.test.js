// tools/gotd-gen.mjs end to end on temporary directories: fill (idempotent, deterministic), check (distinct up to symmetry), status, schedule, errors.
// The generator runs for real only in the slow tier (see harness.js), and the fill that does it runs once: realFill() below. Every test about verdicts and promotion starts from the
// frozen queue in test/fixtures/gotd-queue (2 candidates for each of 20261122 = 7x7 and 20261123 = 8x8); it holds data,
// not what the generator makes today. Its candidates carry the stamp of the day they were made, so after a refit of the model they are "of
// an older stamp": promotion does not care (an approved candidate counts whatever its stamp, a drift of the grade is only a warning), and
// the counts that do depend on the stamp are tested on plain objects in test/unit/gotd-gen.test.js (queueStatus, planFill). Only the top-up test
// needs stock of the current stamp: it works on a copy of the queue of the real fill.
// Rebuild it after a change of the queue's file format:
//   node tools/gotd-gen.mjs fill --today 20261122 --horizon 2 --per-slot 2 --puzzles <empty dir> --queue test/fixtures/gotd-queue --ratings <file with []>
// Run: node --test test/gotd-gen-cli.test.js   (npm run test:gotd)
import test from 'node:test';
import { FAST, SLOW } from './harness.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, serialize } from '../src/core/format.js';
import {
  transformPuzzle,
  symmetryKey,
  ratingKey,
  parseRatingsJson,
} from '../src/core/ratings-io.js';
import { makeVerdict, formatVerdicts, parseVerdicts } from '../src/core/gotd-verdict.js';
import { genStamp, puzzleId } from '../src/core/gotd-gen.js';

const tool = fileURLToPath(new URL('../tools/gotd-gen.mjs', import.meta.url));
const FROZEN_QUEUE = fileURLToPath(new URL('./fixtures/gotd-queue', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gotd-gen-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const mk = name => {
  const d = path.join(tmp, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const pub = mk('pub'),
  queue = path.join(tmp, 'queue'),
  ratings = path.join(tmp, 'ratings.json');
fs.writeFileSync(ratings, '[]');
const where = ['--puzzles', pub, '--queue', queue, '--ratings', ratings];
const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });
const snapshot = (dir, prefix = '') =>
  Object.fromEntries(
    fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .flatMap(e =>
        e.isDirectory()
          ? Object.entries(snapshot(path.join(dir, e.name), `${prefix}${e.name}/`))
          : [[prefix + e.name, fs.readFileSync(path.join(dir, e.name), 'utf8')]],
      ),
  );
// 20261122 and 20261123 are a 7x7 and an 8x8 in the schedule. fill makes real candidates for them
// (the generator runs for seconds), so the tests that only read a queue use a copy of the frozen
// one (world() below). The real fill runs once, when the first slow test that needs its queue asks,
// and the others share it: a test that changes a queue works on a copy of it
// (world(name, { real: true })). That the generator makes the same candidate every time is tested
// where it is cheapest, in unit/gotd-gen.test.js.
const FILL = ['fill', '--today', '20261122', '--horizon', '2', '--per-slot', '1', ...where];
let realOnce = null;
const realFill = () => {
  realOnce ??= run(...FILL);
  assert.equal(realOnce.status, 0, realOnce.stdout + realOnce.stderr);
  return realOnce;
};

test('gotd-gen: an empty repository is fine, and a dry run writes nothing', FAST, () => {
  let r = run('check', ...where);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^OK: 0 distinct puzzles \(0 published, 0 in the queue\)/);
  r = run(...FILL, '--dry-run');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /2 open day\(s\) of 2/);
  assert.match(r.stdout, /20261122 7x7: have 0, need 1, runs used 0/);
  assert.match(r.stdout, /20261123 8x8: have 0, need 1, runs used 0/);
  assert.equal(fs.existsSync(queue), false, 'nothing is written');
});

test(
  'gotd-gen: fill makes one candidate per open day of the scheduled size; the files and the index agree',
  SLOW,
  () => {
    const r = realFill();
    assert.match(r.stdout, /added 2 candidate\(s\) in \d+ generator run\(s\)/);
    const files = fs.readdirSync(queue).sort();
    assert.equal(files.length, 3, files.join(' '));
    const index = JSON.parse(fs.readFileSync(path.join(queue, 'index.json'), 'utf8'));
    assert.equal(index.candidates.length, 2);
    assert.deepEqual(
      index.candidates.map(c => [c.slot, c.size, c.status]),
      [
        ['20261122', 7, 'pending'],
        ['20261123', 8, 'pending'],
      ],
    );
    for (const c of index.candidates) {
      const text = fs.readFileSync(path.join(queue, c.file), 'utf8'),
        p = parse(text);
      assert.equal(p.n, c.size);
      assert.ok(
        c.trap.grade >= 3 && !/^path /m.test(text),
        'Hard or harder, no solution path in the file',
      );
      assert.ok(
        index.slots[c.slot].attempts >= c.attempt + 1,
        'the runs spent include the one that made the candidate',
      );
    }
    assert.match(
      fs.readFileSync(path.join(queue, 'index.json'), 'utf8'),
      /^\{\n {2}"v": 1,\n {2}"slots": \{\n/,
    );
  },
);

test(
  'gotd-gen: the origin comment of a candidate says how to make it again: its gen-target command gives the same puzzle, and the summary line matches',
  SLOW,
  () => {
    realFill();
    const index = JSON.parse(fs.readFileSync(path.join(queue, 'index.json'), 'utf8'));
    for (const c of index.candidates.slice(0, 1)) {
      const text = fs.readFileSync(path.join(queue, c.file), 'utf8');
      const summary = text.match(/^# (seed \d+: .*)$/m)[1],
        command = text.match(/^# gen \S+: node tools\/gen-target\.mjs (.*)$/m)[1];
      const gen = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL('../tools/gen-target.mjs', import.meta.url)),
          ...command.split(' '),
        ],
        { encoding: 'utf8' },
      );
      assert.equal(gen.status, 0, gen.stderr);
      assert.equal(
        serialize(parse(gen.stdout)),
        serialize(parse(text)),
        `${c.file}: the command makes the same puzzle`,
      );
      const stripTime = line => line.replace(/, \d+\.\d s,/, ', X s,');
      assert.equal(
        stripTime(gen.stderr.trim()),
        stripTime(summary),
        'the summary line is the one gen-target prints (the seconds apart)',
      );
      assert.match(
        summary,
        /^seed \d+: grade [3-5] \(target [3-5]\+, inside the margin\), \d+ walls, \d+ checkpoints, \d+\.\d s, \d+ changes, \d+ tries$/,
      );
    }
  },
);

test('gotd-gen: a second fill adds nothing and changes no byte', SLOW, () => {
  realFill();
  const before = snapshot(queue),
    r = run(...FILL);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /added 0 candidate\(s\) in 0 generator run\(s\)/);
  assert.deepEqual(snapshot(queue), before);
});

test(
  'gotd-gen: check passes for the queue, and fails for a copy of a candidate that is rotated, mirrored or numbered backwards',
  FAST,
  () => {
    const w = world('check');
    let r = w.cli('check');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^OK: 4 distinct puzzles \(0 published, 4 in the queue\)/);
    const c = w.index().candidates[0];
    const original = parse(fs.readFileSync(path.join(w.queue, c.file), 'utf8'));
    for (const [k, rev] of [
      [0, false],
      [1, false],
      [5, true],
      [7, true],
    ]) {
      const copy = path.join(w.pub, '20261201.txt');
      fs.writeFileSync(copy, serialize(transformPuzzle(original, k, rev)) + '\n');
      r = w.cli('check', '--annotations');
      assert.equal(r.status, 1, `k=${k} rev=${rev}: ${r.stdout}`);
      // a published day comes first: the candidate that repeats it is the file the error names
      assert.match(r.stdout, /::error file=.*c-7-[0-9a-f]{12}\.txt::duplicate of .*20261201\.txt/);
      fs.rmSync(copy);
    }
    r = w.cli('check');
    assert.equal(r.status, 0, 'the copy is gone');
  },
);

test(
  'gotd-gen: check reports a broken index and a file that is not the candidate the index names',
  FAST,
  () => {
    const w = world('broken'),
      queue = w.queue;
    const index = fs.readFileSync(path.join(queue, 'index.json'), 'utf8'),
      c = JSON.parse(index).candidates[0];
    fs.rmSync(path.join(queue, c.file));
    let r = w.cli('check');
    assert.equal(r.status, 1);
    assert.match(r.stdout, new RegExp(`candidate ${c.id} \\(pending\\) has no file ${c.file}`));
    const other = JSON.parse(index).candidates[1];
    fs.copyFileSync(path.join(queue, other.file), path.join(queue, c.file));
    r = w.cli('check');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /duplicate of|is not the one the index calls/);
    fs.rmSync(path.join(queue, c.file));
    fs.writeFileSync(path.join(queue, 'index.json'), '{"v":2}');
    r = w.cli('check');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /index\.json: "v" must be 1/);
  },
);

test(
  'gotd-gen: schedule and status run (what they count is tested on plain objects in unit/gotd-gen.test.js)',
  FAST,
  () => {
    let r = run('schedule', '--from', '20261121', '--days', '30');
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split('\n');
    assert.ok(
      lines.slice(0, 30).every(line => /^\d{8} \d+$/.test(line)),
      'one "day size" line per day',
    );
    r = world('status').cli('status', '--today', '20261122');
    assert.equal(r.status, 0, r.stderr);
  },
);

test('gotd-gen: bad arguments and unknown commands exit 1 with a message', FAST, () => {
  for (const args of [
    ['nope'],
    [],
    ['fill', '--horizon', '0'],
    ['fill', '--min-grade', '-1'],
    ['promote', '--horizon', '0'],
    ['promote', '--until', '2026-11-22'],
    ['promote', '--today', '20261122', '--until', '20261121'],
    ['fill', '--today', '2026-11-22'],
    ['fill', '--per-slot', 'x'],
    ['schedule', '--days', '0'],
  ]) {
    const r = run(...args, ...where);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /^gotd-gen: /, args.join(' '));
  }
});

// ---- the human's side: verdicts -> statuses -> published days ----
const NOW = '2026-11-05T10:00:00Z';
function world(name, { real = false } = {}) {
  // fresh published dir + a copy of the frozen queue: 2 candidates for each of 20261122 (7x7) and
  // 20261123 (8x8); real: a copy of the queue that fill made (realFill): 1 for each of the two days
  const w = { pub: mk(`${name}-pub`), queue: path.join(tmp, `${name}-queue`), ratings };
  w.where = ['--puzzles', w.pub, '--queue', w.queue, '--ratings', ratings];
  w.cli = (...args) => run(...args, ...w.where);
  if (real) {
    realFill();
    fs.cpSync(queue, w.queue, { recursive: true });
  } else {
    fs.cpSync(FROZEN_QUEUE, w.queue, { recursive: true });
  }
  w.index = () => JSON.parse(fs.readFileSync(path.join(w.queue, 'index.json'), 'utf8'));
  w.verdicts = list => fs.writeFileSync(path.join(w.queue, 'verdicts.json'), formatVerdicts(list));
  w.say = (c, human, over = {}) =>
    makeVerdict({
      candidate: c,
      sel: { lo: human, hi: human, lean: 0 },
      solved: true,
      playS: 95.46,
      takebacks: 4,
      now: NOW,
      ...over,
    });
  return w;
}
const RESTAMP = [
  'fill',
  '--today',
  '20261122',
  '--horizon',
  '2',
  '--per-slot',
  '2',
  '--max-new',
  '0',
];

const RESTAMPED =
  /^restamp: (\d) of 4 pending candidate\(s\) of an older stamp graded again under ([\w-]+)/m;

test(
  'gotd-gen fill: older-stamp candidates are graded again and kept whatever their grade',
  FAST,
  () => {
    const stamp = genStamp(),
      w = world('rs1'),
      before = w.index().candidates;
    assert.equal(before.length, 4);
    assert.ok(
      before.every(c => c.stamp !== stamp),
      'the frozen queue is of an older stamp',
    );
    const off = world('rs0').cli(...RESTAMP, '--no-restamp');
    assert.equal(off.status, 0, off.stdout + off.stderr);
    assert.doesNotMatch(off.stdout, /restamp/, '--no-restamp: no grading again');

    let r = w.cli(...RESTAMP);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const m = r.stdout.match(RESTAMPED);
    assert.ok(m, r.stdout);
    assert.deepEqual([+m[1], m[2]], [4, stamp], 'valid and distinct: all kept by default');
    const after = w.index().candidates;
    for (const c of after) {
      const b = before.find(x => x.id === c.id);
      assert.equal(c.stamp, stamp);
      assert.deepEqual(
        [c.file, c.slot, c.attempt, c.seed, c.status],
        [b.file, b.slot, b.attempt, b.seed, b.status],
        'a candidate keeps its file, day, attempt and seed',
      );
    }
    const low = after.filter(c => c.trap.grade < 3).length;
    if (low) assert.match(r.stdout, new RegExp(`; ${low} of them below grade 3`));
    else assert.doesNotMatch(r.stdout, /below grade/);
    r = w.cli(...RESTAMP);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /restamp/, 'nothing is left to grade again');
  },
);

test(
  'gotd-gen fill --min-grade: only candidates graded that high are kept, the rest stay',
  FAST,
  () => {
    const stamp = genStamp(),
      w = world('rs3'),
      before = w.index().candidates;
    const r = w.cli(...RESTAMP, '--min-grade', '5');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const m = r.stdout.match(RESTAMPED);
    assert.ok(m, r.stdout);
    const after = w.index().candidates,
      kept = after.filter(c => c.stamp === stamp);
    assert.equal(kept.length, +m[1]);
    assert.ok(
      kept.every(c => c.trap.grade >= 5),
      'a kept candidate is graded 5',
    );
    for (const c of after) {
      if (c.stamp !== stamp)
        assert.deepEqual(
          c,
          before.find(x => x.id === c.id),
          'not kept: as it was',
        );
    }
    if (kept.length < 4) assert.match(r.stdout, /; not kept: grade \d/);
    const text = fs.readFileSync(path.join(w.queue, 'index.json'), 'utf8'),
      again = w.cli(...RESTAMP, '--min-grade', '5');
    assert.equal(again.status, 0, again.stdout + again.stderr);
    if (kept.length < 4)
      assert.match(again.stdout, new RegExp(`^restamp: 0 of ${4 - kept.length} pending`, 'm'));
    assert.equal(fs.readFileSync(path.join(w.queue, 'index.json'), 'utf8'), text, 'a rerun');
  },
);

test(
  'gotd-gen fill: older-stamp candidates that still pass are kept with the same numbers',
  SLOW,
  () => {
    const w = world('rs2', { real: true }),
      made = w.index();
    assert.equal(made.candidates.length, 2);
    assert.ok(
      made.candidates.every(c => c.trap.grade >= 3),
      'a candidate fill makes is graded 3 or more, whatever --min-grade (default 0) says',
    );
    const file = path.join(w.queue, 'index.json'),
      old = structuredClone(made);
    for (const c of old.candidates) c.stamp = 'a6-old';
    fs.writeFileSync(file, JSON.stringify(old));
    const r = w.cli('fill', '--today', '20261122', '--horizon', '2', '--per-slot', '1');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^restamp: 2 of 2 pending candidate\(s\) of an older stamp/m);
    assert.match(r.stdout, /added 0 candidate\(s\) in 0 generator run\(s\)/);
    assert.deepEqual(w.index(), made, 'the index is what the first fill wrote');
  },
);

const PROMOTE = ['promote', '--today', '20261122', '--horizon', '2'];

test(
  'gotd-gen promote: an approved candidate becomes the day, a rejected one moves to rejected/, a dry run writes nothing, a rerun changes nothing',
  FAST,
  () => {
    const w = world('p1'),
      [c7a, c7b, c8a, c8b] = w.index().candidates;
    assert.deepEqual([c7a.size, c7b.size, c8a.size, c8b.size], [7, 7, 8, 8]);
    const approvedKey = symmetryKey(parse(fs.readFileSync(path.join(w.queue, c7a.file), 'utf8')));
    w.verdicts([w.say(c7a, 3), w.say(c8a, 1)]);
    const before = { pub: snapshot(w.pub), queue: snapshot(w.queue) };
    let r = w.cli(...PROMOTE, '--dry-run');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /publish: 20261122 7x7 <- /);
    assert.match(r.stdout, /would publish 1 day\(s\), 1 candidate\(s\) rejected, 1 open day\(s\)/);
    assert.deepEqual(
      { pub: snapshot(w.pub), queue: snapshot(w.queue) },
      before,
      'a dry run writes nothing',
    );

    r = w.cli(...PROMOTE);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(
      r.stdout,
      /published 1 day\(s\), 1 candidate\(s\) rejected, 1 open day\(s\) without an approved candidate/,
    );
    assert.deepEqual(fs.readdirSync(w.pub), ['20261122.txt']);
    const text = fs.readFileSync(path.join(w.pub, '20261122.txt'), 'utf8');
    assert.match(text, /^# play_time_s 95\.5$/m);
    assert.match(
      text,
      new RegExp(
        `^# gotd ${c7a.id} gen ${c7a.stamp} made-for 20261122 model-grade 3 score [\\d.]+$`,
        'm',
      ),
    );
    assert.match(text, /^# review human 3 solved yes takebacks 4$/m);
    const lines = text.split('\n');
    assert.match(
      lines.find(l => l.startsWith('# seed ')),
      /^# seed \d+: grade [3-5] \(target [3-5]\+, inside the margin\), \d+ walls, \d+ checkpoints, \d+\.\d s, \d+ changes, \d+ tries$/,
      'how it was made is carried into the published day',
    );
    assert.match(
      lines.find(l => l.startsWith('# gen ')),
      /^# gen a\d+-[0-9a-f]{8}: node tools\/gen-target\.mjs --size 7 --grade 3 --at-least --margin 0\.5 --retries 12 --seed \d+$/,
    );
    assert.equal(
      symmetryKey(parse(text)),
      approvedKey,
      "the day is the approved candidate's puzzle",
    );
    assert.equal(
      fs.existsSync(path.join(w.queue, c7a.file)),
      false,
      'the published candidate left the queue',
    );
    assert.equal(fs.existsSync(path.join(w.queue, c8a.file)), false);
    assert.equal(
      fs.existsSync(path.join(w.queue, 'rejected', c8a.file)),
      true,
      'the rejected one is kept, blocked',
    );
    const index = w.index();
    assert.deepEqual(
      index.candidates.map(c => c.id).sort(),
      [c7b.id, c8b.id].sort(),
      'only the candidates without a verdict stay in the index',
    );
    assert.equal(
      Object.keys(index.slots).includes('20261122'),
      false,
      'a published day needs no counter',
    );
    assert.equal(Object.keys(index.slots).includes('20261123'), true);

    r = w.cli('check');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(
      r.stdout,
      /^OK: 4 distinct puzzles \(1 published, 3 in the queue\)/,
      'the rejected file counts as a puzzle that stays blocked',
    );
    const settled = {
      pub: snapshot(w.pub),
      queue: snapshot(w.queue),
      rejected: snapshot(path.join(w.queue, 'rejected')),
    };
    r = w.cli(...PROMOTE);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /published 0 day\(s\), 0 candidate\(s\) rejected, 1 open day\(s\)/);
    assert.deepEqual(
      {
        pub: snapshot(w.pub),
        queue: snapshot(w.queue),
        rejected: snapshot(path.join(w.queue, 'rejected')),
      },
      settled,
      'a rerun changes nothing',
    );
  },
);

test(
  'gotd-gen promote: the next fill tops the queue up (a rejected candidate does not count), and never repeats a rejected puzzle',
  SLOW,
  () => {
    const w = world('p2', { real: true }),
      rejected = w.index().candidates.filter(c => c.slot === '20261122');
    assert.equal(rejected.length, 1);
    w.verdicts([w.say(rejected[0], 2)]);
    assert.equal(w.cli(...PROMOTE).status, 0);
    const rejectedKey = symmetryKey(
      parse(fs.readFileSync(path.join(w.queue, 'rejected', rejected[0].file), 'utf8')),
    );
    const r = w.cli('fill', '--today', '20261122', '--horizon', '1', '--per-slot', '1');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /added 1 candidate\(s\)/);
    const index = w.index(),
      day2 = index.candidates.filter(c => c.slot === '20261122' && c.status === 'pending');
    assert.equal(day2.length, 1, 'the day is back to 1 usable candidate');
    for (const c of index.candidates)
      assert.notEqual(
        symmetryKey(parse(fs.readFileSync(path.join(w.queue, c.file), 'utf8'))),
        rejectedKey,
      );
  },
);

test(
  'gotd-gen promote: an approved candidate that repeats a published puzzle is not published (exit 1); a broken verdicts.json stops everything',
  FAST,
  () => {
    const w = world('p3'),
      c = w.index().candidates.find(x => x.slot === '20261123');
    w.verdicts([w.say(c, 4)]);
    const copy = path.join(w.pub, '20261101.txt'); // an older published day that is the same puzzle, turned
    fs.writeFileSync(
      copy,
      serialize(
        transformPuzzle(parse(fs.readFileSync(path.join(w.queue, c.file), 'utf8')), 2, true),
      ) + '\n',
    );
    let r = w.cli(...PROMOTE, '--annotations');
    assert.equal(r.status, 1, r.stdout);
    assert.match(
      r.stdout,
      /::error file=.*c-8-[0-9a-f]{12}\.txt::approved candidate [0-9a-f]{12} cannot be published on 20261123: duplicate/,
    );
    assert.deepEqual(fs.readdirSync(w.pub), ['20261101.txt'], 'nothing was published');
    assert.equal(fs.existsSync(path.join(w.queue, c.file)), true);
    fs.rmSync(copy);

    fs.writeFileSync(path.join(w.queue, 'verdicts.json'), '{"v":1,"verdicts":[{"id":"zz"}]}');
    r = w.cli('check');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /verdicts\.json: verdict #1 \(zz\): "id" must be 12 hex digits/);
    r = w.cli(...PROMOTE);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^gotd-gen: verdicts\.json: verdict #1/);
    assert.deepEqual(fs.readdirSync(w.pub), [], 'nothing was published');
  },
);

test(
  'gotd-gen promote: no limit unless asked: every approved candidate gets the earliest open day of its size, past the days fill looked at; --until limits it',
  SLOW,
  () => {
    const w = world('p6'),
      [c7a, c7b, c8a, c8b] = w.index().candidates;
    w.verdicts([c7a, c7b, c8a, c8b].map(c => w.say(c, 3)));
    let r = w.cli('promote', '--today', '20261122', '--until', '20261123', '--dry-run');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(
      r.stdout,
      /would publish 2 day\(s\), 0 candidate\(s\) rejected, 0 open day\(s\) without an approved candidate/,
    );
    assert.deepEqual(fs.readdirSync(w.pub), [], 'a dry run writes nothing');
    r = w.cli('promote', '--today', '20261122', '--until', '20261123');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /publish: 20261122 7x7 <- /);
    assert.match(r.stdout, /publish: 20261123 8x8 <- /);
    assert.deepEqual(fs.readdirSync(w.pub).sort(), ['20261122.txt', '20261123.txt']);
    assert.deepEqual(
      w
        .index()
        .candidates.map(c => [c.id, c.status])
        .sort(),
      [
        [c7b.id, 'approved'],
        [c8b.id, 'approved'],
      ].sort(),
      'the others stay approved in the queue',
    );
    r = w.cli('promote', '--today', '20261122');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(
      r.stdout,
      new RegExp(`publish: 20261124 8x8 <- ${c8b.id}`),
      'the next 8x8 day, past the two days fill looked at',
    );
    assert.match(r.stdout, new RegExp(`publish: 20261127 7x7 <- ${c7b.id}`), 'the next 7x7 day');
    assert.match(r.stdout, /published 2 day\(s\)/);
    assert.deepEqual(fs.readdirSync(w.pub).sort(), [
      '20261122.txt',
      '20261123.txt',
      '20261124.txt',
      '20261127.txt',
    ]);
  },
);

test(
  'gotd-gen promote: a verdict without a rating works; a candidate that fails the re-vet does not leave its day empty, the next approved one of that size takes it',
  FAST,
  () => {
    const w = world('p5'),
      [c7a, c7b, c8a] = w.index().candidates;
    const bare = (c, verdict) =>
      makeVerdict({
        candidate: c,
        sel: null,
        verdict,
        solved: false,
        playS: 12,
        takebacks: 0,
        now: NOW,
      });
    w.verdicts([bare(c7a, 'approve'), bare(c7b, 'approve'), bare(c8a, 'reject')]);
    // c7a (made for 20261122, the day's own candidate) is a copy of a published puzzle, turned: it fails the duplicate gate
    const copy = path.join(w.pub, '20261101.txt');
    fs.writeFileSync(
      copy,
      serialize(
        transformPuzzle(parse(fs.readFileSync(path.join(w.queue, c7a.file), 'utf8')), 2, true),
      ) + '\n',
    );
    const r = w.cli(...PROMOTE);
    assert.equal(r.status, 1, 'the failed candidate is still an error');
    assert.match(
      r.stdout,
      new RegExp(`approved candidate ${c7a.id} cannot be published on 20261122: duplicate`),
    );
    assert.match(
      r.stdout,
      new RegExp(`publish: 20261122 7x7 <- ${c7b.id}`),
      'the other approved 7x7 takes the day',
    );
    assert.deepEqual(fs.readdirSync(w.pub).sort(), ['20261101.txt', '20261122.txt']);
    const text = fs.readFileSync(path.join(w.pub, '20261122.txt'), 'utf8');
    assert.match(text, /^# review unrated solved no takebacks 0$/m, 'no rating, no play time');
    assert.doesNotMatch(text, /play_time_s/);
    const index = w.index();
    assert.equal(
      index.candidates.some(c => c.id === c7a.id && c.status === 'approved'),
      true,
      'the failed one stays approved in the queue',
    );
    assert.equal(
      index.candidates.some(c => c.id === c7b.id),
      false,
      'the published one left',
    );
    assert.match(
      r.stdout,
      /1 open day\(s\) without an approved candidate/,
      'the 8x8 day: its only candidate was rejected',
    );
  },
);

test(
  'gotd-gen harvest: rated verdicts of every fate (published, rejected, queued) become ratings rows once; a verdict without a key finds its puzzle in the files',
  FAST,
  () => {
    const w = world('h1'),
      [c7a, c7b, c8a] = w.index().candidates,
      R = path.join(tmp, 'h1-ratings.json');
    fs.writeFileSync(R, '[]\n');
    const keyOf = c => ratingKey(parse(fs.readFileSync(path.join(w.queue, c.file), 'utf8')));
    const keys = { c7a: keyOf(c7a), c7b: keyOf(c7b), c8a: keyOf(c8a) };
    w.verdicts([w.say(c7a, 3), w.say(c8a, 1), w.say(c7b, 4, { solved: false })]); // c7a is published, c8a rejected, c7b stays in the queue
    assert.equal(w.cli(...PROMOTE).status, 0);
    assert.equal(
      fs.existsSync(path.join(w.queue, c7a.file)),
      false,
      'the published candidate left the queue: only the day file has its puzzle now',
    );
    let r = w.cli('harvest', '--ratings', R, '--dry-run');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /would add 3 rating\(s\)/);
    assert.equal(fs.readFileSync(R, 'utf8'), '[]\n', 'a dry run writes nothing');
    r = w.cli('harvest', '--ratings', R, '--solved-only');
    assert.match(r.stdout, /added 2 rating\(s\).* 1 given up \(skipped\)/);
    r = w.cli('harvest', '--ratings', R);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(
      r.stdout,
      /added 1 rating\(s\).* 2 already there/,
      'the given-up one comes with the next run, the others are not added twice',
    );
    const rows = parseRatingsJson(fs.readFileSync(R, 'utf8')).ratings;
    assert.deepEqual(
      rows.map(x => [x.key, x.human]).sort(),
      [
        [keys.c7a, 3],
        [keys.c8a, 1],
        [keys.c7b, 4],
      ].sort(),
      'the key of the published, the rejected and the queued puzzle',
    );
    const bytes = fs.readFileSync(R, 'utf8');
    r = w.cli('harvest', '--ratings', R);
    assert.match(r.stdout, /added 0 rating\(s\).* 3 already there/);
    assert.equal(fs.readFileSync(R, 'utf8'), bytes, 'a rerun changes no byte');
    // another rating in the file wins and is listed; a ratings file that is not canonical is not rewritten
    fs.writeFileSync(
      R,
      JSON.stringify([{ key: keys.c8a, human: 4, lo: 4, hi: 4 }], null, 1) + '\n',
    );
    r = w.cli('harvest', '--ratings', R, '--dry-run');
    assert.match(
      r.stdout,
      /WARNING: .*is rated 4 \(4-4\) in .* but 1 \(1-1\) in its verdict: kept the file's rating/,
    );
    fs.writeFileSync(R, `[{"key":${JSON.stringify(keys.c8a)},"human":4,"lo":4,"hi":4}]`);
    r = w.cli('harvest', '--ratings', R);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not in canonical form/);
  },
);

test(
  'gotd-gen merge: verdict files of other devices merge into the queue verdicts (newer wins, conflicts listed), a verdict with its key is harvested without any puzzle file',
  FAST,
  () => {
    const w = world('m1'),
      [c7a, c7b, c8a] = w.index().candidates,
      text = c => fs.readFileSync(path.join(w.queue, c.file), 'utf8');
    const A = path.join(tmp, 'm1-a.json'),
      B = path.join(tmp, 'm1-b.json'),
      bad = path.join(tmp, 'm1-bad.json');
    const later = '2026-11-06T10:00:00Z';
    fs.writeFileSync(
      A,
      formatVerdicts([w.say(c7a, 3, { key: ratingKey(parse(text(c7a))) }), w.say(c7b, 4)]),
    );
    fs.writeFileSync(
      B,
      formatVerdicts([
        w.say(c7a, 1, { now: later, key: ratingKey(parse(text(c7a))) }),
        w.say(c8a, 2, { key: ratingKey(parse(text(c8a))) }),
      ]),
    );
    fs.writeFileSync(bad, '{ not json');
    const mine = [w.say(c7b, 4)];
    w.verdicts(mine);
    const before = snapshot(w.queue);
    let r = w.cli('merge', '--from', `${A},${B}`, '--dry-run');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /would write 3 verdict\(s\) \(2 new\)/);
    assert.deepEqual(snapshot(w.queue), before, 'a dry run writes nothing');
    r = w.cli('merge', '--from', `${bad},${A}`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /m1-bad\.json: verdicts\.json is not valid JSON/);
    assert.deepEqual(snapshot(w.queue), before, 'a broken file changes nothing');
    assert.equal(w.cli('merge').status, 1, '--from is required');
    r = w.cli('merge', '--from', `${A},${B}`);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(
      r.stdout,
      new RegExp(
        `WARNING: ${c7a.id} differs in m1-b\\.json: kept reject \\(rated 1\\) at ${later}, dropped approve \\(rated 3\\)`,
      ),
    );
    assert.match(r.stdout, /wrote 3 verdict\(s\) \(2 new\)/);
    const merged = JSON.parse(
      fs.readFileSync(path.join(w.queue, 'verdicts.json'), 'utf8'),
    ).verdicts;
    assert.deepEqual(
      merged.map(v => [v.id, v.verdict, v.human]).sort(),
      [
        [c7a.id, 'reject', 1],
        [c7b.id, 'approve', 4],
        [c8a.id, 'reject', 2],
      ].sort(),
      'newer wins',
    );
    // a verdict with its key needs no puzzle file (another device, files gone); one without a key and without a file is told
    const R = path.join(tmp, 'm1-ratings.json'),
      none = mk('m1-none');
    fs.writeFileSync(R, '[]\n');
    r = run(
      'harvest',
      '--from',
      `${A},${B}`,
      '--puzzles',
      none,
      '--queue',
      path.join(none, 'q'),
      '--ratings',
      R,
    );
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(
      r.stdout,
      new RegExp(
        `WARNING: ${c7b.id}: rated, but its puzzle is not in a verdict key or in any puzzle file: not added`,
      ),
    );
    assert.match(r.stdout, /added 2 rating\(s\).* 1 without a puzzle/);
    assert.deepEqual(
      parseRatingsJson(fs.readFileSync(R, 'utf8'))
        .ratings.map(x => x.human)
        .sort(),
      [1, 2],
      'c7a with the newer rating of device B',
    );
  },
);

test(
  'gotd-gen keys: older verdicts (no key) get their puzzle from the published, rejected and queued files; afterwards they harvest without any file; a verdict with no file is listed',
  FAST,
  () => {
    const w = world('k1'),
      [c7a, c7b, c8a] = w.index().candidates,
      R = path.join(tmp, 'k1-ratings.json');
    fs.writeFileSync(R, '[]\n');
    const keyOf = c => ratingKey(parse(fs.readFileSync(path.join(w.queue, c.file), 'utf8'))),
      keys = { c7a: keyOf(c7a), c7b: keyOf(c7b), c8a: keyOf(c8a) };
    const ghost = w.say({ ...c7b, id: 'abcdefabcdef' }, 2); // a verdict of a puzzle no file has
    w.verdicts([w.say(c7a, 3), w.say(c8a, 1), w.say(c7b, 4), ghost]);
    assert.equal(w.cli(...PROMOTE).status, 0);
    const file = path.join(w.queue, 'verdicts.json'),
      before = fs.readFileSync(file, 'utf8');
    let r = w.cli('keys', '--dry-run');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(
      r.stdout,
      /would add 3 key\(s\).* 0 verdict\(s\) had one, 1 without a puzzle file/,
    );
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'a dry run writes nothing');
    r = w.cli('keys');
    assert.match(r.stdout, /WARNING: abcdefabcdef: no puzzle file with this id/);
    assert.match(r.stdout, /added 3 key\(s\)/);
    const after = parseVerdicts(fs.readFileSync(file, 'utf8')); // the file still validates: each key hashes to its id
    assert.deepEqual(
      after
        .filter(v => v.key)
        .map(v => v.key)
        .sort(),
      [keys.c7a, keys.c7b, keys.c8a].sort(),
    );
    assert.equal(after.find(v => v.id === ghost.id).key, undefined);
    const bytes = fs.readFileSync(file, 'utf8');
    r = w.cli('keys');
    assert.match(r.stdout, /added 0 key\(s\).* 3 verdict\(s\) had one/);
    assert.equal(fs.readFileSync(file, 'utf8'), bytes, 'a rerun changes no byte');
    // the puzzle files go away (published day, rejected file): the keys are enough
    fs.rmSync(w.pub, { recursive: true, force: true });
    fs.mkdirSync(w.pub);
    fs.rmSync(path.join(w.queue, 'rejected'), { recursive: true, force: true });
    fs.rmSync(path.join(w.queue, c7b.file));
    r = w.cli('harvest', '--ratings', R);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /added 3 rating\(s\).* 1 without a puzzle/);
    assert.deepEqual(
      parseRatingsJson(fs.readFileSync(R, 'utf8'))
        .ratings.map(x => x.human)
        .sort(),
      [1, 3, 4],
    );
  },
);

test(
  'gotd-gen promote: an approved candidate replaces an open draft, an approved draft stays',
  FAST,
  () => {
    const w = world('draft'),
      [c7] = w.index().candidates;
    // today + 2 and the next 7x7 day of the schedule
    const kept = path.join(w.pub, '20261127.txt'),
      open = path.join(w.pub, '20261129.txt');
    const draft = end => `size 7\ncheckpoints 0,0=1 ${end}=2\nwalls\n# auto attempt 0\n`;
    fs.writeFileSync(kept, draft('6,6'));
    fs.writeFileSync(open, draft('0,6'));
    const id = puzzleId(symmetryKey(draft('6,6')));
    const approved = w.say({ id, size: 7, stamp: c7.stamp, trap: c7.trap }, 2, {
      verdict: 'approve',
    });
    const due = path.join(w.pub, '20261126.txt'); // tomorrow: too late to change
    fs.writeFileSync(due, draft('6,4'));
    const late = w.say(
      { id: puzzleId(symmetryKey(draft('6,4'))), size: 7, stamp: c7.stamp, trap: c7.trap },
      2,
      { verdict: 'approve' },
    );
    w.verdicts([w.say(c7, 3), approved, late]);
    const r = w.cli('promote', '--today', '20261125');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /20261126: verdict after its due time/);
    assert.equal(fs.readFileSync(due, 'utf8'), draft('6,4'));
    // the rating becomes the shown grade, of a kept draft and of a newly published day
    assert.equal(fs.readFileSync(kept, 'utf8'), `${draft('6,6')}# grade 2 from rating 2\n`);
    const published = fs.readFileSync(open, 'utf8');
    assert.match(published, new RegExp(`gotd ${c7.id} `));
    assert.match(published, /^# grade 3 from rating 3$/m);
  },
);
