#!/usr/bin/env node
/**
 * The manifest keys that fail SILENTLY, and so need a gate rather than a reader.
 *
 * `styles` is the one that motivated this. Until 2026-07-30 it was declared as
 * `["css/cairn.css"]`, the pre-v13 string form; at 14.365 the schema is
 * `ArrayField(SchemaField({layer, src}))` (common/packages/base-package.mjs:353-356)
 * and the string form survives only through `BasePackage._migrateStyles`
 * (:642-654), which is marked `@deprecated` since v13 and emits **no**
 * `logCompatibilityWarning`. So nothing anywhere — console, Setup, `dev:smoke` —
 * reports it, and the day the shim is retired every sheet renders unstyled for
 * anyone who installed the zip. There is no symptom to notice in advance, which
 * is exactly what makes it a gate's job.
 *
 * The declared form also exposes `layer`, the manifest-level control over where
 * system CSS sits among core's cascade layers — worth knowing about in a repo
 * that records `!important` as load-bearing because of `@layer system`
 * (docs/theming.md).
 *
 * Checks, all offline:
 *   1. `styles` and `esmodules` use the current declared shape, and every file
 *      they name exists.
 *   2. `readme`, `bugs` and `changelog` are present and absolute. Where each one
 *      actually surfaces in the shipped 14.365 client is narrower than it looks —
 *      see the note below — but they are free, and they are what a package
 *      listing and third-party installers read.
 *   3. Nothing in `packs` points at a `path` that is missing from `src/packs/`,
 *      which is the source of truth (`packs/` is generated and gitignored).
 *   4. Every declared pack is named by exactly one `packFolders` entry, and
 *      every name those entries use is a real pack. Added 2026-08-19 (review
 *      #16): `macros` shipped unfiled and sat loose at the root of the
 *      Compendium sidebar for ten days, because nothing looks at that key.
 *   5. Every `languages[]` entry names a file that exists, and every interface
 *      file in `lang/` is declared. Added 2026-08-07 (review #10): this was the
 *      one manifest key a contributor's PR routinely touches and the only
 *      file-naming key nothing checked.
 *   6. Every `var(--ab-*)` in the stylesheets `styles` declares names a token
 *      the `:root` palette declares, and every `--ab-*` declared anywhere else
 *      (the dark block, an override) is a palette token too, bar the scoped
 *      families SCOPED_TOKENS lists. Added 2026-12-15 (refactor survey CSS-8):
 *      a misspelt token fails as silently as a misspelt `styles` key. It runs
 *      its own self-test on planted CSS first.
 *
 * WHERE THESE KEYS ACTUALLY RENDER, measured against the shipped client rather
 * than assumed — because the obvious claim ("Setup's system card shows them") is
 * wrong for a SYSTEM:
 *   - `changelog` → the compatibility checker, for any package
 *     (templates/setup/compatibility-checker/category.hbs:10-14). Real, and it is
 *     the surface a GM sees when upgrading Foundry.
 *   - `readme`/`bugs` → in-client, ONLY Module Management
 *     (templates/sidebar/apps/module-management.hbs:45-49), which does not list
 *     systems. Their value here is the website listing and external tooling.
 *   - `media` → not read by the client at all; it supplies cover art and
 *     screenshots for a package-directory listing. Deliberately NOT declared:
 *     this system is installed by manifest URL and has no directory listing, and
 *     the obvious cover image is the all-rights-reserved logo, whose bespoke
 *     grant is not mine to extend. Add it with the listing, not before.
 *
 * Usage: npm run check:manifest [path/to/system.json]
 *   The optional path is how this gets negative-controlled: run it against
 *   `git show <ref>:system.json` and it must fail.
 */
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MANIFEST = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, "system.json");

let failed = false;
const ok = (m) => console.log(`  ok    ${m}`);
const fail = (m) => { console.error(`  FAIL  ${m}`); failed = true; };

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));

console.log(`\nsystem.json shape (${MANIFEST === join(ROOT, "system.json") ? "system.json" : MANIFEST})`);

/* 1. Declared shapes, and the files they name ------------------------------- */

