// Fit / evaluate the trap grade against hand ratings.
//   node tools/fit-trap.mjs [tools/ratings.json] [--features trapMax,trapTop3,altFrac,lTr] [--lambda 10] [--cuts anchors|fit|round]
//                           [--anchor-weight 3] [--ladder-work-cap N] [--path-cap 50000000] [--cap 1000000] [--write]
//                           [--points a,b,c,d] [--json FILE] [--target FILE] [--name TRAP_MODEL]
//                           [--all] [--check] [--cache FILE] [--time-weight 0..1]
// --time-weight W: the fit targets each rating moved W of the way towards what its solve time
// says (core/rating-stats.js fitLabels; rows without a time keep their rating). A block records W
// when above 0 and --all keeps it; default: what the block records, else 0. Errors are always
// measured against the ratings.
// Grade = the ridge score cut at TRAP_MODEL.cuts. --cuts anchors (default) fits only the 0|1 and 3|4 boundaries and spaces
// the others evenly (2 parameters, least overfit); fit = all five free (more anchor hits, but the 4|5 cut is overfit);
// round = the old round(score). The cuts are fitted on the training part of every leave-one-out fold too, so the printed
// leave-one-out grades are honest about them. Anchor ratings (human <= 0.5 or >= 3.5) count --anchor-weight times in the
// cut fit (not in the ridge): they are the ratings trusted most.
// --path-cap N: node budget for finding a puzzle's solution path (default 5e7); a rating that exceeds it is skipped and listed.
// ratings.json (default: tools/ratings.json): [{ "key": "<puzzle text>", "human": 0..5, "lo": .., "hi": .. }, ...] — exactly what the
// design app's "Export ratings.json" button writes (see src/core/ratings-io.js for the format).
// Prints leave-one-out (LOO) accuracy for the trap grade vs. the shipped grades, then the TRAP_MODEL
// literal. With --write it replaces the <TRAP_MODEL>..</TRAP_MODEL> block in src/core/trap.js in place (weights + fit
// metadata that the design panel displays); without it, it only prints the block. LOO is optimistic if the feature set
// was chosen on the same data.
// --points a,b,c,d: the trap points of the four buckets (obvious, shallow, deep, capped) to use
//   instead of TRAP_CFG.points, e.g. those tools/step-fit.mjs found (tools/apply-points.mjs runs
//   it all). With --write the `points` of TRAP_CFG in trap.js is rewritten too.
// --json FILE: also write { points, model, loo, ratings } as JSON (what apply-points.mjs reads;
//   ratings = every rating with its leave-one-out score and grade).
// --target FILE: the trap.js that --write rewrites (default src/core/trap.js), to try it on a copy.
// --name NAME: the block --write rewrites (default TRAP_MODEL, the badge). TRAP_FREE_MODEL is the
//   ladder-free candidate:
//   node tools/fit-trap.mjs --features trapTop3,trapSum,segLen --name TRAP_FREE_MODEL --write
// --all: every model block of trap.js, each with the features, lambda and cuts it records, in one
//   pass (the metrics, most of the run time, are computed once). What the pre-commit hook runs.
// --check: write nothing; exit 1 when a block of trap.js is not what this run gives (CI runs it).
// --cache FILE: keep the metrics of the puzzles for a second run on mostly the same ratings (the
//   pre-commit hook: old ratings, then new). Good only while the code stays as it is.
import fs from 'node:fs';
import { parse } from '../src/core/format.js';
import {
  trapMetrics,
  TRAP_CFG,
  TRAP_MODEL,
  TRAP_FREE_MODEL,
  capGradeBySize,
} from '../src/core/trap.js';
import { gradesFor } from '../src/core/grades.js';
import { ratingWeight, UNSURE_WEIGHT } from '../src/core/ratings-io.js';
import { evalCap, OFFLINE_PATH_CAP } from './lib.mjs';
import { fitLabels, meanRating, solveSeconds } from '../src/core/rating-stats.js';

