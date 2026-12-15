import { warmPackDocuments } from "./compendium.js";

/**
 * Shared gear resolution for Air Bladder.
 *
 * Gear has one source of truth: it lives in the shipped Item compendia.
 * Character generation (2e AND Barebones), hireling loadouts, bonds, and the
 * marketplace all reference an item BY NAME and resolve it here — so a fix to a
 * pack item reaches everywhere it is granted. Those packs are TEMPLATES, not a
 * Warden's workbench: a system update replaces them wholesale, so an edit made
 * inside one in Foundry lasts only until then (as core's own unlock warning
 * says).
 *
 * This is the resolve-time half. The author-time half (turning an inline
 * {name, tags, uses, ...} record into an item's type/system fields) is
 * `buildGearItem`, and it lives in gear-data.js, apart from resolveGearItem,
 * with the pack lists, the aliases and the two spell-grant parsers. That file
 * has no Foundry in it, so the importers and audits under tools/ import it
 * directly rather than keeping copies. This file re-exports all six names, so
 * nothing that imports them from here had to change.
 *
 * What's in hand (held lights, books and shields, Hands full, Both hands,
 * lighting and its chat card) lived here too until 2026-12-15. It's
 * in-hand.js's now, with the light vocabulary. This file keeps resolution,
 * loadout order and capacity, and imports from in-hand.js the three names it
 * still reads: `LIGHT_FUEL` and `isLightGear` for the light band, and
 * `isGrimoireBook` for `findMatchingStack`. It doesn't re-export them, so
 * import in-hand names from in-hand.js. That file never imports this one.
 *
 * This file can't be imported in Node itself. Nothing in it reads a Foundry
 * global at load (they're read inside function bodies), but glog.js and
 * utils.js import settings.js, which loads config.js (it writes CONFIG) and
 * settings-menus.js (it reads `foundry` at load).
 */

import { SPELLSCROLL_ICON, SPELLBOOK_ICON } from "./icons.js";
import { CANONICAL_GEAR_PACKS, SPELL_PACKS, GEAR_ALIASES, spellNameFromGrant, isScrollGrant } from "./gear-data.js";
import { glogEnabled, grimoiresEnabled, GLOG_PACK, GLOG_SPELL_PACKS, GLOG_NAME_ALIASES } from "./glog.js";
import { isBulky } from "./utils.js";
import { LIGHT_FUEL, isLightGear, isGrimoireBook } from "./in-hand.js";

export {
  CANONICAL_GEAR_PACKS, SPELL_PACKS, GEAR_ALIASES, spellNameFromGrant, isScrollGrant, buildGearItem,
} from "./gear-data.js";

/* -------------------------------------------------------------------------- */
/*  What a granted item IS, for ordering it                                     */
/* -------------------------------------------------------------------------- */

/** Food, which sits at the very bottom of a granted loadout. */
export const RATIONS_RE = /\brations?\b/i;

/**
 * The six ordering bands a granted loadout is arranged into, lowest first.
 * Tested IN ORDER, which is what settles the overlaps: the Candle Helmet is
 * `type: "armor"`, so it files as armor rather than as a light, and a
 * spellbook named for a candle would still file as a book — type outranks
 * name throughout.
 *
 * `book` (2026-08-21, user ask): spellbooks and spellscrolls sort together
 * near the top, directly after weapons and armor. One band for both because
 * they are one TYPE — a scroll is a spellbook with the `scroll` flag — and
 * a type test is the only marker that survives renaming a spell.
 */
export const GRANT_BANDS = { weapon: 0, armor: 1, book: 2, other: 3, light: 4, rations: 5 };

/** Which band a built item belongs to. @param {Object} item @returns {Number} */
export const grantBand = (item) => {
  if (item?.type === "weapon") return GRANT_BANDS.weapon;
  if (item?.type === "armor") return GRANT_BANDS.armor;
  if (item?.type === "spellbook") return GRANT_BANDS.book;
  const name = String(item?.name ?? "");
  if (RATIONS_RE.test(name)) return GRANT_BANDS.rations;
  if (isLightGear(name)) return GRANT_BANDS.light;
  return GRANT_BANDS.other;
};

/**
 * Arrange a freshly built loadout and write each item's `sort`: weapons, then
 * armor, then everything else in the order the generator built it, then the
 * light sources with each one's fuel directly beneath it, then Rations.
 *
 * `sort` is Foundry's own field and the one `_sortItemsForDisplay` honours when
 * drag-to-reorder is on, so the player can still drag any row afterwards and
 * the printed page follows without knowing this function exists. Spaced by
 * CONST.SORT_INTEGER_DENSITY, matching core, so `performIntegerSort` has room
 * to insert between two rows rather than having to renormalise the whole list
 * on the first drag.
 *
 * Stable within a band: the "everything else" band keeps build order, which is
 * the order the generator granted things in and the only order it has.
 *
 * @param {Object[]} items  built item payloads, mutated in place and returned
 * @returns {Object[]}
 */
