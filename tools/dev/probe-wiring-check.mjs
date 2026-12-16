#!/usr/bin/env node
/**
 * Every probe under tools/dev/ must be reachable as an npm script.
 *
 *   npm run check:probes        (offline, no Foundry needed)
 *
 * Why this gate exists. On 2026-07-29 a sweep found **18** probe files with no
 * npm script. Nobody had run them in weeks, and between them they were hiding:
 *
 *   - a real content defect (two hireling gear names resolving to nothing, so
 *     those hirelings generated a piece of gear short) — `e2e-gear.mjs` is
 *     documented in tools/import/README.md as the ONLY thing protecting the
 *     hand-maintained gear pool, and it was not wired;
 *   - four probes rotted by the ApplicationV2 port, each failing in a way that
 *     reads as "no result" rather than "error";
 *   - two probes asserting a custom skin that `f00e72c` had deliberately
 *     reverted — i.e. asserting a bug.
 *
 * A probe with no npm script is a probe nobody runs, and an unrun probe rots
 * silently: it keeps passing in the imagination and stops testing anything. The
 * cost of writing one is wasted the moment it drops out of the release routine.
 *
 * It holds more than wiring now, each rule with its story below: the run list,
 * the fleet's own rule, the file-name rule (a dev: probe runs
 * e2e-<script name>.mjs), five rules over the probes' text, the import
 * check (every module export a probe reaches still exists, in
 * probe-imports.mjs, which reads module/ for those exports), the probe
 * reporter's self-test (report-self-test.mjs, run as a child process), and
 * one rule that holds module/'s own code: no stacked docblocks.
 *
 * This is deliberately offline so it can never be the slow step.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { execPath } from "node:process";
import { parse } from "acorn";
import { checkProbeImports, probeImportsSelfTest } from "./probe-imports.mjs";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const pkg = require(path.join(ROOT, "package.json"));

// Shared machinery and one-shot utilities, not probes. Keep this list SHORT and
// justify every entry — "it's not really a probe" is how the 18 accumulated.
const NOT_PROBES = new Map([
  ["lib.mjs", "shared harness (joinAsGM, watchErrors, VIEWPORT) — imported, never run"],
  ["unpause.mjs", "operational helper, run by hand after a server restart"],
  ["probe-imports.mjs", "this gate's import check (CRIT-5), imported by this file, never run on its own"],
  ["report-self-test.mjs", "the probe reporter's self-test (PROBE-1), run by this gate as a child process; it drives lib.mjs's createReport offline and isn't a probe"],
]);

const dir = path.join(ROOT, "tools", "dev");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".mjs"));
const wired = new Set(
  Object.values(pkg.scripts ?? {})
    .map((s) => (s.match(/tools[/\\]dev[/\\]([\w.-]+\.mjs)/) || [])[1])
    .filter(Boolean)
);

const orphans = files.filter((f) => !wired.has(f) && !NOT_PROBES.has(f));
const missing = [...wired].filter((f) => !files.includes(f));
const staleExempt = [...NOT_PROBES.keys()].filter((f) => !files.includes(f));

// A script name is only half of it. `docs/release-testing.md` is the list a
// release is actually run from, and a probe absent from it runs when somebody
// remembers it and not otherwise — which that file's own opening paragraph says
// is the failure it exists to prevent, while nothing enforced it.
//
// Found 2026-08-07 (review #10): `dev:spellscroll` had been wired from the day
// it was written, so the check above was green for it the whole time, and its
// only appearance in the doc was as an ILLUSTRATION inside "Reading the
// results". Wired, documented, and on no run list — the exact state this gate
// was built to make impossible, one file further along than it was looking.
const RUN_LIST = path.join(ROOT, "docs", "release-testing.md");

// Wired under tools/dev/ but deliberately NOT part of a release run. Same rule
// as NOT_PROBES: keep it short and justify each one, because a silent exemption
// is how the thing above happened.
const NOT_RELEASE_RUN = new Map([
  ["backup", "operational — snapshots packs/worlds, run BEFORE risky work, not as a check"],
  ["backup:list", "operational — prints existing backups"],
  ["dev:actors", "operational — lists/deletes world actors to reset a dev world"],
]);

// THE FLEET'S OWN RULE (review #34 finding 110). The probe fleet runs every
// `dev:` script whose command runs a `tools/dev/e2e-*.mjs` (docs/fleet-probes.md)
// and nothing else, so a probe wired under any other filename passes both
// checks above and never runs there — how combat-options, 0.1.24's headline
// rules, stayed out of the 78/78 at 05e28ef5 without anyone deciding it
// (3301fafc). The off-fleet `dev:` scripts are listed, each with its reason.
const OFF_FLEET = new Map([
  ["dev:smoke", "the local dev world's smoke test, run by hand before a push"],
  ["dev:actors", "operational — lists/deletes world actors to reset a dev world"],
  ["dev:players", "operational — creates the player users a fleet world already has"],
]);
const offFleet = Object.entries(pkg.scripts ?? {})
  .filter(([name, cmd]) => name.startsWith("dev:") && /tools[/\\]dev[/\\][\w.-]+\.mjs/.test(cmd))
  .filter(([, cmd]) => !/tools[/\\]dev[/\\]e2e-[\w.-]+\.mjs/.test(cmd))
  .map(([name]) => name)
  .filter((name) => !OFF_FLEET.has(name));
const staleOffFleet = [...OFF_FLEET.keys()].filter((n) => !(n in (pkg.scripts ?? {})));

// THE FILE IS NAMED AFTER THE SCRIPT. The fleet names a probe by its SCRIPT
// (`--probes hazard`, results history, shots/<probe>/), so a file named
// otherwise invites the wrong name: run 20261125T020521Z ran nothing, asked
// for `warden-damage` when the script was `dev:hazard`. 3301fafc set the
// convention for the files it renamed; refactor survey PROBE-8 renamed the
// fifteen older ones. No exemptions.
const misnamed = Object.entries(pkg.scripts ?? {})
  .filter(([name]) => name.startsWith("dev:"))
  .map(([name, cmd]) => [name, /tools[/\\]dev[/\\](e2e-[\w.-]+)\.mjs/.exec(cmd)?.[1]])
  .filter(([name, stem]) => stem && stem !== `e2e-${name.slice(4)}`)
  .map(([name, stem]) => `${name} runs ${stem}.mjs — rename it e2e-${name.slice(4)}.mjs`);

// Only the run lists count (refactor survey PROBE-13): "## Before tagging",
// whose two lists give each script a line, and "## After publishing" down to
// its first subsection, the numbered steps. Each script's notes sit in the
// appendix at the end, and a note that names a script mustn't stand in for its
// line. Nor can the prose between the lists: the command has to open its list
// line, or sit on a numbered step's first line, where a step can set a variable
// like FOUNDRY_URL before it. No sections, no pass.
const doc = fs.readFileSync(RUN_LIST, "utf8");
const section = (head, end) => doc.match(new RegExp(`^${head}\\r?$([\\s\\S]*?)^${end}`, "m"))?.[1];
const lists = [section("## Before tagging", "## "), section("## After publishing", "#{2,3} ")];
const runList = lists.includes(undefined) ? null : lists.join("\n");
const probeScripts = Object.entries(pkg.scripts ?? {})
  .filter(([, cmd]) => /tools[/\\]dev[/\\][\w.-]+\.mjs/.test(cmd))
  .map(([name]) => name);
const undocumented = probeScripts.filter((name) => !NOT_RELEASE_RUN.has(name)
  && !new RegExp("^(?:[-|] |\\d+\\. .*)`(?:[A-Z_]+=\\S+ )*npm run " + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "`", "m").test(runList ?? ""));
const staleRunExempt = [...NOT_RELEASE_RUN.keys()].filter((n) => !probeScripts.includes(n));

let failed = false;
const fail = (m) => { console.error(`  FAIL  ${m}`); failed = true; };
const ok = (m) => console.log(`  ok    ${m}`);

orphans.length === 0
  ? ok(`all ${files.length - NOT_PROBES.size} probes are wired to an npm script`)
  : fail(`${orphans.length} probe(s) with no npm script — nobody runs these:\n         ${orphans.join("\n         ")}`);

missing.length === 0
  ? ok("every npm script points at a file that exists")
  : fail(`npm script(s) pointing at a deleted probe: ${missing.join(", ")}`);

staleExempt.length === 0
  ? ok(`${NOT_PROBES.size} non-probe helper(s) exempt, all present`)
  : fail(`stale exemption(s) for files that no longer exist: ${staleExempt.join(", ")}`);

runList === null
  ? fail("docs/release-testing.md has no run lists to read: it needs a \"## Before tagging\" section that ends at the next ## heading and a \"## After publishing\" section that ends at a heading")
  : undocumented.length === 0
  ? ok(`all ${probeScripts.length - NOT_RELEASE_RUN.size} probe scripts are on a run list in docs/release-testing.md`)
  : fail(
    `${undocumented.length} probe script(s) on no run list in docs/release-testing.md — these run only when someone remembers them:\n         ${undocumented.join("\n         ")}`
  );

staleRunExempt.length === 0
  ? ok(`${NOT_RELEASE_RUN.size} operational script(s) exempt from the run list, all present`)
  : fail(`stale run-list exemption(s) for scripts that no longer exist: ${staleRunExempt.join(", ")}`);

offFleet.length === 0 && staleOffFleet.length === 0
  ? ok(`every dev: probe runs a tools/dev/e2e-*.mjs, so the fleet runs it (${OFF_FLEET.size} off-fleet, each stated)`)
  : fail(`${offFleet.length ? `dev: script(s) the fleet will never run — rename the file e2e-<name>.mjs or state the reason in OFF_FLEET:\n         ${offFleet.join("\n         ")}` : ""}${staleOffFleet.length ? `\n         stale OFF_FLEET entries: ${staleOffFleet.join(", ")}` : ""}`);

misnamed.length === 0
  ? ok("every dev: probe's file is e2e-<script name>.mjs, the name the fleet calls it by")
  : fail(`probe file(s) not named after their script:\n         ${misnamed.join("\n         ")}`);

// A `game.settings.get` SHADOW MUST FORWARD EVERY ARGUMENT AND PASS A DOCUMENT
// REQUEST THROUGH. `ClientSettings#set` → `#setWorld` asks
// `get(ns, key, {document: true})` for the Setting document it will update by
// id; a shadow that drops the third argument, or answers that call with a
// value, hands back no `_id`, and core CREATES a second Setting document for
// the key. The write then silently does nothing, forever, and the duplicate
// outlives the probe. The dev world held 131 of these once, and CLAUDE.md then
// said "every shadow forwards ...rest now" for a day while eighteen shadows in
// eight probes still did not, and a nineteenth forwarded but answered the
// document request with `[]` — four more duplicates in one day of sweeps
// (2026-09-12). A claim about probe hygiene is a copy that drifts unless a
// gate holds it, so this holds it: every function-form shadow declares a rest
// parameter and, within its first lines, returns the real getter's answer for
// `rest[0]?.document`.
const shadowProblems = [];
for (const f of files) {
  const lines = fs.readFileSync(path.join(dir, f), "utf8").split(/\r?\n/);
  lines.forEach((line, i) => {
    // Function form AND arrow form (review #34 finding 29): the gate used to
    // see only `function (`, and sixteen arrow shadows answered a
    // {document: true} request for their own forced key with the forced value.
    const m = line.match(/settings\.get = (?:function )?\(([^)]*)\)/);
    if (!m) return;
    if (!/\.\.\.\w+/.test(m[1])) {
      shadowProblems.push(`${f}:${i + 1} shadows settings.get without a rest parameter — the {document: true} call is dropped`);
      return;
    }
    const window = lines.slice(i, i + 8).join("\n");
    if (!/rest\[0\]\?\.document\)?\s*(?:return|\?)\s+foundry\.helpers\.ClientSettings\.prototype\.get\.call\(/.test(window)) {
      shadowProblems.push(`${f}:${i + 1} shadows settings.get without passing a {document: true} request to ClientSettings.prototype.get`);
    }
  });
}
shadowProblems.length === 0
  ? ok("every settings.get shadow, function or arrow form, forwards its arguments and passes document requests through")
  : fail(`${shadowProblems.length} settings.get shadow(s) that would make a world-setting write create a duplicate document:\n         ${shadowProblems.join("\n         ")}`);

// A TOAST RECORDER FORMATS WHAT IT RECORDS (refactor survey 2026-12-15,
// PROBE-6). Core makes a toast's text inside Notifications#notify (client
// applications/ui/notifications.mjs): with {format} or {localize: true} the
// message argument is a translation KEY. A recorder that pushes the argument
// as it came records the key, so a leg comparing it with the text reads red,
// and a leg asserting that some warning didn't come passes even when it did.
// That's what redded three probes on 2026-11-21 (c1d3b279), when S35 moved
// names into {format}: eight recorders in six probes pushed String(msg), six
// of them on an alias (`notes.warn = …`) and one put on with
// Object.defineProperty, so a rule that read only `ui.notifications.warn = `
// would have seen one of them. This finds
// every function put on a toast method (info, warn, error, success, notify) of
// ui.notifications: assigned there directly, through a name bound to
// ui.notifications, as a const named on the right-hand side, or with
// Object.defineProperty. If it pushes anything, it has to branch on the
// options' format (`o?.format ? …`, `rest[0]?.format ? …`) or go through the
// probe kit's toastMessage (lib.mjs), a copy of core's formatting. It's read
// with acorn, so a recorder over several lines is one function and a comment
// in it doesn't count. What it can't see: a recorder handed over any way but a
// const in the same file, or a toast method reached by a spelling it doesn't
// know. Same rule as NOT_PROBES for the exemptions: short, each with its
// reason. An exempt file's recorder must carry the entry's needle, and an
// entry with nothing left to match fails.
const TOAST_METHODS = new Set(["info", "warn", "error", "success", "notify"]);
const FORMAT_BRANCH = /(?:\?\.|\.)format\s*\?(?![.?])|\btoastMessage\s*\(/;
const RAW_RECORDER_EXEMPT = new Map([
  ["e2e-broken.mjs", { needle: "heard.push(String(m))", why: "its two notify recorders keep the KEY on purpose: the legs ask whether a toast was raised and which one (`heard.includes(\"CAIRN.Notify.CastNotEquipped\")`), whatever the language" }],
  ["e2e-hotbar.mjs", { needle: "seen.push(String(msg))", why: "createCairnMacro localizes its refusals before it raises them (`warn(game.i18n.localize(\"CAIRN.Macro.OwnedItemsOnly\"))`), so the message already is the text the leg compares; move it onto recordToasts when the leg is next touched" }],
]);

/**
 * The toast recorders in `src` that push without formatting: for each, the line
 * where it's put on the toast method, and its text with the comments blanked.
 * @param {string} src
 * @returns {{line: number, body: string}[]}
 */
