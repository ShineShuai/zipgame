// What repeated ratings and solve times add to the hand ratings, for the fits and for the design
// app's self-check. Rows are ratings.json rows: { key, human, playS?, gaveUp?, at?, again? }.
// Pure.
import { parse, serialize } from './format.js';
import { hashStr } from './rng.js';
import { transformPuzzle } from './ratings-io.js';

export const RECHECK = { count: 20, minAgeDays: 14 };

const sum = a => a.reduce((s, x) => s + x, 0);
const mean = a => sum(a) / a.length;
const attempts = row => [row, ...(row.again || [])];
const timed = a => a.playS > 0 && !a.gaveUp;

export const meanRating = row => mean(attempts(row).map(a => a.human));

// Geometric mean of the solve times; null when the puzzle was never solved on the clock.
export function solveSeconds(row) {
  const logs = attempts(row)
    .filter(timed)
    .map(a => Math.log(a.playS));
  return logs.length ? Math.exp(mean(logs)) : null;
}

// The rating a solve time stands for: rating ~ a + b ln(seconds), weighted least squares.
// -> seconds => rating, or null with too little data.
export function timeModel(rows, weight = () => 1) {
  const pts = rows
    .filter(r => solveSeconds(r))
    .map(r => ({ x: Math.log(solveSeconds(r)), y: meanRating(r), w: weight(r) }));
  if (pts.length < 3) return null;
  const W = sum(pts.map(p => p.w)),
    mx = sum(pts.map(p => p.w * p.x)) / W,
    my = sum(pts.map(p => p.w * p.y)) / W,
    sxx = sum(pts.map(p => p.w * (p.x - mx) ** 2));
  if (!(sxx > 0)) return null;
  const b = sum(pts.map(p => p.w * (p.x - mx) * (p.y - my))) / sxx;
  return seconds => my + b * (Math.log(seconds) - mx);
}

// What a fit targets per row: its mean rating, moved `timeWeight` (0..1) of the way towards
// what its solve time says.
export function fitLabels(rows, timeWeight = 0, weight) {
  const fromTime = timeWeight > 0 ? timeModel(rows, weight) : null;
  return rows.map(r => {
    const h = meanRating(r),
      s = fromTime && solveSeconds(r);
    return s ? h + timeWeight * (fromTime(s) - h) : h;
  });
}

// First rating against the latest repeat of the same person. diff = mean distance in grades,
// timeDiff = the same for the ratings the two solve times stand for (comparable with diff).
export function consistency(rows) {
  const pairs = rows.filter(r => r.again?.length).map(r => [r, r.again.at(-1)]);
  if (!pairs.length) return { n: 0 };
  const d = pairs.map(([a, b]) => b.human - a.human),
    both = pairs.filter(([a, b]) => timed(a) && timed(b)),
    fromTime = timeModel(rows);
  return {
    n: pairs.length,
    diff: mean(d.map(Math.abs)),
    bias: mean(d),
    sameHard: pairs.filter(([a, b]) => a.human >= 3 === b.human >= 3).length,
    timeRatio: both.length
      ? Math.exp(mean(both.map(([a, b]) => Math.log(b.playS / a.playS))))
      : null,
    timeDiff:
      both.length && fromTime
        ? mean(both.map(([a, b]) => Math.abs(fromTime(b.playS) - fromTime(a.playS))))
        : null,
  };
}

// The rated puzzles to ask again: not repeated yet, old enough to be forgotten (a row without
// a date counts as old), spread over the grades, timed ones first, in an order fixed by the
// puzzle. `done`: keys already repeated that the rows do not show yet.
export function pickRecheck(
  rows,
  { done = new Set(), now, count = RECHECK.count, minAgeDays = RECHECK.minAgeDays },
) {
  const old = r => !r.at || now - Date.parse(r.at) >= minAgeDays * 86400000,
    order = r => `${r.playS ? 0 : 1}${hashStr(r.key)}`,
    groups = new Map();
  for (const r of rows.filter(r => !r.again?.length && !done.has(r.key) && old(r))) {
    const g = Math.round(r.human);
    groups.set(g, [...(groups.get(g) || []), r]);
  }
  const lists = [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, list]) => list.sort((a, b) => order(a).localeCompare(order(b))));
  const picked = [],
    want = Math.max(0, count - done.size);
  for (let i = 0; picked.length < want && lists.some(l => l[i]); i++)
    for (const l of lists) if (l[i] && picked.length < want) picked.push(l[i]);
  return picked;
}

// The puzzle turned or mirrored so it is not recognised; the numbering keeps its direction,
// which can change how hard a puzzle is.
export const turnedText = key =>
  serialize(transformPuzzle(parse(key), 1 + (parseInt(hashStr(key), 16) % 7), false));

// Rows with the repeats attached to `again`; a repeat is told apart by its date.
export function addRepeats(rows, repeats) {
  const byKey = new Map(rows.map(r => [r.key, r]));
  let added = 0;
  for (const { key, again: _, ...rating } of repeats) {
    const row = byKey.get(key);
    if (!row || [row, ...(row.again || [])].some(a => a.at === rating.at)) continue;
    byKey.set(key, { ...row, again: [...(row.again || []), rating] });
    added++;
  }
  return { rows: [...byKey.values()], added };
}
