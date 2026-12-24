// Game-of-Day averages backends. `backends` maps a free id to { type, url, key? }; type is 'cloudflare' (Worker + D1), 'supabase' or 'turso' (the database's
// HTTP API, called straight from the browser), and the same type may appear several times (another project, another region). An entry with an empty url
// (Supabase, Turso: or key) is disabled; with none enabled the feature is off.
// Every solve is written to `always` (if set and enabled) and, in parallel, to the first backend of `order` that answers (a backup is only tried
// when the ones before it fail). The summary the player sees comes from `always`, else from the backup that answered. Override for one page load
// with ?lb=<id>: that backup moves to the front of `order`.
// replicatedFrom: the first UTC day (YYYYMMDD) on which every solve is stored twice. Other days were written to one backend only, so the
// backends hold different players and the stats page adds them up; on a replicated day they hold copies and the fullest copy is used.
// Set it to the first UTC day after this config went live. It stays valid when `always` changes later (another database, same two writes).
// replicatedTo (optional, add it below replicatedFrom): the last replicated day. Add it when the two writes stop (always: null, or no backup left),
// so that the days after it are added up again. Without it, replication is assumed to run on. With no replicatedFrom nothing counts as replicated.
// With `always: null` from the start, leave both out.
// The page may only call the origins listed in the `connect-src` of index.html and stats.html (their Content-Security-Policy): a new backend's
// origin goes there too, and `npm run check` fails until it does.
// The Supabase key is the public anon/publishable key (safe in the client: RLS blocks all direct table access).
// The Turso key is the public browser token, safe in the client because it can only read and INSERT into `submit` (server/turso/schema.sql validates every row):
//   turso db tokens create <db> -e never -p all:data_read -p submit:data_add     (url: turso db show <db> --http-url; check it with server/turso/smoke.sh)
// Never put a token without that permission list here: it would let anyone change or drop the data. Switching `always` to a Turso backend: server/README.md.
export const LEADERBOARD = {
  backends: {
    'supabase-asia': {
      type: 'supabase',
      url: 'https://tjaidjrjcugkxkluxvrc.supabase.co',
      key: 'sb_publishable_x3Mq5hbPn9o5Xsg5FDZNSQ_4OWqZ-1N',
    },
    'turso-asia': {
      type: 'turso',
      url: 'https://zipgame-becu.aws-ap-northeast-1.turso.io',
      key: 'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTE1Nzk5MjUsImlkIjoiMDFhMTA2MmQtYjcwMS03N2JkLWE0MGQtYTA5ODJhNDU4MDNkIiwia2lkIjoiMW1zR05ZbjRmV09xVWoxd1MzRTVkMkpfS0l4azUzdm80SVVjMmJaT21WUSIsInBlcm0iOlt7InQiOm51bGwsImEiOlsiZGF0YV9yZWFkIl19LHsidCI6WyJzdWJtaXQiXSwiYSI6WyJkYXRhX2FkZCJdfSx7InQiOlsicGxheSJdLCJhIjpbImRhdGFfYWRkIl19XSwicmlkIjoiZjA5MWE4ZTUtNDNiZC00OWM1LTljOGQtZmQyNmJjOGEyNDE3In0.tTfjWXKMxJ7J8Kb2yW08dAyevQN5rsNCEeSju8-dRgUgiqJHIBoD6Meh_33d-pAs6A-2jZfHjVxwFmCZv9FHAg',
    }, // disabled until the key (the insert-only token) is set; see above
    cloudflare: { type: 'cloudflare', url: 'https://zip-gotd.shineshine.workers.dev' }, // e.g. 'https://zip-gotd.<account>.workers.dev' (see server/README.md)
    supabase: {
      type: 'supabase',
      url: 'https://uxtmfpgxjdabpfzmmqzm.supabase.co',
      key: 'sb_publishable_fTLmg4p-Z73VYXYblWf0hQ_g8C79jg8',
    }, // e.g. 'https://<ref>.supabase.co'
  },
  always: 'turso-asia',
  order: ['supabase-asia', 'cloudflare', 'supabase'],
  replicatedFrom: 20261003,
};

// Syncing a player's data across their own devices (platform/sync, core/sync). OFF for everybody until the player chooses it on their
// device; `available: false` removes the feature. maxDevices: how many devices one player may link (2..8).
// cloud: the servers that keep the encrypted copies of devices that are not open together (server/README.md "Device sync"). It has its
// OWN backends, apart from LEADERBOARD (the Game-of-Day averages and the behaviour rows keep theirs, with Turso first): its own urls,
// public keys, SQL (server/supabase/sync.sql, server/turso/sync.sql) and tokens, so that it can live in other projects or databases.
//   backends   ids -> { type: 'supabase' | 'turso', url, key }; an entry without url or key is not used
//   primary    the server that checks who writes (Supabase); second: a backup. A push goes to both, a pull asks both.
//              `primary: null` leaves the cloud way out (the card then offers links only).
//   minPushMs  the least time between two pushes of one device
// The Supabase key is the public anon/publishable key (RLS blocks all direct table access). The Turso key is the public browser token of
// its own, safe in the client because it can only read and INSERT into `sync` (server/turso/sync.sql):
//   turso db tokens create <db> -e never -p all:data_read -p sync:data_add     (`npm run check` fails for any other permission list)
// Every origin used here also goes into `connect-src` of index.html, and `npm run check` fails until it does.
export const SYNC = {
  available: true,
  maxDevices: 4,
  cloud: {
    backends: {
      'sync-supabase': {
        type: 'supabase',
        url: 'https://tjaidjrjcugkxkluxvrc.supabase.co',
        key: 'sb_publishable_x3Mq5hbPn9o5Xsg5FDZNSQ_4OWqZ-1N',
      },
      'sync-turso': { type: 'turso', url: '', key: '' }, // e.g. 'https://<db>-<org>.<region>.turso.io' and its token
    },
    primary: 'sync-supabase',
    second: 'sync-turso',
    minPushMs: 60000,
  },
};

