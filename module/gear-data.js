/**
 * The gear pool's data, and the author-time half of gear: which packs a gear
 * name resolves across and in what order (CANONICAL_GEAR_PACKS), where a spell
 * grant resolves (SPELL_PACKS), the grant spellings that name a differently
 * named pack item (GEAR_ALIASES), the two spell-grant parsers, and
 * `buildGearItem`, which turns an inline record into an item's type and system.
 *
 * module/gear.js does the resolving at runtime and re-exports all six names, so
 * the system's own files and the probes still import them from there. The Node
 * tools import this file directly: barebones.mjs and marketplace.mjs author items
 * with `buildGearItem`, every importer and audit that knows the aliases reads
 * this map, and the ones that scan "what the resolver can reach" (barebones.mjs,
 * class-backgrounds.mjs, item-usage.mjs, ref-audit.mjs) scan CANONICAL_GEAR_PACKS.
 * Until 2026-12-15 each of them carried its own copy, kept in step by hand.
 *
 * So no Foundry global may be read here at load, and the only import is
 * icons.js, which has none either. `npm run check:refs` imports this file in
 * Node, so breaking that fails the check rather than an importer run.
 */

import { iconForItem } from "./icons.js";

// Packs searched to resolve a gear name, in precedence order — an earlier pack
// wins a name collision. Spellbook packs are separate (spell grants route there).
//
// `market-goods` comes after every type pack (only background-items follows it)
// and is still a full member: it holds real gear that only
// the shop happened to stock (a Sedative, a Sewing Kit), and a background that
// grants one must resolve it. Leaving it out silently split the pool in two — the
// importer saw those items and skipped authoring them, while this list could not
// reach them, so the grant resolved to nothing. Any pack an importer counts as
// "already in the pool" MUST be listed here.
export const CANONICAL_GEAR_PACKS = [
  "air-bladder.expeditionary-gear",
  "air-bladder.tools",
  // Holds Lodestone, moved here 2026-07-29 when the one-item `extra` pack was
  // retired -- so the three backgrounds that grant it by name still resolve.
  "air-bladder.trinkets",
  "air-bladder.weapons",
  "air-bladder.armor",
  "air-bladder.market-goods",
  // The distinctive one-off items each background grants (Alchemical Sigils,
  // Catring, …), consolidated out of the type packs by tools/import/background-items.mjs.
  // Last in precedence: every name here is unique, so ordering is belt-and-braces.
  "air-bladder.background-items",
];

/**
 * Where a by-NAME spell grant ("Spellbook (Shield)") resolves: the canon
 * spellbooks, then the background-items pack, which holds the ONE granted
 * spell Cairn lacks — the class backgrounds' Shield (BECMI). It lived in the
 * More Spellbooks pack until 2026-09-14, when that pack was REMOVED from the
 * repo (user ruling: "including it was a mistake" — 217 non-SRD spells from
 * cairnrpg.com's extended list, none of them GLOG-worded, and two thirds of
 * the GLOG random pool by accident). The spell branch of resolveGearItem
 * filters the index by TYPE, so a background-items ITEM sharing a spell's
 * name can never answer a spellbook grant.
 */
export const SPELL_PACKS = ["air-bladder.spellbooks", "air-bladder.background-items"];

