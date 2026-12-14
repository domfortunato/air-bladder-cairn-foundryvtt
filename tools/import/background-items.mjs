#!/usr/bin/env node
/**
 * Consolidate the "special" background-granted items into one pack.
 *
 * Most gear items are standard kit filed by mechanical type (armor, weapons, …).
 * But the 2e/Barebones backgrounds also grant ~260 distinctive one-off items
 * (Alchemical Sigils, Catring, Twin daggers, Homunculus…) that were scattered
 * across the type packs by their type, cluttering "Armor" with 13 oddments and so
 * on. This relocates every item granted by EXACTLY ONE background (and by nothing
 * standard) into src/packs/background-items/. Generic gear that several
 * backgrounds share (Hammer, Shovel, Short sword…) stays in the type packs.
 *
 * Safe because resolution is BY NAME across CANONICAL_GEAR_PACKS (module/gear.js)
 * and an item's TYPE lives on the item, not the pack — a moved armor item is still
 * armor. background-items MUST be listed in CANONICAL_GEAR_PACKS or grants of the
 * moved items resolve to nothing.
 *
 * This is a POST-IMPORT step, like item-icons.mjs / table-icons.mjs: run it after
 * barebones.mjs (which authors gear into the type packs), then
 * `npm run build:packs`. backgrounds-2e.mjs authors no gear: it rewrites
 * background text and merges its hand-listed ADDITIONS, which today add only
 * containers and coin. Rerun this after it if an ADDITIONS entry ever grants an
 * item. Idempotent — an item already in background-items is left alone, unless
 * this run moves a same-named item in from a type pack: then the type-pack copy
 * replaces it, because that's the one resolution has been handing out (see the
 * dedupe below).
 *
 *   node tools/import/background-items.mjs [--dry]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const YAML = require("js-yaml");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DRY = process.argv.includes("--dry");
const PP = (...a) => path.join(ROOT, "src", "packs", ...a);
const readPack = (p) => {
  const dir = PP(p);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => n.endsWith(".yml"))
    .map((f) => ({ file: path.join(dir, f), base: f, doc: YAML.load(fs.readFileSync(path.join(dir, f), "utf8")) }))
    .filter((e) => e.doc);
};

// The type packs that hold background specials. market-goods is left alone (its
// items are shop stock, never background-only).
const SOURCE_PACKS = ["expeditionary-gear", "tools", "trinkets", "weapons", "armor"];
const DEST = "background-items";

// mirror module/gear.js
const GEAR_ALIASES = new Map([["lockpick","Lockpicks"],["hand drill","Hand-Drill"],["torches","Torch"],["rope (25ft)","Rope"],["chain (10ft)","Chain, 10ft"],["chains (10ft)","Chain, 10ft"],["chains","Chain, 10ft"],["chain","Chain, 10ft"],["pole (10ft)","Pole, 10ft"],["pole","Pole, 10ft"],["plate","Plate Mail"],["simple instrument (pipes, lute, etc.)","Simple Instruments (Pipes, Lute, etc.)"],["boltcutters","Bolt Cutters"],["tent (fits 2)","Tent"]]);
// decode &amp; LAST so a literal "&amp;#039;" doesn't double-unescape into "'".
const decode = (s) => String(s).replace(/&#0?39;/g,"'").replace(/&apos;/g,"'").replace(/&amp;/g,"&");
const spell = (n) => { const s=decode(n).trim(); const m=s.match(/^spellbook\s*\((.+)\)$/i)||s.match(/^scroll\s*\((.+)\)$/i)||s.match(/^(.+?)\s+spellbook$/i); return m?m[1]:null; };
const norm = (n) => { if(n==null) return null; if(spell(n)) return null; const raw=decode(n).trim(); return (GEAR_ALIASES.get(raw.toLowerCase())??raw).toLowerCase(); };

// keep       = names a NON-background consumer references (marketplace, hireling, default gear, alias targets).
// bgSources  = name -> the distinct backgrounds that grant it. "Special" == granted by exactly ONE
//              (the one-off items like Alchemical Sigils); generic gear several backgrounds share
//              (Hammer, Shovel, Short sword) stays in the type packs. Bonds count as one source.
const keep = new Set();
const bgSources = new Map();
const addKeep = (n) => { const k=norm(n); if(k) keep.add(k); };
const addBg = (n, src) => { const k=norm(n); if(!k) return; (bgSources.get(k) ?? bgSources.set(k, new Set()).get(k)).add(src); };

for (const { doc } of readPack("backgrounds-2e")) { for (const g of doc.system?.startingGear ?? []) addBg(g.name, doc.name); for (const t of doc.system?.tables ?? []) for (const o of t.options ?? []) for (const it of o.items ?? []) addBg(it.name, doc.name); }
for (const { doc } of readPack("backgrounds-barebones")) for (const g of doc.system?.startingGear ?? []) addBg(g.name, doc.name);
for (const { doc } of readPack("tables-2e")) for (const r of doc.results ?? []) for (const sc of ["air-bladder","cairn"]) for (const it of r.flags?.[sc]?.items ?? []) addBg(it.name ?? it, "bond");
// v13 split `TableResult#text` in two and the halves went to DIFFERENT fields: a
// text row's value is `description`, a document row's is `name`. Reading `r.text`
// made the marketplace contribute NOTHING to `keep`, which does not error — it
// quietly widens "special background item" to include gear the shop sells, and
// this tool MOVES the files it classifies. Hence the floor below.
for (const { doc } of readPack("marketplace")) {
  for (const r of doc.results ?? []) addKeep((r.type === "text" ? r.description : r.name) ?? "");
}
if (!keep.size) {
  console.error("the marketplace contributed no item names — the TableResult row schema has "
    + "moved under this importer, so it is reading nothing rather than finding nothing. "
    + "Relocating on this basis would move shop gear into the background pack.");
  process.exit(1);
}
// The hireling careers' gear is a NON-background consumer too. This read sat in
// a `catch {}`, so a missing or unparseable file quietly widened "special"
// exactly as the marketplace floor above describes. A failed read stops the run
// now, and so does a walk that finds no names.
const CAREERS = "module/npc-careers-2e.json";
let careers;
try {
  careers = JSON.parse(fs.readFileSync(path.join(ROOT, CAREERS), "utf8"));
} catch (e) {
  console.error(`could not read ${CAREERS} (${e.message}). Its gear is part of what stays in the `
    + "type packs, so relocating without it would move hireling gear into the background pack.");
  process.exit(1);
}
let careerNames = 0;
const walk = (o) => {
  if (Array.isArray(o)) o.forEach(walk);
  else if (o && typeof o === "object") {
    if (typeof o.name === "string" && (o.uses !== undefined || o.tags !== undefined || o.equipped !== undefined)) {
      addKeep(o.name);
      careerNames++;
    }
    Object.values(o).forEach(walk);
  }
};
walk(careers);
if (!careerNames) {
  console.error(`${CAREERS} contributed no item names — its gear schema has moved under this `
    + "importer, so it is reading nothing rather than finding nothing. "
    + "Relocating on this basis would move hireling gear into the background pack.");
  process.exit(1);
}
["Rations","Torch"].forEach(addKeep);
for (const t of GEAR_ALIASES.values()) addKeep(t);

/** A "special" background item: granted by exactly one background, and by nothing standard. */
const isBackgroundItem = (name) => { const k = norm(name); const s = k && bgSources.get(k); return !!s && s.size === 1 && !keep.has(k); };