function rawToastRecorders(src) {
  const comments = [];
  const ast = parse(src, {
    ecmaVersion: "latest", sourceType: "module", locations: true,
    onComment: (_block, _text, start, end) => comments.push([start, end]),
  });
  let code = "";
  let at = 0;
  for (const [start, end] of comments) {
    code += src.slice(at, start) + src.slice(start, end).replace(/[^\n]/g, " ");
    at = end;
  }
  code += src.slice(at);

  const nodes = [];
  const walk = (n) => {
    nodes.push(n);
    for (const [k, v] of Object.entries(n)) {
      if (k === "loc") continue;
      for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c.type === "string") walk(c);
    }
  };
  walk(ast);

  const unchain = (n) => (n?.type === "ChainExpression" ? n.expression : n);
  // A member's name; null when it's computed from something that isn't a literal.
  const nameOf = (m) => (m.computed ? (m.property.type === "Literal" ? String(m.property.value) : null) : m.property.name);
  const isUiNotes = (n) => {
    const m = unchain(n);
    if (m?.type !== "MemberExpression" || nameOf(m) !== "notifications") return false;
    const o = unchain(m.object);
    return (o.type === "Identifier" && o.name === "ui")
      || (o.type === "MemberExpression" && nameOf(o) === "ui" && o.object.type === "Identifier"
        && ["globalThis", "window", "self"].includes(o.object.name));
  };
  const aliases = new Set(nodes
    .filter((n) => n.type === "VariableDeclarator" && n.id.type === "Identifier" && isUiNotes(n.init))
    .map((n) => n.id.name));
  const isNotes = (n) => isUiNotes(n) || (n?.type === "Identifier" && aliases.has(n.name));
  // A computed key (the kit's `notes[level]`) might be any of them.
  const isToastKey = (key) => key === null || TOAST_METHODS.has(key);
  const isFn = (n) => n?.type === "ArrowFunctionExpression" || n?.type === "FunctionExpression";
  const named = [];
  for (const n of nodes) {
    if (n.type === "VariableDeclarator" && n.id.type === "Identifier" && isFn(n.init)) named.push({ name: n.id.name, at: n.start, fn: n.init });
    if (n.type === "FunctionDeclaration" && n.id) named.push({ name: n.id.name, at: n.start, fn: n });
  }
  // The function a site puts on: written in place, or the nearest one of that name above it.
  const fnAt = (value, site) => {
    if (isFn(value)) return value;
    if (value?.type !== "Identifier") return null;
    return named.filter((d) => d.name === value.name && d.at < site).at(-1)?.fn ?? null;
  };

  const sites = [];
  for (const n of nodes) {
    if (n.type === "AssignmentExpression" && n.operator === "=" && n.left.type === "MemberExpression"
      && isNotes(n.left.object) && isToastKey(nameOf(n.left))) {
      sites.push({ node: n, fn: fnAt(n.right, n.start) });
    }
    if (n.type === "CallExpression" && n.callee.type === "MemberExpression" && !n.callee.computed
      && n.callee.object.type === "Identifier" && n.callee.object.name === "Object"
      && n.callee.property.name === "defineProperty" && isNotes(n.arguments[0])
      && n.arguments[2]?.type === "ObjectExpression") {
      const key = n.arguments[1]?.type === "Literal" ? String(n.arguments[1].value) : null;
      const value = n.arguments[2].properties
        .find((p) => p.type === "Property" && !p.computed && (p.key.name ?? p.key.value) === "value")?.value;
      if (isToastKey(key)) sites.push({ node: n, fn: fnAt(value, n.start) });
    }
  }
  return sites
    .filter((s) => s.fn)
    .map((s) => ({ line: s.node.loc.start.line, body: code.slice(s.fn.start, s.fn.end) }))
    .filter((s) => /\.push\s*\(/.test(s.body) && !FORMAT_BRANCH.test(s.body));
}