export const orderGrantedItems = (items) => {
  const list = items ?? [];
  const bands = [[], [], [], [], [], []];
  for (const item of list) bands[grantBand(item)].push(item);

  // The light band pairs up: each fuel goes directly beneath the source it
  // feeds. A fuel whose source was never granted keeps its place in the band
  // rather than being dropped or promoted — an oil can with no lamp is still
  // lamp oil, and the Warden can see they are short a lamp.
  const lights = bands[GRANT_BANDS.light];
  const sources = lights.filter((i) => !LIGHT_FUEL.has(String(i.name ?? "").trim().toLowerCase()));
  const fuels = lights.filter((i) => LIGHT_FUEL.has(String(i.name ?? "").trim().toLowerCase()));
  const paired = [];
  const placed = new Set();
  for (const source of sources) {
    paired.push(source);
    const lower = String(source.name ?? "").toLowerCase();
    for (const fuel of fuels) {
      if (placed.has(fuel)) continue;
      const feeds = LIGHT_FUEL.get(String(fuel.name ?? "").trim().toLowerCase());
      if (feeds && lower.includes(feeds)) { paired.push(fuel); placed.add(fuel); }
    }
  }
  // An orphan keeps its place rather than being tracked on the payload itself:
  // a scratch property set on a built item would ride into the created document.
  for (const fuel of fuels) if (!placed.has(fuel)) paired.push(fuel);
  bands[GRANT_BANDS.light] = paired;

  const ordered = bands.flat();
  ordered.forEach((item, i) => { item.sort = (i + 1) * CONST.SORT_INTEGER_DENSITY; });
  return ordered;
};

/**
 * A single-use petty scroll built from a resolved spellbook document: the SAME
 * spellbook type with `scroll` ticked, the spell's own text as its description, and
 * stored under the bare spell name — the inventory row adds the "Spellscroll — "
 * prefix at display time, exactly as it does for a book. THE one definition of
 * "what a scroll is", shared by named scroll grants (resolveGearItem) and the
 * random-scroll path (character-generator.js randomScrollItem) so the two cannot
 * drift.
 *
 * This used to emit `type: "item"` under the name "Spellscroll — X", which made a
 * generated scroll a THIRD representation no Warden could author or recognise: not
 * a spellbook, not flagged, identifiable only by a word in its name (which is what
 * `iconForItem` keys the scroll art off). `CairnItem._preUpdate` re-pins petty and
 * the use count on every write, so the values below are the initial state rather
 * than the only thing holding the invariant.
 */
export const spellScrollItem = (book, { quantity = 1, uses } = {}) => ({
  name: book.name,
  type: "spellbook",
  img: SPELLSCROLL_ICON,
  system: {
    // toObject() rather than deepClone — see resolveGearItem. The spread saved
    // this one from mutating the pack, but it also copied prepared/derived
    // fields off the live model into stored data.
    ...book.system.toObject(),
    scroll: true,
    weightless: true,
    equipped: false,
    quantity,
    uses: { value: uses ?? 1, max: 1 },
  },
});

/**
 * Resolve-time: find a gear item by name across the canonical packs
 * (case-insensitive, honouring aliases and spell routing) and return a fresh
 * owned-item payload — a deep clone, so the pack document is never mutated — with
 * per-grant quantity/uses overrides applied. Returns null on a miss (and warns);
 * generation should degrade gracefully rather than throw.
 *
 * Still not cached: the match is found in the pack INDEX (names only, kept in
 * memory and updated live when a document changes), then that one document is
 * materialized with `getDocument`. So an edit to a pack item is reflected on the
 * next resolve (until an update replaces the pack — see the module docblock)
 * without loading every document in eight packs.
 *
 * This runs once per gear name, and `getDocuments()` was walking ~1,000 documents
 * across eight packs each time to read one name off each. Measured on the dev
 * world (Foundry 14.365): twenty names went 34.5s -> 5.2s, and the six a typical
 * Kettlewright character carries cost 1.8s cold (building the indexes, once per
 * session) and 0ms warm, against ~1.7s PER NAME before.
 */
