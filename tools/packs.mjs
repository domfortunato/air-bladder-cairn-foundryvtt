#!/usr/bin/env node
/**
 * Compendium packs are LevelDB databases: binary, unmergeable, and rewritten by
 * the act of opening them. The YAML under src/packs/ is the source of truth;
 * packs/ is generated output and is gitignored.
 *
 *   node tools/packs.mjs build     src/packs/ -> packs/   (before release, or to test locally)
 *   node tools/packs.mjs extract   packs/ -> src/packs/   (after editing content inside Foundry)
 *
 * The pack list comes from system.json so the two cannot drift apart.
 */

import { compilePack, extractPack } from "@foundryvtt/foundryvtt-cli";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// js-yaml arrives with @foundryvtt/foundryvtt-cli, which is this file's only
// non-builtin import and is what a server installs with --no-save. Required
// rather than imported: it is CommonJS.
const yaml = createRequire(import.meta.url)("js-yaml");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(root, "src", "packs");
const outRoot = path.join(root, "packs");

const mode = process.argv[2] ?? "build";
if (!["build", "extract"].includes(mode)) {
  console.error("Usage: node tools/packs.mjs [build|extract]");
  process.exit(1);
}

const { packs } = JSON.parse(fs.readFileSync(path.join(root, "system.json"), "utf8"));
const countYaml = dir =>
  fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith(".yml")).length : 0;

/* -------------------------------------------------------------------------- */
/*  The guard that should always have been here                                */
/* -------------------------------------------------------------------------- */

/**
 * A BUILD IS DESTRUCTIVE WHENEVER A WARDEN HAS EDITED A COMPENDIUM IN FOUNDRY.
 *
 * `build` rmSyncs each pack and recompiles it from YAML, so anything edited
 * inside the world since the last `extract` is gone — and `packs/` is
 * gitignored, LevelDB keeps no history, and Foundry writes no automatic
 * backups. On 2026-08-04 that destroyed roughly five hours of monster art
 * assignment plus a description fix, with no recovery path at all: the newest
 * Volume Shadow Copy predated the work.
 *
 * "packs/ is generated output" is true right up until someone edits a
 * compendium in the world, and from that moment it holds the ONLY copy. The
 * header of this file says the YAML is the source of truth, which is the
 * intent — but intent is not a safeguard, and the destructive direction ran
 * with nothing standing in front of it.
 *
 * So: before building, EXTRACT packs/ to a scratch directory and compare it to
 * a SYNC MARKER — a fingerprint of what packs/ held the last time build or
 * extract left the two sides agreeing. Unchanged since then means the build is
 * a safe regeneration; changed means somebody edited a compendium in Foundry
 * and the build would eat it.
 *
 * TWO WRONG DESIGNS CAME FIRST, and both are worth naming because each looked
 * obviously right:
 *
 *   mtime. Useless. LevelDB rewrites CURRENT, MANIFEST and its .log merely
 *   because Foundry opened the world, so packs/ is newer than src/packs after
 *   every single server start. It fired on a provably clean tree — and a guard
 *   that always fires is worse than none, because it teaches you to reach for
 *   --force, which is exactly the reflex that destroys the work.
 *
 *   Comparing packs/ against src/packs directly. Also wrong, and dangerously
 *   plausible: "different" has no DIRECTION. Editing YAML and then building is
 *   the normal workflow and makes the two differ just as surely as editing a
 *   compendium does, so that guard would have blocked ordinary content work
 *   while claiming to protect it. The marker is what supplies direction: it
 *   answers "did packs/ move on its own since we last agreed", which is the
 *   only question that matters here.
 *
 * The marker is gitignored and disposable. If it is missing (fresh clone, first
 * ever build) there is no baseline to compare against, so the build takes a
 * BACKUP first and proceeds — a fresh clone has nothing to lose, and a snapshot
 * costs seconds.
 */
const SYNC_MARKER = path.join(root, ".pack-sync.json");

const listYaml = (dir) => {
  const out = new Map();
  const walk = (d, prefix = "") => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), rel);
      else if (e.name.endsWith(".yml")) out.set(rel, fs.readFileSync(path.join(d, e.name), "utf8"));
    }
  };
  walk(dir);
  return out;
};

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
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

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
 * Marker format version. The fingerprint's meaning changed when normalization
 * landed, so an older marker's hashes are not comparable — and comparing them
 * anyway would report every pack as drifted, which is the false alarm this
 * change exists to end. A mismatch is treated as NO marker: back up, proceed,
 * re-stamp. Bump this on any change to canonicalDoc or to what is hashed.
 */
const MARKER_FORMAT = 3;

