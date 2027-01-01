// The design app's "GOTD review" panel: plays the pending candidates of the automatic Game of Day (tools/gotd-gen.mjs, demo/GameOfDay-queue/) blind, one after the
// other, the ones an open day needs first (planReview of core/gotd-queue.js), then the extra ones, and records what the reviewer decides: Approve or Reject by the button, with a
// rating (optional; Hard or more only suggests approve, see core/gotd-verdict.js) or Skip. What the trap model said is never shown.
//
// Data: <queue>/index.json and <queue>/verdicts.json are read from the site the page is served from (the repository root: `python3 -m http.server` there, then open
// webapp/design.html), and so is which days already have a file (HEAD requests on ../demo/GameOfDay/YYYYMMDD.txt from today, as far as the candidates in stock reach, see
// scanPublished: a published day is never offered again; no horizon limits the review); the reviewer's verdicts are kept in this browser (zip_gotd_verdicts). A verdict carries the puzzle's text (`key`) and its rating, so
// `node tools/gotd-gen.mjs harvest` can turn the rated ones into rows of tools/ratings.json, the labels every grading fit reads; verdicts from several devices merge
// by Import… here or `node tools/gotd-gen.mjs merge --from FILE,FILE`. "Export verdicts.json" downloads the repository's verdicts merged with the
// local ones: put it at demo/GameOfDay-queue/verdicts.json (git ignores the folder) and run
// `node tools/gotd-gen.mjs promote`.
//
// Two more sources go through the same blind play.
//   "Check upcoming": the drafts `gotd-gen.mjs auto` wrote (day files not due yet); their verdicts
//     are exported as above.
//   "Self-check": puzzles of tools/ratings.json rated before, turned or mirrored, rated again
//     without seeing the first rating (core/rating-stats.js). The repeats stay in this browser
//     (zip_self_check); "Export selfcheck.json" downloads them for
//     `gotd-gen.mjs harvest --repeats selfcheck.json`.
//
// main.js gives the panel what it cannot do alone (host): show(text) puts a puzzle on the board, play() starts Play mode, state() = { elapsed, length, total }, stopPlay().
// main.js tells the panel what happens on the board: onEnter() when Play starts, onPlay({ length, finished }) after every change of the path.
import { genStamp, draftCandidate } from '../../core/gotd-gen.js';
import { parseIndex, planReview, scanPublished, usable } from '../../core/gotd-queue.js';
import {
  APPROVE_MIN,
  GRADE_NAMES,
  applyVerdicts,
  parseVerdicts,
  formatVerdicts,
  mergeVerdicts,
  makeVerdict,
  nextSelection,
  nextLean,
  toggleUnsure,
  createTakebacks,
  decide,
  isOpenDraft,
} from '../../core/gotd-verdict.js';
import {
  ratingFromSelection,
  describeRating,
  ratingKey,
  toRatingsJson,
  parseRatingsJson,
} from '../../core/ratings-io.js';
import { consistency, pickRecheck, turnedText, addRepeats } from '../../core/rating-stats.js';
import { dateOfDay } from '../../core/gotd-schedule.js';
import { TRAP_MODEL } from '../../core/trap.js';
import { pickStorage } from '../../platform/storage.js';

export const VERDICTS_KEY = 'zip_gotd_verdicts';
export const QUEUE_URL = '../demo/GameOfDay-queue/';
export const PUZZLES_URL = '../demo/GameOfDay/';
export const RATINGS_URL = 'tools/ratings.json';
export const SELF_CHECK_KEY = 'zip_self_check';
// how far ahead "Check upcoming" looks for drafts
const DRAFT_DAYS = 30;
const utcDay = d => Math.floor(d.getTime() / 86400000);