export const resolveGearItem = async (name, { quantity = 1, uses } = {}) => {
  let found = null;
  for (const { pack, entry } of await gearEntries(name)) {
    const doc = await pack.getDocument(entry._id);
    if (doc) { found = doc; break; }
  }
  if (!found) {
    console.warn(`resolveGearItem: no item named "${name}" in the canonical packs`);
    return null;
  }

  return itemDataFromDocument(found, { quantity, uses, grantName: name });
};

/**
 * Fetch, ONE REQUEST PER PACK, the documents these grant names resolve to
 * (review #34 finding 207), so a loop that then resolves them one by one with
 * `resolveGearItem` reads the cache. That loop's every name was a server
 * request in series: a background's starting gear on every generation, swap
 * and re-deal, each Kettlewright item, Test ×10's lint. Each name is looked up
 * by `gearEntries`, resolveGearItem's own lookup; a miss is left for
 * resolveGearItem to warn about.
 * @param {Iterable<string>} names
 * @returns {Promise<void>}
 */
export const warmGearItems = async (names) => {
  const byPack = new Map();   // pack → [id]
  for (const name of names ?? []) {
    const [hit] = await gearEntries(name);
    if (!hit) continue;
    if (!byPack.has(hit.pack)) byPack.set(hit.pack, []);
    byPack.get(hit.pack).push(hit.entry._id);
  }
  await Promise.all([...byPack].map(([pack, ids]) => warmPackDocuments(pack, ids)));
};

/**
 * Where a grant name lives: every canonical pack whose INDEX carries it, in
 * pack order, with its entry. The one lookup `resolveGearItem` and
 * `warmGearItems` share, so the two cannot disagree about a name.
 * @param {string} name
 * @returns {Promise<{pack: CompendiumCollection, entry: object}[]>}
 */
const gearEntries = async (name) => {
  const spell = spellNameFromGrant(name);
  let targetName = spell ?? GEAR_ALIASES.get(String(name).trim().toLowerCase()) ?? name;
  // Under GLOG only GLOG and custom spells are used (ruling 2026-08-05):
  // spell grants resolve against the GLOG wordings and the custom set, with
  // canon EXCLUDED — a "Spellbook (Charm)" grant must come back scaling on
  // [dice]/[sum], not as the canon sentence. Non-spell gear is untouched.
  // Two canon spells exist in the GLOG list under NEW names (Marble Craze,
  // Missile Shield — see GLOG_NAME_ALIASES); the alias applies ONLY while GLOG
  // is in force, so canon-mode resolution never sees it. glog.js is imported
  // STATICALLY: a per-call `await import()` cost ~600ms every call in the live
  // page — once per resolved gear NAME — and glog.js → settings.js is a leaf
  // chain, no cycle.
  const useGlog = !!spell && glogEnabled();
  if (useGlog) targetName = GLOG_NAME_ALIASES.get(targetName.toLowerCase()) ?? targetName;
  const packs = spell
    ? (useGlog ? GLOG_SPELL_PACKS : SPELL_PACKS)
    : CANONICAL_GEAR_PACKS;
  const lower = String(targetName).toLowerCase();

  const hits = [];
  for (const key of packs) {
    const pack = game.packs.get(key);
    if (!pack) continue;
    // Spell names and gear names are TWO namespaces: a spell grant answers to a
    // spellbook only, a gear grant to anything but. background-items holds
    // both kinds since 2026-09-14 (the class backgrounds' Shield spellbook
    // beside their one-off items) and armor ships a Shield of its own, so
    // without this a plain "Shield" grant would depend on pack ORDER to find
    // the armor. check:refs keys its duplicate-name gate the same way.
    const entry = (await pack.getIndex()).find((e) => e.name.toLowerCase() === lower
      && (spell ? e.type === "spellbook" : e.type !== "spellbook"));
    if (entry) hits.push({ pack, entry });
  }
  return hits;
};

/**
 * A spellBOOK built from a resolved spell document, the inverse of
 * `spellScrollItem`: not petty, no uses, never equipped, the book art. For GLOG
 * without Grimoires (2026-11-20): the GLOG pack ships every spell as a SCROLL
 * (it was built when GLOG meant scrolls), so a book grant resolved there would
 * otherwise arrive as the pack stores it. The spell's GLOG wording and its
 * `glog` flag ride along in the copied system data.
 * @param {Item} book
 * @param {{quantity?: number}} [options]
 */
export const spellbookItem = (book, { quantity = 1 } = {}) => ({
  name: book.name,
  type: "spellbook",
  img: SPELLBOOK_ICON,
  system: {
    ...book.system.toObject(),
    scroll: false,
    weightless: false,
    equipped: false,
    quantity,
    uses: { value: 0, max: 0 },
  },
});

