#!/usr/bin/env node
/**
 * What the pack-build guard decides, with nothing read or written to decide it.
 *
 *   node tools/pack-guard.mjs --self-test
 *
 * tools/packs.mjs does all the I/O: it reads `.pack-sync.json`, lists and
 * fingerprints packs/, takes the backups and prints every message. This file
 * holds the decisions and the fingerprint's canonical form. It doesn't import
 * node:fs, so importing it can't touch packs/ or the marker, and it runs
 * nothing unless it's run itself. That's why it exists: the guard used to be
 * top-level code in packs.mjs, whose mode defaults to `build`, so importing it
 * would have run a build, and every fix to it was proven by hand in a
 * throwaway clone (refactor survey 2026-12-14, TOOLS-10).
 *
 * It imports builtins and js-yaml and nothing else. A server installs
 * @foundryvtt/foundryvtt-cli alone, with --no-save, and js-yaml comes with it.
 *
 * The decision has two phases, in the order packs.mjs has always taken them:
 *
 *   1. Before anything under packs/ is read: comparableMarker (can the marker
 *      on disk be compared with at all?), then preDecide (build now, back up
 *      first, or fingerprint packs/).
 *   2. Only when preDecide says to fingerprint: postDecide. A pack that couldn't
 *      be read refuses before a pack that changed, and a pack that changed
 *      refuses before a pack with no baseline is backed up.
 *
 * `--force` skips both, and packs.mjs checks for it before the guard reads the
 * marker or packs/. The re-stamp after a run with no failures is packs.mjs's too,
 * and it parses the marker even under --force, so --force doesn't mend an
 * unparseable one.
 */

import crypto from "node:crypto";
import { createRequire } from "node:module";
import process from "node:process";
import { pathToFileURL } from "node:url";

// Required rather than imported, as packs.mjs always loaded it, so moving the
// fingerprint here doesn't change which of js-yaml's two builds parses the YAML.
const yaml = createRequire(import.meta.url)("js-yaml");

/* -------------------------------------------------------------------------- */
/*  The fingerprint                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The fingerprint's canonical form of one document.
 *
 * Hashing the extracted YAML TEXT was the first cut and it made the guard cry
 * wolf: Foundry fills schema defaults into a compendium document merely by
 * loading the world, so the extract that follows carries `_stats` blocks and
 * empty-string members the committed YAML omits, and the hash moves without a
 * single Warden keystroke. Twice on 2026-08-13 the guard named five packs and
 * every difference in them was default-filling — and a guard that fires on
 * nothing teaches the same reflex the mtime design did: reach for --force.
 * That reflex is what destroys the work this exists to protect.
 *
 * So the comparison is on MEANING, not bytes:
 *   - `_stats` goes entirely. Every member of it moves on any write, and
 *     modifiedTime moves on writes that changed nothing. Provenance is not this
 *     gate's job — `check:fields` holds compendiumSource/exportSource/ownership
 *     clean, straight from the YAML.
 *   - `_key` goes: it is derived from the id.
 *   - null, undefined and "" are dropped, because "absent" and "empty" is
 *     exactly the difference default-filling creates. This does NOT hide a
 *     Warden clearing a field: the repo side still holds the old text, so text
 *     against absent still differs. Only empty-against-empty collapses.
 *   - keys are sorted, so serialization order cannot register as change.
 */
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

/**
 * Foundry stores HTML with entities DECODED. The committed YAML carries them
 * encoded (`&#39;`, `&quot;`) because that is what the doc importers and the
 * ProseMirror serializer emit, so every journal page differs the moment a world
 * has loaded — same markup, different spelling of the same characters. Decoding
 * both sides makes them agree; it cannot mask an edit, because two different
 * texts stay different after decoding.
 */
const decodeEntities = (s) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, body) => {
  if (body[0] !== "#") return ENTITIES[body.toLowerCase()] ?? m;
  const code = body[1] === "x" || body[1] === "X"
    ? parseInt(body.slice(2), 16)
    : parseInt(body.slice(1), 10);
  return Number.isFinite(code) ? String.fromCodePoint(code) : m;
});

/**
 * Keys Foundry FILLS with a non-empty default the first time a world loads the
 * pack, which nothing in this system ever authors. Empty defaults (`image: {}`,
 * `system: {}`, `categories: []`) need no list — they collapse under the
 * empty-container rule below. Keep this list short and justified: dropping a key
 * blinds the guard to it, which is why `system` is NOT here (it is where every
 * Item and Actor keeps its content, and it is dropped only when empty).
 */
const FOUNDRY_FILLED = new Set(["video"]);

