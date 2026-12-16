import { SETTINGS_NS } from "../settings.js";
import { grantSourceLabel, isBulky, confirmYesNo } from "../utils.js";
import { iconForItem, SPELLBOOK_ICON, SPELLSCROLL_ICON } from "../icons.js";
import { isHoldableLight, isGrimoireBook } from "../in-hand.js";
import { glogEnabled, grimoiresEnabled, glogConversionDiff, glogTextCached } from "../glog.js";
import { repointWholeWrite } from "../art-paths.js";
import { t, itemNamespaces } from "../i18n-content.js";

/**
 * The stored name of a Fatigue item. ENGLISH, always — Foundry's language setting
 * is per-client, so an item created under the translated name was invisible to
 * every other language: a Spanish player's "Fatiga" did not match the English GM's
 * remove filter, and the − button silently did nothing for them both ways round.
 *
 * Storing it in English also keeps the system's own rule (i18n-content.js): stored
 * documents stay English and translation happens at display. The sheet localizes
 * the label it shows (`itemRowName`, below), so nobody actually reads this string.
 */
export const FATIGUE_NAME = "Fatigue";

/**
 * The name an owned item's row shows: Fatigue's label from the UI key every
 * language file already carries, so a Spanish player reads "Fatiga" without the
 * stored document ever being translated, and anything else through the content
 * overlay under its owner's name namespace (`itemNamespaces`).
 *
 * ONE rule for the four surfaces that name an item the way its owner's row
 * does, so they can't drift: the inventory row (`#inventoryRows`), the order
 * the rows sort in (`_sortItemsForDisplay`, review #9: alphabetical in the
 * language the eye reads), the printed row (`fillPrintPage` in print-page.js,
 * review #12: print hard-coded item.name, so a Spanish player's Fatigue
 * printed "Fatigue" and a monster's statblock items would print English the
 * moment their translation landed) and the trash's confirm
 * (`CairnActor#deleteOwnedItem`, review #9: a destructive confirm must not
 * name a document the user can't see).
 * @param {{name: string}} item  a document or a plain copy of one; its STORED name
 * @param {string|string[]} nameNs  the owner's `itemNamespaces(owner).nameNs`
 * @returns {string}
 */
export const itemRowName = (item, nameNs) =>
  (item.name === FATIGUE_NAME ? game.i18n.localize("CAIRN.Fatigue") : t(nameNs, item.name));

/**
 * The stored name a scroll created from the Create Item dialog gets when the user
 * types none — ENGLISH, for the same reason as FATIGUE_NAME above, and this is the
 * one place the type list's own label must NOT be reused. That label is localized,
 * and localizing it was right for the <option> and wrong for the name: a Spanish
 * Warden's unnamed scroll was stored as "Pergamino", so the same document read
 * differently to every other client and matched nothing that looks a spellbook up
 * by name (gear resolution, the background-swap identity match, the content
 * overlay's own English keys).
 *
 * Pre-filled at all rather than left blank because core's fallback for an empty
 * name is `defaultName({type})`, and the type here really is "spellbook" — so an
 * unnamed create would otherwise produce a scroll called "Spellbook".
 */
export const SPELLSCROLL_NAME = "Spellscroll";

/**
 * "Spellscroll" in the Create Item type list — without a spellscroll TYPE.
 *
 * Core builds that list from `Object.keys(game.model.Item)`, labelled through
 * `CONFIG.Item.typeLabels` (client-document.mjs `createDialog`), so as a TYPE only a
 * declared document type can ever appear there. Declaring one is the wrong shape for
 * the same reasons a `relic` type was: a scroll carries no data a spellbook does not,
 * and Foundry treats `type` as immutable — so a book could never be converted into a
 * scroll or back, which is the whole affordance the flag buys.
 *
 * The dialog's other seam does the job instead. Its OK handler runs
 * `FormDataExtended` over the WHOLE form and passes the result straight to
 * `cls.create()`, so a field added here reaches the new document, and
 * `CairnItem._preCreate` pins petty + one use from the flag. The extra option
 * deliberately carries `value="spellbook"`, the same as its neighbour: two options may
 * share a value, and `selectedOptions[0].dataset` is what tells them apart —
 * `select.value` cannot, and does not need to.
 *
 * The name is PRE-FILLED rather than left to the placeholder, and with the ENGLISH
 * `SPELLSCROLL_NAME` rather than the localized option label — see that constant for
 * both halves of why.
 *
 * Degrades quietly. If core reworks this dialog the option stops appearing, and the
 * worst case is a plain spellbook that the sheet's Scroll box still converts.
 *
 * Registered as a NAMED function expression so a probe can find it in
 * `Hooks.events.renderDialogV2` and switch it off in the live page — that is how
 * dev:spellscroll negative-controls this feature without editing source and
 * re-running (tools/dev/lib.mjs `withHookOff`). Renaming it breaks that probe.
 *
 * cairn.js calls this once, at its top level, where the hook itself sat until
 * 2026-12-15.
 */