const args = process.argv.slice(2);
const WRITE = args.includes('--write');
const CHECK = args.includes('--check');
const ALL = args.includes('--all');
const opt = (name, dflt) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : dflt;
};
const VALUE_OPTS = [
  'features',
  'lambda',
  'cap',
  'cuts',
  'anchor-weight',
  'ladder-work-cap',
  'path-cap',
  'points',
  'json',
  'target',
  'name',
  'cache',
].map(k => opt(k));
const file =
  args.find(a => !a.startsWith('--') && !VALUE_OPTS.includes(a)) ||
  new URL('./ratings.json', import.meta.url).pathname;
const features = opt('features', 'trapMax,trapTop3,altFrac,lTr').split(',');
const lambda = +opt('lambda', 10);
const NAME = opt('name', 'TRAP_MODEL');
if (!/^TRAP_[A-Z_]*MODEL$/.test(NAME) || (opt('points') && NAME !== 'TRAP_MODEL')) {
  console.error('--name must be a TRAP_..._MODEL block; --points only goes with TRAP_MODEL');
  process.exit(1);
}
const CUTS_MODE = opt('cuts', 'anchors'),
  ANCHOR_W = +opt('anchor-weight', 3);
if (!['anchors', 'fit', 'round'].includes(CUTS_MODE)) {
  console.error('--cuts must be anchors, fit or round');
  process.exit(1);
}
if (ALL && ['features', 'name', 'lambda', 'cuts', 'json'].some(k => args.includes('--' + k))) {
  console.error(
    '--all takes each recipe from trap.js: no --features/--name/--lambda/--cuts/--json',
  );
  process.exit(1);
}
const TIME_W = opt('time-weight') === undefined ? null : Number(opt('time-weight'));
if (TIME_W !== null && !(TIME_W >= 0 && TIME_W <= 1)) {
  console.error('--time-weight must be a number 0..1');
  process.exit(1);
}
const recordedW = name => TIME_W ?? { TRAP_MODEL, TRAP_FREE_MODEL }[name]?.fit.timeWeight ?? 0;
if (CHECK && (WRITE || opt('points'))) {
  console.error('--check writes nothing: no --write or --points');
  process.exit(1);
}
const MODELS = ALL
  ? Object.entries({ TRAP_MODEL, TRAP_FREE_MODEL }).map(([name, { features, fit }]) => ({
      name,
      features,
      lambda: fit.lambda,
      cutsMode: fit.cuts,
      timeWeight: recordedW(name),
    }))
  : [{ name: NAME, features, lambda, cutsMode: CUTS_MODE, timeWeight: recordedW(NAME) }];
const WORKCAP = +opt('ladder-work-cap', TRAP_CFG.ladderWorkCap);
if ((WRITE || CHECK) && WORKCAP !== TRAP_CFG.ladderWorkCap) {
  console.error(
    `--write/--check need the production --ladder-work-cap (${TRAP_CFG.ladderWorkCap}): lTr uses it`,
  );
  process.exit(1);
}
const POINTS = opt('points') ? opt('points').split(',').map(Number) : TRAP_CFG.points;
if (POINTS.length !== 4 || POINTS.some(v => !Number.isFinite(v) || v < 0)) {
  console.error('--points needs four numbers >= 0: obvious,shallow,deep,capped (e.g. 0,1,3,5)');
  process.exit(1);
}
const CFG = {
  ...TRAP_CFG,
  points: POINTS,
  ladderWorkCap: WORKCAP,
  pathCap: +opt('path-cap', OFFLINE_PATH_CAP),
}; // pathCap: nodes to find a solution path (the path is unique, so it cannot change the fit)
const CAP = evalCap(args);

const rated = JSON.parse(fs.readFileSync(file, 'utf8')),
  skipped = [];