const canonicalDoc = (v) => {
  if (typeof v === "string") return decodeEntities(v);
  if (Array.isArray(v)) {
    const out = v.map(canonicalDoc);
    return out.length ? out : undefined;
  }
  if (v && typeof v === "object") {
    const out = {};
    for (const k of Object.keys(v).sort()) {
      if (k === "_stats" || k === "_key" || FOUNDRY_FILLED.has(k)) continue;
      const c = canonicalDoc(v[k]);
      if (c === null || c === undefined || c === "") continue;
      out[k] = c;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return v;
};

/**
 * One built pack's fingerprint, the hash `.pack-sync.json` keeps for it.
 * `docs` is what an extract of the pack wrote: each file's path under the pack,
 * mapped to its YAML text (fingerprintBuilt in packs.mjs does the extract).
 * @param {Map<string, string>} docs
 * @returns {string}
 */
export const packFingerprint = (docs) => {
  // Keyed by the document's own id, not the filename: `extract` renames files
  // to <Name>_<id>.yml, so a document renamed in the world would otherwise
  // register twice over - once as content, once as a path.
  const canon = [...docs.keys()].map((k) => {
    let doc = null;
    try { doc = yaml.load(docs.get(k)); } catch { /* unparseable: fall back to the text */ }
    return doc && typeof doc === "object"
      ? `${doc._id ?? k}::${JSON.stringify(canonicalDoc(doc))}`
      : `${k}::${docs.get(k)}`;
  }).sort();
  return crypto.createHash("sha256").update(canon.join("\n")).digest("hex");
};

/**
 * Marker format version. The fingerprint's meaning changed when normalization
 * landed, so an older marker's hashes are not comparable — and comparing them
 * anyway would report every pack as drifted, which is the false alarm this
 * change exists to end. A mismatch is treated as NO marker (comparableMarker).
 * Bump this on any change to canonicalDoc or packFingerprint. GOLDEN catches the
 * change (in a way the fixtures exercise), but not a missing bump: see GOLDEN.
 */
export const MARKER_FORMAT = 3;
// Under `format`: `doc` is the sha256 of canonicalDoc(GOLDEN_DOC) as JSON, `pack` is packFingerprint(GOLDEN_PACK).
// Change canonicalDoc or packFingerprint in a way the fixtures exercise and G2 or G3 goes red. G1 only checks that
// `format` is MARKER_FORMAT, so new hashes under the old number pass the self-test while every existing marker
// reads as drift. Bump MARKER_FORMAT and `format` FIRST, by hand, then record the new hashes.
const GOLDEN = {
  format: 3,
  doc: "ce58808018f075ab249b625d760107919a3c1ea9220bd5601519390cc5d2b5c1",
  pack: "42077ea04f1a7193ac2eb5e5e8e29a0859f7d23f1de0da42ad87df81aef15526",
};

/* -------------------------------------------------------------------------- */
/*  The decisions                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The baseline the marker on disk offers, if it offers one. `stored` is the
 * parsed `.pack-sync.json`, or null when there's none.
 *
 * A marker written before the fingerprint was normalized holds hashes of the
 * extracted TEXT, which are not comparable with these. Comparing anyway would
 * report every pack as drifted — the exact false alarm the normalization was
 * added to end — so an old marker is treated as no marker: back up if anything
 * is built, build, re-stamp. Costs one backup, once.
 *
 * `staleFormat` is the format of a marker that offers no baseline (1 for one
 * written before formats were numbered), so packs.mjs can say so. It isn't part
 * of preDecide because packs.mjs says it before it lists packs/.
 * @param {*} stored
 * @returns {{marker: object|null|undefined, staleFormat: number|null}}
 */
export const comparableMarker = (stored) => {
  const marker = stored && stored.__format === MARKER_FORMAT ? stored.packs : null;
  return { marker, staleFormat: stored && !marker ? (stored.__format ?? 1) : null };
};

/**
 * Phase one, before anything under packs/ is read.
 * @param {object} state
 * @param {object|null|undefined} state.marker  comparableMarker's baseline
 * @param {boolean} state.builtAny  whether packs/ holds any pack at all,
 *   declared or not
 * @returns {{outcome: "proceed"}|{outcome: "backup", label: string}|{outcome: "fingerprint"}}
 */
export const preDecide = ({ marker, builtAny }) => {
  // Nothing built at all (a fresh clone, CI) has nothing to lose and needs no
  // backup.
  if (!marker && !builtAny) return { outcome: "proceed" };
  // Something built and nothing to compare it with: a backup is the only
  // protection it has.
  if (!marker) return { outcome: "backup", label: "first-build" };
  return { outcome: "fingerprint" };
};

/**
 * Phase two, once fingerprintBuilt has read packs/ for a comparable marker.
 * @param {object} state
 * @param {object} state.marker  the baseline: pack name to fingerprint, as parsed
 * @param {object} state.hashes  every built pack fingerprintBuilt could read,
 *   declared or not: pack name to fingerprint
 * @param {{name: string, reason: string}[]} state.unreadable  the built packs it couldn't
 * @param {string[]} state.orphans  the pack folders in packs/ that system.json
 *   doesn't declare
 * @returns {{outcome: "refuse-unreadable", unreadable: {name: string, reason: string, orphan: boolean}[]}
 *   | {outcome: "refuse-drift", drifted: string[], orphanDrifted: string[]}
 *   | {outcome: "backup", label: string, unbaselined: string[], orphanUnbaselined: string[]}
 *   | {outcome: "proceed"}}
 */
export const postDecide = ({ marker, hashes, unreadable, orphans }) => {
  const isOrphan = (n) => orphans.includes(n);
  // Own keys only: the names are folder names, and `marker` is parsed JSON.
  const has = (o, n) => Object.hasOwn(o, n);
  // An unreadable pack is unknown, and unknown refuses (review #34 finding 19;
  // fingerprintBuilt in packs.mjs says why a lock is no protection on Linux and
  // macOS). It comes first, so nothing below can stand in for it.
  if (unreadable.length) {
    return { outcome: "refuse-unreadable", unreadable: unreadable.map((u) => ({ ...u, orphan: isOrphan(u.name) })) };
  }
  const now = Object.fromEntries(Object.entries(hashes).filter(([n]) => !isOrphan(n)));
  // Drift is judged on the declared packs and the undeclared ones together, so
  // one refusal names every pack at risk. A declared pack's refusal used to
  // exit first and hide an undeclared one's, and its advice (run
  // extract:packs) left the undeclared pack's edits behind.
  const drifted = Object.keys(now).filter((n) => has(marker, n) && marker[n] !== now[n]);
  // The undeclared packs the prune at the end of a build deletes, judged the
  // same way. An unreadable one has already refused. One that changed since
  // the last sync refuses here; one with no baseline is backed up below; one
  // that matches its baseline holds nothing the YAML lacks, and goes.
  const orphanDrifted = orphans.filter((n) => has(marker, n) && has(hashes, n) && marker[n] !== hashes[n]);
  if (drifted.length || orphanDrifted.length) return { outcome: "refuse-drift", drifted, orphanDrifted };
  // A pack that is built and readable but has no baseline of its own is as
  // unknown as a pack with no marker at all (review #34 finding 182). The
  // re-stamp records only the packs it could read, and a run that fails exits
  // before it, so a pack first built in that run has no entry either. The
  // drift test above skips such a pack, and the build used to recompile it
  // with no comparison and no backup.
  const unbaselined = Object.keys(now).filter((n) => !has(marker, n));
  const orphanUnbaselined = orphans.filter((n) => has(hashes, n) && !has(marker, n));
  if (unbaselined.length || orphanUnbaselined.length) {
    return { outcome: "backup", label: unbaselined.length ? "no-baseline" : "orphan", unbaselined, orphanUnbaselined };
  }
  return { outcome: "proceed" };
};

/* -------------------------------------------------------------------------- */
/*  The self-test                                                             */
/* -------------------------------------------------------------------------- */

// GOLDEN_DOC carries everything canonicalDoc drops (`_stats`, `_key`, Foundry's
// `video`, empties of every kind, an empty flag scope beside a full one) and
// decodes (named, decimal and hex entities, &apos;, a hex no-break space, and two
// it doesn't know), and what it keeps as it is (an image path, a flag). GOLDEN_PACK
// carries a document keyed by its id, one keyed by its file name, one that won't
// parse and one that isn't a mapping.
const GOLDEN_DOC = {
  name: "Rope &amp; Grapnel",
  _id: "g0ldenF1xture001",
  _key: "!items!g0ldenF1xture001",
  _stats: { coreVersion: "14.371", modifiedTime: 1765800000000 },
  type: "item",
  img: "icons/sundries/rope.webp",
  folder: null,
  sort: 0,
  flags: { "air-bladder": { grantSource: "kit" }, empty: {} },
  video: { src: "filled-in-by-foundry.webm" },
  system: {
    description: "<p>It&#39;s &quot;50&nbsp;ft&quot; &lt;tarred&gt; &AMP; &#x27;knotted&#X27; &hellip; &#128512; &apos;n&rsquo; &#xA0;</p>",
    bulky: false,
    slots: 1,
    tags: ["climbing", "", null],
    notes: [],
    empty: { deeper: { deepest: "" } },
  },
  effects: [],
  ownership: { default: 0 },
};
const GOLDEN_PACK = new Map([
  ["Lantern_g0ldenF1xture002.yml", "_id: g0ldenF1xture002\nname: Lantern\n_stats:\n  modifiedTime: 1765800000000\n"
    + "system:\n  description: <p>Lit &amp; shuttered</p>\n  uses: 0\nvideo:\n  loop: true\nwhen: 2026-01-01\n"],
  ["No_id.yml", "name: Chalk\nsystem:\n  description: ''\n"],
  ["Broken.yml", "name: [unclosed\n"],
  ["Folder/Scalar.yml", "just a string\n"],
]);

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const [A, B, C] = ["a", "b", "c"].map((ch) => ch.repeat(64));
// fingerprintBuilt's hashes have no prototype, so these don't either.
const hashesOf = (o) => Object.assign(Object.create(null), o);
const post = (over) => ({
  marker: { armor: A, weapons: B }, hashes: hashesOf({ armor: A, weapons: B }), unreadable: [], orphans: [], ...over,
});
const doc = () => ({ _id: "x1", name: "Rope", system: { description: "<p>It's 50 ft</p>", slots: 1 } });
const canon = (g, d) => JSON.stringify(g.canonicalDoc(d));
const differ = ([a, b]) => a !== b;
const agree = ([a, b]) => a === b;

/**
 * Every case: an id, what it holds, how to run it on a guard `g`, and what it
 * must return. Wherever a real build can show a case, its outcome is the one a
 * real build gave in a throwaway clone (2026-12-15), not a reading of the code.
 * Two weren't staged: Q18 (a declared pack called `constructor`) and Q20 (a
 * folder that vanishes mid-run). The G and K cases are the fingerprint alone.
 */
const CASES = [
  ["C1", "no marker file: no baseline, nothing to say", (g) => g.comparableMarker(null),
    (r) => r.marker === null && r.staleFormat === null],
  ["C2", "a marker of this format is the baseline", (g) => g.comparableMarker({ __format: g.MARKER_FORMAT, packs: { armor: A } }),
    (r) => same(r.marker, { armor: A }) && r.staleFormat === null],
  ["C3", "a format 2 marker is no baseline, and says it's format 2", (g) => g.comparableMarker({ __format: 2, packs: { armor: A } }),
    (r) => !r.marker && r.staleFormat === 2],
  ["C4", "a marker with no format is format 1", (g) => g.comparableMarker({ packs: { armor: A } }),
    (r) => !r.marker && r.staleFormat === 1],
  ["C5", "a marker of this format with no packs in it is no baseline, and says its format",
    (g) => g.comparableMarker({ __format: g.MARKER_FORMAT }), (r, g) => !r.marker && r.staleFormat === g.MARKER_FORMAT],

  ["P1", "no baseline and nothing built: build, no backup", (g) => g.preDecide({ marker: null, builtAny: false }),
    (r) => same(r, { outcome: "proceed" })],
  ["P2", "no baseline and something built: back up first, labelled first-build", (g) => g.preDecide({ marker: null, builtAny: true }),
    (r) => same(r, { outcome: "backup", label: "first-build" })],
  ["P3", "a baseline: fingerprint packs/", (g) => g.preDecide({ marker: { armor: A }, builtAny: true }),
    (r) => same(r, { outcome: "fingerprint" })],
  ["P4", "a baseline and nothing built: fingerprint all the same", (g) => g.preDecide({ marker: { armor: A }, builtAny: false }),
    (r) => same(r, { outcome: "fingerprint" })],
  ["P5", "an empty baseline is still a baseline", (g) => g.preDecide({ marker: {}, builtAny: true }),
    (r) => same(r, { outcome: "fingerprint" })],
  ["P6", "this format with no packs in it, and something built: back up like no marker",
    (g) => g.preDecide({ marker: g.comparableMarker({ __format: g.MARKER_FORMAT }).marker, builtAny: true }),
    (r) => same(r, { outcome: "backup", label: "first-build" })],

  ["Q1", "nothing changed: build", (g) => g.postDecide(post()), (r) => same(r, { outcome: "proceed" })],
  ["Q2", "a declared pack it couldn't read refuses", (g) => g.postDecide(post({
    hashes: hashesOf({ weapons: B }), unreadable: [{ name: "armor", reason: "locked" }],
  })), (r) => same(r, { outcome: "refuse-unreadable", unreadable: [{ name: "armor", reason: "locked", orphan: false }] })],
  ["Q3", "an undeclared pack it couldn't read refuses, marked undeclared", (g) => g.postDecide(post({
    orphans: ["stray"], unreadable: [{ name: "stray", reason: "empty" }],
  })), (r) => same(r, { outcome: "refuse-unreadable", unreadable: [{ name: "stray", reason: "empty", orphan: true }] })],
  ["Q4", "a declared and an undeclared pack it couldn't read: one refusal, each marked", (g) => g.postDecide(post({
    hashes: hashesOf({ weapons: B }), orphans: ["stray"],
    unreadable: [{ name: "armor", reason: "locked" }, { name: "stray", reason: "empty" }],
  })), (r) => same(r, { outcome: "refuse-unreadable", unreadable: [
    { name: "armor", reason: "locked", orphan: false }, { name: "stray", reason: "empty", orphan: true }] })],
  ["Q5", "unreadable refuses before drift", (g) => g.postDecide(post({
    hashes: hashesOf({ armor: C }), unreadable: [{ name: "weapons", reason: "locked" }],
  })), (r) => r.outcome === "refuse-unreadable"],
  ["Q6", "a declared pack that changed refuses", (g) => g.postDecide(post({ hashes: hashesOf({ armor: C, weapons: B }) })),
    (r) => same(r, { outcome: "refuse-drift", drifted: ["armor"], orphanDrifted: [] })],
  ["Q7", "an undeclared pack that changed refuses, as undeclared", (g) => g.postDecide(post({
    marker: { armor: A, weapons: B, trinkets: C }, hashes: hashesOf({ armor: A, weapons: B, trinkets: A }), orphans: ["trinkets"],
  })), (r) => same(r, { outcome: "refuse-drift", drifted: [], orphanDrifted: ["trinkets"] })],
  ["Q8", "one refusal names a declared and an undeclared pack that changed", (g) => g.postDecide(post({
    marker: { armor: A, weapons: B, trinkets: C }, hashes: hashesOf({ armor: C, weapons: B, trinkets: A }), orphans: ["trinkets"],
  })), (r) => same(r, { outcome: "refuse-drift", drifted: ["armor"], orphanDrifted: ["trinkets"] })],
  ["Q9", "drift refuses before a missing baseline backs up", (g) => g.postDecide(post({
    marker: { armor: A }, hashes: hashesOf({ armor: C, weapons: B }),
  })), (r) => same(r, { outcome: "refuse-drift", drifted: ["armor"], orphanDrifted: [] })],
  ["Q10", "a built declared pack with no baseline backs up, labelled no-baseline", (g) => g.postDecide(post({
    marker: { weapons: B },
  })), (r) => same(r, { outcome: "backup", label: "no-baseline", unbaselined: ["armor"], orphanUnbaselined: [] })],
  ["Q11", "an undeclared pack with no baseline backs up, labelled orphan", (g) => g.postDecide(post({
    hashes: hashesOf({ armor: A, weapons: B, trinkets: C }), orphans: ["trinkets"],
  })), (r) => same(r, { outcome: "backup", label: "orphan", unbaselined: [], orphanUnbaselined: ["trinkets"] })],
  ["Q12", "declared and undeclared packs with no baseline: one backup, labelled no-baseline", (g) => g.postDecide(post({
    marker: { weapons: B }, hashes: hashesOf({ armor: A, weapons: B, trinkets: C }), orphans: ["trinkets"],
  })), (r) => same(r, { outcome: "backup", label: "no-baseline", unbaselined: ["armor"], orphanUnbaselined: ["trinkets"] })],
  ["Q13", "an undeclared pack that matches its baseline goes, with no backup", (g) => g.postDecide(post({
    marker: { armor: A, weapons: B, trinkets: C }, hashes: hashesOf({ armor: A, weapons: B, trinkets: C }), orphans: ["trinkets"],
  })), (r) => same(r, { outcome: "proceed" })],
  ["Q14", "a baseline for a pack that isn't built is neither drift nor missing", (g) => g.postDecide(post({
    marker: { armor: A, weapons: B, ghost: C },
  })), (r) => same(r, { outcome: "proceed" })],
  ["Q15", "a baseline and nothing built: build, no backup", (g) => g.postDecide(post({ hashes: hashesOf({}) })),
    (r) => same(r, { outcome: "proceed" })],
  ["Q16", "an empty string is a baseline, and it differs", (g) => g.postDecide(post({ marker: { armor: "", weapons: B } })),
    (r) => same(r, { outcome: "refuse-drift", drifted: ["armor"], orphanDrifted: [] })],
  ["Q17", "an undeclared `constructor` with no baseline backs up, never drift", (g) => g.postDecide(post({
    hashes: hashesOf({ armor: A, weapons: B, constructor: C }), orphans: ["constructor"],
  })), (r) => same(r, { outcome: "backup", label: "orphan", unbaselined: [], orphanUnbaselined: ["constructor"] })],
  ["Q18", "a declared `constructor` with no baseline backs up, never drift", (g) => g.postDecide(post({
    marker: JSON.parse("{}"), hashes: hashesOf({ constructor: C }),
  })), (r) => same(r, { outcome: "backup", label: "no-baseline", unbaselined: ["constructor"], orphanUnbaselined: [] })],
  ["Q19", "a `__proto__` folder is judged on its own baseline", (g) => g.postDecide(post({
    marker: JSON.parse(`{"armor":"${A}","weapons":"${B}","__proto__":"${C}"}`),
    hashes: hashesOf(JSON.parse(`{"armor":"${A}","weapons":"${B}","__proto__":"${A}"}`)), orphans: ["__proto__"],
  })), (r) => same(r, { outcome: "refuse-drift", drifted: [], orphanDrifted: ["__proto__"] })],
  ["Q20", "undeclared packs gone between the listing and the fingerprint are neither drift nor missing",
    (g) => g.postDecide(post({ marker: { armor: A, weapons: B, trinkets: C }, orphans: ["trinkets", "stray"] })),
    (r) => same(r, { outcome: "proceed" })],
  ["Q21", "unreadable refuses before a missing baseline backs up", (g) => g.postDecide(post({
    marker: { armor: A }, hashes: hashesOf({ weapons: B }), unreadable: [{ name: "armor", reason: "locked" }],
  })), (r) => same(r, { outcome: "refuse-unreadable", unreadable: [{ name: "armor", reason: "locked", orphan: false }] })],
  ["Q22", "an undeclared pack that changed refuses before a missing baseline backs up", (g) => g.postDecide(post({
    marker: { armor: A, trinkets: C }, hashes: hashesOf({ armor: A, weapons: B, trinkets: A }), orphans: ["trinkets"],
  })), (r) => same(r, { outcome: "refuse-drift", drifted: [], orphanDrifted: ["trinkets"] })],

  ["G1", "GOLDEN was taken under this MARKER_FORMAT", (g) => g.MARKER_FORMAT, (r) => r === GOLDEN.format],
  ["G2", "canonicalDoc(GOLDEN_DOC) still hashes to GOLDEN.doc", (g) => sha256(JSON.stringify(g.canonicalDoc(GOLDEN_DOC))),
    (r) => r === GOLDEN.doc],
  ["G3", "packFingerprint(GOLDEN_PACK) is still GOLDEN.pack", (g) => g.packFingerprint(GOLDEN_PACK), (r) => r === GOLDEN.pack],

  ["K1", "key order doesn't count", (g) => [canon(g, doc()),
    canon(g, { system: { slots: 1, description: "<p>It's 50 ft</p>" }, name: "Rope", _id: "x1" })], agree],
  ["K2", "`_stats`, `_key` and Foundry's `video` don't count", (g) => [canon(g, doc()),
    canon(g, { ...doc(), _stats: { modifiedTime: 1 }, _key: "!items!x1", video: { loop: true } })], agree],
  ["K3", "empty and absent are the same: \"\", null, {} and []", (g) => [canon(g, doc()),
    canon(g, { ...doc(), img: "", folder: null, flags: {}, effects: [] })], agree],
  ["K4", "an entity and the character it spells are the same", (g) => [canon(g, doc()),
    canon(g, { ...doc(), system: { description: "<p>It&#39;s 50 ft</p>", slots: 1 } })], agree],
  ["K5", "an edited name counts", (g) => [canon(g, doc()), canon(g, { ...doc(), name: "Rope EDITED" })], differ],
  ["K6", "a cleared field counts: text against absent", (g) => [canon(g, doc()),
    canon(g, { ...doc(), system: { slots: 1 } })], differ],
  ["K7", "`system` is compared: an edited description counts", (g) => [canon(g, doc()),
    canon(g, { ...doc(), system: { description: "<p>It's 60 ft</p>", slots: 1 } })], differ],
];

/**
 * The negative controls. Each defeats one thing in the self-test's OWN copy of
 * the guard (built from this file's functions by `instantiate`), never in the
 * guard packs.mjs runs, and names the cases that must go red. A control whose
 * text no longer occurs exactly once fails, rather than passing on nothing.
 */
const CONTROLS = [
  { what: "the format check", fn: "comparableMarker", find: "stored.__format === MARKER_FORMAT", replace: "true", red: ["C3"] },
  { what: "saying a marker's format", fn: "comparableMarker", find: "stored && !marker ?", replace: "false ?", red: ["C3", "C5"] },
  { what: "format 1 for a marker with none", fn: "comparableMarker", find: "?? 1", replace: "?? 2", red: ["C4"] },
  { what: "no backup when nothing is built", fn: "preDecide", find: "!marker && !builtAny", replace: "false", red: ["P1"] },
  { what: "the backup with no marker", fn: "preDecide", find: "outcome: \"backup\"", replace: "outcome: \"proceed\"", red: ["P2", "P6"] },
  { what: "the first-build label", fn: "preDecide", find: "\"first-build\"", replace: "\"no-baseline\"", red: ["P2"] },
  { what: "fingerprinting against a baseline", fn: "preDecide", find: "outcome: \"fingerprint\"", replace: "outcome: \"proceed\"",
    red: ["P3", "P4", "P5"] },
  { what: "the unreadable refusal (review #34 finding 19)", fn: "postDecide", find: "if (unreadable.length)", replace: "if (false)",
    red: ["Q2", "Q3", "Q4", "Q5", "Q21"] },
  { what: "marking an unreadable pack undeclared", fn: "postDecide", find: "orphan: isOrphan(u.name)", replace: "orphan: false",
    red: ["Q3", "Q4"] },
  { what: "keeping undeclared packs out of the declared", fn: "postDecide", find: "filter(([n]) => !isOrphan(n))",
    replace: "filter(() => true)", red: ["Q7", "Q11"] },
  { what: "declared drift", fn: "postDecide", find: "has(marker, n) && marker[n] !== now[n]", replace: "false", red: ["Q6", "Q8", "Q9"] },
  { what: "own keys only", fn: "postDecide", find: "Object.hasOwn(o, n)", replace: "n in o", red: ["Q17", "Q18"] },
  { what: "judging declared drift on own keys (the old truthiness test)", fn: "postDecide",
    find: "has(marker, n) && marker[n] !== now[n]", replace: "marker[n] && marker[n] !== now[n]", red: ["Q16", "Q18"] },
  { what: "undeclared drift", fn: "postDecide", find: "has(marker, n) && has(hashes, n) && marker[n] !== hashes[n]", replace: "false",
    red: ["Q7", "Q8", "Q19"] },
  { what: "needing a fingerprint for undeclared drift", fn: "postDecide", find: "has(marker, n) && has(hashes, n) &&",
    replace: "has(marker, n) &&", red: ["Q20"] },
  { what: "the drift refusal", fn: "postDecide", find: "drifted.length || orphanDrifted.length", replace: "false",
    red: ["Q6", "Q7", "Q9", "Q16", "Q22"] },
  { what: "the backup for no baseline (review #34 finding 182)", fn: "postDecide", find: "(n) => !has(marker, n)", replace: "() => false",
    red: ["Q10", "Q12", "Q18"] },
  { what: "the backup for an undeclared pack with no baseline", fn: "postDecide", find: "has(hashes, n) && !has(marker, n)",
    replace: "false", red: ["Q11", "Q17"] },
  { what: "needing a fingerprint for an undeclared pack's backup", fn: "postDecide", find: "has(hashes, n) && !has(marker, n)",
    replace: "!has(marker, n)", red: ["Q20"] },
  { what: "the orphan label", fn: "postDecide", find: "\"no-baseline\" : \"orphan\"", replace: "\"no-baseline\" : \"no-baseline\"",
    red: ["Q11", "Q17"] },
  { what: "dropping `_stats`", fn: "canonicalDoc", find: "k === \"_stats\" || ", replace: "", red: ["K2", "G2"] },
  { what: "dropping `_key`", fn: "canonicalDoc", find: "k === \"_key\" || ", replace: "", red: ["K2", "G2"] },
  { what: "dropping what Foundry fills", fn: "canonicalDoc", find: " || FOUNDRY_FILLED.has(k)", replace: "", red: ["K2", "G2"] },
  { what: "decoding entities", fn: "canonicalDoc", find: "return decodeEntities(v);", replace: "return v;", red: ["K4", "G2"] },
  { what: "decoding numbered entities", fn: "decodeEntities", find: "String.fromCodePoint(code)", replace: "m", red: ["K4", "G2"] },
  { what: "dropping empty values", fn: "canonicalDoc", find: "c === null || c === undefined || c === \"\"", replace: "c === undefined",
    red: ["K3", "G2"] },
  { what: "dropping empty arrays", fn: "canonicalDoc", find: "return out.length ? out : undefined;", replace: "return out;",
    red: ["K3", "G2"] },
  { what: "dropping empty objects", fn: "canonicalDoc", find: "return Object.keys(out).length ? out : undefined;",
    replace: "return out;", red: ["K3", "G2"] },
  { what: "sorting keys", fn: "canonicalDoc", find: "Object.keys(v).sort()", replace: "Object.keys(v)", red: ["K1", "G2"] },
  { what: "keeping text (a cleared field would vanish)", fn: "canonicalDoc", find: "c === \"\"", replace: "typeof c === \"string\"",
    red: ["K5", "K6", "G2"] },
  { what: "comparing `system`", consts: { FOUNDRY_FILLED: new Set(["video", "system"]) }, red: ["K6", "K7", "G2"] },
  { what: "keying a document by its id", fn: "packFingerprint", find: "doc._id ?? k", replace: "k", red: ["G3"] },
  { what: "hashing what won't parse as its text", fn: "packFingerprint", find: "`${k}::${docs.get(k)}`", replace: "`${k}`",
    red: ["G3"] },
  { what: "sorting a pack's documents", fn: "packFingerprint", find: "}).sort();", replace: "});", red: ["G3"] },
  { what: "the line between documents", fn: "packFingerprint", find: "canon.join(\"\\n\")", replace: "canon.join(\"\")", red: ["G3"] },
  { what: "moving MARKER_FORMAT without GOLDEN", consts: { MARKER_FORMAT: MARKER_FORMAT + 1 }, red: ["G1"] },
];

/**
 * The self-test's own copy of the guard: every function rebuilt from its source
 * here, with at most one text replaced or one constant swapped. Nothing it
 * builds is reachable from packs.mjs.
 */
const instantiate = ({ fn = null, find = null, replace = null, consts = {} } = {}) => {
  const env = { ENTITIES, FOUNDRY_FILLED, MARKER_FORMAT, crypto, yaml, ...consts };
  const sources = { decodeEntities, canonicalDoc, packFingerprint, comparableMarker, preDecide, postDecide };
  if (fn && !Object.hasOwn(sources, fn)) throw new Error(`no function called ${fn}`);
  const body = Object.entries(sources).map(([name, f]) => {
    let src = f.toString();
    if (name === fn) {
      const parts = src.split(find);
      if (parts.length !== 2) throw new Error(`${JSON.stringify(find)} occurs ${parts.length - 1} times in ${name}, not once`);
      src = parts.join(replace);
    }
    return `const ${name} = ${src};`;
  }).join("\n");
  const made = new Function(...Object.keys(env), `"use strict";\n${body}\nreturn { ${Object.keys(sources).join(", ")} };`)(
    ...Object.values(env));
  return { ...made, MARKER_FORMAT: env.MARKER_FORMAT };
};

const selfTest = () => {
  let bad = 0;
  const report = (ok, text, why) => {
    if (!ok) bad++;
    console.log(`  ${ok ? "ok  " : "FAIL"}  ${text}`);
    if (!ok && why) console.log(`        ${why}`);
  };
  const attempt = (g, run, want) => {
    try {
      const r = run(g);
      return { ok: want(r, g), got: JSON.stringify(r) };
    } catch (err) {
      return { ok: false, got: `it threw: ${err.message}` };
    }
  };
  const red = (g) => CASES.filter(([, , run, want]) => !attempt(g, run, want).ok).map(([id]) => id);

  console.log("  every case, on the guard packs.mjs runs:");
  const real = { comparableMarker, preDecide, postDecide, canonicalDoc, packFingerprint, MARKER_FORMAT };
  for (const [id, label, run, want] of CASES) {
    const { ok, got } = attempt(real, run, want);
    report(ok, `${id.padEnd(3)}  ${label}`, `got ${got}`);
  }

  console.log("\n  every control, on the self-test's own copy with one thing defeated:");
  let copyRed;
  try {
    copyRed = red(instantiate());
  } catch (err) {
    report(false, "the copy builds", err.message);
    return false;
  }
  report(copyRed.length === 0, "the copy, with nothing defeated, passes every case", `red on ${copyRed.join(", ")}`);
  for (const c of CONTROLS) {
    let got;
    try {
      got = red(instantiate(c));
    } catch (err) {
      report(false, `${c.what}: this control no longer applies`, err.message);
      continue;
    }
    const missed = c.red.filter((id) => !got.includes(id));
    report(missed.length === 0, `${c.what}, defeated: red on ${got.join(", ") || "nothing"}`, `wanted red on ${missed.join(", ")}`);
  }
  return bad === 0;
};

// The repo's run-as-main test (see tools/i18n/baseline.mjs for why it's
// pathToFileURL). argv[1] is checked first: under `node -e` there is none, and
// importing this file must never throw.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv.includes("--self-test")) {
    console.error("Usage: node tools/pack-guard.mjs --self-test");
    process.exit(1);
  }
  console.log("pack-guard self test: every case must hold, and every control must turn its cases red\n");
  const ok = selfTest();
  console.log(`\n${ok ? "self test passed" : "SELF TEST FAILED"}`);
  process.exit(ok ? 0 : 1);
}
