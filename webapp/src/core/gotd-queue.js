// The candidate queue of the automatic Game of Day (tools/gotd-gen.mjs): the index file, which days need candidates, and the loop that makes them.
// Pure: no files, no clock (the tool passes `today`); the generator is a parameter so tests can stand in for it.
//
// demo/GameOfDay-queue/index.json (written by `gotd-gen.mjs fill`, one candidate per line so a diff stays readable):
//   { "v": 1,
//     "slots": { "YYYYMMDD": { "size": 8, "attempts": 5, "stamp": "a6-..." } },
//         generator runs spent on a day under that stamp; a rerun continues after them,
//         never repeats them
//     "candidates": [ { id, file, size, slot, attempt, seed, stamp, status, K, walls, pathKey, trap: {...}, corr: {...} } ] }
// status: pending (made, not reviewed), approved / rejected (a human's verdict, written by the review step that comes after this one).
// A candidate is made FOR a day (`slot`), but any day of the same size may use it: a day that was published by other means hands its
// candidates on (planFill `adopt`).
import { dateOfDay, dayOfDate, sizeForDay } from './gotd-schedule.js';
import { GOTD_CFG, makeCandidate, autoAttempt, isDraft } from './gotd-gen.js';
import { applyVerdicts } from './gotd-verdict.js';

export const INDEX_VERSION = 1;
export const STATUSES = ['pending', 'approved', 'rejected'];
export const emptyIndex = () => ({ v: INDEX_VERSION, slots: {}, candidates: [] });

const byOrder = (a, b) =>
  a.slot < b.slot
    ? -1
    : a.slot > b.slot
      ? 1
      : a.attempt - b.attempt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function formatIndex(ix) {
  const slots = Object.keys(ix.slots)
    .sort()
    .map(d => `    ${JSON.stringify(d)}: ${JSON.stringify(ix.slots[d])}`);
  const cands = [...ix.candidates].sort(byOrder).map(c => `    ${JSON.stringify(c)}`);
  return `{\n  "v": ${ix.v},\n  "slots": {${slots.length ? '\n' + slots.join(',\n') + '\n  ' : ''}},\n  "candidates": [${cands.length ? '\n' + cands.join(',\n') + '\n  ' : ''}]\n}\n`;
}

// Throws an Error that names what is wrong. A missing file is the caller's business (emptyIndex()).
export function parseIndex(text) {
  let ix;
  try {
    ix = JSON.parse(text);
  } catch (e) {
    throw new Error(`index.json is not valid JSON (${e.message})`);
  }
  const bad = msg => {
    throw new Error(`index.json: ${msg}`);
  };
  if (!ix || ix.v !== INDEX_VERSION) bad(`"v" must be ${INDEX_VERSION}`);
  if (!ix.slots || typeof ix.slots !== 'object' || Array.isArray(ix.slots))
    bad('"slots" must be an object');
  for (const [d, s] of Object.entries(ix.slots)) {
    if (!/^\d{8}$/.test(d)) bad(`slot key ${JSON.stringify(d)} is not YYYYMMDD`);
    if (!Number.isInteger(s?.size) || !Number.isInteger(s?.attempts) || s.attempts < 0)
      bad(`slot ${d} needs integer "size" and "attempts"`);
  }
  if (!Array.isArray(ix.candidates)) bad('"candidates" must be an array');
  const ids = new Set();
  ix.candidates.forEach((c, i) => {
    const at = `candidate #${i + 1}`;
    if (!c || typeof c.id !== 'string' || !/^[0-9a-f]{12}$/.test(c.id))
      bad(`${at}: "id" must be 12 hex digits`);
    if (ids.has(c.id)) bad(`${at}: id ${c.id} appears twice`);
    ids.add(c.id);
    if (
      !Number.isInteger(c.size) ||
      !/^\d{8}$/.test(c.slot) ||
      !Number.isInteger(c.attempt) ||
      !Number.isInteger(c.seed)
    )
      bad(`${at} (${c.id}): size, slot, attempt, seed`);
    if (typeof c.stamp !== 'string' || !STATUSES.includes(c.status))
      bad(`${at} (${c.id}): stamp, status (${STATUSES.join(' | ')})`);
    if (c.file !== `c-${c.size}-${c.id}.txt`)
      bad(`${at} (${c.id}): "file" must be c-<size>-<id>.txt`);
  });
  return ix;
}

// A pending candidate counts only under the generator stamp its grade was made under: after a
// refit its grade is a claim of the old model, until restampQueue grades it again.
// grades it again. An approved one always counts (a human judged it); a rejected one never does.
export const usable = (c, stamp) =>
  c.status === 'approved' || (c.status === 'pending' && c.stamp === stamp);