/**
 * A per-pack fingerprint of the CURRENT contents of packs/, plus the names of
 * the built packs that could not be READ.
 *
 * An unreadable pack is UNKNOWN, and unknown refuses (review #34 finding 19).
 * This used to `continue` past an extract failure with "the build itself will
 * report it". That holds only on Windows, where the server's open handles make
 * the rmSync below fail with EPERM. On Linux and macOS, rmSync unlinks a
 * LevelDB directory that a running server holds open, and compilePack writes a
 * fresh one. LevelDB's own lock still makes the extract here fail. So the guard
 * compared nothing, passed, and the build destroyed the world's edits: the
 * 2026-08-04 loss, on a different OS.
 */
const fingerprintBuilt = async (names = packs.map((p) => p.name)) => {
  const scratch = path.join(root, ".pack-guard-tmp");
  fs.rmSync(scratch, { recursive: true, force: true });
  // Null-prototype: the keys are folder names under packs/, and a plain
  // object would read a folder called `__proto__` or `constructor` off
  // Object.prototype.
  const out = Object.create(null);
  const unreadable = [];
  for (const name of names) {
    const built = path.join(outRoot, name);
    if (!fs.existsSync(built)) continue;   // never built: nothing in it to lose
    try {
      await extractPack(built, path.join(scratch, name), { yaml: true, clean: true });
    } catch (err) {
      // abstract-level wraps a held lock and a missing CURRENT alike as
      // "Database failed to open"; the cause is what tells them apart.
      const cause = err.cause?.message ? `: ${String(err.cause.message).split("\n")[0]}` : "";
      unreadable.push({ name, reason: `${err.message.split("\n")[0]}${cause}` });
      continue;
    }
    const docs = listYaml(path.join(scratch, name));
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
    out[name] = crypto.createHash("sha256").update(canon.join("\n")).digest("hex");
  }
  fs.rmSync(scratch, { recursive: true, force: true });
  return { hashes: out, unreadable };
};

/**
 * Built pack directories that system.json no longer declares. A build prunes
 * them at the end (see there), so the guard has to look at them first: an
 * undeclared pack can hold a Warden's compendium edits as surely as a declared
 * one, after a pack is removed or renamed in system.json or an older ref is
 * checked out (refactor survey 2026-12-14, TOOLS-13).
 */
const orphanPacks = () => {
  if (!fs.existsSync(outRoot)) return [];
  const declared = new Set(packs.map((p) => p.name));
  return fs.readdirSync(outRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !declared.has(d.name))
    .map((d) => d.name);
};