// The rule's own self-test: each fixture has to be flagged exactly as many
// times as it says, so a form the rule stops seeing shows here first.
const RECORDER_FIXTURES = [
  ["a raw recorder", "ui.notifications.warn = (m) => { seen.push(String(m)); };", 1],
  ["one over several lines, on an alias", "const notes = ui.notifications;\nnotes.error = function (m, ...rest) {\n  seen.push(String(m));\n  return null;\n};", 1],
  ["a const put on with defineProperty", "const shadow = (m) => { seen.push(m); };\nObject.defineProperty(ui.notifications, \"info\", { value: shadow, configurable: true });", 1],
  ["one whose only format branch is in a comment", "ui.notifications.warn = (m) => {\n  // o?.format ? game.i18n.format(m, o.format) : m\n  seen.push(m);\n};", 1],
  ["notify, on globalThis.ui", "globalThis.ui.notifications.notify = (m) => { seen.push(m); };", 1],
  ["a const assigned by name", "const rec = (m) => { seen.push(m); };\nui.notifications.success = rec;", 1],
  ["one that formats", "ui.notifications.warn = (m, o) => { seen.push(o?.format ? game.i18n.format(String(m), o.format) : String(m)); };", 0],
  ["the kit's, through toastMessage", "const notes = ui.notifications;\nconst rec = function (m, ...rest) { records.push(toastMessage(m, ...rest)); };\nnotes[level] = rec;", 0],
  ["a restore, a counter and a method that isn't a toast", "const orig = ui.notifications.warn;\nui.notifications.warn = () => { count += 1; };\nui.notifications.warn = orig;\nui.notifications.clear = () => { seen.push(1); };", 0],
];
const recorderSelfTest = RECORDER_FIXTURES
  .map(([label, src, want]) => {
    try {
      const got = rawToastRecorders(src).length;
      return got === want ? null : `${label}: flagged ${got} time(s), should be ${want}`;
    } catch (e) {
      return `${label}: ${e.message}`;
    }
  })
  .filter(Boolean);