/**
 * A fresh owned-item payload built from an item DOCUMENT — the tail of
 * `resolveGearItem`, factored out 2026-09-14 for the Barebones table reader,
 * which hands over a row's own WORLD item rather than looking its name up in
 * the shipped packs (character-generator.js resolveBarebonesResult). One
 * definition, so a row's item and a named grant of the same thing arrive in
 * the same shape — the scroll rule included.
 *
 * @param {Item} doc
 * @param {{quantity?: number, uses?: number, grantName?: string}} [options]
 *   `grantName` is the wording the grant used, which is what decides the scroll
 *   question; it defaults to the document's own name.
 */
export const itemDataFromDocument = (doc, { quantity = 1, uses, grantName } = {}) => {
  // A "Scroll (X)" grant is the spell as a single-use petty scroll, not the
  // slot-taking book. Without this a background handing out a scroll silently
  // grants a full spellbook (and the sheet even labels it "Spellbook — X").
  // Under GLOG WITH GRIMOIRES, every spell grant is a scroll — "Spellbook (X)"
  // included: found magic is a scroll you copy into your grimoire, and
  // permanent books are treasure, never handed out (rulings 2 and 7,
  // 2026-08-05). Without Grimoires (2026-11-20) a book grant is a book; the
  // GLOG pack stores its spells as scrolls, so one resolved there is rebuilt
  // as a book (`spellbookItem`).
  if (doc.type === "spellbook" && (isScrollGrant(grantName ?? doc.name) || grimoiresEnabled())) {
    return spellScrollItem(doc, { quantity, uses });
  }
  if (doc.type === "spellbook" && doc.system?.scroll && doc.pack === GLOG_PACK && glogEnabled()) {
    return spellbookItem(doc, { quantity });
  }

  const item = {
    name: doc.name,
    type: doc.type,
    img: doc.img,
    // toObject(), NOT deepClone. `doc.system` is a TypeDataModel, and
    // foundry.utils.deepClone returns any non-plain object UNCHANGED — by
    // reference (common/utils/helpers.mjs:280-282, "Unsupported advanced
    // objects"). So this used to hand back the compendium document's own
    // system, and the two writes below mutated the pack in place: every item
    // resolved in a session aliased one object per pack entry, last write wins.
    // It was invisible until a grant asked for `uses`, because everything else
    // was writing the same value back.
    system: doc.system.toObject(),
  };
  item.system.quantity = quantity;
  if (uses != null) item.system.uses = { value: uses, max: uses };
  return item;
};

/**
 * The stack an arriving item may merge into — the ONE discriminator, shared by
 * the cross-sheet drag-move (actor-sheet.js `_onDropItem`) and the offer
 * delivery (item-offer.js), so the two can never disagree about what a stack
 * is. A stack is only a stack when the flag-shaped discriminators agree:
 * a spellbook and a spellscroll share name AND type (this file stores a
 * scroll under the bare spell name), so a plain name+type test merged a
 * dropped book into a scroll stack — the book was never created, and a
 * cross-actor drop deleted the source scroll while bumping the target's book
 * (review #9). A bound page and the loose book of the same spell are
 * different things (the page is the book's), and a GRIMOIRE never stacks at
 * all: each book carries its own pages, and quantity 2 on one document would
 * make two libraries indistinguishable. A SPENT scroll and a fresh one of the
 * same spell are different things too: the merge only adds quantity, so a
 * fresh scroll dropped on a spent one became uncastable, and a spent one
 * dropped on a fresh one became castable (review #34 finding 95). BROKEN
 * splits likewise (review #35). Any future
 * flag-style splitter joins this test rather than growing a new merge.
 * @param {CairnActor} actor  the receiving actor
 * @param {CairnItem|Object} itemLike  the arriving item or its plain data
 * @returns {CairnItem|null}
 */
export const findMatchingStack = (actor, itemLike) =>
  actor.items.find(
    (it) => it.name === itemLike.name && it.type === itemLike.type
      && !!it.system?.scroll === !!itemLike.system?.scroll
      && !!it.system?.bound === !!itemLike.system?.bound
      && !isGrimoireBook(it) && !isGrimoireBook(itemLike)
      && isSpentScroll(it) === isSpentScroll(itemLike)
      // A broken item and an intact one are different things for the same
      // reason (review #35): the merge only adds quantity, so an intact unit
      // arriving on a broken stack broke, and a broken one arriving on an
      // intact stack was mended.
      && !!it.system?.broken === !!itemLike.system?.broken
  ) ?? null;