if (mode === "build" && !process.argv.includes("--force")) {
  const stored = fs.existsSync(SYNC_MARKER)
    ? JSON.parse(fs.readFileSync(SYNC_MARKER, "utf8"))
    : null;
  // A marker written before the fingerprint was normalized holds hashes of the
  // extracted TEXT, which are not comparable with these. Comparing anyway would
  // report every pack as drifted — the exact false alarm the normalization was
  // added to end — so an old marker is treated as no marker: back up, build,
  // re-stamp. Costs one backup, once.
  const marker = stored && stored.__format === MARKER_FORMAT ? stored.packs : null;
  if (stored && !marker) {
    console.log(`  sync marker is format ${stored.__format ?? 1}, this build wants ${MARKER_FORMAT}`
      + " — re-stamping (the fingerprint now compares meaning, not bytes)");
  }

  // With no baseline there is nothing to compare against, so the backup is
  // the ONLY protection. A failed one refuses (review #34 finding 19). It used
  // to print "continuing" and build.
  const backupOrRefuse = async (label, why) => {
    try {
      const { execFileSync } = await import("node:child_process");
      execFileSync(process.execPath, [path.join(root, "tools", "dev", "backup.mjs"), "--label", label], { stdio: "inherit" });
    } catch (err) {
      console.error(
        `\nREFUSING TO BUILD — the backup failed, and with ${why} it is the only\n`
        + "protection packs/ has. If a compendium was edited inside Foundry, packs/ holds the\n"
        + `only copy of that work, and a build would replace it.\n\n  ${err.message.split("\n")[0]}\n\n`
        + "  npm run backup                  see why the backup fails\n"
        + "  npm run build:packs -- --force  only if you mean to discard packs/ as it is\n");
      process.exit(1);
    }
  };

  // Nothing built at all (a fresh clone, CI) has nothing to lose and needs no
  // backup. An undeclared pack left in packs/ counts as built: the prune at the
  // end deletes it.
  const orphans = orphanPacks();
  const builtAny = orphans.length > 0 || packs.some(({ name }) => fs.existsSync(path.join(outRoot, name)));
  if (!marker && !builtAny) {
    console.log("  no sync marker and nothing built yet — nothing to lose, no backup needed");
  } else if (!marker) {
    console.log("  no comparable sync marker — taking a backup before building");
    await backupOrRefuse("first-build", "no sync marker");
  } else {
    const { hashes: all, unreadable } = await fingerprintBuilt([...packs.map((p) => p.name), ...orphans]);
    const now = Object.fromEntries(Object.entries(all).filter(([n]) => !orphans.includes(n)));
    // Own keys only: the names are folder names, and `marker` is parsed JSON.
    const has = (o, n) => Object.hasOwn(o, n);
    const isOrphan = (n) => orphans.includes(n);
    if (unreadable.length) {
      const lockedOnes = unreadable.filter((u) => !isOrphan(u.name));
      const strayOnes = unreadable.filter((u) => isOrphan(u.name));
      console.error(
        "\nREFUSING TO BUILD — these built packs could not be read, so the guard cannot tell\n"
        + "whether they hold edits made inside Foundry:\n\n"
        + unreadable.map((u) => `  ${u.name}${isOrphan(u.name) ? " (not in system.json)" : ""}  ${u.reason}`).join("\n")
        + "\n\n"
        + (lockedOnes.length
          ? "Usually a running Foundry server holds them locked. Stop it (or close the world)\n"
            + "and build again. On Linux and macOS the build would NOT fail on that lock by itself.\n\n"
          : "")
        + (strayOnes.length
          ? "A pack that isn't in system.json is one Foundry doesn't open, so a running server\n"
            + "isn't the cause there: an empty or half-deleted folder fails like this. Look inside\n"
            + "it, and if it holds nothing you need, move it out of packs/ by hand. That keeps the\n"
            + "guard on every other pack, which --force does not.\n\n"
          : "")
        + "  npm run build:packs -- --force  only if you mean to discard whatever ALL of packs/ holds\n");
      process.exit(1);
    }
    // Drift is judged on the declared packs and the undeclared ones together, so
    // one refusal names every pack at risk. A declared pack's refusal used to
    // exit first and hide an undeclared one's, and its advice (run
    // extract:packs) left the undeclared pack's edits behind.
    const drifted = Object.keys(now).filter((n) => has(marker, n) && marker[n] !== now[n]);
    // The undeclared packs the prune below will delete, judged the same way.
    // An unreadable one already refused above. One that changed since the last
    // sync refuses here; one with no baseline is backed up below; one that
    // matches its baseline holds nothing the YAML lacks, and goes.
    const orphanDrifted = orphans.filter((n) => has(marker, n) && has(all, n) && marker[n] !== all[n]);
    if (drifted.length || orphanDrifted.length) {
      console.error(
        "\nREFUSING TO BUILD — packs/ has changed since the last build or extract.\n\n"
        + [...drifted, ...orphanDrifted.map((n) => `${n} (not in system.json)`)].map((n) => `  ${n}`).join("\n")
        + "\n\nThat means a compendium was edited inside Foundry. A build recompiles\n"
        + "packs/ FROM src/packs/, so those edits would be destroyed — and nothing can\n"
        + "recover them: packs/ is gitignored, LevelDB keeps no history, Foundry writes\n"
        + "no backups, and Volume Shadow Copies are days apart. This exact build cost\n"
        + "five hours of compendium work on 2026-08-04.\n\n"
        + (orphanDrifted.length
          ? "A pack marked (not in system.json) is deleted by a build, and extract:packs\n"
            + "doesn't read it. If an older ref is checked out, check the newer one out first.\n"
            + "If the pack was removed or renamed on purpose, declare it again under its old\n"
            + "name, run extract:packs to fold its edits into src/packs/<old name>, and then\n"
            + "remove it, or move src/packs/<old name> to its new name and declare that. To\n"
            + "drop it as it is, move packs/<name> out of packs/ by hand: that keeps the guard\n"
            + "on every other pack, which --force does not.\n\n"
          : "")
        + (drifted.length ? "  npm run extract:packs           fold the world's edits into src/packs/ first\n" : "")
        + "  npm run backup                  snapshot packs/ and both worlds\n"
        + "  npm run build:packs -- --force  only if you mean to discard those edits\n");
      process.exit(1);
    }
    // A pack that is built and readable but has no baseline of its own is as
    // unknown as a pack with no marker at all (review #34 finding 182). The
    // re-stamp records only the packs it could read, and a run that fails exits
    // before it, so a pack first built in that run has no entry either. The
    // drift test above skips such a pack, and the build used to recompile it
    // with no comparison and no backup.
    const unbaselined = Object.keys(now).filter((n) => !has(marker, n));
    const orphanUnbaselined = orphans.filter((n) => has(all, n) && !has(marker, n));

    if (unbaselined.length || orphanUnbaselined.length) {
      const named = [...unbaselined, ...orphanUnbaselined.map((n) => `${n} (not in system.json)`)];
      console.log(`  no baseline for ${named.join(", ")} — taking a backup before building`);
      await backupOrRefuse(unbaselined.length ? "no-baseline" : "orphan", "no baseline for those packs");
    }
  }
}