export const registerSpellscrollTypeOption = () => {
  Hooks.on("renderDialogV2", function abSpellscrollTypeOption(dialog, element) {
    // Raw HTMLElement in v14 — the jQuery unwrap this once carried could never fire.
    const root = element;
    const select = root?.querySelector('select[name="type"]');
    const form = select?.form;
    if (!select || !form || select.querySelector("option[data-ab-scroll]")) return;

    // Identify the ITEM create dialog specifically: this hook sees every DialogV2 in
    // the world, including the system's own five and any other package's.
    const bookOption = select.querySelector('option[value="spellbook"]');
    const itemTypes = getDocumentClass("Item").TYPES;
    if (!bookOption || [...select.options].some((o) => !itemTypes.includes(o.value))) return;

    // Two strings, deliberately: the option is READ, so it is localized; the name is
    // STORED, so it is English (SPELLSCROLL_NAME). They were one variable, which made
    // the type list's label leak into the document and broke the system's own
    // English-storage invariant (item.js, i18n-content.js) on every non-English client.
    const label = game.i18n.localize("CAIRN.Spellscroll");
    const option = document.createElement("option");
    option.value = "spellbook";
    option.dataset.abScroll = "1";
    option.textContent = label;
    bookOption.after(option);

    // `data-dtype` is load-bearing: FormDataExtended casts the string "false" to false
    // for a Boolean field, where a BooleanField handed that non-empty STRING would
    // coerce it to true and every item created here would be a scroll.
    const flag = document.createElement("input");
    flag.type = "hidden";
    flag.name = "system.scroll";
    flag.value = "false";
    flag.dataset.dtype = "Boolean";
    form.append(flag);

    const nameInput = form.querySelector('input[name="name"]');
    select.addEventListener("change", () => {
      const scroll = select.selectedOptions[0]?.dataset.abScroll === "1";
      flag.value = scroll ? "true" : "false";
      if (!nameInput) return;
      if (scroll && !nameInput.value) nameInput.value = SPELLSCROLL_NAME;
      else if (!scroll && nameInput.value === SPELLSCROLL_NAME) nameInput.value = "";
    });
  });
};

/**
 * The yes/no in front of every break and repair (2026-11-21, user ask:
 * "Breaking and unbreaking an item should be Gated by a yes/no dialogue
 * box"). ONE helper for both routes, the inventory row's toggle and the item
 * sheet's Broken box. Asked through `confirmYesNo` (utils.js), like
 * `_confirmAction` in actor-sheet.js: the caller's own window (a popped-out
 * sheet's dialog must open there — review #33), modal, `.cairn-confirm`,
 * closing it answers No. Breaking shows the rule line (the user's own words
 * of 2026-11-20); both ask about the name the row shows (the content
 * overlay's, escaped: core renders the content as HTML).
 * @param {CairnItem} item
 * @param {object} [options]
 * @param {number} [options.windowId]  the launching sheet's window
 * @returns {Promise<boolean>} true on Yes
 */
export const confirmBroken = (item, { windowId } = {}) => {
  const L = (k) => game.i18n.localize(k);
  const breaking = !item.system?.broken;
  const name = foundry.utils.escapeHTML(t(itemNamespaces(item.parent).nameNs, item.name));
  const question = game.i18n.format(breaking ? "CAIRN.ItemBrokenConfirm" : "CAIRN.ItemRepairedConfirm", { name });
  return confirmYesNo({
    title: L(breaking ? "CAIRN.ItemMarkBroken" : "CAIRN.ItemMarkRepaired"),
    tip: breaking ? L("CAIRN.ItemBrokenTip") : "",
    question,
    windowId,
  });
};

/**
 * Every spellscroll is petty and single-use — the Warden's rule, and the one thing
 * that separates a scroll from the book of the same spell. So it is derived from
 * the `scroll` flag rather than typed in: the sheet offers no Petty box and no Max
 * uses field for a spellbook, and these values are written whenever the flag is.
 *
 * `uses.value` is deliberately absent: it is set once, on the transition to
 * `scroll: true` (a fresh scroll has its use), and left alone afterwards so
 * marking one spent survives the next save. Forcing it here would silently refill
 * every scroll on every edit.
 */
// `equipped` is no longer pinned (2026-11-21, user ruling: a scroll can be
// equipped, for the book badge on page 1).
const SCROLL_PINNED = { weightless: true, "uses.max": 1 };

/** What ticking `scroll` off restores: a book is not petty and has no uses. */
const BOOK_PINNED = { weightless: false, "uses.max": 0, "uses.value": 0 };

/**
 * A page bound into a Grimoire: weightless (the book carries it), never held
 * ready, and NOT a scroll — the transmute converts a scroll into a page, which
 * is the 50gp/6hr conversion the GLOG hack charges for (the cost stays prose;
 * trust players). `scroll: false` is pinned here so the two flags can never
 * both be true, whatever path writes them.
 */
const PAGE_PINNED = {
  weightless: true, equipped: false, scroll: false,
  // A page has no uses: it is the spell recorded permanently in the book, so a
  // transmuted scroll's one-shot counter clears with the scroll flag.
  "uses.max": 0, "uses.value": 0,
};

/**
 * Is an incoming update value an attempt to CLEAR the field rather than set it?
 *
 * Three spellings land in the same place and the guards below must catch all
 * three: `""`, `null` (a StringField casts it back to blank), and v14's
 * `ForcedDeletion` operator — deleting a schema field's key leaves it taking
 * its blank initial. A guard testing only `=== ""` is walked past by the
 * spelling the platform itself now recommends
 * (common/data/operators.mjs:81, the replacement for `-=key: null`).
 * @param {*} value
 * @returns {boolean}
 */
const isClearing = (value) => !value
  || (value instanceof foundry.data.operators.ForcedDeletion);

/**
 * Is this an item nobody can have equipped? A broken one, and anything inside
 * a container or transport: that's cargo (user ruling 2026-12-15, asked
 * whether a crate or cart can have a Torch equipped and lit: "No."). ONE test
 * for the three seams below: `_preCreate` and `_preUpdate` keep the stored
 * flag false, `prepareData` derives `equipped` and `isEquipable` from it. (A
 * bound Grimoire page can't be equipped either; PAGE_PINNED above holds that.)
 *
 * Out here and not a private method on the class, because prepareData runs
 * while the document is still being constructed, before the instance has any.
 * @param {CairnItem} item
 * @param {boolean} [broken]  what a pending write leaves `broken` at
 * @returns {boolean}
 */