// Anonymous play behaviour (src/core/behaviour.js, server/README.md "Behaviour rows"): for each
// finished game (solved or abandoned) the page uploads the puzzle, the time, how
// many cells the player took back and where the path left the solution. No identifier. Only Turso
// and Cloudflare receive it (never Supabase): each row goes to `primary`, to `backup` only when
// the primary does not answer. Both are ids of LEADERBOARD.backends. The Turso token must also allow `play:data_add` (server/README.md).
//   enabled        THE GLOBAL SWITCH. false = nothing is queued or sent, the hold-V toggle is hidden, a queue left on a device is discarded.
//   defaultOn      a device's setting until its player changes it (hold V in the menu: "Anonymous play stats"). false = off until switched on.
//   localSizes     [min, max]: local games are logged at these sizes only. The Game of Day is logged at every size.
//   hiddenMaxMs    a game with more than this much time in a hidden tab is not uploaded (the timer keeps running there).
export const BEHAVIOUR = {
  enabled: true,
  defaultOn: true,
  localSizes: [7, 11],
  hiddenMaxMs: 5000,
  primary: 'turso-asia',
  backup: 'cloudflare',
};

// The themes of the site (src/themes/source.js): plain files built by CI (themes/tools/build-site.mjs) into one folder, `base`. `pool` is the
// manifest in it, a file name that is not a standard one; every bundle is `<hash of its content>.json`. The app lists none of them: it reads
// the manifest only when an event offers a theme or the dev reveal is on. This hides the files, it does not protect them.
// `base`: a path relative to the page ('../t/' is the folder next to webapp/, like ../assets/) or an https origin (add it to `connect-src`).
// `trialMs`: how long a player may try an offered theme, in ms of foreground time (the clock stops while the page is hidden): short on purpose,
// the offer is rare and the decision should come quickly.
export const THEMES = {
  base: '../t/',
  pool: 'q7x2k9vd4m3h.json',
  trialMs: 30 * 60 * 1000,
  // The four secret digits behind the offer days (src/themes/calendar.js): the rule that turns a
  // date into a value is public, the digits are what a player works out from the offer days.
  digits: [2, 1, 9, 0],
};

// Release of the solid puzzles in the play app (src/features/solid-release.js).
// Dates are UTC days, YYYYMMDD.
//   first   the day the first solid puzzle goes live. null = not released yet (hold V still
//           shows the solid card, for testing). It is also the reference day of the
//           happiest-day gift (src/core/gift.js): null = no gift; the first gift is in the
//           month after the month of `first`. Do not change it after the launch, or the gift
//           days move.
//   yearly  the later days with the lunar date of `first` (10th month, day 23), ascending.
//           Add years before the list runs out.
// On `first` and on each `yearly` day the basic 3D puzzle (tetrahedron of size 2) opens to
// every player first seen on or before that day, and stays open. Everything else 3D is won
// in the lucky game, by a player who has unlocked every flat variant.
export const SOLID_RELEASE = {
  first: 20261201,
  yearly: [
    20271120, 20281208, 20291128, 20301118, 20311207, 20321125, 20331114, 20341203, 20351122,
    20361210, 20371129, 20381119, 20391208, 20401127, 20411116, 20421205, 20431124, 20441211,
    20451201, 20461120,
  ],
};

// Champion rewards (features/champ.js, core/champ-seal.js): beat 100% of the players on the live
// Game of the Day 5 times for a reward pick (a replay or an unlock chance). enabled: false turns
// the whole feature off. minPlayers: the fewest players (the player included) a day needs for a
// win: a day nobody seeded is one a clock set ahead can reach, and it is empty. It is SEED_MIN + 1
// (core/hist.js): the seed players (tools/gotd-seed.mjs, 3..8 a day) plus the player. When the
// seed players are removed, lower SEED_MIN there, then this, and check the host clock instead
// (the `Date` header of the puzzle file's response) or the empty-day rule is gone.
// backfillUntil: the UTC date (YYYY-MM-DD, inclusive) until which a device that has not done it
// yet credits the wins of its old records once (features/champ-backfill.js): the release date
// + 7 days. null = none. When it has passed, delete the backfill (the file lists what to remove).
export const CHAMP = { enabled: true, minPlayers: 4, backfillUntil: '2026-12-02' };
