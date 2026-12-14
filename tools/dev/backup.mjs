#!/usr/bin/env node
/**
 * Snapshot the two things in this project that git does NOT protect.
 *
 *   node tools/dev/backup.mjs [--label <text>] [--list] [--prune-only]
 *
 * WHY THIS EXISTS. On 2026-08-04 a `build:packs` run destroyed roughly five
 * hours of a Warden's compendium work — monster art assigned inside Foundry,
 * plus a description fix. `build` regenerates `packs/` FROM `src/packs/`, so
 * anything edited in the world since the last `extract` is overwritten, and
 * `packs/` is gitignored, LevelDB keeps no history, and Foundry writes no
 * automatic backups. There was nothing to recover from. The guard in
 * tools/packs.mjs now refuses that build; this is the belt to its braces,
 * because a guard only catches the failure it was written for.
 *
 * WHAT IS AT RISK, precisely:
 *
 *   packs/            generated LevelDB. Gitignored BY DESIGN — it is binary,
 *                     unmergeable and rewritten by the act of opening it. But
 *                     "generated" is only true until a Warden edits a compendium
 *                     inside Foundry, and from that moment until someone runs
 *                     `extract`, packs/ holds the ONLY copy of that work.
 *   the world data    actors, scenes, journals, settings. Never in git at all.
 *                     Every probe in tools/dev/ writes to it, and a migration
 *                     phase rewrites documents across the whole world.
 *
 * Snapshots land OUTSIDE the repo (they must survive a clean checkout, and they
 * must never be committable), newest-first by name, pruned to KEEP.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// The RUNNING user's `foundry` folder, or AB_FOUNDRY_HOME (review #34 finding
// 19). This was a literal `C:/Users/domin/foundry`. On another Windows account
// the mkdir failed. On Linux the path is RELATIVE, so the snapshot landed under
// a directory literally named `C:` inside the current one.
const FOUNDRY = process.env.AB_FOUNDRY_HOME ?? path.join(os.homedir(), "foundry");
const DEST = path.join(FOUNDRY, "backups");
const KEEP = 24;

/**
 * The validation world is DISCOVERED, never named. The release process mints a
 * fresh `rel-XXXX` world under ghtest-data for every release, so a world id
 * hardcoded here goes stale the moment the next release lands — this line said
 * `ab019` (dead since 0.1.10) for a month while the current validation world
 * had no backup coverage at all, found 2026-09-07. Take the highest-numbered
 * rel-XXXX; if none match the convention, fall back to the world with the
 * newest file write, so a renamed convention degrades to a guess instead of
 * to silence.
 */
const GHTEST_WORLDS = path.join(FOUNDRY, "ghtest-data", "Data", "worlds");
const newestWrite = (dir) => {
  let t = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) t = Math.max(t, fs.statSync(p).mtimeMs);
    }
  };
  walk(dir);
  return t;
};
const validationWorld = () => {
  if (!fs.existsSync(GHTEST_WORLDS)) return null;
  const worlds = fs.readdirSync(GHTEST_WORLDS, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  const rel = worlds
    .map((w) => ({ w, n: /^rel-(\d+)$/.exec(w)?.[1] }))
    .filter((x) => x.n !== undefined)
    .sort((a, b) => Number(a.n) - Number(b.n))
    .at(-1);
  if (rel) return rel.w;
  let best = null;
  for (const w of worlds) {
    const t = newestWrite(path.join(GHTEST_WORLDS, w));
    if (!best || t > best.t) best = { w, t };
  }
  return best?.w ?? null;
};

/** What gets copied. A missing source is skipped with a warning, never fatal. */
const VALIDATION = validationWorld();
const SOURCES = [
  { name: "packs", from: path.join(ROOT, "packs") },
  { name: "world-air-bladder-dev", from: path.join(FOUNDRY, "data", "Data", "worlds", "air-bladder-dev") },
  ...(VALIDATION
    ? [{ name: `world-${VALIDATION}`, from: path.join(GHTEST_WORLDS, VALIDATION) }]
    : []),
];

const arg = (flag) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : null;
};
const has = (flag) => process.argv.includes(flag);

const du = (dir) => {
  let n = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) n += fs.statSync(p).size;
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return n;
};
const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;