const rawRecorders = [];
const rawRecorderHits = new Map();
for (const f of files) {
  let flagged;
  try {
    flagged = rawToastRecorders(fs.readFileSync(path.join(dir, f), "utf8"));
  } catch (e) {
    rawRecorders.push(`${f} doesn't parse, so its recorders can't be read (${e.message})`);
    continue;
  }
  for (const { line, body } of flagged) {
    const exempt = RAW_RECORDER_EXEMPT.get(f);
    if (exempt && body.includes(exempt.needle)) rawRecorderHits.set(f, (rawRecorderHits.get(f) ?? 0) + 1);
    else rawRecorders.push(`${f}:${line}`);
  }
}
const staleRecorderExempt = [...RAW_RECORDER_EXEMPT.keys()].filter((f) => !rawRecorderHits.has(f));
rawRecorders.length === 0 && staleRecorderExempt.length === 0 && recorderSelfTest.length === 0
  ? ok(`every toast recorder formats what it records or goes through the kit's toastMessage (${RAW_RECORDER_EXEMPT.size} files exempt, with their reasons; the rule's self-test passes on its ${RECORDER_FIXTURES.length} fixtures)`)
  : fail([
    rawRecorders.length && `${rawRecorders.length} toast recorder(s) pushing a message with no format branch, so a toast that moves its names into {format} hands them the KEY; use abProbeKit.recordToasts, or push abProbeKit.toastMessage(m, ...rest), which format it as core does; the least this rule takes is a branch on the options' format (o?.format ? game.i18n.format(String(m), o.format) : String(m)), which still records a {localize: true} toast's key and doesn't escape the values:\n         ${rawRecorders.join("\n         ")}`,
    staleRecorderExempt.length && `stale RAW_RECORDER_EXEMPT entries (missing, or nothing left to exempt): ${staleRecorderExempt.join(", ")}`,
    recorderSelfTest.length && `the recorder rule's self-test failed, so its result above can't be trusted:\n         ${recorderSelfTest.join("\n         ")}`,
  ].filter(Boolean).join("\n         "));

