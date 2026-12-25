// When the basic 3D puzzle opens without the lucky game (config.js SOLID_RELEASE). Pure: the
// days are UTC day numbers (features/daily.js utcDayNumber), nothing is stored.
//
// It opens on `first` and on each later day with the lunar (Chinese calendar) date of `first`,
// to every player first seen on or before that day (features/unlock.js since()), and stays open.
// Every other 3D puzzle is unlocked in the lucky game only, once every flat variant is unlocked
// (features/unlock.js). Before `first` no solid puzzle is shown (hold V still shows the card).
import { tenthMonthStart } from '../core/lunar.js';
import { SOLID_KINDS } from '../core/solid/kinds.js';

export { SOLID_KINDS };
// The sizes of a tetra or cube the play app offers (a ball is picked from the catalog instead).
export const SOLID_SIZES = { tetra: [2, 3, 4, 5], cube: [2, 3, 4] };
// The basic 3D puzzle: this kind, these sizes.
export const BASIC_KIND = 'tetra';
export const FIRST_SIZES = [2];

const ymdOfDay = day => new Date(day * 86400000).toISOString().slice(0, 10).replaceAll('-', '');

// 'YYYYMMDD' (or the number) -> UTC day number; RangeError when it is no date.
export function dayOfYmd(ymd) {
  const text = String(ymd);
  const day = /^\d{8}$/.test(text)
    ? Date.UTC(+text.slice(0, 4), +text.slice(4, 6) - 1, +text.slice(6)) / 86400000
    : NaN;
  if (!Number.isInteger(day) || ymdOfDay(day) !== text) {
    throw new RangeError(`not a date (YYYYMMDD): ${ymd}`);
  }
  return day;
}

const yearOf = day => new Date(day * 86400000).getUTCFullYear();

// The config -> { first, lunarDay }: the day number of `first` and its place in the 10th lunar
// month (0 = the 1st); null when unset (nothing is released). Throws on a bad value.
export function releaseDays(cfg) {
  if (!cfg || cfg.first === null || cfg.first === undefined) {
    return null;
  }
  const first = dayOfYmd(cfg.first);
  const lunarDay = first - tenthMonthStart(yearOf(first));
  if (lunarDay < 0 || lunarDay > 29) {
    throw new RangeError(`SOLID_RELEASE.first: not in the 10th lunar month: ${cfg.first}`);
  }
  return { first, lunarDay };
}

// The first day on or after `since` on which the basic puzzle opens: `first`, then every year
// the same lunar date.
function openingDay(since, { first, lunarDay }) {
  if (since <= first) return first;
  const inYear = year => tenthMonthStart(year) + lunarDay;
  const day = inYear(yearOf(since));
  return day >= since ? day : inYear(yearOf(since) + 1);
}

// Whether the basic 3D puzzle is open on `day` to a player first seen on `since`.
export const basicOpen = (since, day, rel) =>
  Boolean(rel) && since !== undefined && day >= openingDay(since, rel);