/**
 * Recursive copy that SKIPS what it cannot read instead of aborting, and says
 * exactly what it skipped.
 *
 * Foundry holds an exclusive handle on each pack's `LOCK` file while the server
 * runs, and `fs.cpSync` on the tree dies with EPIPE on the first one — which
 * would mean backups only work while Foundry is stopped, i.e. exactly when the
 * data is least likely to be at risk and least likely to be remembered. A
 * LevelDB `LOCK` is a zero-byte mutex and carries no data, so skipping it costs
 * nothing; the `.ldb`, `.log`, `MANIFEST` and `CURRENT` files are the content
 * and they copy fine open.
 *
 * ANY OTHER SKIP IS DATA (refactor survey 2026-12-14, TOOLS-14). This used to
 * catch every failure, count it as "locked" and exit 0, so a pack file that did
 * not copy printed as a harmless lock, and `build:packs` went ahead on a
 * snapshot missing part of the only copy of a Warden's edits (since review #34
 * finding 19 the backup is the build's only protection on some branches). So
 * every skip is recorded with its path and error code: a file named exactly
 * `LOCK` is a lock skip; anything else, including a directory that could not be
 * created or read, is a data skip, and a data skip under `packs/` fails the
 * snapshot (see the end of this file).
 * @returns {{locks: string[], data: {path: string, code: string}[]}}
 */
const copyTree = (from, to) => {
  const skipped = { locks: [], data: [] };
  const walk = (src, dst) => {
    let entries;
    try {
      fs.mkdirSync(dst, { recursive: true });
      entries = fs.readdirSync(src, { withFileTypes: true });
    } catch (err) {
      skipped.data.push({ path: src, code: err.code ?? String(err) });
      return;
    }
    for (const e of entries) {
      const s = path.join(src, e.name);
      const d = path.join(dst, e.name);
      if (e.isDirectory()) { walk(s, d); continue; }
      // A link (a junction too) or anything else that isn't a plain file isn't
      // followed: recorded, never dropped without a word.
      if (!e.isFile()) { skipped.data.push({ path: s, code: e.isSymbolicLink() ? "LINK, not followed" : "not a file" }); continue; }
      try {
        fs.copyFileSync(s, d);
      } catch (err) {
        if (e.name === "LOCK") skipped.locks.push(s);
        else skipped.data.push({ path: s, code: err.code ?? String(err) });
      }
    }
  };
  walk(from, to);
  return skipped;
};

const snapshots = () =>
  (fs.existsSync(DEST) ? fs.readdirSync(DEST, { withFileTypes: true }) : [])
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .reverse();

// A snapshot that failed for missing pack data is renamed with this suffix (see
// the end of this file), so neither the pruning below nor a person restoring
// "the newest one" can take it for a complete one.
const PARTIAL = "_PARTIAL";
const isPartial = (name) => name.endsWith(PARTIAL);

if (has("--list")) {
  const all = snapshots();
  if (!all.length) console.log(`no snapshots under ${DEST}`);
  for (const s of all) {
    console.log(`  ${s.padEnd(40)} ${mb(du(path.join(DEST, s)))}${isPartial(s) ? "  PARTIAL, see its README.txt" : ""}`);
  }
  process.exit(0);
}

/**
 * KEEP COMPLETE snapshots, and never fewer. A partial one doesn't count toward
 * KEEP: counted, it would push a complete snapshot out on the next good run,
 * and a few refused builds in a row would push out several. Partials are kept
 * while they are newer than the oldest complete snapshot kept, and KEEP of
 * them at most, so refused retries can't fill the disk.
 * @param {boolean} [partialsOnly] a failed run's prune: partials beyond KEEP
 *   go, and nothing complete is touched
 */
const prune = (partialsOnly = false) => {
  const all = snapshots();
  const complete = all.filter((s) => !isPartial(s));
  const partials = all.filter(isPartial);
  const oldestKept = complete.length >= KEEP ? complete[KEEP - 1] : null;
  const drop = [
    ...(partialsOnly ? [] : complete.slice(KEEP)),
    ...partials.filter((s, i) => i >= KEEP || (!partialsOnly && oldestKept && s < oldestKept)),
  ];
  for (const old of drop) {
    fs.rmSync(path.join(DEST, old), { recursive: true, force: true });
    console.log(`  pruned   ${old}`);
  }
};

if (has("--prune-only")) { prune(); process.exit(0); }

