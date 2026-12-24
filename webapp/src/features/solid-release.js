// When the basic 3D puzzle opens without the lucky game (config.js SOLID_RELEASE). Pure: the
// days are UTC day numbers (features/daily.js utcDayNumber), nothing is stored.
//
// It opens on `first` and on each later day with the lunar (Chinese calendar) date of `first`,
// to every player first seen on or before that day (features/unlock.js since()), and stays open.
// Every other 3D puzzle is unlocked in the lucky game only, once every flat variant is unlocked
// (features/unlock.js). Before `first` no solid puzzle is shown (hold V still shows the card).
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

// The config -> { first }, a day number; null when unset (nothing is released). Throws on a bad
// value.
export function releaseDays(cfg) {
  if (!cfg || cfg.first === null || cfg.first === undefined) {
    return null;
  }
  return { first: dayOfYmd(cfg.first) };
}

let lunar; // the formatter, made on first use
// The lunar month and day of a UTC day, as a text to compare; null when the engine has no
// Chinese calendar (it would silently answer in the Gregorian one).
export function lunarDate(day) {
  lunar ??= new Intl.DateTimeFormat('en-u-ca-chinese', {
    timeZone: 'UTC',
    month: 'numeric',
    day: 'numeric',
  });
  const known = lunar.resolvedOptions().calendar === 'chinese';
  return known ? lunar.format(day * 86400000) : null;
}

// A lunar date comes back within a lunar leap year.
const LUNAR_YEAR_MAX = 385;
const openings = new Map(); // 'first:since' -> the day it opens for that player
function openingDay(since, first) {
  if (since <= first) return first;
  const key = `${first}:${since}`;
  if (!openings.has(key)) {
    const wanted = lunarDate(first);
    let day = since;
    while (day <= since + LUNAR_YEAR_MAX && lunarDate(day) !== wanted) day++;
    openings.set(key, wanted && day <= since + LUNAR_YEAR_MAX ? day : Infinity);
  }
  return openings.get(key);
}

// Whether the basic 3D puzzle is open on `day` to a player first seen on `since`.
export const basicOpen = (since, day, rel) =>
  Boolean(rel) && since !== undefined && day >= openingDay(since, rel.first);