const runsSpent = (slot, stamp) =>
  slot && (slot.stamp === undefined || slot.stamp === stamp) ? slot.attempts : 0;

// What `auto` makes: every day without a file from today on, and each `redo` day (drafts only).
// files: Map(date -> text). -> [{ date, from }], from = the first attempt to try.
export function planAuto({ today, days, files, redo = [] }) {
  const fixed = redo.filter(d => !files.has(d) || !isDraft(files.get(d), d, today));
  if (fixed.length)
    throw new Error(`not a draft (made by auto and not due yet): ${fixed.join(', ')}`);
  const open = Array.from({ length: days }, (_, i) => dateOfDay(today + i));
  return [
    ...redo.map(date => ({ date, from: autoAttempt(files.get(date)) + 1 })),
    ...open.filter(date => !files.has(date)).map(date => ({ date, from: 0 })),
  ];
}

// Which days need how many candidates.
//   today      UTC day number          horizon  days from today that get candidates      perSlot  candidates wanted per open day
//   published  Set of 'YYYYMMDD' that already have a Game-of-Day file (those days are closed)
// -> { slots: [{ day, date, size, have, need, attempts }] (open days, earliest first), adopt: [{ id, slot }] }
// `attempts`: the runs the day has used under this stamp. The seed holds the stamp, so a new
// stamp starts at 0 and repeats no seed; a counter from before slots carried a stamp counts
// for every stamp.
// carried a stamp counts for every stamp.
// `adopt`: candidates made for a day that is published or past now move to the earliest open day of their size that still lacks some.
export function planFill({
  today,
  horizon = GOTD_CFG.horizon,
  perSlot = GOTD_CFG.perSlot,
  published,
  index,
  stamp,
}) {
  const open = [];
  for (let day = today; day < today + horizon; day++) {
    const date = dateOfDay(day);
    if (!published.has(date)) open.push({ day, date, size: sizeForDay(day) });
  }
  const openDates = new Set(open.map(s => s.date));
  const live = index.candidates.filter(c => usable(c, stamp));
  const stale = c =>
    !openDates.has(c.slot) && (published.has(c.slot) || dayOfDate(c.slot) < today);
  const orphans = live.filter(stale).sort(byOrder),
    adopt = [];
  const slots = open.map(s => {
    let have = live.filter(c => c.slot === s.date).length;
    while (have < perSlot) {
      const i = orphans.findIndex(c => c.size === s.size);
      if (i < 0) break;
      adopt.push({ id: orphans.splice(i, 1)[0].id, slot: s.date });
      have++;
    }
    return {
      ...s,
      have,
      need: Math.max(0, perSlot - have),
      attempts: runsSpent(index.slots[s.date], stamp),
    };
  });
  return { slots, adopt };
}

// After a refit (any change of the stamp) the pending candidates of the old stamp are graded
// again under the current one instead of being made again: a candidate the current model
// still calls Hard keeps its id, file, day, seed and attempt and takes the new stamp and
// grade numbers (`trap`, `corr`, K, walls); one it does not stays as it is (pending under
// the old stamp: not offered, still blocking duplicates, tried again by the next fill).
// The origin lines of its file still name the stamp that made it.
//   vet   (candidate) -> vetCandidate's answer for the candidate's puzzle. The caller loads
//         the file and keeps `distinct` (what the candidates graded must differ from).
// -> { index, old: how many were pending under another stamp, kept: how many took this
//      one, fails: { reason: count } }
export function restampQueue({ index, stamp, vet, log = () => {} }) {
  const old = index.candidates
      .filter(c => c.status === 'pending' && c.stamp !== stamp)
      .sort(byOrder),
    kept = new Map(),
    fails = {};
  for (const c of old) {
    const r = vet(c);
    if (r.ok && r.entry.id === c.id) {
      const { K, walls, pathKey, trap, corr } = r.entry;
      kept.set(c.id, { ...c, stamp, K, walls, pathKey, trap, corr });
      log(`${c.file}: grade ${trap.grade} score ${trap.pred}`);
      continue;
    }
    const reason = r.ok ? 'file' : r.reason,
      detail = r.ok ? 'the file is another puzzle' : r.detail;
    fails[reason] = (fails[reason] || 0) + 1;
    log(`${c.file}: not kept, ${reason}${detail ? ` (${detail})` : ''}`);
  }
  const candidates = index.candidates.map(c => kept.get(c.id) ?? c);
  return { index: { ...index, candidates }, old: old.length, kept: kept.size, fails };
}