// A sortable, filename-safe stamp. Date.now() is fine here — this is a tool, not
// a workflow script.
const now = new Date();
const p2 = (n) => String(n).padStart(2, "0");
const stamp = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`
  + `_${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}`;
const label = (arg("--label") ?? "").replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 40);
const dir = path.join(DEST, label ? `${stamp}_${label}` : stamp);

fs.mkdirSync(dir, { recursive: true });
if (!VALIDATION) console.log(`  warning  no validation world found under ${GHTEST_WORLDS}`);
let total = 0;
// Every data file that did not copy, by source. Any under packs/ makes this a
// PARTIAL snapshot of the one source the pack build relies on.
const missed = [];
for (const { name, from } of SOURCES) {
  if (!fs.existsSync(from)) { console.log(`  skipped  ${name.padEnd(28)} (not present: ${from})`); continue; }
  const to = path.join(dir, name);
  const { locks, data } = copyTree(from, to);
  const size = du(to);
  total += size;
  console.log(`  saved    ${name.padEnd(28)} ${mb(size)}${locks.length ? `  (${locks.length} LOCK file(s) skipped)` : ""}`);
  for (const d of data) {
    const rel = path.relative(from, d.path).split(path.sep).join("/");
    missed.push({ source: name, rel: rel ? `${name}/${rel}` : `${name}/`, code: d.code });
    console.log(`  MISSED   ${missed.at(-1).rel}  (${d.code})`);
  }
}
const packsMissing = missed.filter((m) => m.source === "packs");
const worldsMissing = missed.filter((m) => m.source !== "packs");

// A data file under packs/ that did not copy fails the snapshot: exit 1, which
// packs.mjs's backupOrRefuse turns into REFUSING TO BUILD. The partial snapshot
// is kept (it is still a floor under the loss) under a name ending _PARTIAL,
// and only older partials are pruned, so it never rotates a complete snapshot
// out of the last KEEP, on this run or a later one. A world file that did not
// copy is named above and in README.txt and leaves the exit code alone: the
// pack build does not rely on the world copies.
const partial = packsMissing.length > 0;

fs.writeFileSync(path.join(dir, "README.txt"),
  `Air Bladder snapshot ${stamp}${label ? ` (${label})` : ""}\n\n`
  + (partial
    ? "PARTIAL SNAPSHOT: these files under packs/ could not be copied:\n"
      + packsMissing.map((d) => `  ${d.rel}  (${d.code})\n`).join("") + "\n"
    : "")
  + (worldsMissing.length
    ? "INCOMPLETE WORLD COPY: these world files could not be copied:\n"
      + worldsMissing.map((d) => `  ${d.rel}  (${d.code})\n`).join("") + "\n"
    : "")
  + "packs/                  -> copy back into the repo as packs/, then run\n"
  + "                           `npm run extract:packs` to fold the content into\n"
  + "                           src/packs/ YAML where git can see it.\n"
  + "world-air-bladder-dev/  -> copy back over foundry/data/Data/worlds/air-bladder-dev\n"
  + (VALIDATION
    ? `world-${VALIDATION}/`.padEnd(24) + `-> copy back over foundry/ghtest-data/Data/worlds/${VALIDATION}\n\n`
    : "\n")
  + "Stop Foundry before restoring anything: LevelDB holds a lock and a restore\n"
  + "under a running server produces a corrupt mix of both states.\n");

if (partial) {
  // Renamed so --list, the pruning and a person restoring "the newest one" all
  // see what it is. If the rename itself fails, README.txt still says so.
  let kept = dir;
  try {
    fs.renameSync(dir, `${dir}${PARTIAL}`);
    kept = `${dir}${PARTIAL}`;
  } catch { /* kept under its plain name; README.txt says PARTIAL */ }
  console.log(`snapshot ${path.relative(FOUNDRY, kept)} — ${mb(total)}`);
  const codes = new Set(packsMissing.map((d) => d.code));
  const hints = [
    (codes.has("EBUSY") || codes.has("EPERM") || codes.has("EACCES"))
      && "  EBUSY/EPERM/EACCES: something holds those files or denies reading them. Close what holds them and retry.",
    codes.has("ENOSPC") && `  ENOSPC: the disk under ${DEST} is full. Free space there and retry.`,
    codes.has("ENOENT")
      && "  ENOENT: files changed while they were copied (Foundry compacting a pack). Stop Foundry and retry.",
    [...codes].some((c) => /LINK|not a file/.test(c))
      && "  LINK / not a file: something in packs/ isn't a plain folder or file. Replace it with the real thing.",
  ].filter(Boolean);
  console.error(`\nPARTIAL SNAPSHOT — ${packsMissing.length} data file(s) under packs/ could not be copied (listed above`
    + " as MISSED packs/...). The snapshot is kept but proves nothing about those files, and no complete snapshot"
    + ` was pruned.${hints.length ? `\n\n${hints.join("\n")}` : ""}`);
  prune(true);
  process.exit(1);
}
console.log(`snapshot ${path.relative(FOUNDRY, dir)} — ${mb(total)}`);
prune();