/** A spellscroll whose single use is gone (the strike-through row). Plain data
 *  with no count at all is a fresh scroll: that is what `CairnItem#_preCreate`
 *  makes of it. */
const isSpentScroll = (itemLike) => {
  const value = itemLike.system?.uses?.value;
  return !!itemLike.system?.scroll && value !== undefined && (Number(value) || 0) < 1;
};

/**
 * What happens if `need` slots arrive on this actor? THREE verdicts.
 *
 * One test, because the same question was being spelled three different ways —
 * the drop handler's strict projected check for a thing, its `isEncumbered()`
 * check for everyone else, and the offer card's own arithmetic — and three
 * spellings of one rule is three things to drift. It sits beside
 * `findMatchingStack` for exactly that reason.
 *
 * THE THREE VERDICTS DIFFER IN WHO MAY BUY WHICH.
 *
 * - `"fits"` — nothing to decide.
 * - `"overburden"` — a PERSON (a character, an npc or a hireling) would be left
 *   with no free slot, which sets Hit Protection to 0 until something is
 *   dropped or handed away. This is the case the rules OWE, and an informed
 *   click may buy it: an accepted gift, generation, Fatigue. Ordinary
 *   acquisition (a drop, Create Item, the shop) does NOT ask this verdict for a
 *   person: it refuses only a person who has no free slot already
 *   (`isEncumbered`), so a buy at 9/10 lands, bulky or not — a feature by the
 *   2026-07-18 ruling.
 * - `"full"` — a THING, a companion or a monster has no room. NOBODY may buy
 *   this, on either route. "Overflow is owed, never merely allowed" is a rule
 *   about a person being handed what the rules give them; a sack has no Hit
 *   Protection to pay the cost with, so there is no cost to consent to — only
 *   "it does not fit". It is also the only answer that keeps an offer from
 *   disagreeing with the drop handler's own ContainerFull refusal.
 *
 * @param {CairnActor} actor
 * @param {Number} need  slots the arriving item wants: bulky 2, weightless 0, else 1
 * @returns {"fits"|"overburden"|"full"}
 */
export const capacityVerdict = (actor, need) => {
  const used = actor?.system?.slotsUsed ?? 0;
  const max = actor?.system?.slotsMax ?? 0;
  // Weightless costs nothing and can never fill anything — the same exemption
  // `createOwnedItem` already makes.
  if (need <= 0) return "fits";
  if (actor?.livesByPlayerRules) return used + need >= max ? "overburden" : "fits";
  return used + need > max ? "full" : "fits";
};

/**
 * Must this character drop something before taking a Fatigue instead of
 * Critical Damage? Only when they are ALREADY overburdened.
 *
 * The gate on the Fatigue bargain, ruled three times on 2026-10-02/03: every
 * press asked ("the Fatigue has to be paid for"); then only when the Fatigue
 * would not fit — `capacityVerdict(actor, 1)`, so 9 of 10 asked; then, the
 * same night, only when they are already overburdened (user: "it only prompts
 * a character to drop something and requires them to do so if the player is
 * already overburdened"), because asking at 9 of 10 was "an undesired
 * situation". So a character at 9 of 10 takes the Fatigue without a word and
 * lands overburdened, at 0 Hit Protection, which the ruling accepts.
 *
 * "Overburdened" is `isEncumbered()` — no free slot, so 10 of 10 counts — the
 * one predicate HP 0 and every acquisition refusal already read.
 * @param {CairnActor} actor
 * @returns {Boolean}
 */
export const mustDropForFatigue = (actor) => actor?.isEncumbered?.() === true;

/**
 * Slots an item wants. Bulky 2 (`isBulky`, so the Shields are Bulky hack
 * counts), weightless 0, otherwise 1. Takes the item's `system` (or a gift
 * snapshot shaped like one).
 */
export const slotsNeeded = (itemLike) =>
  (isBulky(itemLike) ? 2 : itemLike?.weightless ? 0 : 1);

/**
 * The slots one arriving unit adds to `actor`, on the branch it will take: one
 * more of a matching stack costs what one of THAT stack costs, and anything
 * else costs its own size (review #34 finding 156 — a one-slot Rope merging
 * into a Bulky "Rope" adds two, and was priced at one). The `need` to hand
 * capacityVerdict for anything that lands through findMatchingStack.
 * @param {CairnActor} actor
 * @param {Object} itemLike  an item, or its source data
 * @returns {Number}
 */
export const landingNeed = (actor, itemLike) =>
  slotsNeeded((findMatchingStack(actor, itemLike) ?? itemLike).system);