// Runs the generator for the slots that need candidates, earliest day first.
//   maxNew          most candidates this run may add             maxAttempts    most generator runs this run may spend
//   slotAttempts    most runs one day may use in all under this stamp
//                   (index.slots[date].attempts); a day that used them up is `starved`
//   make            ({ stamp, day, date, size, attempt, distinct }) -> makeCandidate's answer
// -> { added: [{ entry, puzzle, symKey, path, origin }], slots: { date: { size, attempts } } (days whose counter moved), fails: { reason: count }, starved: [date], tries }
export function fillQueue({
  plan,
  distinct,
  stamp,
  maxNew = 24,
  maxAttempts = 120,
  slotAttempts = GOTD_CFG.maxAttemptsPerSlot,
  make = makeCandidate,
  log = () => {},
}) {
  const added = [],
    slots = {},
    fails = {},
    starved = [];
  let tries = 0;
  for (const s of plan.slots) {
    let need = s.need,
      attempts = s.attempts;
    while (need > 0 && added.length < maxNew && tries < maxAttempts && attempts < slotAttempts) {
      const attempt = attempts++;
      tries++;
      const r = make({ stamp, day: s.day, date: s.date, size: s.size, attempt, distinct });
      if (!r.ok) {
        fails[r.reason] = (fails[r.reason] || 0) + 1;
        log(
          `${s.date} ${s.size}x${s.size} attempt ${attempt}: ${r.reason}${r.detail ? ` (${r.detail})` : ''}`,
        );
        continue;
      }
      distinct.add({
        symKey: r.symKey,
        pathKey: r.entry.pathKey,
        where: `queue candidate ${r.entry.id}`,
      });
      added.push({
        entry: r.entry,
        puzzle: r.puzzle,
        symKey: r.symKey,
        path: r.path,
        origin: r.origin,
      });
      log(
        `${s.date} ${s.size}x${s.size} attempt ${attempt}: ${r.entry.id} grade ${r.entry.trap.grade} score ${r.entry.trap.pred}`,
      );
      need--;
    }
    if (attempts !== s.attempts) slots[s.date] = { size: s.size, attempts, stamp };
    if (need > 0 && attempts >= slotAttempts) starved.push(s.date);
  }
  return { added, slots, fails, starved, tries };
}

// The index after a fill: adoptions applied, counters moved, the new candidates added.
export function applyFill(index, plan, result) {
  const adopt = new Map(plan.adopt.map(a => [a.id, a.slot]));
  return {
    v: INDEX_VERSION,
    slots: { ...index.slots, ...result.slots },
    candidates: [
      ...index.candidates.map(c => (adopt.has(c.id) ? { ...c, slot: adopt.get(c.id) } : c)),
      ...result.added.map(a => a.entry),
    ].sort(byOrder),
  };
}

// Which approved candidate takes which open day: a day without a file gets an approved candidate of its size, the one made for that day first, else the earliest.
// -> [{ day, date, size, id }], id = null when no approved candidate of that size is left.
//   horizon   the days from today that are planned. Without it nothing limits how far ahead a candidate may go: the plan runs until every approved candidate has a day (at most
//             GOTD_CFG.maxDays) and covers at least GOTD_CFG.bufferDays, so a near day without an approved candidate is still listed. The approval is the human's gate.
export function planPromote({ today, horizon, published, index }) {
  const approved = index.candidates.filter(c => c.status === 'approved').sort(byOrder),
    taken = new Set(),
    plan = [];
  for (let day = today; day < today + (horizon ?? GOTD_CFG.maxDays); day++) {
    if (
      horizon === undefined &&
      taken.size === approved.length &&
      day - today >= GOTD_CFG.bufferDays
    )
      break;
    const date = dateOfDay(day);
    if (published.has(date)) continue;
    const size = sizeForDay(day),
      pool = approved.filter(c => c.size === size && !taken.has(c.id)),
      pick = pool.find(c => c.slot === date) || pool[0] || null;
    if (pick) taken.add(pick.id);
    plan.push({ day, date, size, id: pick ? pick.id : null });
  }
  return plan;
}

// How many days from today a review looks at when nothing limits it: far enough to hold as many days without a file as there are candidates in stock (a candidate fills
// one day at most), at most maxDays. `published`: the Set of the dates that have a file.
export function reviewSpan({ today, published, stock, maxDays = GOTD_CFG.maxDays }) {
  let open = 0,
    span = 0;
  while (open < stock && span < maxDays) {
    if (!published.has(dateOfDay(today + span))) open++;
    span++;
  }
  return span;
}