function downloadText(text, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const isoNow = d => d.toISOString().slice(0, 19) + 'Z';
const signed = x => (x < 0 ? '' : '+') + x.toFixed(2);

export function checkSummary(c, modelMiss = TRAP_MODEL.fit.looMae) {
  if (!c.n) return 'no puzzle rated twice yet';
  const parts = [
    `${c.n} rated twice`,
    `your ratings differ by ${c.diff.toFixed(2)} grades on average (bias ${signed(c.bias)})`,
    `same Hard / not Hard ${c.sameHard}/${c.n}`,
    `the model misses you by ${modelMiss}`,
  ];
  if (c.timeRatio) parts.push(`second solve took ×${c.timeRatio.toFixed(2)} as long`);
  if (c.timeDiff != null)
    parts.push(`ratings implied by your two times differ by ${c.timeDiff.toFixed(2)}`);
  return parts.join(' · ');
}

export function mountGotdReview(
  root,
  host,
  {
    fetchFn = (...a) => fetch(...a),
    now = () => new Date(),
    storage = pickStorage,
    base = QUEUE_URL,
    puzzles = PUZZLES_URL,
    ratingsUrl = RATINGS_URL,
    download = downloadText,
  } = {},
) {
  let index = null,
    repo = [],
    local = [],
    published = new Set(),
    currentKey = null,
    phase = 'idle',
    current = null,
    solved = false,
    playS = 0,
    sel = null,
    loaded = false,
    mode = 'queue', // 'queue' | 'drafts' | 'check'
    drafts = [],
    rows = [], // tools/ratings.json
    repeats = [], // the self-check's ratings kept in this browser
    recheck = [];
  const skipped = new Set(),
    takebacks = createTakebacks();
  root.innerHTML = `
    <div class="gr-line" data-el="counts">Not loaded.</div>
    <div class="gr-row">
      <button type="button" class="diff-log-btn" data-act="load" title="Read demo/GameOfDay-queue/index.json and verdicts.json from the site this page is served from">Load queue</button>
      <button type="button" class="diff-log-btn" data-act="drafts"
        title="Check the days the automation wrote that are not due yet">Check upcoming</button>
      <button type="button" class="diff-log-btn" data-act="recheck"
        title="Rate old puzzles again, to measure how steady your ratings are">Self-check</button>
      <button type="button" class="diff-log-btn" data-act="next"
        title="Play the next puzzle; its grade is not shown">Next ▶</button>
    </div>
    <div class="gr-now" data-el="now"></div>
    <div class="gr-row" data-el="playBtns" style="display:none">
      <button type="button" class="diff-log-btn" data-act="giveup" title="Stop here: rate how hard it was, it counts as not solved">I give up</button>
      <button type="button" class="diff-log-btn" data-act="skip" title="Leave this candidate for later (no verdict; it is offered again after a reload)">Skip</button>
    </div>
    <div class="gr-rate" data-el="rate" style="display:none">
      <div class="diff-rate" data-el="grades">${GRADE_NAMES.map((n, g) => `<button type="button" class="diff-rate-btn" data-grade="${g}" title="${g} ${n}">${g}</button>`).join('')}
        <span class="diff-rate-lean" data-el="lean" style="display:none">closer to <button type="button" class="diff-lean-btn" data-lean="-1"></button><button type="button" class="diff-lean-btn" data-lean="1"></button></span>
        <button type="button" class="diff-unsure-btn" data-act="unsure" title="Mark the rating as unsure">unsure</button></div>
      <div class="diff-rate-text" data-el="rateText"></div>
      <div class="gr-row">
        <button type="button" class="diff-log-btn" data-act="approve" title="Approve this candidate for the earliest open day of its size, whatever the rating">Approve ▶</button>
        <button type="button" class="diff-log-btn" data-act="reject" title="Reject this candidate (it moves to rejected/ at the next promote), whatever the rating">Reject ▶</button>
        <button type="button" class="diff-log-btn" data-act="save"
          title="Store this second rating">Save rating ▶</button>
        <button type="button" class="diff-log-btn" data-act="skip" title="No verdict: leave this candidate for later (it is offered again after a reload)">Skip ▶</button></div>
    </div>
    <div class="gr-row">
      <button type="button" class="diff-log-btn" data-act="export" title="Download the repository's verdicts merged with yours as verdicts.json (put it at demo/GameOfDay-queue/verdicts.json)">Export verdicts.json</button>
      <button type="button" class="diff-log-btn" data-act="import" title="Merge a verdicts.json (e.g. from another browser) into the verdicts kept here">Import…</button>
      <button type="button" class="diff-log-btn" data-act="exportcheck"
        title="Download the second ratings as selfcheck.json">Export selfcheck.json</button>
      <input type="file" accept=".json,application/json" data-el="file" style="display:none">
    </div>
    <div class="diff-panel-time" data-el="msg"></div>`;
  const el = name => root.querySelector(`[data-el="${name}"]`),
    act = name => root.querySelector(`[data-act="${name}"]`);
  const say = text => {
    el('msg').textContent = text || '';
  };

  const merged = () => mergeVerdicts(repo, local);
  const unsent = () => {
    const r = new Map(repo.map(v => [v.id, v]));
    return local.filter(v => {
      const o = r.get(v.id);
      return !o || o.at < v.at;
    }).length;
  };
  const today = () => utcDay(now());
  // the plan of the review: the candidates in the order of the open days they fill, then the extra ones (no open day needs them), the days still without an approved one,
  // and which day an approved one gets; no horizon: the days looked at are as many as the candidates in stock can fill
  const plan = () =>
    index
      ? planReview({
          today: today(),
          published,
          index,
          verdicts: merged(),
          stamp: genStamp(),
          reserve: true,
        })
      : { queue: [], open: [], plan: [], span: 0 };
  const judged = () => new Set(merged().map(v => v.id));
  const sources = {
    queue: () => plan().queue,
    drafts: () => drafts.filter(d => !judged().has(d.id)),
    check: () => recheck,
  };
  const queue = () => sources[mode]().filter(c => !skipped.has(c.id));
  // pending candidates of another generator stamp (a refit or a code change makes a new one) are not offered: fill makes new ones
  const stale = () =>
    index
      ? applyVerdicts(index, merged()).index.candidates.filter(
          c => c.status === 'pending' && c.stamp !== genStamp(),
        ).length
      : 0;

  function paint() {
    const p = plan(),
      q = p.queue.filter(c => !skipped.has(c.id)),
      fit = q.filter(c => c.date).length,
      old = stale(),
      approved = merged().filter(v => v.verdict === 'approve').length;
    const rated = merged().filter(v => v.human !== undefined).length;
    const counts = {
      drafts: () => `${queue().length} upcoming draft(s) to check`,
      check: () => {
        const stats = consistency(addRepeats(rows, repeats).rows);
        return `${queue().length} to rate again · ${checkSummary(stats)}`;
      },
    };
    const checking = mode === 'check';
    for (const name of ['approve', 'reject', 'export', 'import'])
      act(name).style.display = checking ? 'none' : '';
    for (const name of ['save', 'exportcheck']) act(name).style.display = checking ? '' : 'none';
    act('save').disabled = !sel;
    el('counts').textContent = !loaded
      ? 'Not loaded.'
      : (counts[mode]?.() ??
        `${q.length} to review (${fit} can fill an open day, ${q.length - fit} extra) · ${p.open.length} open day(s) of the next ${p.span} without an approved one · ${merged().length} verdicts (${approved} approved, ${rated} rated) · ${unsent()} not in the repository's verdicts.json yet${old ? ` · ${old} pending candidate(s) of an older generator stamp are not offered (run fill: it grades them again)` : ''}`);
    act('next').disabled = !loaded || phase === 'playing' || phase === 'rating';
    el('playBtns').style.display = phase === 'playing' ? '' : 'none';
    el('rate').style.display = phase === 'rating' ? '' : 'none';
    root
      .querySelectorAll('.diff-rate-btn')
      .forEach(b =>
        b.classList.toggle(
          'sel',
          !!sel && +b.dataset.grade >= sel.lo && +b.dataset.grade <= sel.hi,
        ),
      );
    const pair = !!sel && sel.hi - sel.lo === 1;
    el('lean').style.display = pair ? '' : 'none';
    if (pair)
      root.querySelectorAll('.diff-lean-btn').forEach(b => {
        const d = +b.dataset.lean;
        b.textContent = d < 0 ? sel.lo : sel.hi;
        b.classList.toggle('sel', sel.lean === d);
      });
    act('unsure').classList.toggle('sel', !!sel && !!sel.unsure);
    const took = `${solved ? 'You solved it' : 'You gave up'} in ${playS.toFixed(1)} s.`;
    if (checking) {
      el('rateText').textContent = sel
        ? `Rated ${describeRating(ratingFromSelection(sel))}${sel.unsure ? ' · unsure' : ''}.`
        : `${took} Rate how hard it was; your earlier rating stays hidden.`;
    } else if (sel) {
      const r = ratingFromSelection(sel);
      const shown = `If approved, players see grade ${Math.floor(r.human)}.`;
      el('rateText').textContent =
        `Rated ${describeRating(r)}${sel.unsure ? ' · unsure' : ''}: suggests ${decide(r)} ` +
        `(Hard = ${APPROVE_MIN} or more). ${shown} You decide.`;
    } else
      el('rateText').textContent =
        `${took} Rate how hard it was (optional: it sets the shown grade, rounded down, and labels the grading fit, also for a reject), then Approve, Reject or Skip.`;
  }

  async function saveLocal() {
    try {
      const s = await storage();
      await s.set(VERDICTS_KEY, formatVerdicts(local));
    } catch {
      /* best effort, like every store here */
    }
  }
  async function loadLocal() {
    try {
      const s = await storage(),
        r = await s.get(VERDICTS_KEY);
      local = r ? parseVerdicts(r.value) : [];
    } catch {
      local = [];
    }
  }
  async function getText(name, optional) {
    const r = await fetchFn(base + name, { cache: 'no-store' });
    if (!r.ok) {
      if (optional && r.status === 404) return null;
      throw new Error(`${base}${name}: HTTP ${r.status}`);
    }
    return r.text();
  }

  // the day's file, or null without one
  async function dayText(date) {
    const r = await fetchFn(`${puzzles}${date}.txt`, { cache: 'no-store' });
    if (r.ok) return r.text();
    if (r.status !== 404) throw new Error(`${puzzles}${date}.txt: HTTP ${r.status}`);
    return null;
  }
  // Is the day taken? A day with a file is never offered again, except an open draft.
  async function has(date) {
    const text = await dayText(date);
    return text !== null && !isOpenDraft(text, date, today(), merged());
  }

  function start(source) {
    if (current) host.stopPlay();
    mode = source;
    loaded = true;
    phase = 'idle';
    current = null;
    sel = null;
    skipped.clear();
    el('now').textContent = '';
  }
  async function loadDrafts() {
    try {
      await loadLocal();
      const dates = Array.from({ length: DRAFT_DAYS }, (_, i) => dateOfDay(today() + i));
      const texts = await Promise.all(dates.map(dayText));
      drafts = texts.flatMap((text, i) => {
        const open = text && isOpenDraft(text, dates[i], today(), merged());
        return (open && draftCandidate(text, dates[i])) || [];
      });
      start('drafts');
      say(drafts.length ? '' : 'No draft of the automation is open.');
    } catch (e) {
      say(`Cannot read the days: ${e.message}`);
    }
    paint();
  }
  async function loadRecheck() {
    try {
      const r = await fetchFn(ratingsUrl, { cache: 'no-store' });
      if (!r.ok) throw new Error(`${ratingsUrl}: HTTP ${r.status}`);
      rows = parseRatingsJson(await r.text()).ratings;
      const s = await storage(),
        kept = await s.get(SELF_CHECK_KEY);
      repeats = kept ? parseRatingsJson(kept.value).ratings : [];
      recheck = pickRecheck(rows, {
        done: new Set(repeats.map(x => x.key)),
        now: now().getTime(),
      }).map(row => ({ id: row.key, key: row.key, text: turnedText(row.key) }));
      start('check');
      say('');
    } catch (e) {
      say(`Cannot load the ratings: ${e.message}. Serve the repository root.`);
    }
    paint();
  }
  async function saveRepeat() {
    if (mode !== 'check' || !current || phase !== 'rating' || !sel) return;
    repeats.push({
      key: current.key,
      ...ratingFromSelection(sel),
      unsure: sel.unsure,
      playS: Math.round(playS * 10) / 10,
      takebacks: takebacks.total,
      gaveUp: !solved,
      at: isoNow(now()),
    });
    try {
      await (await storage()).set(SELF_CHECK_KEY, toRatingsJson(repeats));
    } catch {
      /* best effort, like every store here */
    }
    recheck = recheck.filter(c => c !== current);
    sel = null;
    phase = 'idle';
    current = null;
    await next('Saved.');
  }

  async function load() {
    start('queue');
    loaded = false;
    say('Loading…');
    try {
      const it = await getText('index.json'),
        vt = await getText('verdicts.json', true);
      index = parseIndex(it);
      repo = vt ? parseVerdicts(vt) : [];
      await loadLocal();
      published = (
        await scanPublished({
          today: today(),
          stock: applyVerdicts(index, merged()).index.candidates.filter(c => usable(c, genStamp()))
            .length,
          has,
        })
      ).published;
      skipped.clear();
      loaded = true;
      phase = 'idle';
      current = null;
      say(`Queue loaded (generator stamp ${genStamp()}).`);
    } catch (e) {
      loaded = false;
      index = null;
      published = new Set();
      say(
        `No queue found: ${e.message}. Serve the repository root (python3 -m http.server there), open webapp/design.html from it, and run node tools/gotd-gen.mjs fill first.`,
      );
    }
    el('now').textContent = '';
    paint();
  }

  async function next(saved = '') {
    // `saved`: what to say first (the verdict that was just saved)
    const c = queue()[0],
      tell = text => say(`${saved} ${text}`.trim());
    if (!c) {
      phase = 'idle';
      current = null;
      el('now').textContent = '';
      const done = { drafts: 'Every draft has a verdict.', check: 'Self-check done: export it.' };
      tell(
        !loaded
          ? 'Load something first.'
          : (done[mode] ??
              `Nothing left to review.${stale() ? ` ${stale()} pending candidate(s) of an older generator stamp are not offered.` : ''} Run node tools/gotd-gen.mjs fill: it grades them again and makes more.`),
      );
      paint();
      return;
    }
    tell('');
    try {
      const text = c.text ?? (await getText(c.file));
      host.show(text);
      current = c;
      currentKey = ratingKey(text);
      solved = false;
      playS = 0;
      sel = null;
      phase = 'playing';
      takebacks.reset();
      host.play();
      const forDay = c.date || '(extra: no open day needs it)',
        left = `(${queue().length} to review)`;
      el('now').textContent =
        mode === 'check'
          ? 'Solve it, then rate it.'
          : `Reviewing for day ${forDay} · ${c.size}×${c.size} ${left}. Solve it, then decide.`;
    } catch (e) {
      tell(`Cannot load ${c.file}: ${e.message}`);
      phase = 'idle';
      current = null;
    }
    paint();
  }

  function finish(wasSolved) {
    solved = wasSolved;
    playS = host.state().elapsed;
    sel = null;
    phase = 'rating';
    paint();
  }

  // The reviewer's decision: the rating (if any) is recorded with it, but only the button decides.
  async function decideNow(verdict) {
    if (mode === 'check' || !current || phase !== 'rating') return;
    const v = makeVerdict({
      candidate: current,
      sel,
      verdict,
      solved,
      playS,
      takebacks: takebacks.total,
      now: isoNow(now()),
      key: currentKey,
    });
    local = mergeVerdicts(local, [v]);
    await saveLocal();
    const planned = () => plan().plan.find(p => p.id === v.id)?.date;
    const day = v.verdict === 'approve' ? (current.text ? current.date : planned()) : null;
    sel = null;
    phase = 'idle';
    current = null;
    await next(
      `Saved: ${v.verdict}${v.human !== undefined ? ` (rated ${v.human})` : ' (unrated)'}${v.verdict === 'approve' ? ` for day ${day || '(no open day of its size yet)'}` : ''}.`,
    );
  }

  function skip() {
    if (!current) return Promise.resolve();
    skipped.add(current.id);
    host.stopPlay();
    phase = 'idle';
    current = null;
    sel = null;
    el('now').textContent = '';
    return next('Skipped.');
  }

  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b || !root.contains(b)) return;
    if (b.dataset.grade !== undefined && phase === 'rating') {
      sel = nextSelection(sel, +b.dataset.grade);
      paint();
      return;
    }
    if (b.dataset.lean !== undefined && phase === 'rating') {
      sel = nextLean(sel, +b.dataset.lean);
      paint();
      return;
    }
    switch (b.dataset.act) {
      case 'load':
        await load();
        break;
      case 'drafts':
        await loadDrafts();
        break;
      case 'recheck':
        await loadRecheck();
        break;
      case 'save':
        await saveRepeat();
        break;
      case 'exportcheck':
        if (!repeats.length) {
          say('No second rating yet.');
          break;
        }
        download(toRatingsJson(repeats), 'selfcheck.json');
        say('Then run: node tools/gotd-gen.mjs harvest --repeats selfcheck.json');
        break;
      case 'next':
        await next();
        break;
      case 'skip':
        await skip();
        break;
      case 'giveup':
        if (phase === 'playing') {
          const t = host.state().elapsed;
          host.stopPlay();
          finish(false);
          playS = t;
          paint();
        }
        break;
      case 'unsure':
        if (phase === 'rating') {
          sel = toggleUnsure(sel);
          paint();
        }
        break;
      case 'approve':
        await decideNow('approve');
        break;
      case 'reject':
        await decideNow('reject');
        break;
      case 'export': {
        const all = merged();
        if (!all.length) {
          say('No verdicts yet.');
          break;
        }
        download(formatVerdicts(all), 'verdicts.json');
        say(
          `Exported ${all.length} verdicts. Put the file at demo/GameOfDay-queue/verdicts.json, then run: node tools/gotd-gen.mjs promote`,
        );
        break;
      }
      case 'import':
        el('file').click();
        break;
      default:
        break;
    }
  });
  el('file').addEventListener('change', async e => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const list = parseVerdicts(await f.text());
      const before = local.length;
      local = mergeVerdicts(local, list);
      await saveLocal();
      say(`Imported ${list.length} verdicts (${local.length - before} new).`);
    } catch (err) {
      say(err.message);
    }
    e.target.value = '';
    paint();
  });

  paint();
  return {
    load,
    onEnter() {
      takebacks.reset();
    },
    // After every change of the play path: count the cells taken back; a solved board ends the play and opens the rating; a rewind off it goes back to playing.
    onPlay({ length, finished }) {
      if (phase === 'playing' || phase === 'rating') takebacks.note(length);
      if (phase === 'playing' && finished) finish(true);
      else if (phase === 'rating' && solved && !finished) {
        phase = 'playing';
        paint();
      }
    },
    get phase() {
      return phase;
    },
  };
}
