// When the basic 3D puzzle opens without the lucky game (config.js SOLID_RELEASE). Pure: the
// days are UTC day numbers (features/daily.js utcDayNumber), nothing is stored.
//
// It opens on `first` and on each `yearly` day (the same lunar date in later years), to every
// player first seen on or before that day (features/unlock.js since()), and stays open. Every
// other 3D puzzle is unlocked in the lucky game only, once every flat variant is unlocked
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

// The config -> { first, openings }: day numbers, `openings` being `first` and the yearly days;
// null when `first` is unset (nothing is released). Throws on a bad value.
export function releaseDays(cfg) {
  if (!cfg || cfg.first === null || cfg.first === undefined) {
    return null;
  }
  const openings = [cfg.first, ...(cfg.yearly ?? [])].map(dayOfYmd);
  if (openings.some((day, i) => i > 0 && day <= openings[i - 1])) {
    throw new RangeError('SOLID_RELEASE.yearly: dates must ascend, after `first`');
  }
  return { first: openings[0], openings };
}

// Whether the basic 3D puzzle is open on `day` to a player first seen on `since`.
export const basicOpen = (since, day, rel) =>
  Boolean(rel?.openings.some(opening => opening >= since && opening <= day));