// `game.i18n.format` CANNOT BE SHADOWED BY ASSIGNMENT. Core aliases it with
// `Object.defineProperties(Localization.prototype, {format: …})`, which is
// non-writable, and a non-writable prototype property blocks a plain
// assignment on the instance: a silent no-op in a page.evaluate's sloppy
// mode, every call still reaching core. dev:grimoire paid an hour for it
// (2026-08-18), and review #34's F238 legs repeated it (2026-10-31): all three
// read red, the control included, which looks exactly like the fix failing.
// Shadow with `Object.defineProperty(game.i18n, "format", {value, configurable:
// true, writable: true})` and restore with `delete`. (`localize` is an ordinary
// method and assigns.)
const formatAssigns = [];
for (const f of files) {
  fs.readFileSync(path.join(dir, f), "utf8").split(/\r?\n/).forEach((line, i) => {
    // Code only: the notes that warn about this quote it.
    if (/^\s*\*/.test(line)) return;
    if (/i18n\.format\s*=(?!=)/.test(line.replace(/\/\/.*$/, ""))) formatAssigns.push(`${f}:${i + 1}`);
  });
}
formatAssigns.length === 0
  ? ok("no probe shadows game.i18n.format by assignment (a silent no-op)")
  : fail(`${formatAssigns.length} game.i18n.format assignment(s) — a silent no-op; use Object.defineProperty:\n         ${formatAssigns.join("\n         ")}`);