let failed = false;

for (const { name } of packs) {
  const src = path.join(srcRoot, name);
  const out = path.join(outRoot, name);

  try {
    if (mode === "build") {
      if (!fs.existsSync(src)) throw new Error(`no YAML source at src/packs/${name}`);
      // Compaction leaves orphaned .ldb files behind, so build into a clean directory.
      fs.rmSync(out, { recursive: true, force: true });
      await compilePack(src, out, { yaml: true, recursive: true });
      console.log(`  built    ${name.padEnd(30)} ${String(countYaml(src)).padStart(3)} docs`);
    } else {
      // A pack DECLARED but never BUILT has nothing to extract and nothing to
      // lose — skip it rather than fail. Failing here was a circular trap: the
      // failed run exited before re-stamping the sync marker, so the next
      // build refused on stale "drift" that extract had already folded in, and
      // re-running extract failed the same way forever. Hit on 2026-08-04, the
      // first time a new pack (backgrounds-custom) was declared since the
      // guard was written.
      if (!fs.existsSync(out)) {
        console.log(`  skipped  ${name.padEnd(30)} (declared but not built yet — nothing to extract)`);
        continue;
      }
      await extractPack(out, src, { yaml: true, clean: true });
      console.log(`  extracted ${name.padEnd(29)} ${String(countYaml(src)).padStart(3)} docs`);
    }
  } catch (err) {
    console.error(`  FAILED   ${name.padEnd(30)} ${err.message}`);
    failed = true;
  }
}

// A pack removed from system.json leaves its built directory behind forever:
// nothing here ever looked at what was already in packs/, only at what was
// declared. Three orphans from the removed 1e generator packs sat there for days,
// and they SHIP — the release zip takes packs/ wholesale, so a deleted pack keeps
// going out to users. Prune on build, and say which, rather than deleting quietly.
// The guard above has already compared each one with its baseline, or backed it
// up, before this runs (TOOLS-13); only --force reaches here unguarded.
if (mode === "build") {
  for (const name of orphanPacks()) {
    fs.rmSync(path.join(outRoot, name), { recursive: true, force: true });
    console.log(`  pruned   ${name.padEnd(30)} (not in system.json)`);
  }
}

if (failed) process.exit(1);

// Re-stamp the sync marker: after either direction succeeds, packs/ and
// src/packs agree, and THAT state is the baseline the next build compares
// against. Written last so a failed run never moves the baseline forward —
// a marker that advanced past work nobody folded in would silently re-arm the
// exact loss this guards.
try {
  const { hashes, unreadable } = await fingerprintBuilt();
  // An undeclared pack still in packs/ KEEPS the baseline it had. An extract
  // neither reads nor prunes it, so a re-stamp of the declared packs alone
  // dropped its entry, and the next build saw "no baseline", took a backup and
  // pruned it: a refusal turned into a deletion by the very extract its
  // advice asks for. Never re-fingerprint it here instead, which would record
  // its edited state as the baseline and let the next build prune it with no
  // backup at all. In build mode the prune above has removed them, so this
  // carries nothing unless a prune failed.
  const prior = fs.existsSync(SYNC_MARKER) ? JSON.parse(fs.readFileSync(SYNC_MARKER, "utf8")) : null;
  const leftovers = orphanPacks();
  if (prior?.__format === MARKER_FORMAT && prior.packs) {
    for (const name of leftovers) {
      if (Object.hasOwn(prior.packs, name)) hashes[name] = prior.packs[name];
    }
  }
  fs.writeFileSync(SYNC_MARKER,
    JSON.stringify({ __format: MARKER_FORMAT, packs: hashes }, null, 2) + "\n");
  if (mode === "extract" && leftovers.length) {
    console.error(`  WARNING  ${leftovers.map((n) => `packs/${n}`).join(", ")} ${leftovers.length === 1 ? "isn't" : "aren't"} `
      + "in system.json, so nothing was extracted from it; the next build checks it against its last baseline, "
      + "or backs it up if it has none, before it deletes it");
  }
  if (unreadable.length) {
    console.error(`  WARNING  no baseline recorded for ${unreadable.map((u) => `${u.name} (${u.reason})`).join(", ")} `
      + "— the next build cannot compare them");
  }
} catch (err) {
  console.error(`  WARNING  could not write ${path.basename(SYNC_MARKER)} — the next build will `
    + `have no baseline and will back up instead of comparing (${err.message})`);
}

console.log(`${mode === "build" ? "Built" : "Extracted"} ${packs.length} packs.`);