const cacheFile = opt('cache');
const cacheFor = JSON.stringify([CFG, CAP]); // other options give other metrics
let cache = {};
if (cacheFile && fs.existsSync(cacheFile)) {
  const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  if (saved.for === cacheFor) cache = saved.puzzles;
}
function measure(key, p) {
  if (!cache[key]) {
    const t = trapMetrics(p, CFG);
    cache[key] = { t, grades: t.ok ? gradesFor(p, CAP)?.grades : undefined };
  }
  return cache[key];
}
const rows = rated
  .map((e, i) => {
    const p = parse(e.key),
      { t, grades } = measure(e.key, p);
    if (!t.ok) {
      skipped.push(`#${i} (human ${e.human}, size ${p.n}: ${t.reason})`);
      return null;
    }
    return {
      entry: e,
      key: e.key,
      human: meanRating(e),
      n: p.n,
      w: ratingWeight(e),
      t,
      shipped: grades ? grades.decisionNodes : 5,
      combined: grades ? grades.combined : 5,
    };
  })
  .filter(Boolean);
if (cacheFile) fs.writeFileSync(cacheFile, JSON.stringify({ for: cacheFor, puzzles: cache }));
const H = rows.map(r => r.human),
  W = rows.map(r => r.w),
  n = rows.length;
const nUnsure = rows.filter(r => r.w < 1).length;