// The days from today that have a file, asked with `has(date) -> Promise<boolean>` (the panel's HEAD request) in batches of `batch` days and only as far as reviewSpan needs.
// -> { published: Set of dates, span } where span is reviewSpan of what was found.
export async function scanPublished({
  today,
  stock,
  has,
  batch = 32,
  maxDays = GOTD_CFG.maxDays,
}) {
  const published = new Set();
  const spanNow = () => reviewSpan({ today, published, stock, maxDays });
  let done = 0;
  let span = spanNow();
  // days not asked yet count as open, so the span is a lower bound until every day in it has been asked
  while (span > done) {
    const upTo = Math.min(span, done + batch),
      dates = Array.from({ length: upTo - done }, (_, i) => dateOfDay(today + done + i));
    (await Promise.all(dates.map(has))).forEach((yes, i) => {
      if (yes) published.add(dates[i]);
    });
    done = upTo;
    span = spanNow();
  }
  return { published, span };
}

// What the reviewer still has to look at, in the order of the days the candidates would fill, and the days that still lack an approved candidate.
//   today, horizon, published   as in planPromote, but without a horizon the days looked at are reviewSpan's (`published` must cover them: scanPublished)
//   verdicts   the human's verdicts: they count at once, before `promote` has written them into the index
//   stamp   the generator stamp: a pending candidate of another one is not offered       reserve   list the pending candidates no open day can take after the others
// An open day is a day without a file that no approved candidate (index status or verdict) is planned for: planPromote decides, so review and promotion agree on the day.
// Its size picks the candidates: pending ones of that size without a verdict, those made for the day first, then the others in queue order; each is listed once, under
// the earliest open day that can take it. A published, past or already covered day is never offered, whatever `slot` a candidate carries (`slot` is only a preference).
// -> { queue: [{ ...candidate, day, date }] (day / date: the open day it fills if approved, null in the reserve), open: [{ day, date, size }], plan } with `plan` = planPromote's answer
//    for the index with the verdicts applied: `plan.find(p => p.id === id).date` is the day an approved candidate gets; span = the days from today that were looked at.
export function planReview({
  today,
  horizon,
  published,
  index,
  verdicts,
  stamp,
  reserve = false,
}) {
  const judged = applyVerdicts(index, verdicts).index;
  const span =
      horizon ??
      reviewSpan({
        today,
        published,
        stock: judged.candidates.filter(c => usable(c, stamp)).length,
      }),
    plan = planPromote({ today, horizon: span, published, index: judged });
  const open = plan.filter(p => !p.id).map(({ day, date, size }) => ({ day, date, size }));
  const pending = judged.candidates
      .filter(c => c.status === 'pending' && c.stamp === stamp)
      .sort(byOrder),
    listed = new Set(),
    queue = [];
  for (const d of open) {
    const fit = pending.filter(c => c.size === d.size && !listed.has(c.id));
    for (const c of [
      ...fit.filter(x => x.slot === d.date),
      ...fit.filter(x => x.slot !== d.date),
    ]) {
      listed.add(c.id);
      queue.push({ ...c, day: d.day, date: d.date });
    }
  }
  if (reserve)
    for (const c of pending) if (!listed.has(c.id)) queue.push({ ...c, day: null, date: null });
  return { queue, open, plan, span };
}

// What `gotd-gen status` shows about the queue, as data: the counts that depend on the stamp are an argument of a plain function.
//   sizes   the sizes of the schedule
// -> { bySize: [{ size, pending (of this stamp), older (pending, of another stamp), approved, rejected }],
//      review: { count, fit (can fill an open day), extra, open (days without an approved candidate), span }, stock: { slot date: usable candidates } }
export function queueStatus({ today, horizon, published, index, verdicts, stamp, sizes }) {
  const bySize = sizes.map(size => {
    const mine = index.candidates.filter(c => c.size === size),
      count = f => mine.filter(f).length;
    return {
      size,
      pending: count(c => c.status === 'pending' && c.stamp === stamp),
      older: count(c => c.status === 'pending' && c.stamp !== stamp),
      approved: count(c => c.status === 'approved'),
      rejected: count(c => c.status === 'rejected'),
    };
  });
  const { queue, open, span } = planReview({
    today,
    horizon,
    published,
    index,
    verdicts,
    stamp,
    reserve: true,
  });
  const fit = queue.filter(c => c.date).length,
    stock = {};
  for (const c of index.candidates) if (usable(c, stamp)) stock[c.slot] = (stock[c.slot] || 0) + 1;
  return {
    bySize,
    review: { count: queue.length, fit, extra: queue.length - fit, open: open.length, span },
    stock,
  };
}