const neverEquipped = (item, broken = item._source.system?.broken) => !!broken || !!item.actor?.isThing;

/**
 * Under GLOG WITH GRIMOIRES there are no spellbooks (user ruling 2026-08-09) —
 * only Grimoires, their bound pages, and spellscrolls. Without Grimoires
 * (2026-11-20, the option's default) a book stays a book and only its wording
 * changes, so the update below is the text half alone. The source update that
 * turns an ARRIVING canon book into a scroll, or null: one rule for an item
 * created on its own (`CairnItem._preCreate`) and one riding inside an actor
 * (`arrivingItemSources`). Bound pages are exempt (the travel bundle must land
 * pages as pages, and a page is past the scroll stage).
 *
 * `uses.value` is set here rather than left to the scroll pin, whose
 * data-guard would read the BOOK's stored 0 as "a spent scroll carried
 * across" — a converted book always arrives unspent, the same choice
 * `_preUpdate` makes on the sweep's book→scroll transition. The ART swaps too
 * (review #34 finding 74): a spellbook arrives already carrying spellbook.svg
 * — `getDefaultArtwork`, the Create Item dialog and every canon pack document
 * all supply it — so the class-art block's "no image of its own" test is
 * false and the new scroll would keep the book's picture.
 * @param {object} source  an item's source data
 * @param {Map<string,string>} glogText  `glogTextCached()`
 * @returns {object|null}
 */
const glogArrivalUpdate = (source, glogText) => {
  if (source?.type !== "spellbook" || source.system?.scroll || source.system?.bound) return null;
  const form = grimoiresEnabled();
  const diff = glogConversionDiff(source, glogText, { form });
  if (!diff) return null;
  if (!form) return foundry.utils.expandObject(diff);
  const update = foundry.utils.expandObject({ ...diff, "system.uses.value": 1 });
  if (source.img === SPELLBOOK_ICON) update.img = SPELLSCROLL_ICON;
  return update;
};

/**
 * The item seam's ARRIVAL rules, restated for item sources that never reach
 * it (review #34 findings 175, 247, 249). The client pre-creates only an
 * operation's TOP-LEVEL documents (client-backend.mjs), so items handed to
 * `Actor.create({items})` reach neither `CairnItem._preCreate` nor
 * `_preCreateOperation`; and core's Import Data commits the file as ONE
 * parent update (`diff: false, recursive: false`), which only the parent's
 * seams see. CairnActor runs this over both:
 *
 *   - a GRIMOIRE'S IDENTITY: a missing key is minted, and a key an EARLIER
 *     book in the same array already wears is re-minted, as the item seam
 *     re-keys an arrival — two books on one actor are never the same book. A
 *     key otherwise present is KEPT: it is a copy of a real book (actor
 *     duplication), and every page lookup is within one actor.
 *   - the ONE-BOOK WALL on a character: the first book stays, the rest are
 *     spliced out and one warning says so — `#enforceOneBook`'s splice.
 *   - under GLOG, a canon spellbook arrives in the GLOG wording: with
 *     Grimoires an unspent scroll, pinned as every scroll is
 *     (`glogArrivalUpdate`, SCROLL_PINNED); without them still a book.
 * @param {object[]} sources  whole item sources
 * @param {string} actorType
 * @returns {Promise<object[]|null>}  the array rewritten, or null when nothing changed
 */
export const arrivingItemSources = async (sources, actorType) => {
  const items = [];
  const keys = new Set();
  let changed = false;
  let surplus = 0;
  const glogText = glogEnabled() && sources.some((s) => s?.type === "spellbook")
    ? await glogTextCached()
    : null;
  for (const source of sources) {
    if (isGrimoireBook(source)) {
      if (actorType === "character" && keys.size) { surplus += 1; changed = true; continue; }
      const key = source.system.grimoireKey;
      if (key && !keys.has(key)) { keys.add(key); items.push(source); continue; }
      const fresh = foundry.utils.randomID();
      keys.add(fresh);
      items.push({ ...source, system: { ...source.system, grimoireKey: fresh } });
      changed = true;
      continue;
    }
    const update = glogText ? glogArrivalUpdate(source, glogText) : null;
    if (update) {
      const converted = foundry.utils.mergeObject(foundry.utils.deepClone(source), update);
      if (update.system?.scroll) foundry.utils.mergeObject(converted.system, foundry.utils.expandObject(SCROLL_PINNED));
      items.push(converted);
      changed = true;
      continue;
    }
    items.push(source);
  }
  if (surplus) ui.notifications.warn(game.i18n.localize("CAIRN.Notify.GrimoireOnlyOne"));
  return changed ? items : null;
};

/**
 * The system's Item document class (CONFIG.Item.documentClass, set at init).
 * It gives a new item its default art, holds the one-book wall and places a
 * new row's sort on create, keeps a scroll's and a book's pinned fields true
 * on create and update, derives each item's rule state in prepareData
 * (equipped, isEquipable, Fatigue, the Broken toggle) and spends a use
 * (spendUse).
 * @extends {Item}
 */