// ---- relocate --------------------------------------------------------------
const destDir = PP(DEST);
if (!DRY) fs.mkdirSync(destDir, { recursive: true });
const destIds = new Set(readPack(DEST).map((e) => e.doc._id));

// Dedupe on NAME, not on _id.
//
// Gear resolution is by name: module/gear.js walks CANONICAL_GEAR_PACKS and takes
// the first index entry whose name matches. So two GEAR documents sharing a name
// ARE duplicates however their ids differ — one of them is unreachable, and it is
// the one in whichever pack comes later, i.e. always the background-items copy.
// A spellbook isn't: gear.js keeps spell names and gear names apart, so armor's
// Shield and background-items' Shield spellbook both resolve. This test is by
// name alone and doesn't know that; it's safe today only because Shield isn't a
// special item (isBackgroundItem).
//
// This used to test `destIds.has(doc._id)`. That worked only while both copies
// descended from the same document. Four items (Acid, Marbles, Iron Tongs,
// Sextant) had been re-authored with FRESH ids, so the id test missed, the move
// branch fired, and the script filed a second copy inside background-items
// itself — turning 17 cross-pack collisions into 4 worse in-pack ones. Measured
// 2026-07-29; the by-id check had left all 17 in place for weeks.
const destByName = new Map(readPack(DEST).map((e) => [String(e.doc.name).toLowerCase(), e]));

// What a player can actually tell apart. Identity and bookkeeping fields (_id,
// _key, _stats, sort, folder) are excluded on purpose: two copies of Acid differ
// only in _id, and reporting that as a content change would cry wolf on every
// run and train the reader to skim past the line that matters.
const contentOf = (d) => JSON.stringify({
  name: d.name, type: d.type, img: d.img, system: d.system, flags: d.flags, effects: d.effects,
});

let moved = 0, deduped = 0;
const byPack = {};
const replaced = [];
for (const pack of SOURCE_PACKS) {
  for (const { file, base, doc } of readPack(pack)) {
    if (!isBackgroundItem(doc.name)) continue;
    const key = String(doc.name).toLowerCase();
    const twin = destByName.get(key);
    if (twin) {
      // Both exist. Keep the SOURCE copy's content and drop the DEST one, then
      // fall through to the move. Deliberately conservative: the source copy is
      // the one that has been WINNING resolution all along (type packs precede
      // background-items in CANONICAL_GEAR_PACKS), so consolidating cannot change
      // what a character is handed. It also happened to be the better document in
      // every observed case -- the DEST copies of Iron Tongs and Sextant had lost
      // their tools.svg class icon to the generic bag, and the DEST Marbles said
      // weightless:true where the SRD's Astrologer line marks no (_petty_).
      if (contentOf(twin.doc) !== contentOf(doc)) replaced.push(doc.name);
      deduped++;
      if (!DRY) fs.rmSync(twin.file);
      destByName.delete(key);
    }
    (byPack[pack] ??= []).push(doc.name);
    moved++;
    destByName.set(key, { file: path.join(destDir, base), base, doc });
    if (!DRY) fs.renameSync(file, path.join(destDir, base));
  }
}

console.log(`\n${DRY ? "[dry] would move" : "moved"}: ${moved} item(s) into src/packs/${DEST}/  |  deduped: ${deduped}`);
for (const [pack, names] of Object.entries(byPack)) console.log(`  from ${pack} (${names.length}): ${names.sort().join(", ")}`);
// Name a dedupe that actually discarded different content, so a silent content
// change can never hide inside a routine "deduped: N".
if (replaced.length) {
  console.log(`  ${DRY ? "would replace" : "replaced"} ${replaced.length} DIFFERING ${DEST} copy(ies) with the type-pack version: ${replaced.sort().join(", ")}`);
}