const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const wmean = (a, w) => a.reduce((s, v, i) => s + v * w[i], 0) / w.reduce((s, v) => s + v, 0);
const wsd = (a, w) => {
  const m = wmean(a, w);
  return (
    Math.sqrt(
      wmean(
        a.map(v => (v - m) ** 2),
        w,
      ),
    ) || 1
  );
};
// ridge (intercept unpenalised), Gaussian elimination
// Weighted ridge (intercept unpenalised): row i counts w[i] times — 1 for a sure rating, UNSURE_WEIGHT for an unsure one.
function ridge(X, y, lam, w = y.map(() => 1)) {
  const p = X[0].length,
    A = Array.from({ length: p }, () => new Array(p).fill(0)),
    b = new Array(p).fill(0);
  X.forEach((x, i) => {
    for (let a = 0; a < p; a++) {
      b[a] += w[i] * x[a] * y[i];
      for (let c = 0; c < p; c++) A[a][c] += w[i] * x[a] * x[c];
    }
  });
  for (let a = 1; a < p; a++) A[a][a] += lam;
  for (let i = 0; i < p; i++) {
    let m = i;
    for (let r = i + 1; r < p; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r;
    [A[i], A[m]] = [A[m], A[i]];
    [b[i], b[m]] = [b[m], b[i]];
    for (let r = i + 1; r < p; r++) {
      const f = A[r][i] / A[i][i];
      for (let c = i; c < p; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  const coef = new Array(p);
  for (let i = p - 1; i >= 0; i--) {
    let s = b[i];
    for (let c = i + 1; c < p; c++) s -= A[i][c] * coef[c];
    coef[i] = s / A[i][i];
  }
  return coef;
}
const dot = (x, w) => x.reduce((s, v, i) => s + v * w[i], 0);

// ---- cutpoints: the score thresholds between grades 0|1 .. 4|5 (grade = how many a score has reached)
const isAnchor = h => h <= 0.5 || h >= 3.5;
const gradeAt = (pred, cuts) => cuts.filter(c => pred >= c).length;
function quantile(sorted, q) {
  const x = q * (sorted.length - 1),
    lo = Math.floor(x),
    hi = Math.ceil(x);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (x - lo);
}
function fitCuts(pred, h, wt, mode) {
  if (mode === 'round') return [0.5, 1.5, 2.5, 3.5, 4.5];
  const sorted = [...pred].sort((a, b) => a - b);
  const cand = [
    ...new Set(Array.from({ length: 60 }, (_, i) => quantile(sorted, 0.02 + (0.96 * i) / 59))),
  ];
  const cost = c => pred.reduce((s, v, i) => s + wt[i] * Math.abs(gradeAt(v, c) - h[i]), 0);
  if (mode === 'anchors') {
    // only the 0|1 and 3|4 boundaries are free; 1|2 and 2|3 sit evenly between them, 4|5 one step above
    let best = [Infinity, null];
    for (const a of cand)
      for (const b of cand) {
        if (b <= a) continue;
        const st = (b - a) / 3,
          c = [a, a + st, a + 2 * st, b, b + st],
          k = cost(c);
        if (k < best[0]) best = [k, c];
      }
    return best[1];
  }
  let cuts = [0.1, 0.4, 0.7, 0.85, 0.95].map(q => quantile(sorted, q)),
    best = cost(cuts); // 'fit': coordinate descent, all five free
  for (let it = 0; it < 4; it++)
    for (let j = 0; j < 5; j++) {
      const lo = j ? cuts[j - 1] : -Infinity,
        hi = j < 4 ? cuts[j + 1] : Infinity;
      for (const v of cand) {
        if (!(lo < v && v < hi)) continue;
        const c = cuts.slice();
        c[j] = v;
        const k = cost(c);
        if (k < best - 1e-9) {
          best = k;
          cuts = c;
        }
      }
    }
  return cuts;
}
const cutWeights = (h, wt) => h.map((v, i) => wt[i] * (isAnchor(v) ? ANCHOR_W : 1));
function rank(a) {
  const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]),
    r = [];
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return r;
}
function pearson(x, y) {
  const mx = mean(x),
    my = mean(y);
  let a = 0,
    b = 0,
    c = 0;
  for (let i = 0; i < x.length; i++) {
    a += (x[i] - mx) * (y[i] - my);
    b += (x[i] - mx) ** 2;
    c += (y[i] - my) ** 2;
  }
  return a / Math.sqrt(b * c);
}
const spearman = (x, y) => pearson(rank(x), rank(y));
const report = (name, pred, grades = pred.map(v => Math.max(0, Math.min(5, Math.round(v))))) => {
  const g = grades,
    err = g.map((v, i) => v - H[i]);
  report.last = { rho: spearman(pred, H), mae: mean(err.map(Math.abs)) };
  console.log(
    name.padEnd(28),
    'rho',
    (Number.isFinite(spearman(pred, H)) ? spearman(pred, H).toFixed(2) : '  —').padStart(5),
    '| MAE',
    mean(err.map(Math.abs)).toFixed(2),
    '| within 1:',
    ((100 * err.filter(e => Math.abs(e) <= 1).length) / n).toFixed(0) + '%',
    '| bias',
    mean(err).toFixed(2),
  );
};
if (skipped.length)
  console.log(
    `skipped ${skipped.length} of ${rated.length} ratings (0-based index in the file): ${skipped.join('; ')}`,
  );
function fit({ name, features, lambda, cutsMode, timeWeight }) {
  const stats = Object.fromEntries(
    features.map(k => {
      const c = rows.map(r => r.t[k]);
      return [k, { mean: wmean(c, W), sd: wsd(c, W) }];
    }),
  );
  const design = r => [1, ...features.map(k => (r.t[k] - stats[k].mean) / stats[k].sd)];

  const X = rows.map(design);
  // the targets come from the training rows only, so a left-out rating never reaches its fold
  const ridgeFit = idx =>
    ridge(
      idx.map(j => X[j]),
      fitLabels(
        idx.map(j => rows[j].entry),
        timeWeight,
        ratingWeight,
      ),
      lambda,
      idx.map(j => W[j]),
    );
  const loo = [],
    looGrade = [];
  rows.forEach((r, i) => {
    const idx = rows.map((_, j) => j).filter(j => j !== i),
      co = ridgeFit(idx);
    const trainPred = idx.map(j => dot(X[j], co)),
      h = idx.map(j => H[j]);
    const cuts = fitCuts(
      trainPred,
      h,
      cutWeights(
        h,
        idx.map(j => W[j]),
      ),
      cutsMode,
    );
    loo.push(dot(X[i], co));
    looGrade.push(capGradeBySize(gradeAt(loo[i], cuts), r.n));
  });

  const nTimed = rows.filter(r => solveSeconds(r.entry)).length;
  console.log(
    `n=${n} rated puzzles (${nUnsure} unsure, counted at weight ${UNSURE_WEIGHT}), ` +
      `features=${features.join(',')}, lambda=${lambda}, ` +
      `timeWeight=${timeWeight} (${nTimed} timed)`,
  );
  report(
    'predict-median baseline',
    H.map(() => H.slice().sort((a, b) => a - b)[n >> 1]),
  );
  report(
    'shipped decisionNodes',
    rows.map(r => r.shipped),
  );
  report(
    'shipped combined',
    rows.map(r => r.combined),
  );
  for (const k of features)
    console.log(
      `single: ${k}`.padEnd(28),
      'rho',
      spearman(
        rows.map(r => r.t[k]),
        H,
      )
        .toFixed(2)
        .padStart(5),
    );
  report('trap grade, rounded (LOO)', loo);
  report(`trap grade, cuts=${cutsMode} (LOO)`, loo, looGrade);

  const looStats = report.last; // the cut-based line above
  // Anchor hits: the easy and hard ratings the badge must get right (the app showed 0 of 17 easy as 0, no hard as 4+ before the cuts).
  const easy = rows.map((r, i) => (r.human <= 0.5 ? i : -1)).filter(i => i >= 0),
    hard = rows.map((r, i) => (r.human >= 3.5 ? i : -1)).filter(i => i >= 0);
  const looAnchors = {
    easy: [easy.filter(i => looGrade[i] === 0).length, easy.length],
    hard3: [hard.filter(i => looGrade[i] >= 3).length, hard.length],
    hard4: [hard.filter(i => looGrade[i] >= 4).length, hard.length],
  };
  console.log(
    `anchor hits (LOO): rated <= 0.5 -> badge 0: ${looAnchors.easy.join('/')} | rated >= 3.5 -> badge >= 3: ${looAnchors.hard3.join('/')}, >= 4: ${looAnchors.hard4.join('/')}`,
  );
  console.log(
    'badges produced (LOO), grades 0..5:',
    [0, 1, 2, 3, 4, 5].map(g => looGrade.filter(v => v === g).length).join(' / '),
  );
  const w = ridgeFit(rows.map((_, j) => j));
  const finalPred = X.map(x => dot(x, w));
  const cuts = fitCuts(finalPred, H, cutWeights(H, W), cutsMode).map(c => +c.toFixed(4));
  // The block is written in the shape Biome prints (format:check, check-width.js): `fit` always
  // expanded, array items separated by ", ".
  const anchors = Object.entries(looAnchors)
    .map(([key, pair]) => `${key}: [${pair.join(', ')}]`)
    .join(', ');
  const obj = m => '{ ' + features.map(k => `${k}: ${m[k]}`).join(', ') + ' }';
  const block = `// <${name}>
export const ${name} = {
  features: [${features.map(k => `'${k}'`).join(', ')}],
  mean: ${obj(Object.fromEntries(features.map(k => [k, +stats[k].mean.toFixed(4)])))},
  sd: ${obj(Object.fromEntries(features.map(k => [k, +stats[k].sd.toFixed(4)])))},
  w: ${obj(Object.fromEntries(features.map((k, i) => [k, +w[i + 1].toFixed(4)])))},
  b: ${+w[0].toFixed(4)},
  cuts: [${cuts.join(', ')}],
  fit: {
    n: ${n},
    of: ${rated.length},
    lambda: ${lambda},
    looRho: ${+looStats.rho.toFixed(2)},
    looMae: ${+looStats.mae.toFixed(2)},
    cuts: '${cutsMode}',
    looAnchors: { ${anchors} },${timeWeight > 0 ? `\n    timeWeight: ${timeWeight},` : ''}
  },
};
// </${name}>`;
  const per = f => Object.fromEntries(features.map((k, i) => [k, f(k, i)]));
  const modelOut = {
    features,
    mean: per(k => +stats[k].mean.toFixed(4)),
    sd: per(k => +stats[k].sd.toFixed(4)),
    w: per((_k, i) => +w[i + 1].toFixed(4)),
    b: +w[0].toFixed(4),
    cuts,
    fit: {
      n,
      of: rated.length,
      lambda,
      looRho: +looStats.rho.toFixed(2),
      looMae: +looStats.mae.toFixed(2),
      cuts: cutsMode,
      looAnchors,
      ...(timeWeight > 0 && { timeWeight }),
    },
  };
  return { name, block, modelOut, looStats, looGrade, loo };
}
const fits = MODELS.map(fit);
const names = fits.map(f => f.name).join(' and ');
const target = opt('target') || new URL('../src/core/trap.js', import.meta.url);
if (opt('json')) {
  const [{ modelOut, looStats, looGrade, loo: looPreds }] = fits;
  const badges = [0, 1, 2, 3, 4, 5].map(g => looGrade.filter(v => v === g).length);
  const loo = {
    rho: looStats.rho,
    mae: looStats.mae,
    anchors: modelOut.fit.looAnchors,
    badges,
    n,
    of: rated.length,
  };
  const ratings = rows.map((r, i) => ({
    key: r.key,
    human: r.human,
    looPred: looPreds[i],
    looGrade: looGrade[i],
  }));
  fs.writeFileSync(opt('json'), JSON.stringify({ points: POINTS, model: modelOut, loo, ratings }));
}
if (CHECK) {
  const src = fs.readFileSync(target, 'utf8');
  const stale = fits.filter(f => !src.includes(f.block));
  if (stale.length) {
    console.error(
      `\nSTALE in trap.js: ${stale.map(f => f.name).join(', ')}. ` +
        'This code and these ratings give:\n' +
        stale.map(f => f.block).join('\n') +
        '\nRefit and commit: FORCE=1 pre-commit run refresh-labels --all-files',
    );
    process.exit(1);
  }
  console.log(`\ncurrent: ${names}`);
} else if (WRITE) {
  let out = fs.readFileSync(target, 'utf8');
  for (const { name, block } of fits) {
    const re = new RegExp(`// <${name}>[\\s\\S]*?// </${name}>`);
    if (!re.test(out)) {
      console.error(`markers // <${name}> ... // </${name}> not found in ${target}`);
      process.exit(1);
    }
    out = out.replace(re, () => block);
  }
  if (opt('points')) {
    // the points belong to the model: the features were computed with them
    const pre = /(export const TRAP_CFG = \{[^}]*?\bpoints: )\[[^\]]*\]/;
    if (!pre.test(out)) {
      console.error('TRAP_CFG points not found in ' + target);
      process.exit(1);
    }
    out = out.replace(pre, (_, head) => `${head}[${POINTS.join(', ')}]`);
  }
  fs.writeFileSync(target, out);
  const what = opt('points') ? `${names} and TRAP_CFG.points` : names;
  const stats = fits
    .map(f => `LOO rho ${f.looStats.rho.toFixed(2)}, MAE ${f.looStats.mae.toFixed(2)}`)
    .join('; ');
  console.log(
    `\nwrote ${what} to ${opt('target') || 'src/core/trap.js'} (n=${rows.length}, ${stats})`,
  );
} else {
  console.log(
    '\nPaste into src/core/trap.js (or rerun with --write):\n' + fits.map(f => f.block).join('\n'),
  );
}