export class CairnItem extends Item {
  /**
   * The schema-level art seam: `img`'s field initial consults this
   * (common/documents/item.mjs:50-52) for EVERY route that creates an item
   * without art — including items riding inside an Actor's creation payload,
   * which never reach `_preCreate` (the client preCreates only the
   * operation's top-level documents, client-backend.mjs:103). That gap
   * shipped generated monsters whose attack and armor items wore core's grey
   * item-bag while Regenerate — whose re-roll path goes through
   * createEmbeddedDocuments — stamped the system glyph on the same items
   * (review #9). The _preCreate stamp below remains for what it adds on its
   * routes (the DEFAULT_ICON re-stamp for dialog-created items).
   */
  static getDefaultArtwork(itemData) {
    const type = itemData?.type ?? "item";
    const img = type === "spellbook" && itemData?.system?.scroll
      ? SPELLSCROLL_ICON
      : iconForItem(type, itemData?.name ?? "");
    return { img };
  }

  /**
   * The one-book wall's other half: the BATCH.
   *
   * `_preCreate` above asks `this.parent.items` whether a Grimoire is already
   * there, and for a single create that is the whole question. For a BATCH it is
   * blind by construction — Foundry runs every document's `_preCreate` before
   * inserting any of them (`client-backend.mjs:102-110`, which pushes to
   * `documents` only after each per-document workflow returns), so two Grimoires
   * created in one call each look around, each see zero, and both land. Reachable
   * with no crafting at all: `changeBackground` batches a custom background's
   * whole startingGear in one `createEmbeddedDocuments`, so a background listing
   * two books hands over two.
   *
   * Surplus books are SPLICED OUT rather than the operation refused, because
   * `client-backend.mjs:120` assigns `operation.data = documents` — so dropping
   * the extras leaves the rest of that background's gear to land, where returning
   * false would take the boots and the rope with them. One warning for the batch,
   * not one per book.
   *
   * It also decides WHERE A NEW ROW LANDS — see `#appendSort` below. Both
   * questions need the BATCH rather than the document, which is why they share
   * this seam.
   * @override
   */
  static async _preCreateOperation(documents, operation, user) {
    const allowed = await super._preCreateOperation(documents, operation, user);
    if (allowed === false) return false;

    const parent = operation?.parent;
    if (parent?.type === "character" && CairnItem.#enforceOneBook(documents, parent) === false) {
      return false;
    }
    CairnItem.#appendSort(documents, parent);
  }