const styles = manifest.styles ?? [];
const stringForm = styles.filter((s) => typeof s === "string");
if (stringForm.length) {
  fail(`styles uses the v13-deprecated STRING form (${JSON.stringify(stringForm)}). `
    + `Write it as [{"src": "..."}] — the shim that accepts strings emits no warning, `
    + `so when it is retired the CSS is simply never injected.`);
} else if (!styles.length) {
  fail("no styles declared — css/cairn.css would never be injected");
} else if (styles.some((s) => typeof s?.src !== "string" || !s.src)) {
  fail(`every styles entry needs a non-empty "src": ${JSON.stringify(styles)}`);
} else {
  ok(`styles uses the declared form (${styles.map((s) => s.src).join(", ")})`);
}

for (const src of styles.map((s) => (typeof s === "string" ? s : s?.src)).filter(Boolean)) {
  if (existsSync(join(ROOT, src))) ok(`styles: ${src} exists`);
  else fail(`styles names "${src}", which does not exist`);
}

for (const src of manifest.esmodules ?? []) {
  if (existsSync(join(ROOT, src))) ok(`esmodules: ${src} exists`);
  else fail(`esmodules names "${src}", which does not exist`);
}

/* 2. The optional link keys ------------------------------------------------- */

for (const key of ["readme", "bugs", "changelog"]) {
  const v = manifest[key];
  if (!v) fail(`no "${key}" declared — see the note in this file for where each one surfaces`);
  else if (!/^https:\/\/\S+$/.test(v)) fail(`"${key}" is not an absolute https URL: ${JSON.stringify(v)}`);
  else ok(`${key}: ${v}`);
}

/* 3. Pack declarations vs the source of truth ------------------------------- */

// `packs/` is generated LevelDB and gitignored, so a declaration is only real if
// the YAML it is built from is there.
let packsChecked = 0;
for (const pack of manifest.packs ?? []) {
  const yaml = join(ROOT, "src", "packs", pack.name);
  if (existsSync(yaml)) packsChecked++;
  else fail(`pack "${pack.name}" is declared but src/packs/${pack.name}/ does not exist`);
}
// 30 since 2026-08-21: backgrounds-custom made it 23 (2026-08-04, c56d1b95),
// the macros pack 24 (2026-08-08, a2b15d1c) — the floor sat at 22 through
// both (review #13) — then spellbooks-glog 25, tables-glog + journals-glog
// 27 (2026-08-09), journals-2e + journals-docs 29 (2026-08-10), and
// journals-vald 30 (2026-08-21), and DOWN to 29 when more-spellbooks left the
// repo (2026-09-14, 1c566f02) — that commit did not carry this line, so the
// gate was red at HEAD for a day and nobody ran it. A floor is a "this check
// is matching nothing" tripwire, so it must MOVE with the count or it slowly
// stops being one; a floor above the count is worse, a gate that always fails
// and is always skipped.
const EXPECTED_PACKS = 29;
if (packsChecked < EXPECTED_PACKS) {
  fail(`only ${packsChecked} pack source dirs found, expected at least ${EXPECTED_PACKS} — `
    + "this check is matching nothing rather than passing");
} else {
  ok(`all ${packsChecked} declared packs have sources in src/packs/`);
}