// A BATCH CREATE RETURNS IN NO PROMISED ORDER. The server pushes each created
// document after its own LevelDB read for a fresh id (server-backend.mjs
// `_createDocuments`, a `Promise.all` over `createNewId()`), so a batch of two
// can come back swapped under load. dev:token-names paid for it in the 0.1.21
// sweep (2026-09-13), and review #34's F198 leg in dev:content-overlay again
// (fleet 20261101T114217Z: the Adze's checks read the Torch). Destructure only
// a batch of ONE; give a larger batch its own `_id`s with `keepId: true` and
// read each back by id.
const batchDestructures = [];
for (const f of files) {
  fs.readFileSync(path.join(dir, f), "utf8").split(/\r?\n/).forEach((line, i) => {
    if (/^\s*\*/.test(line)) return;
    const code = line.replace(/\/\/.*$/, "");
    if (/\[\s*[\w$]*\s*,[^\]]*\]\s*=\s*await\b[^;]*(create(?:Embedded)?Documents\s*\(|\.create\s*\(\s*\[)/.test(code)) {
      batchDestructures.push(`${f}:${i + 1}`);
    }
  });
}
batchDestructures.length === 0
  ? ok("no probe reads a batch create's documents by position")
  : fail(`${batchDestructures.length} batch create(s) destructured by position — the server returns them in completion order; supply _ids with keepId and read by id:\n         ${batchDestructures.join("\n         ")}`);

// AN APPLICATIONV2 ROOT IS READ AS IT IS, AND THE SIDEBAR TURNS WITH changeTab.
// Refactor survey PROBE-7 (2026-12-14) took two v13 idioms out of sixteen
// probes; this keeps them out. An ApplicationV2's `element` is its root
// HTMLElement, undefined before the first render and null once closed
// (client applications/api/application.mjs, `get element`), never a jQuery
// object, so indexing it reaches for nothing. On a sheet it's worse: the root
// is a <form>, which is indexed by its own controls, so form[0] is its first
// <input>, whose querySelector finds nothing, and every DOM assertion reads
// false with no error (e2e-npc). And Sidebar#changeTab returns undefined, so
// `changeTab?.(…) ?? activateTab?.(…)` ran the deprecated activateTab every
// time too (client applications/sidebar/sidebar.mjs: since 13, until 15).
// Code only, the way the two rules above read it: the notes that warn about
// these quote them. Only `element` is matched: a bare `el?.[0]` is as likely
// an array. Same rule as NOT_PROBES for the exemptions: short, each with its
// reason, and one that no longer matches anything fails. An exemption names the
// ONE idiom its reason covers, and only hits of that idiom keep it alive.
const ROOT_IDIOM_EXEMPT = new Map([
  ["e2e-theme.mjs", { idiom: "root", why: "its AppV1 simulation (element?.jquery, the appv1 flag, the dark-scheme fallback) is a separate, documented removal: docs/theming.md, How this is kept honest" }],
]);
const ROOT_IDIOMS = [
  ["tab", /\bactivateTab\s*(?:\?\.)?\s*\(/, "activateTab — call changeTab(tab, group)"],
  ["root", /element\s*(?:\?\.)?\s*\[\s*0\s*\]/, "an indexed ApplicationV2 root — read element as it is"],
];
const rootIdioms = [];
const rootIdiomHits = new Map();
for (const f of files) {
  fs.readFileSync(path.join(dir, f), "utf8").split(/\r?\n/).forEach((line, i) => {
    if (/^\s*\*/.test(line)) return;
    const code = line.replace(/\/\/.*$/, "");
    for (const [idiom, re, what] of ROOT_IDIOMS) {
      if (!re.test(code)) continue;
      if (ROOT_IDIOM_EXEMPT.get(f)?.idiom === idiom) rootIdiomHits.set(f, (rootIdiomHits.get(f) ?? 0) + 1);
      else rootIdioms.push(`${f}:${i + 1} ${what}`);
    }
  });
}
const staleRootExempt = [...ROOT_IDIOM_EXEMPT.keys()].filter((f) => !rootIdiomHits.has(f));
rootIdioms.length === 0 && staleRootExempt.length === 0
  ? ok(`no tools/dev code calls activateTab or indexes an ApplicationV2 root (${ROOT_IDIOM_EXEMPT.size} file exempt, with its reason)`)
  : fail(`${rootIdioms.length ? `${rootIdioms.length} v13 idiom(s) in tools/dev code — changeTab returns undefined, so a ?? fallback always runs too, and an AppV2 root is an HTMLElement, never jQuery (a <form>'s [0] is its first input):\n         ${rootIdioms.join("\n         ")}` : ""}${staleRootExempt.length ? `\n         stale ROOT_IDIOM_EXEMPT entries (missing, or nothing left to exempt): ${staleRootExempt.join(", ")}` : ""}`);

// EVERY MODULE EXPORT A PROBE REACHES STILL EXISTS (CRIT-5). A probe takes
// module code in the browser, through `await import("/systems/air-bladder/
// module/x.js")` or game.cairn's namespaces, so a moved or renamed export
// used to break it only on the fleet, as "undefined is not a function" inside
// a page.evaluate. tools/dev/probe-imports.mjs reads every file here with
// acorn and checks each name a probe takes against the exports of the file
// it comes from; its header lists the shapes it follows. It reads module/ for
// those exports, as the docblock rule below reads it for its own reason. When
// a split moves something, the FAIL lines name what it has to re-export.
//
// An import() whose path it can't resolve, or a read it can't follow (a
// namespace, game or game.cairn used whole, a name declared again, page code
// in a string), fails unless it's listed here: file, a piece of the flagged
// text, and why. A real miss is passed only by a needle with a `#` in it.
// Same rule as NOT_PROBES: keep it short, and a stale entry fails too.
const IMPORT_ALLOWLIST = [
  ["e2e-vald-time.mjs", "new Function(\"gt\"", "withVald and withValdOn hand game-time.js's namespace to a body the caller passes as source text, so the bodies' gt.* reads aren't followed (the helpers' own gt.* reads are)"],
  ["field-audit.mjs", "data-models.js", "Node-side: check:fields loads module/data-models.js from a path it builds at run time; that's an offline gate, so a missing export fails it on the workstation, not on the fleet"],
  ["trait-parse-check.mjs", "data:text/javascript", "check:traits loads parser code it cuts out of module/kettlewright-import.js's text as a data: URL, not the module itself; it's offline and stops when a cut marker is gone"],
];
const moduleDir = path.join(ROOT, "module");
const moduleFiles = fs.readdirSync(moduleDir, { recursive: true })
  .map(String).filter((f) => f.endsWith(".js"));
const imports = checkProbeImports({
  probes: files.map((f) => ({ file: f, src: fs.readFileSync(path.join(dir, f), "utf8") })),
  readModule: (rel) => (fs.existsSync(path.join(moduleDir, rel)) ? fs.readFileSync(path.join(moduleDir, rel), "utf8") : null),
  moduleFiles: moduleFiles.map((f) => f.replace(/\\/g, "/")),
  systemId: require(path.join(ROOT, "system.json")).id,
  probeDir: dir,
  moduleDir,
  allow: IMPORT_ALLOWLIST,
});
const importProblems = [...imports.misses, ...imports.unresolved, ...imports.stale];
const st = imports.stats;
importProblems.length === 0
  ? ok(`every module export a probe reaches exists (${st.files} files, ${st.sites} import sites, ${st.names} names, ${st.cairnReads} game.cairn reads, ${st.allowed} allowlisted sites)`)
  : fail(`${importProblems.length} module import problem(s) — a missing export breaks the probe on the fleet; re-export it, or fix the probe (an unreadable site goes in IMPORT_ALLOWLIST with a reason):\n         ${importProblems.join("\n         ")}`);
const importSelfTest = probeImportsSelfTest();
importSelfTest.length === 0
  ? ok("the import check's self-test catches every planted miss, reports a read of each kind it can't follow, and checks exactly what its clean fixture reads")
  : fail(`the import check's self-test failed, so the import check's result above can't be trusted:\n         ${importSelfTest.join("\n         ")}`);

// THE PROBE REPORTER KEEPS ITS SHAPE (refactor survey PROBE-1, 2026-12-15).
// createReport in lib.mjs prints the ok and FAIL lines the fleet counts and
// hands back the exit code, so a bug in it flips both for every probe that
// uses it, and a green fleet run can't show that. report-self-test.mjs drives
// it with planted checks and judges what comes out against a copy of the
// fleet's own counting (readCounts and runProbe's class rule in foundry-ops'
// scripts/fleet/fleet.mjs). It runs as a child process because it runs its
// cases as soon as it's loaded and sets process.exitCode, which would land on
// this gate's own exit if it were imported. It gives each case a child of its
// own, for a real exit code and real output streams, and it shows it can fail
// before it runs them. Anything it prints apart from its ok lines is passed on
// here, its stderr (the FAIL lines) first.
const reportSelfTest = spawnSync(execPath, [path.join(dir, "report-self-test.mjs")], { encoding: "utf8", timeout: 120000 });
reportSelfTest.status === 0
  ? ok("the probe reporter's self-test passes: createReport's lines and exit codes match a copy of the fleet's counting, and its planted wrong results are refused")
  : fail(`the probe reporter's self-test failed (exit ${reportSelfTest.status ?? reportSelfTest.signal ?? reportSelfTest.error?.message}), so a probe on createReport may print lines the fleet miscounts or exit with the wrong code:\n         ${`${reportSelfTest.stderr ?? ""}${reportSelfTest.stdout ?? ""}`.split(/\r?\n/).filter((l) => l.trim() && !/^ {2}ok {4}/.test(l)).join("\n         ")}`);

// A DOCBLOCK SITS ON THE FUNCTION IT DESCRIBES. A `/** … */` with another
// `/**` on the very next line describes nothing where it is. It's usually
// what's left when something is inserted between a docblock and the function
// it was written for: the upper block then reads as the newcomer's, and its
// own function goes bare. 31678549 and 657a0939 (both review #34) moved such
// blocks back onto their functions, but not every one: at 685b3660 there were
// ten pairs in seven files, four of them already there when 657a0939 landed.
// A correct-sounding comment on contradicting code reads as verification
// (CLAUDE.md), so this holds it, over module/. Only the very next line
// counts: a docblock, a blank line and then another is how a file or section
// header sits above the first declaration here, and neither fix pass moved
// one of those. Indentation, trailing spaces and CRLF are allowed for; the
// upper block must start its own line, `/**/` is an empty comment, and `/***`
// starts a banner, which JSDoc ignores.
const STACKED_DOCBLOCK = /^[ \t]*\/\*\*(?![/*])(?:(?!\*\/)[\s\S])*\*\/(?=[ \t]*\r?\n[ \t]*\/\*\*(?!\/))/gm;
const stackedDocblocks = [];
for (const f of moduleFiles) {
  const src = fs.readFileSync(path.join(moduleDir, f), "utf8");
  for (const m of src.matchAll(STACKED_DOCBLOCK)) {
    stackedDocblocks.push(`${f.replace(/\\/g, "/")}:${src.slice(0, m.index + m[0].length).split("\n").length}`);
  }
}
stackedDocblocks.length === 0
  ? ok("no docblock in module/ has another directly under it (each sits on the function it describes)")
  : fail(`${stackedDocblocks.length} docblock(s) in module/ with another directly under it — move each onto the function it describes, or merge the two (each line is where the upper one ends):\n         ${stackedDocblocks.join("\n         ")}`);

console.log(failed ? "\nPROBE WIRING CHECK FAILED\n" : "\nprobe wiring check passed\n");
process.exit(failed ? 1 : 0);