// Genuine spelling variants — NOT mere casing (the resolver is already
// case-insensitive). Key: lowercased grant spelling → canonical pack item name.
export const GEAR_ALIASES = new Map([
  ["lockpick", "Lockpicks"],
  ["hand drill", "Hand-Drill"],
  ["torches", "Torch"],
  ["rope (25ft)", "Rope"],
  ["chain (10ft)", "Chain, 10ft"],
  ["chains (10ft)", "Chain, 10ft"],
  ["chains", "Chain, 10ft"],
  ["chain", "Chain, 10ft"],
  ["pole (10ft)", "Pole, 10ft"],
  ["pole", "Pole, 10ft"],
  ["plate", "Plate Mail"],
  // The pack item carries the SRD shop's plural spelling, pairing it with
  // "Complex Instruments (Bagpipes, Fiddle, etc.)"; Jongleur grants the singular.
  ["simple instrument (pipes, lute, etc.)", "Simple Instruments (Pipes, Lute, etc.)"],
  ["boltcutters", "Bolt Cutters"],
  // The shop's tent IS the pool's tent: the barebones item is already bulky
  // with "fits 2" as its description. Without this the shop cannot see it and
  // authors a second, identical tent as a market-only good.
  ["tent (fits 2)", "Tent"],
]);

/**
 * A grant may name a spell as "Spellbook (X)", "Scroll (X)", or "X Spellbook".
 * Return the bare spell name X (to resolve against SPELL_PACKS), else null.
 */
export const spellNameFromGrant = (name) => {
  const s = String(name).trim();
  const m =
    s.match(/^spellbook\s*\((.+)\)$/i) ||
    s.match(/^scroll\s*\((.+)\)$/i) ||
    s.match(/^(.+?)\s+spellbook$/i);
  return m ? m[1].trim() : null;
};

/**
 * True when a grant names a SCROLL specifically ("Scroll (X)") rather than a book
 * ("Spellbook (X)", "X Spellbook"). Both route to the same spell in the spellbook
 * packs, but a scroll must resolve to a single-use petty item, a book to the
 * slot-taking spellbook — spellNameFromGrant deliberately erases that difference,
 * so resolveGearItem consults this to decide which to build.
 */
export const isScrollGrant = (name) => /^scroll\s*\(.+\)$/i.test(String(name).trim());

/**
 * Author-time inference: map an inline {name, tags, uses/charges, description,
 * cost} record to an item's {type, system}. The one place tag→field inference
 * lives. Rules:
 *   - a whole-string dice tag (d6, d8, d6+d6, 2d6) → weapon + damageFormula
 *   - an "N Armor" tag                             → armor + system.armor = N
 *   - "petty" → weightless, "bulky" → bulky, "blast" → blast (weapons)
 *   - uses / charges / maxCharges → uses{value,max}; else lift "N use(s)" from prose
 * Weapon wins over armor when a record carries both (e.g. a bow tagged 1 Armor).
 */
export const buildGearItem = (g) => {
  const tags = g.tags ?? [];
  const lower = tags.map((t) => String(t).toLowerCase());
  const damageTag = tags.find((t) => /^\s*\d*d\d+(\s*\+\s*\d*d\d+)*\s*$/i.test(String(t)));
  const armorTag = tags.find((t) => /armor/i.test(String(t)));

  // "charges" is the relabelled "uses" field (relic-style items); fold either
  // spelling into uses. A structured count always beats a prose one.
  let usesMax = g.uses ?? g.maxCharges ?? g.charges ?? 0;
  let usesValue = g.uses ?? g.charges ?? usesMax;
  if (!usesMax) {
    const m = String(g.description ?? "").match(/\b(\d+)\s+uses?\b/i);
    if (m) { usesMax = Number(m[1]); usesValue = usesMax; }
  }

  const system = {
    description: g.description ?? "",
    weightless: lower.includes("petty"),
    bulky: lower.includes("bulky"),
    equipped: false,
    cost: g.cost ?? 0,
    quantity: 1,
    uses: { value: usesValue, max: usesMax },
  };

  let type = "item";
  if (damageTag) {
    type = "weapon";
    system.damageFormula = String(damageTag).trim();
    system.criticalDamage = "";
    system.blast = lower.includes("blast");
  } else if (armorTag) {
    type = "armor";
    const n = parseInt(String(armorTag), 10);
    system.armor = Number.isNaN(n) ? 1 : n;
  }
  return { name: g.name, type, img: iconForItem(type, g.name), system };
};
