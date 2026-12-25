// The Chinese lunar calendar, as far as the yearly 3D opening needs it: where the 10th month
// starts. That is the month before the 11th, which holds the winter solstice, by China's clock
// (UTC+8). Astronomy after J. Meeus, Astronomical Algorithms, ch. 27 and 49: no tables, no Intl.
// Days are UTC day numbers.
const EPOCH_JD = 2440587.5; // the Julian day of 1970-01-01
const NEW_MOON_JD = 2451550.09766; // the first new moon of 2000
const MONTH = 29.530588861;
const rad = deg => (deg * Math.PI) / 180;
const chinaDay = jd => Math.floor(jd - EPOCH_JD + 8 / 24);

// The day of the k-th new moon after the first one of 2000 (good to some minutes).
function newMoonDay(k) {
  const t = k / 1236.85; // centuries
  const e = 1 - 0.002516 * t; // the eccentricity of the Earth's orbit shrinks
  const sun = rad(2.5534 + 29.1053567 * k); // mean anomaly of the sun
  const moon = rad(201.5643 + 385.81693528 * k); // of the moon
  const lat = rad(160.7108 + 390.67050284 * k); // the moon's argument of latitude
  const correction =
    -0.4072 * Math.sin(moon) +
    0.17241 * e * Math.sin(sun) +
    0.01608 * Math.sin(2 * moon) +
    0.01039 * Math.sin(2 * lat) +
    0.00739 * e * Math.sin(moon - sun) -
    0.00514 * e * Math.sin(moon + sun) +
    0.00208 * e * e * Math.sin(2 * sun) -
    0.00111 * Math.sin(moon - 2 * lat);
  return chinaDay(NEW_MOON_JD + MONTH * k + 0.00015437 * t * t + correction);
}

function winterSolsticeDay(year) {
  const y = (year - 2000) / 1000;
  return chinaDay(2451900.05952 + 365242.74049 * y - 0.06223 * y * y);
}

// The first day of the 10th lunar month that begins in `year`. A leap 10th month (none from
// 1985 to 2165) would need one more step back.
export function tenthMonthStart(year) {
  const solstice = winterSolsticeDay(year);
  let k = Math.ceil((solstice + EPOCH_JD - NEW_MOON_JD) / MONTH);
  while (newMoonDay(k) > solstice) k--;
  return newMoonDay(k - 1);
}