// THE OTHER DIRECTION, for the same reason check:fields walks htmlFields both
// ways and this file already walks packFolders and languages both ways. Asking
// only "does every declaration have sources" leaves the opposite failure
// completely silent: a compendium authored as src/packs/<name>/*.yml whose
// system.json entry was forgotten is never compiled (tools/packs.mjs builds
// from the manifest list alone), is actively PRUNED from the built output as
// "not in system.json", ships in no release, and is reported by nothing. Worse,
// check:refs walks src/packs directly and would count it, so two totals that
// look identical would be measuring different sets.
//
// Both of this file's other one-directional checks were closed after they bit —
// packFolders when the macros pack sat unfiled for ten days, languages at
// review #10. This was the last member of that set.
const declaredPackNames = new Set((manifest.packs ?? []).map((p) => p.name));
const packSrc = join(ROOT, "src", "packs");
const onDiskPacks = existsSync(packSrc)
  ? readdirSync(packSrc, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  : [];
const undeclaredPacks = onDiskPacks.filter((name) => !declaredPackNames.has(name));
if (undeclaredPacks.length) {
  fail(`src/packs/ holds ${undeclaredPacks.join(", ")}, which system.json declares in no pack entry — `
    + "an undeclared pack is never built, never shipped, and reported by nothing else");
} else {
  ok(`all ${onDiskPacks.length} pack source dirs are declared in system.json`);
}

// Warden-facing packs are hidden from players (review #13 fix #6): every
// warden-* pack plus the macros pack must carry the ownership block, or the
// next Warden pack added ships player-visible by default (base-package.mjs
// :120 defaults PLAYER to OBSERVER). Keyed on the pack NAME, not the label —
// labels are i18n keys, and a gate keyed on display text goes blind the day
// the text moves into lang/. Hiding is sidebar-only: a NONE pack still serves
// reads, verified live 2026-08-09 (Alice's client indexed, fetched and rolled
// the warden-npcs name table with ownership NONE in force), so generation's
// reads into warden-npcs/warden-monsters are unaffected.
const isWardenPack = (p) => /^warden-/.test(p.name) || p.name === "macros";
for (const pack of (manifest.packs ?? []).filter(isWardenPack)) {
  if (pack.ownership?.PLAYER === "NONE" && pack.ownership?.TRUSTED === "NONE") {
    ok(`Warden pack "${pack.name}" is hidden from players`);
  } else {
    fail(`Warden pack "${pack.name}" (label "${pack.label}") lacks ownership PLAYER/TRUSTED: NONE`);
  }
}

/* 4. packFolders coverage --------------------------------------------------- */

// A pack no `packFolders` entry names is never filed ANYWHERE — not in a world
// that already exists, not in a fresh one — and it sits loose at the root of the
// Compendium sidebar under every folder. Nothing logs it and nothing errors; it
// just looks like an oversight in a place nobody diffs, which is how the macros
// pack sat at the root from the day it shipped (2026-08-08) until review #16
// found it ten days later.
//
// The mechanism was measured against 14.365 rather than reasoned about, because
// it decides whether the fix needs a world migration and the plausible reading
// says it does. `World#updateActivePacks` runs the folder sync whenever a pack
// is newly DEFINED (dist/packages/world.mjs), `db.disconnect()` does
// `packs.clear()` (dist/database/database.mjs) and a fresh server process starts
// with that Map empty — so the sync runs on EVERY world launch. What it will not
// do is MOVE anything: the per-pack line is `if (!("folder" in r)) r.folder =
// folderId`, so a record that already carries a folder — a Warden's drag, or an
// earlier sync — keeps it forever. Filing a pack that has NEVER had one therefore
// lands by manifest alone, confirmed on the dev world 2026-08-19: declare the
// folder, restart, and macros is inside it with no migration code. Re-foldering a
// pack that has one is the open upstream request foundryvtt/foundryvtt#9309.
//
// Checked in both directions, for the reason check:fields walks htmlFields both
// ways: the same sync skips a name it cannot resolve (`if (!db.packs.has(id))
// continue`), so a typo here reads as a filed pack and files nothing there.

const filed = new Map();
const walkFolders = (folders, trail = []) => {
  for (const f of folders ?? []) {
    const here = [...trail, f?.name ?? "(unnamed)"];
    const label = here.join(" / ");
    for (const name of f?.packs ?? []) {
      if (filed.has(name)) {
        fail(`pack "${name}" is named by two packFolders entries ("${filed.get(name)}" and "${label}") — `
          + "the sync files it under whichever it reaches last");
      } else filed.set(name, label);
      if (!declaredPackNames.has(name)) {
        fail(`packFolders entry "${label}" names "${name}", which is not a declared pack — `
          + "the folder sync skips a name it cannot resolve, so this line files nothing");
      }
    }
    walkFolders(f?.folders, here);
  }
};

const packFolders = manifest.packFolders ?? [];
if (!packFolders.length) {
  fail("no packFolders declared — every pack would sit loose at the root of the Compendium sidebar");
} else {
  walkFolders(packFolders);
  const unfiled = [...declaredPackNames].filter((n) => !filed.has(n));
  unfiled.length === 0
    ? ok(`all ${declaredPackNames.size} packs are filed, across ${packFolders.length} packFolders`)
    : fail(`pack(s) no packFolders entry names, so they sit loose at the sidebar root: ${unfiled.join(", ")}`);
}

/* 5. Languages -------------------------------------------------------------- */

// The failure mode is why this is worth a gate. A declared path that 404s does
// NOT throw and does not stop the world loading: `#loadTranslationFile` logs
// `Unable to load requested localization file <src>` and returns `{}`
// (client/helpers/localization.mjs:353-360), so the language silently falls back
// to English. And `#filterLanguagePaths` (:330-338) only ever fetches the paths
// whose `lang` matches the ACTIVE language — so a broken `pl.json` is invisible
// to everyone except a client set to Polish. Nothing here runs in a non-English
// locale, `dev:smoke` included, which is what makes this offline and cheap the
// right place for it rather than a probe.
const langs = manifest.languages ?? [];
if (!langs.length) fail("no languages declared — not even lang/en.json");

const declared = new Set();
for (const [i, l] of langs.entries()) {
  const where = l?.lang ? `languages[${i}] (${l.lang})` : `languages[${i}]`;
  if (typeof l?.lang !== "string" || !l.lang) fail(`${where} has no "lang" code`);
  if (typeof l?.name !== "string" || !l.name) fail(`${where} has no "name"`);
  if (typeof l?.path !== "string" || !l.path) { fail(`${where} has no "path"`); continue; }
  declared.add(l.path);
  if (existsSync(join(ROOT, l.path))) ok(`languages: ${l.path} exists`);
  else fail(`${where} names "${l.path}", which does not exist — that language silently falls back to English for anyone using it`);
}

// The other direction, for the same reason check:fields walks htmlFields both
// ways: a translation file nobody declared is work no user can ever select.
// `lang/content/` is the CONTENT OVERLAY, loaded by module/i18n-content.js and
// deliberately not a Foundry language — hence files-only, no recursion.
const onDisk = readdirSync(join(ROOT, "lang"), { withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith(".json"))
  .map((e) => `lang/${e.name}`);
const undeclared = onDisk.filter((p) => !declared.has(p));
undeclared.length === 0
  ? ok(`all ${onDisk.length} interface files in lang/ are declared`)
  : fail(`interface file(s) in lang/ that system.json never declares, so nobody can select them: ${undeclared.join(", ")}`);

/* 6. The palette tokens the stylesheets read -------------------------------- */

// A custom property that names nothing fails as silently as the keys above.
// `color: var(--ab-ikn)` is invalid at computed-value time, so the property
// computes as if it had never been set (inherited, or its initial value), and
// nothing reaches the console. The probes compare faces and colours against
// each other, not against a token, so a misspelling at every use of one passes
// them all (refactor survey 2026-12-14, CSS-8). docs/theming.md is the rule
// this holds: a token is declared in the `:root` block of css/cairn.css, and
// its dark value, if it has one, in the `.theme-dark` block below it. So:
//   - every `var(--ab-*)` names a token the `:root` block declares;
//   - every `--ab-*` declared anywhere else (the dark block, or an override in
//     a rule) is a `:root` token too, so a misspelt dark value can't sit there
//     doing nothing while the dark scheme keeps the light one;
//   - the scoped families in SCOPED_TOKENS are the exception: declared only
//     where their entry says, never in the palette. An entry that matches
//     nothing any more fails, so the list can't outlive its reason.
// It doesn't ask every `:root` token for a dark value: the pinned `-chat`
// tokens, the label bars and a few more have none on purpose (theming.md).
// The stylesheets are read together, as the page reads them: a token one file
// declares, another may use.

/** The `--ab-*` families declared outside the palette on purpose, and where. */
const SCOPED_TOKENS = [
  {
    prefix: "--ab-tone-",
    where: /^\.cairn-calendar-bar \.tone-[\w-]+$/,
    why: "the calendar bar's tones, fixed pairs declared on .cairn-calendar-bar .tone-* (docs/theming.md, The calendar bar is exempt too)",
  },
];

/**
 * Where each `--ab-*` token is declared and read in one stylesheet. Comments
 * are blanked and strings emptied first, keeping every offset and newline, so
 * a brace or a `var()` inside either is never read and line numbers still
 * hold. Then each `{` opens a block whose selector is the text since the last
 * `{`, `}` or `;`, and each declaration belongs to the innermost block round
 * it (nesting, `@layer` and `@media` included).
 * @param {string} file  the name problems are reported under
 * @param {string} text
 */
function readTokens(file, text) {
  const blank = (s) => s.replace(/[^\n]/g, " ");
  const parts = [];
  for (let i = 0; i < text.length;) {
    if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      parts.push(blank(text.slice(i, stop)));
      i = stop;
    } else if (text[i] === "\"" || text[i] === "'") {
      // A string ends at its quote, or (unclosed) at the end of the line.
      const q = text[i];
      let j = i + 1;
      while (j < text.length && text[j] !== q && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      j = Math.min(j, text.length);
      const closed = text[j] === q;
      parts.push(q + blank(text.slice(i + 1, j)) + (closed ? q : ""));
      i = closed ? j + 1 : j;
    } else {
      parts.push(text[i]);
      i++;
    }
  }
  const masked = parts.join("");
  const starts = [0];
  for (let i = 0; i < masked.length; i++) if (masked[i] === "\n") starts.push(i + 1);
  const lineAt = (at) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const selectors = [];
  const owner = new Int32Array(masked.length).fill(-1);
  const stack = [];
  let since = 0;
  let balanced = true;
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i];
    if (c === "{") {
      selectors.push(masked.slice(since, i).trim().replace(/\s+/g, " "));
      stack.push(selectors.length - 1);
      since = i + 1;
    } else if (c === "}") {
      if (!stack.length) balanced = false;
      stack.pop();
      since = i + 1;
    } else if (c === ";") since = i + 1;
    owner[i] = stack.at(-1) ?? -1;
  }
  if (stack.length) balanced = false;
  const decls = [...masked.matchAll(/(?<=[{;}]\s*)(--ab-[\w-]+)\s*:/g)].map((m) => ({
    file, name: m[1], line: lineAt(m.index), selector: selectors[owner[m.index]] ?? "(no block)",
  }));
  const uses = [...masked.matchAll(/var\(\s*(--ab-[\w-]+)/g)].map((m) => ({ file, name: m[1], line: lineAt(m.index) }));
  return { decls, uses, balanced };
}

/**
 * Judge the stylesheets' tokens against the rule above.
 * @param {{file: string, text: string}[]} sheets
 * @param {typeof SCOPED_TOKENS} scoped
 */
function tokenProblems(sheets, scoped = SCOPED_TOKENS) {
  const read = sheets.map(({ file, text }) => readTokens(file, text));
  const decls = read.flatMap((r) => r.decls);
  const uses = read.flatMap((r) => r.uses);
  const problems = read.flatMap((r, i) => (r.balanced ? [] : [`${sheets[i].file}: its braces don't balance, so its blocks can't be read`]));
  const isRoot = (d) => d.selector === ":root";
  const isDark = (d) => /\.theme-dark(?![\w-])/.test(d.selector);
  const exemption = (d) => scoped.find((s) => d.name.startsWith(s.prefix) && s.where.test(d.selector));
  const palette = new Set(decls.filter(isRoot).map((d) => d.name));
  const dark = new Set(decls.filter(isDark).map((d) => d.name));
  const scopedDeclared = new Set(decls.filter((d) => !isRoot(d) && exemption(d)).map((d) => d.name));
  if (!palette.size) problems.push("no :root block declares an --ab-* token, so there's no palette to check against");
  if (!dark.size) problems.push("no .theme-dark block declares an --ab-* token, so the palette has no dark values");
  if (!uses.length) problems.push("nothing reads an --ab-* token, so this check is matching nothing rather than passing");
  for (const u of uses) {
    if (palette.has(u.name) || scopedDeclared.has(u.name)) continue;
    problems.push(`${u.file}:${u.line} reads var(${u.name}), which the :root block doesn't declare`);
  }
  for (const d of decls) {
    if (isRoot(d) || palette.has(d.name) || exemption(d)) continue;
    problems.push(`${d.file}:${d.line} declares ${d.name} on ${d.selector}, and the :root block doesn't declare it`
      + (isDark(d) ? ", so it's a dark value for a token that doesn't exist" : ""));
  }
  for (const s of scoped) {
    if (!decls.some((d) => d.name.startsWith(s.prefix) && s.where.test(d.selector))) {
      problems.push(`SCOPED_TOKENS lets ${s.prefix}* be declared on ${s.where}, and nothing is any more: take the entry out`);
    }
  }
  const unread = [...palette].filter((t) => !uses.some((u) => u.name === t));
  return { problems, palette, dark, uses, scopedDeclared, unread };
}

// The self-test, every run, before the real files: each planted case has to
// be judged the way it says, or the check can't be trusted to fail.
{
  const ROOT_CSS = ":root {\n  --ab-ink: #000;\n  --ab-bg: #fff;\n}\n";
  const DARK_CSS = ".theme-dark :is(.cairn, .application):not(.theme-light),\n:is(.cairn, .application).theme-dark {\n  --ab-ink: #fff;\n}\n";
  const READS = ".a { color: var(--ab-ink); background: var(--ab-bg, transparent); }\n";
  const TONES = ".cairn-calendar-bar .tab { color: var(--ab-tone-ink); }\n.cairn-calendar-bar .tone-night { --ab-tone-ink: #eee; }\n";
  const cases = [
    ["a palette, its dark block and two reads", ROOT_CSS + DARK_CSS + READS, 0],
    ["a misspelt read", ROOT_CSS + DARK_CSS + READS + ".b { color: var(--ab-ikn); }\n", 1, /var\(--ab-ikn\)/],
    ["a misspelt token in the dark block", ROOT_CSS + DARK_CSS.replace("--ab-ink: #fff", "--ab-inq: #fff") + READS, 1, /--ab-inq .*dark value/],
    ["a read inside a comment isn't read", ROOT_CSS + DARK_CSS + READS + "/* .c { color: var(--ab-gone); } */\n", 0],
    ["braces and a declaration inside a string", ROOT_CSS + DARK_CSS + ".d::before { content: \"} --ab-fake: 1; {\"; color: var(--ab-ink); }\n" + READS, 0],
    ["an override of a palette token in a rule", ROOT_CSS + DARK_CSS + READS + ".e { --ab-ink: red; }\n", 0],
    ["a token declared only in a rule", ROOT_CSS + DARK_CSS + READS + ".e { --ab-local: red; color: var(--ab-local); }\n", 2, /--ab-local/],
    ["a nested rule's misspelt read", ROOT_CSS + DARK_CSS + READS + "@layer x { .f { & .g { color: var(--ab-bgg); } } }\n", 1, /var\(--ab-bgg\)/],
    ["a scoped family where its entry says", ROOT_CSS + DARK_CSS + READS + TONES, 0],
    ["a scoped family's misspelt read", ROOT_CSS + DARK_CSS + READS + TONES + ".cairn-calendar-bar .x { color: var(--ab-tone-inq); }\n", 1, /var\(--ab-tone-inq\)/],
    ["a scoped family declared somewhere else", ROOT_CSS + DARK_CSS + READS + TONES + ".elsewhere { --ab-tone-ink: #000; }\n", 1, /--ab-tone-ink on \.elsewhere/],
    ["a scoped family with nothing left to match", ROOT_CSS + DARK_CSS + READS, 1, /nothing is any more/, true],
    ["unbalanced braces", ROOT_CSS + DARK_CSS + READS + ".h { color: var(--ab-ink);\n", 1, /don't balance/],
  ];
  const wrong = [];
  for (const [label, css, count, pattern, withTones] of cases) {
    const scoped = withTones || /--ab-tone-/.test(css) ? SCOPED_TOKENS : [];
    const { problems } = tokenProblems([{ file: "planted.css", text: css }], scoped);
    if (problems.length !== count || (pattern && !problems.some((p) => pattern.test(p)))) {
      wrong.push(`${label}: want ${count} problem(s)${pattern ? ` matching ${pattern}` : ""}, got ${JSON.stringify(problems)}`);
    }
  }
  console.log("\nPalette tokens (docs/theming.md)");
  wrong.length === 0
    ? ok(`the token check's self-test judged all ${cases.length} planted cases right`)
    : wrong.forEach((w) => fail(`the token check's self-test: ${w}`));
}

{
  const sheets = styles.map((s) => (typeof s === "string" ? s : s?.src)).filter(Boolean)
    .filter((src) => existsSync(join(ROOT, src)))
    .map((src) => ({ file: src, text: readFileSync(join(ROOT, src), "utf8") }));
  const t = tokenProblems(sheets);
  for (const p of t.problems) fail(p);
  if (!t.problems.length) {
    ok(`all ${t.uses.length} var(--ab-*) reads in ${sheets.map((s) => s.file).join(", ")} name one of the ${t.palette.size} :root tokens, or a scoped family (${[...t.scopedDeclared].join(", ")})`);
    ok(`the dark block's ${t.dark.size} tokens, and every other --ab-* declared outside :root, are :root tokens or a scoped family`);
  }
  // A note, not a failure: an unread token costs nothing and may be on its way in.
  if (t.unread.length) console.log(`  note  :root declares ${t.unread.length} token(s) nothing reads: ${t.unread.join(", ")}`);
}

console.log(`\n${failed ? "MANIFEST CHECK FAILED" : "Manifest check passed."}`);
process.exit(failed ? 1 : 0);