  /**
   * Give an arriving item a place at the END of the list rather than the top.
   *
   * A generated loadout arrives ARRANGED — weapons, armor, everything else,
   * light, Rations (gear.js `orderGrantedItems`) — and those payloads carry
   * explicit non-zero sorts, which this leaves alone. Everything ELSE created on
   * an actor arrives at `sort: 0`, the field's initial
   * (common/data/fields.mjs:3974-3983), and 0 is ABOVE every numbered row: with
   * nothing here, buying one thing at the marketplace put it at the top of the
   * pack, over the sword.
   *
   * That was already true before any of the ordering work, which is why this is
   * a fix and not merely its support: the first drag renormalises every sibling
   * to positive values (`performIntegerSort`), and the next new item landed
   * above all of them.
   *
   * `sort` being 0 IS the discriminator. An item deliberately created at 0 is
   * indistinguishable from one that stated nothing, and appending it is harmless.
   *
   * Ungated by any setting. It used to be "ungated by `enable-inventory-reorder`"
   * — that toggle decided whether the sheet READ `sort`, and writing a
   * meaningful one into a world that ignored it cost nothing. The toggle was
   * retired 2026-08-22 (manual order is always on), so the sheet always reads
   * what this writes.
   *
   * Actors only — a world or compendium item has no actor parent, and the
   * sidebar does its own ordering.
   *
   * A BOUND GRIMOIRE PAGE is deliberately left at 0, and it is the one exception
   * worth knowing: a page has no place in the flat list, because
   * `groupPagesUnderBooks` lifts every page out and re-files it under its own
   * book. All that survives is its order relative to its SIBLING pages, and that
   * has always been alphabetical — `_sortItemsForDisplay` falls through to the
   * display name when sorts tie. Numbering pages here would silently change that
   * to the order they were transmuted in, which nobody asked for; there is no
   * unbind path, so a page never re-enters the list needing a position.
   * @param {CairnItem[]} documents  temporary instances, mutated via updateSource
   * @param {Document|null} parent
   */
  static #appendSort(documents, parent) {
    if (parent?.documentName !== "Actor") return;
    let next = parent.items.reduce((max, i) => Math.max(max, i.sort ?? 0), 0);
    for (const doc of documents) {
      if (doc.sort || doc.system?.bound) continue;
      next += CONST.SORT_INTEGER_DENSITY;
      doc.updateSource({ sort: next });
    }
  }

  /**
   * The one-book wall's batch half, split out of `_preCreateOperation` so that
   * method can go on to place sorts for EVERY parent rather than returning early
   * for anything that is not a character.
   * @returns {false|void} false when the splice left nothing to create
   */
  static #enforceOneBook(documents, parent) {
    // Seeded from the parent for completeness only: a book arriving at a
    // character who already has one was refused one seam up and is not in
    // `documents` to begin with.
    let seen = parent.items.some(isGrimoireBook);
    const surplus = [];
    for (const doc of documents) {
      if (!isGrimoireBook(doc)) continue;
      if (seen) surplus.push(doc);
      else seen = true;
    }
    if (!surplus.length) return;
    ui.notifications.warn(game.i18n.localize("CAIRN.Notify.GrimoireOnlyOne"));
    for (const doc of surplus) {
      const at = documents.indexOf(doc);
      if (at >= 0) documents.splice(at, 1);
    }
    if (!documents.length) return false;
  }

  /**
   * Hold a spellbook to the scroll invariant at write time, whichever path wrote
   * it: the sheet's Scroll box, generation, a drag-and-drop copy, an importer, or
   * `Actor#createOwnedItem` (which writes `system.weightless` from the caller's
   * `weightless`, top level first, so a scroll handed over without one would come
   * back un-petty on its own).
   *
   * Written to the document rather than derived in `prepareData`, so the stored
   * data is true — a derived-only petty flag would be a lie to anything reading the
   * document instead of the prepared model, and re-deriving a value that a form
   * also binds is how the HP clobber bug worked.
   * @override
   */
  async _preCreate(data, options, user) {
    const allowed = await super._preCreate(data, options, user);
    if (allowed === false) return false;

    // The one-book wall (2026-08-09 ruling): a CHARACTER carries at most one
    // Grimoire; other books are unrestricted, and so are npcs — an Item Pile
    // holding two recovered grimoires is a pile doing its job. This is the
    // ENFORCEMENT layer behind the drop handler's refusal (the two-layer rule
    // the Fatigue guards set): a stale open dialog, a macro, or a module write
    // all land here whatever the UI showed.
    //
    // This half answers "does the character ALREADY have one". It cannot answer
    // "does this batch contain two" — see `_preCreateOperation` below, which is
    // the only seam that can.
    if (isGrimoireBook(this)
        && this.parent?.type === "character"
        && this.parent.items.some(isGrimoireBook)) {
      ui.notifications.warn(game.i18n.localize("CAIRN.Notify.GrimoireOnlyOne"));
      return false;
    }

    // A GRIMOIRE'S IDENTITY (issue #17, 2026-08-16), minted here so every route
    // that makes a book gets one: the Reliquary drag, the Create Item dialog,
    // an importer, a macro, a module. A book MOVING between sheets is a
    // create-then-delete carrying its `system` across, so it arrives holding
    // its key and the pages naming it stay its own.
    //
    // A key already worn by a book on the SAME parent is a DUPLICATE, not a
    // move — nothing is in two places on one actor — and gets a fresh one, or
    // the copy and the original would share one library between them.
    if (isGrimoireBook(this)) {
      const key = this.system.grimoireKey;
      const clash = key && this.parent?.items.some((i) =>
        i !== this && isGrimoireBook(i) && i.system.grimoireKey === key);
      if (!key || clash) {
        this.updateSource({ system: { grimoireKey: foundry.utils.randomID() } });
      }
    }

    // A page arriving bound (the travel bundle copies pages between actors)
    // holds its invariant from the first write, same as a scroll does below.
    if (this.type === "spellbook" && this.system.bound) {
      this.updateSource({ system: { ...PAGE_PINNED } });
    }

    // Under GLOG with Grimoires there are no spellbooks; without them a book
    // keeps its form and takes the GLOG wording (2026-11-20). The flip's world
    // sweep (glog.js) converts what EXISTS; this seam converts what ARRIVES: a compendium
    // drag, the Create Item dialog, an importer, a macro — which is how a
    // post-flip drop of Haste stayed a book. The rule itself, art and unspent
    // use included, is `glogArrivalUpdate`, shared with the items that ride
    // inside an actor and never reach this seam. Runs BEFORE the class-art and
    // scroll-pin blocks below so both then see a scroll.
    if (this.type === "spellbook" && !this.system.scroll && !this.system.bound
        && glogEnabled()) {
      const update = glogArrivalUpdate(this._source, await glogTextCached());
      if (update) this.updateSource(update);
    }

    // A broken item arrives unequipped, and so does anything arriving in a
    // container or transport (`neverEquipped`, the invariant _preUpdate holds
    // on edit).
    // Read from _source: prepareData has already run on this pending document
    // and derives `system.equipped` false for both, so the derived value never
    // showed the stored flag this is here to clear (review #36).
    if (neverEquipped(this) && this._source.system?.equipped) {
      this.updateSource({ system: { equipped: false } });
    }

    // Class art for anything created WITHOUT its own image. Foundry's Item schema
    // initialises `img` to `icons/svg/item-bag.svg`, so every item made through the
    // Create Item dialog kept the generic bag: a hand-made weapon, armor, spellbook
    // or scroll looked nothing like the shipped ones. `Actor#createOwnedItem` has
    // always done this for items it mints; the world/dialog path never did.
    //
    // It also unblocked the scroll art. `_preUpdate` only re-arts an item whose
    // image is still ours to change, and a bag was not — so ticking Scroll on a
    // dialog-created spellbook silently left the bag in place.
    //
    // The art is `getDefaultArtwork`'s, the rule the schema seam uses, so the
    // two can't drift. It reads `_source`, which already holds what the blocks
    // above wrote: a book that just became a scroll gets the scroll's picture.
    if (!this.img || this.img === this.constructor.DEFAULT_ICON) {
      this.updateSource({ img: this.constructor.getDefaultArtwork(this._source).img });
    }

    if (this.type !== "spellbook" || !this.system.scroll) return;
    const pinned = { ...SCROLL_PINNED };
    // A scroll created straight from the flag arrives UNSPENT — pinning only `max`
    // left `value` at the schema default of 0, so a new scroll rendered as already
    // used up. One created with an explicit count keeps it, which is what lets the
    // spellscroll migration carry a spent scroll across without refilling it.
    if (foundry.utils.getProperty(data ?? {}, "system.uses.value") === undefined) {
      pinned["uses.value"] = 1;
    }
    this.updateSource({ system: pinned });
  }

  /**
   * The same invariant on edit, plus the two transitions. Ticking Scroll makes a
   * fresh scroll (its one use unspent) and unticking restores a book; while the
   * flag merely stays on, `uses.value` is left alone so a spent scroll stays spent.
   *
   * The art follows the flag only when it is still ours to change — a Warden who
   * picked their own image keeps it.
   * @override
   */
  async _preUpdate(changed, options, user) {
    const allowed = await super._preUpdate(changed, options, user);
    if (allowed === false) return false;

    // An Import Data file from an older world names moved gallery art (review
    // #34 finding 158; `repointWholeWrite` says why only this seam sees it).
    repointWholeWrite(changed, options);

    // A BOOK'S identity is as permanent as a page's binding below, and for a
    // worse reason: clearing `grimoireKey` orphans every page naming it, and
    // there is NO way back — `ensureGrimoireKey` mints a fresh key on next use
    // rather than restoring the old one, so the pages stay pointed at a key no
    // book wears. Stripped rather than refused, the scroll-pin precedent: the
    // rest of the edit lands and the clearing silently does not. The sheet
    // offers no control; only an API write can even try. (Review #15.)
    if (isGrimoireBook(this) && this.system.grimoireKey
        && changed.system && "grimoireKey" in changed.system
        && isClearing(changed.system.grimoireKey)) {
      delete changed.system.grimoireKey;
    }

    // BROKEN MEANS UNEQUIPPED (2026-11-20, user ask: "still takes up a slot
    // but doesn't provide any benefit"). Held on the document, the scroll
    // pin's way, so every path agrees — the sheet's box, the row's hand, Hold
    // shield, a drop, a macro: marking an item broken unequips it, and an
    // equip while it stays broken is stripped (the rest of the edit lands).
    // The STORED flag is read from _source: `system.equipped` is derived
    // false for a broken item (prepareData), so it hid a broken item stored
    // as equipped — the one an actor created with its items inline holds,
    // since no item _preCreate runs there (review #36). Any write to such an
    // item clears the flag; and when that write is the REPAIR, it lands
    // unequipped too unless it asks to equip itself — nobody pressed the
    // hand, so no Armor counts and no light is lit by a repair alone.
    //
    // NOTHING IN A CONTAINER OR TRANSPORT IS EQUIPPED either, by any route
    // (user ruling 2026-12-15), and the same block holds it (`neverEquipped`):
    // an equip is stripped and the rest of the edit lands, and any write
    // clears a flag that's still stored (the crate was created with the item
    // in it, or was a person until its Role changed). Core runs _preUpdate
    // before the preUpdateItem hook (client-backend.mjs), so
    // registerHeldLightSync never sees a Torch lit in a crate: no refusal, no
    // use spent, no card, no call to Torch.
    {
      const storedEquipped = !!this._source.system?.equipped;
      const willBeBroken = changed.system?.broken !== undefined ? !!changed.system.broken : !!this._source.system?.broken;
      const stale = neverEquipped(this) && storedEquipped && changed.system?.equipped === undefined;
      if ((neverEquipped(this, willBeBroken) && (storedEquipped || changed.system?.equipped)) || stale) {
        foundry.utils.setProperty(changed, "system.equipped", false);
      }
    }

    if (this.type !== "spellbook") return;

    // The OPERATOR spelling, normalized before any guard reads it (review
    // #17): a ForcedDeletion resets a field to its schema initial — false,
    // for these two required booleans — and is a truthy OBJECT, so it walked
    // straight past every equality and truthiness test below: an un-bind the
    // bound guard was built to strip, or a scroll reset that took the
    // BECOMING-scroll branch and pinned scroll uses onto a non-scroll. On a
    // required boolean the operator IS a plain `false` write (and passing it
    // through to the schema draws a "may not be undefined" validation
    // complaint on its way to the same end state — dev:grimoire's console
    // gate caught that), so it is rewritten to one here and the guards below
    // reason about booleans only. The STRING fields (`boundTo`,
    // `grimoireKey`) keep their isClearing guards instead — blank is a legal
    // stored value there, so clearing means something different.
    for (const key of ["bound", "scroll"]) {
      if (changed.system?.[key] instanceof foundry.data.operators.ForcedDeletion) {
        changed.system[key] = false;
      }
    }

    // Binding is FOREVER (2026-08-09 ruling #12): a write clearing `bound` is
    // stripped rather than refused, the scroll-pin precedent — the rest of the
    // edit lands, the un-bind silently does not. The sheet offers no control;
    // only an API write can even try.
    if (this.system.bound && changed.system?.bound === false) {
      delete changed.system.bound;
    }

    // WHICH book is as permanent as the binding: a write CLEARING `boundTo`
    // while one is set is stripped the same way, or a page could be orphaned
    // into the state issue #17 was about — bound, with no book to name. Writing
    // one over a BLANK stays legal, because that is the transmute stamping a
    // page for the first time and the migration stamping a legacy one.
    if (this.system.boundTo && changed.system && "boundTo" in changed.system
        && isClearing(changed.system.boundTo)) {
      delete changed.system.boundTo;
    }

    // A TRANSITION, not a presence. `_preUpdate` is handed the FULL cleaned
    // payload, not the diff (client-backend.mjs:229-238), and the spellbook
    // sheet submits the Scroll checkbox with every `submitOnChange` — so
    // `!== undefined` alone was true for EVERY edit of a scroll's sheet, each
    // one re-entered the becoming-scroll branch below and re-pinned
    // `uses.value: 1`: a spent scroll refilled on a Cost edit, and the Uses
    // field could never store 0 (review #18; dev:spellscroll's "stays spent"
    // leg was green because it updated cost WITHOUT the flag the sheet always
    // carries — it submits the real sheet now). Compared to the STORED flag,
    // only a real tick or untick is a transition; a payload merely carrying the
    // flag falls through to the hold branch, which leaves `uses.value` alone.
    const scrollChanged = changed.system?.scroll !== undefined
      && !!changed.system.scroll !== !!this.system.scroll;
    if (scrollChanged) {
      // Safe to read as truthiness only because the normalization above has
      // already rewritten a ForcedDeletion to plain `false` — un-normalized,
      // the truthy operator took this branch while resetting the flag.
      const becomingScroll = !!changed.system.scroll;
      foundry.utils.mergeObject(changed, {
        system: becomingScroll ? { ...SCROLL_PINNED, "uses.value": 1 } : BOOK_PINNED,
      });
      // Re-art only while the image is still ours to change — a Warden who picked
      // their own keeps it. The default bag counts as ours: items created before
      // the class-art fill above still carry it, and leaving those on a bag was
      // the whole reported defect.
      const was = becomingScroll ? SPELLBOOK_ICON : SPELLSCROLL_ICON;
      if (this.img === was || this.img === this.constructor.DEFAULT_ICON) {
        changed.img = becomingScroll ? SPELLSCROLL_ICON : SPELLBOOK_ICON;
      }
    } else if (this.system.scroll && changed.system?.bound !== true) {
      // No transition: just hold the invariant for a scroll being edited. The
      // `!== true` term lets the transmute through — becoming a page IS the
      // one legal exit from being a scroll, and PAGE_PINNED below writes the
      // scroll flag off in the same breath. `!== true` rather than the old
      // `!changed.system?.bound`: only a genuine binding write may skip the
      // hold, never merely a truthy value (review #17).
      foundry.utils.mergeObject(changed, { system: SCROLL_PINNED });
    }

    // The page invariant, held on the transition AND on every later edit —
    // merged LAST, over the scroll handling above, so a scroll being transmuted
    // ends weightless whatever BOOK_PINNED said a line earlier. `=== true`,
    // not truthy: only a genuine binding write may dress an item in
    // PAGE_PINNED (review #17).
    if (changed.system?.bound === true || (this.system.bound && changed.system?.bound !== false)) {
      foundry.utils.mergeObject(changed, { system: { ...PAGE_PINNED } });
    }
  }

  /**
   * Augment the basic item data with additional dynamic data.
   */
  prepareData() {
    super.prepareData();
    // Items inside a THING are cargo, never equipped (the drop handler
    // un-equips on the way in; `neverEquipped` is what keeps them that way,
    // here and in the two write seams above). The test was
    // `actor.type != "container"` until 2026-08-04 — that TYPE was retired
    // 2026-07-31, so the clause compared against a value no actor can hold and
    // was always true: a Warden could re-tick Equipped on armor sitting in a
    // crate and calcArmor counted it. `isThing` is the live rule (role
    // container/transport), the same test every other site migrated to. Until
    // 2026-12-15 it only took the hand away: the plain item sheet's box still
    // equipped a Torch in a crate, and lit it.
    // A bound Grimoire page is never equipped: the BOOK is what the character
    // holds, and its pages aren't separately to hand. (A spellscroll couldn't
    // be equipped either until 2026-11-21; it can now, below.)
    // A broken item cannot be equipped and its uses / charges cannot be spent
    // (2026-11-20, the user's "everything mechanical"); its pips still show.
    // EQUIPPED IS DERIVED here too, TOTAL and from _source (prepareData does
    // not reset `system`, so a one-sided write would go stale on an untick):
    // _preCreate / _preUpdate keep the stored flag false, but an actor created
    // with its items INLINE runs no item _preCreate, and a broken item stored
    // as equipped stayed bold with its damage roll offered (found walking
    // CT 123). An npc whose Role is changed to a container is the other way a
    // stored flag gets past them: its gear reads unequipped while it's one,
    // and as it was if the Role is changed back and nothing wrote to the item
    // between. A light is the exception: it went out, flag and all
    // (`registerHeldLightSync`, in-hand.js; review #38). Every reader — the
    // row, the roll, calcArmor, the Equip badges, the Attack list — reads this.
    // Only types that carry `broken`.
    if (this.system.broken !== undefined) {
      this.system.equipped = !!this._source.system?.equipped && !neverEquipped(this);
    }
    // A light source is held as a shield is (2026-11-20, user ask: "Hold
    // light"): held = equipped, so it gets the hand. Its fuel does not. A
    // scroll and the Grimoire are equipped too since 2026-11-21 (user ruling,
    // the book badge); a bound Grimoire page never is.
    this.system.isEquipable =
      (["weapon", "armor", "spellbook"].includes(this.type) || isHoldableLight(this)
        || isGrimoireBook(this)) &&
      !this.system.bound &&
      !neverEquipped(this);
    this.system.hasPlusMinus = (this.system.uses?.max ?? 0) > 0 && !this.system.broken;
    if (this.system.uses) {
      if (this.system.uses.value > this.system.uses.max)
        this.system.uses.value = this.system.uses.max;
    }
    this.system.isFatigue = this.name === FATIGUE_NAME;
    // The row's Broken toggle (2026-11-20, user ask: an icon on each inventory
    // row, left of the trash): every type that carries `broken`, never a
    // Fatigue, the rule the item sheet's box already follows. TOTAL.
    this.system.canBreak = this.system.broken !== undefined && !this.system.isFatigue;
    // Bulky as the slot maths sees it (`isBulky`: the stored box, or a shield
    // under the Shields are Bulky hack), for the row tag and the printed note.
    // DERIVED beside the stored `bulky`, never over it: the item sheet spreads
    // the live model into its form, and a derived `bulky: true` would be
    // submitted and stored, making the hack permanent on that shield. TOTAL,
    // like every derived value here.
    this.system.isBulky = isBulky(this._source.system);
    // WHERE IT WAS PUT DOWN (2026-10-02, user ask): a 25-character note taken at
    // drop time, so the Warden reading the pile can tell the rope left at the
    // bridge from the rope left in the crypt. Stamped as a flag by the drop and
    // surfaced here, the `grantLabel` route a few lines down exactly.
    //
    // TOTAL, never inside an `if`: `prepareData()` does not reset `system` from
    // `_source`, so a one-sided derived assignment goes stale — the rule the
    // Deprived flag already records. A String() coercion as well, because the
    // flag's value crosses a socket from a player's client on the brokered route
    // and is rendered on a sheet; the clamp itself is the broker's job, where the
    // write happens.
    this.system.droppedAt = String(this.getFlag("air-bladder", "droppedAt") ?? "");
    // The Give control (item-offer.js). THE GATE IS OWNERSHIP, NOT TYPE
    // (2026-09-10, user ruling reversing the original asymmetry: "whoever owns
    // the NPC should be able to open it and give items without having to
    // drag"). Anything you own can give: your character, a hireling, a
    // connected mule, and — for the Warden — an innkeeper, a crate or a dead
    // goblin. The drag already worked and is a real move; what it cost was two
    // open sheets and a steady hand, per item, per player.
    //
    // Nothing else changes, because `templates/parts/items-list.html` is ONE
    // partial every role's sheet renders: the button appears the moment this
    // says yes, and the picker, the card, the capacity verdict and delivery are
    // untouched. Still never Fatigue (a cost is not a possession), never a
    // Grimoire or its bound pages (they travel as a bundle the Warden drags).
    // This is the AFFORDANCE half; canOfferItem is the enforcement behind it.
    // Not from a COMPENDIUM actor (review #34 finding 160): delivery takes the
    // unit out of the giver, and the giver would be the pack entry — the line
    // canDrop and canReceiveOffer already draw for the target.
    this.system.canGive = !!this.actor?.isOwner && !this.actor?.pack
      && !this.system.isFatigue
      && !isGrimoireBook(this)
      && !this.system.bound;

    // Grant-source chip (Background / Bond / Question) shown beside the item's
    // other tags, so the three sources are distinguishable. Starting gear and
    // bought items get none. The source rides on the item as
    // flags.air-bladder.grantSource ("background" / "bond:<id>" / "question:<i>"),
    // set at generation; the re-roll/replacement machinery keys off it, so the
    // display-only "show-grant-tags" setting never affects the flag itself.
    // A container that a background/question rolled, but recorded as a plain
    // (weightless) inventory item because the Containers tab is off. It keeps its
    // grantSource for the re-roll machinery, so the "Container" tag rides on a
    // separate flag and takes precedence over the source label. That flag also
    // suppresses the "Petty" (weightless) chip in the inventory row — a cart isn't
    // a petty item, it just isn't tracked as cargo when the feature is off.
    const grantSource = this.getFlag("air-bladder", "grantSource");
    const isContainerItem = !!this.getFlag("air-bladder", "containerItem");
    this.system.isContainerItem = isContainerItem;
    // The UNGATED label first — the mapping alone, no setting. The printed
    // sheet shows the tag under its OWN switch (show-grant-tags-print), so
    // it reads this raw value; the sheet's display gate is applied one
    // statement below. Fold the two back together and the print silently
    // couples to the inventory switch (the probe's inv-off leg is the
    // witness).
    this.system.grantLabelRaw = isContainerItem
      ? game.i18n.localize("CAIRN.GrantContainer")
      : grantSourceLabel(grantSource);
    this.system.grantLabel = game.settings.get(SETTINGS_NS, "show-grant-tags")
      ? this.system.grantLabelRaw : "";

    this.system.useItemIcons = game.settings.get(SETTINGS_NS, "use-item-icons");
    if (this.system.useItemIcons) {
      this.system.icon = "";
      switch (this.type) {
        case "spellbook":
          this.system.icon = this.system.scroll ? "scroll" : "book";
          break;
        case "weapon":
          this.system.icon = "sword";
          break;
        case "armor":
          this.system.icon = "shield";
          break;
        case "item":
          if (this.name === FATIGUE_NAME) {
            this.system.icon = "weight-hanging";
          }
          break;
      }
    }
    // Quantity fallback
    if (this.system.quantity == undefined) {
      this.system.quantity = 1;
    }
  }

  /**
   * The diff that spends ONE use of this item — the row's − control's own
   * arithmetic, in one copy. It RETURNS the diff rather than writing it, so a
   * caller can also fold it into a parent's `items: [...]` write as one ledger
   * card (the parent-update measurement recorded at `stashAudit`, change-log.js).
   * The ration-eating Rest did that until 2026-11-06; the − control writes it.
   *
   * Decrement; when the last use of a unit goes and another unit is to hand,
   * roll over — quantity down one, uses refilled. A stack hand-edited to 0
   * uses with units to spare opens a unit and spends one from it: a state the
   * − control itself never produces, and one the old arithmetic got wrong by
   * one (it refilled without spending).
   * @returns {Object} an update diff for this item
   */
  spendUse() {
    const max = Math.max(0, Number(this.system.uses?.max) || 0);
    const value = Math.max(0, Number(this.system.uses?.value) || 0);
    const quantity = Math.max(1, Number(this.system.quantity) || 1);
    const diff = {};
    if (value >= 1) {
      let next = value - 1;
      if (next === 0 && quantity > 1) {
        diff["system.quantity"] = quantity - 1;
        next = max;
      }
      diff["system.uses.value"] = next;
    } else if (quantity > 1 && max >= 1) {
      diff["system.quantity"] = quantity - 1;
      diff["system.uses.value"] = max - 1;
    } else {
      diff["system.uses.value"] = 0;
    }
    return diff;
  }
}
