/**
 * What's in hand, for Air Bladder: the lights, books and shields a creature
 * holds, and what holding one sets off. Held means equipped and not broken.
 *
 * - The light vocabulary: what a light is, by name (`LIGHT_SOURCE_RE`,
 *   `isLightName`), what feeds one (`LIGHT_FUEL`), and the two together
 *   (`isLightGear`).
 * - What can be held and what is held: lights, books (and what a Grimoire is,
 *   `isGrimoireBook`) and shields.
 * - Hands full (`handsFull`, `handsBlock`) and Both hands (`castRefusal`, and
 *   `registerBothHands`, which keeps it to one light and one book, and puts
 *   things away whatever route equipped something).
 * - Lighting: the Torch call (`holdLight`), the Lantern's fuel, the refusal,
 *   the spend and the light card, kept in step by `registerHeldLightSync`.
 *   cairn.js registers that and `registerBothHands` on `init`, and rebuilds
 *   the card per viewer through `localizeLightCard`.
 *
 * All of it moved here, verbatim, out of gear.js on 2026-12-15. gear.js kept
 * gear resolution, loadout order and capacity, and imports from this file the
 * three names it still reads: `LIGHT_FUEL` and `isLightGear` for the loadout's
 * light band (`grantBand`, `orderGrantedItems`), and `isGrimoireBook` for
 * `findMatchingStack`. THIS FILE NEVER IMPORTS gear.js. The vocabulary lives
 * here because both halves read it: left in gear.js, it'd have the two files
 * importing each other, and docs/architecture.md's tiers (the longest chain of
 * imports beneath a file) only mean something while the graph has no cycle.
 *
 * `lanternFuel` names the Oil Can itself rather than asking `LIGHT_FUEL`, on
 * purpose: that map files a loadout, by substring (an Oil Can can land under a
 * Wisp Lantern), while only THE Lantern burns fuel, and a name added to the
 * map also stops being something a character can hold.
 *
 * Like gear.js, it can't be imported in Node: utils.js imports settings.js,
 * which loads config.js (it writes CONFIG) and settings-menus.js (it reads
 * `foundry` at load).
 */

import { isShield, handsFullHack, concealmentWhisper } from "./utils.js";
import { lightSource, lightSourceKey } from "./light-sources.js";
import { t, speakerDisplayName, itemNamespaces, MONSTER_ITEM_NAMESPACES, ITEM_NAMESPACES } from "./i18n-content.js";

/* -------------------------------------------------------------------------- */
/*  The light vocabulary                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Light sources, BY NAME. There is no field for this: `weapon` and `armor` are
 * Item types, but a Torch, a Candle and a Lantern are all plain `type: "item"`
 * and nothing in the data says any of them gives light.
 *
 * A keyword match rather than an exact list, because it is right for the
 * background-items pack too — a Wisp Lantern and a Torch Fungus ("when crushed,
 * it creates a heatless light") are genuine light sources and an exact list
 * would have to grow an entry per background. The known cost is the Candle of
 * Ward, a ward that happens to burn, which files here; one item in the wrong
 * block, against a rule that keeps working when someone adds a Bullseye Lantern.
 */
export const LIGHT_SOURCE_RE = /\b(torch(es)?|lanterns?|lamps?|candles?)\b/i;

/**
 * What FEEDS a light source: lowercased fuel name → lowercased source name, so
 * the oil can be filed directly beneath the lamp it belongs to (gear.js
 * `orderGrantedItems`).
 *
 * An exact map and NOT a regex, and the asymmetry with LIGHT_SOURCE_RE above is
 * deliberate: `\boil\b` would swallow Fire Oil (a thrown incendiary) and
 * Miracle Oil, neither of which has ever gone into a lantern. A keyword rule is
 * safe for lights because every word in it names a light; there is no such word
 * for fuel.
 */
export const LIGHT_FUEL = new Map([
  ["oil can", "lantern"],
]);

/**
 * Is this the name of a light? The keyword rule, OR a name in the radius
 * table (light-sources.js), which brings in the Glowsnail and the Sun Stick
 * (user ruling 2026-11-20). ONE test for the loadout's light band and for
 * what a character can hold, so the two cannot disagree.
 * @param {String} name
 */
export const isLightName = (name) => LIGHT_SOURCE_RE.test(String(name ?? "")) || !!lightSource(name);

/** True for a light source or the fuel that feeds one — the block that sits
 *  directly above Rations in a granted loadout (gear.js `grantBand`). */
export const isLightGear = (name) =>
  isLightName(name) || LIGHT_FUEL.has(String(name ?? "").trim().toLowerCase());

/* -------------------------------------------------------------------------- */
/*  What's in hand                                                            */
/* -------------------------------------------------------------------------- */

/**
 * A light a character can HOLD (2026-11-20, user ask: "Hold light"): a plain
 * `item` named as a light source, never its fuel. Held is equipped, as a
 * shield's is, so a light gets the inventory's hand and the character sheet's
 * "Hold light" switch. `item` type only: the Candle Helmet is armor and is
 * worn, not held. By the stored ENGLISH name (the content overlay is
 * display-only), with LIGHT_SOURCE_RE's known cost (the Candle of Ward).
 * @param {Item|Object} item
 * @returns {Boolean}
 */
export const isHoldableLight = (item) => item?.type === "item"
  && isLightName(item?.name)
  && !LIGHT_FUEL.has(String(item?.name ?? "").trim().toLowerCase());

/**
 * Light (or put out) a held light through the Torch module (2026-11-20, user
 * ask), the ONE call the "Hold light" switch and a light's inventory hand
 * share. Nothing happens unless Torch is active and the actor has a token on
 * the viewed scene. Holding selects the light by its stored name
 * (`game.Torch.selectSource`) and lights it if Torch says it is off; stowing
 * puts the token's light out (`extinguish`). The SYSTEM spends the use, on
 * lighting, since 2026-11-21 (`lightIt`); the Torch file marks nothing
 * consumable, so Torch never spends a second one. One-way: Torch's own HUD
 * button does not move the switch.
 *
 * Review #35, measured against the guide's promise ("A light Torch doesn't
 * know ... is still held, but it doesn't shine"):
 * - a light missing from the radius table (`lightSource`, the same names the
 *   Torch file carries) is held and NOT selected: Torch does not throw on an
 *   unknown name, it lit whatever other source the token carried;
 * - a light with uses whose count is spent is not held at all since
 *   2026-11-21: lighting it is refused (`registerHeldLightSync`);
 * - stowing while another usable light is still held puts the old one out
 *   and lights that one. That's the ordinary way round when a second light is
 *   equipped on its own item sheet: it's held first, then `registerBothHands`
 *   puts the first away, and this is what leaves the token showing the second.
 * A throw is still swallowed and the hold stands, unlit.
 *
 * Called by `registerHeldLightSync` on the client that made the change, for
 * every route a light enters or leaves the hand (switch, row hand, Broken,
 * delete, give, drop), never by the sheet directly.
 * @param {Actor} actor
 * @param {Item} item     the light held, or one of those stowed
 * @param {Boolean} held
 */
export const holdLight = async (actor, item, held) => {
  if (!game.modules.get("torch")?.active || !game.Torch) return;
  const token = actor?.getActiveTokens?.(false, true)?.[0];
  const sceneId = token?.parent?.id;
  if (!token?.id || !sceneId) return;
  const light = async (it) => {
    if (!shinesInTorch(it)) return;
    await game.Torch.selectSource(sceneId, token.id, it.name);
    if ((await game.Torch.currentState(sceneId, token.id)) === "off") await game.Torch.toggle(sceneId, token.id);
  };
  try {
    if (held) {
      await light(item);
    } else {
      await game.Torch.extinguish(sceneId, token.id);
      const still = actor.items.find((i) => i.id !== item.id && isHeldLight(i));
      if (still) await light(still);
    }
  } catch {
    // Torch failed: the hold stands, unlit.
  }
};

/**
 * Are a CHARACTER's hands full under the "Hands full" hack (2026-11-20, user
 * ask)? Holding = EQUIPPED: an armor ticked Shield and a light source, neither
 * broken (`isHeldShield`, `isHeldLight`). The ONE test the sheet's rollers,
 * the Attack window and the hotbar macro read (review #35: the macro had
 * none). The sheet calls this and handsBlock directly; it kept private
 * forwards to them until 2026-12-14. The macro reads handsBlock.
 * @param {Actor} actor
 */
export const handsFull = (actor) => {
  if (actor?.type !== "character" || !handsFullHack()) return false;
  return actor.items.some(isHeldShield) && actor.items.some(isHeldLight);
};

/**
 * Does "Hands full" keep this item from attacking? True for anything that is
 * not a shield or a light, on a character whose hands are full. Any shield or
 * light, held or not (`isShield`, never `isHeldShield`): an unequipped one is
 * not blocked here, and the Attack window leaves it out anyway because it isn't
 * equipped.
 * @param {Item} item
 */
export const handsBlock = (item) => {
  if (!handsFull(item?.actor)) return false;
  return !(isShield(item) || isHoldableLight(item));
};

/** Is this item a light held right now (equipped and not broken)? */
export const isHeldLight = (item) => isHoldableLight(item) && item.system?.equipped === true && !item.system?.broken;

/**
 * Is this a GLoG Grimoire: an `item` wearing the `grimoire` flag? ItemData's
 * comment in data-models.js says why it's a flag and not a type. The one test
 * the Grimoire checks share, on a document or on plain item data. Two keep
 * their own spelling: migrations.js `migrateGrimoirePages` (a migration stays as it
 * was written) and light-sources.js `bookKind` (that file imports nothing, and
 * this one imports it).
 * @param {Item|Object} x
 * @returns {Boolean}
 */
export const isGrimoireBook = (x) => x?.type === "item" && !!x.system?.grimoire;

/**
 * A book a creature can EQUIP (2026-11-21, user asks: a badge on page 1
 * showing "if a spell book, grimoire or scroll is equipped", and scrolls and
 * the Grimoire made equippable): a spellbook or scroll that is not a bound
 * Grimoire page, or the Grimoire itself. One is equipped at a time, as a
 * light is (`oneAtATime`).
 * @param {Item|Object} item
 * @returns {Boolean}
 */
export const isHoldableBook = (item) => (item?.type === "spellbook" && !item.system?.bound)
  || isGrimoireBook(item);

/** Is this item a book equipped right now (and not broken)? */
export const isHeldBook = (item) => isHoldableBook(item) && item.system?.equipped === true && !item.system?.broken;

/**
 * Is this item a shield equipped right now (and not broken)? Hands full, Both
 * hands and the sheet's "Shields are d4 weapons" shield all ask this.
 */
export const isHeldShield = (item) => isShield(item) && item.system?.equipped === true && !item.system?.broken;

/**
 * Are these two of a kind that a creature holds ONE of: two lights, or two
 * books? Never two shields, which don't put each other away. Asked by the
 * row's hand (`#onItemToggleEquipped`, which puts the other away in its own
 * write) and by `registerBothHands` (every other route).
 * @param {Item} a
 * @param {Item} b
 * @returns {Boolean}
 */
export const oneAtATime = (a, b) => (isHoldableLight(a) && isHoldableLight(b))
  || (isHoldableBook(a) && isHoldableBook(b));

/**
 * BOTH HANDS (2026-11-21, user ruling): "spell book must be grasped with both
 * hands. A spell cannot be cast ... if the player has a shield or light
 * equipped", and "Scrolls must be equipped as well". Cairn 2e as written: a
 * caster holds the Spellbook in both hands and reads it aloud.
 *
 * Why this cast is refused, or null when it may go ahead: the spellbook,
 * scroll or Grimoire must be EQUIPPED, and no shield or light may be. Asked
 * by all three casts in grimoire.js after their own refusals (no pages, no
 * Magic Dice), so those still say what they said; the sheet greys the Cast
 * control on the same answer.
 * @param {Actor} actor
 * @param {Item} item  the spellbook, scroll or Grimoire cast from
 * @returns {{key: String, format?: Object}|null}
 */
export const castRefusal = (actor, item) => {
  if (!item?.system?.equipped) {
    return { key: "CAIRN.Notify.CastNotEquipped", format: { name: t("item.name", item?.name ?? "") } };
  }
  if (actor?.items.some((i) => isHeldShield(i) || isHeldLight(i))) return { key: "CAIRN.Notify.CastHandsBusy" };
  return null;
};

/**
 * Keep both hands honest whatever route equipped something (the badge, a
 * row's hand, an item sheet's Equipped box, the Warden): a book becoming
 * equipped puts away every equipped shield and light, and a shield or light
 * becoming equipped puts away every equipped book (user pick 2026-11-21:
 * put them away, never refuse). ONE LIGHT AND ONE BOOK too, since 2026-12-15
 * (user ruling, on a second Torch ticked on its item sheet): a light becoming
 * equipped puts away every other equipped light, and a book every other book
 * (`oneAtATime`). On the client that made the change, once. A light put away
 * this way goes out through registerHeldLightSync, its card and Torch
 * included. The row's hand puts the other light or book away in its own
 * write, so there's none of that kind left for this to find.
 *
 * SEVERAL EQUIPPED IN ONE WRITE (a macro's) come out as if they'd been
 * equipped one after another, so the last one is always left in hand. Each
 * run used to see the others already held, and a book and a shield equipped
 * together put each other away. `abWasEquipped`'s keys are that order: core's
 * preUpdate walks the updates one by one, and the options make the trip to
 * the server and back as they were. The order the updateItem calls come in
 * isn't it, because the server answers in whatever order it finishes.
 */
export const registerBothHands = () => {
  const inHand = (i) => isHoldableBook(i) || isHoldableLight(i) || isShield(i);
  const isHeld = (i) => isHeldBook(i) || isHeldLight(i) || isHeldShield(i);
  // Two of a kind, or a book against a shield or a light.
  const clash = (a, b) => oneAtATime(a, b) || isHoldableBook(a) !== isHoldableBook(b);
  Hooks.on("preUpdateItem", (item, _changes, options) => {
    if (!item.parent || !inHand(item)) return;
    options.abWasEquipped ??= {};
    options.abWasEquipped[item.id] = isHeld(item);
  });
  Hooks.on("updateItem", (item, _changes, options, userId) => {
    if (userId !== game.user.id || !item.parent || options.abWasEquipped?.[item.id] !== false) return;
    const { items } = item.parent;
    // What this write put in hand, in its own order. The whole write is in
    // place before the first updateItem, so the last of them settles it for
    // all, in one write.
    const fresh = Object.keys(options.abWasEquipped).filter((id) => options.abWasEquipped[id] === false)
      .map((id) => items.get(id)).filter((i) => i && isHeld(i));
    if (fresh.at(-1)?.id !== item.id) return;
    // Anything held from before counts as earlier than all of them (-1).
    const away = items.filter((i) => isHeld(i) && fresh.some((f, n) => n > fresh.indexOf(i) && clash(f, i)));
    if (!away.length) return;
    item.parent.updateEmbeddedDocuments("Item", away.map((i) => ({ _id: i.id, "system.equipped": false })))
      .catch((e) => console.error("air-bladder | both hands:", e));
  });
};

/**
 * Does an item have a use to spend? An item that doesn't count uses (max 0)
 * is never used up: a Lantern, a homebrew lamp, an Oil Can nobody numbered.
 * A STACK standing at 0 with another unit to hand has one too (review #36):
 * `CairnItem#spendUse` opens the next unit, as the row's minus does.
 * @param {Item} item
 */
const hasUseLeft = (item) => !(Number(item?.system?.uses?.max) > 0)
  || Number(item?.system?.uses?.value) > 0
  || Number(item?.system?.quantity) > 1;

/** Does the item count its uses at all? */
const countsUses = (item) => Number(item?.system?.uses?.max) > 0;

/**
 * What the Lantern burns (2026-11-21, user ask: "a lantern can't be used
 * without candle or oil and one use of them is marked off"): an Oil Can
 * first, then a Candle (my call, told), each unbroken with a use left. By the
 * stored English name, as every light rule here, Candle through the radius
 * table so "Candles" and "Vela" count. Null when there is none.
 * @param {Actor} actor
 * @returns {Item|null}
 */
export const lanternFuel = (actor) => {
  const usable = (i) => !i.system?.broken && hasUseLeft(i);
  const items = actor?.items?.contents ?? [];
  return items.find((i) => String(i.name ?? "").trim().toLowerCase() === "oil can" && usable(i))
    ?? items.find((i) => i.type === "item" && lightSourceKey(i.name) === "Candle" && usable(i))
    ?? null;
};

/** Is this THE Lantern, the one that needs fuel? Never the Wisp Lantern. */
const needsFuel = (item) => lightSourceKey(item?.name) === "Lantern";

/**
 * Why this light can't be lit right now, as a warning to show, or null when
 * it can: a light whose uses are spent, or the Lantern with no fuel. It comes
 * back as a KEY and its values, shown with
 * `ui.notifications.warn(why.key, { format: why.format })`, never as a
 * finished sentence: core escapes each value and leaves a known key alone,
 * where a sentence handed over already formatted is cleaned WHOLE as HTML and
 * a name with an angle bracket in it cuts the toast short (review #36). The
 * light is named as its inventory row names it, through the content overlay
 * (`itemNamespaces`, review #38). The `preUpdateItem` hook
 * (`registerHeldLightSync`) enforces it for every route; a caller that sends the light in ONE write with something else asks first
 * (the row's hand, `#onItemToggleEquipped`: review #36).
 * @param {Item} item
 * @returns {{key: String, format: Object}|null}
 */
export const lightingRefusal = (item) => {
  const npc = item.parent?.type !== "character";
  const name = t(itemNamespaces(item.parent).nameNs, item.name);
  if (!hasUseLeft(item)) return { key: npc ? "CAIRN.LightUsedUpNpc" : "CAIRN.LightUsedUp", format: { name } };
  if (needsFuel(item) && !lanternFuel(item.parent)) {
    return { key: npc ? "CAIRN.LanternNoFuelNpc" : "CAIRN.LanternNoFuel", format: { name } };
  }
  return null;
};

/**
 * The light card's kinds: which sentence each one is, and what it needs. A
 * kind that counts picks its singular key from `n` when it is worded.
 */
const LIGHT_CARD_KINDS = {
  lit: { key: () => "CAIRN.LightCard.Lit" },
  litUses: { key: (n) => (n === 1 ? "CAIRN.LightCard.LitUse" : "CAIRN.LightCard.LitUses"), counts: true },
  litFuel: { key: (n) => (n === 1 ? "CAIRN.LightCard.LitFuelOne" : "CAIRN.LightCard.LitFuel"), counts: true, fuel: true },
  litFuelFree: { key: () => "CAIRN.LightCard.LitFuelFree", fuel: true },
  out: { key: () => "CAIRN.LightCard.Out" },
  wardenOut: { key: () => "CAIRN.LightCard.WardenOut" },
};

/**
 * The card's sentence, as plain text, from the record its flag carries: the
 * ONE wording both the stored body and the per-viewer rebuild go through.
 * Null for a record that isn't one: the kind is looked up with hasOwn (a
 * crafted "constructor" finds no kind), the names must be strings and a
 * counting kind's `n` a finite number.
 * @param {Object} data          { k, actor, light, fuel, n, m }
 * @param {String} [actorName]   the actor as this viewer names it
 * @returns {String|null}
 */
const lightCardText = (data, actorName = data?.actor) => {
  if (!data || typeof data !== "object" || typeof data.k !== "string" || !Object.hasOwn(LIGHT_CARD_KINDS, data.k)) return null;
  const kind = LIGHT_CARD_KINDS[data.k];
  if (typeof actorName !== "string" || typeof data.light !== "string") return null;
  if (kind.fuel && typeof data.fuel !== "string") return null;
  const n = Number(data.n);
  if (kind.counts && (typeof data.n !== "number" || !Number.isFinite(n))) return null;
  // A light's name as its inventory row shows it: a monster's items are read
  // under its own namespaces first (`itemNamespaces`).
  const ns = (data.m === true ? MONSTER_ITEM_NAMESPACES : ITEM_NAMESPACES).nameNs;
  return game.i18n.format(kind.key(n), {
    actor: actorName,
    light: t(ns, data.light),
    fuel: kind.fuel ? t(ns, data.fuel) : "",
    n: kind.counts ? n : "",
  });
};

/**
 * Rebuild a light card's sentence in THIS viewer's language and names
 * (renderChatMessageHTML; review #36). The stored body is the acting client's
 * and stays as the fallback: a card from before the flag, or one whose record
 * doesn't hold up, keeps it. The light and the fuel read through the content
 * overlay, as their inventory rows do; the actor as the card's header names
 * it (`speakerDisplayName`: a player's character is never localized).
 * `textContent`, never innerHTML: every name in it is authored text.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 * @returns {boolean} whether the sentence was rebuilt
 */
export const localizeLightCard = (message, html) => {
  // Hidden stays hidden: the rule every rebuild in this hook follows.
  if (!message?.isContentVisible) return false;
  const data = message?.getFlag?.("air-bladder", "lightCard");
  if (!data || typeof data !== "object" || typeof data.actor !== "string") return false;
  const p = html.querySelector(".cairn-light-card > p");
  if (!p) return false;
  const text = lightCardText(data, speakerDisplayName(message, data.actor));
  if (text === null) return false;
  p.textContent = text;
  return true;
};

/**
 * Post the light card (2026-11-21, user pick: a notice to everyone when a
 * light is lit and when it goes out). Its own container class,
 * `cairn-light-card`, so a probe can pick it out of a busy chat log.
 *
 * The body is this client's sentence; the flag carries the KIND and the
 * stored English names, and `localizeLightCard` rebuilds the sentence for
 * each viewer (review #36).
 *
 * PUBLIC UNLESS THE TOKEN IS CONCEALED (review #36): a hidden or secret
 * token's creature lighting a lantern isn't table news, so the card goes to
 * whoever may name the token (`concealmentWhisper`, as the status card). The
 * token is a synthetic actor's own, or for a linked actor the one on the
 * scene this client is viewing, the same token `holdLight` lights. With no
 * token there the card stays public.
 * @param {Actor} actor
 * @param {Object} record  { k, light, fuel, n }: the kind and English names
 */
const postLightCard = (actor, record) => {
  const data = { ...record, actor: actor.name };
  if (actor.npcRole === "monster") data.m = true;
  const text = lightCardText(data);
  if (text === null) return null;
  const messageData = {
    speaker: ChatMessage.getSpeaker({ actor }),
    content: `<div class="cairn-light-card"><p>${foundry.utils.escapeHTML(text)}</p></div>`,
    flags: { "air-bladder": { lightCard: data } },
  };
  const whisper = concealmentWhisper(actor.token ?? actor.getActiveTokens?.(false, true)?.[0] ?? null);
  if (whisper) messageData.whisper = whisper;
  return ChatMessage.create(messageData);
};

/**
 * Light it: spend the light's own use, or the Lantern's fuel, then tell the
 * table. The spend is `CairnItem#spendUse`, the row's minus control's own
 * arithmetic (review #36), so a stack rolls over to its next unit; the card's
 * count is the open unit's, as the row shows it. It is a write of its own
 * with `abNoStatusCard`, so the change log doesn't repeat what the card says.
 * @param {Item} item
 * @param {Object} options  the update's options (abNoStatusCard: no card)
 */
const lightIt = async (item, options) => {
  const actor = item.parent;
  const spend = async (it) => {
    const diff = it.spendUse();
    await it.update(diff, { abNoStatusCard: true });
    return diff["system.uses.value"];
  };
  let record;
  if (needsFuel(item)) {
    const fuel = lanternFuel(actor);
    if (fuel && countsUses(fuel)) record = { k: "litFuel", light: item.name, fuel: fuel.name, n: await spend(fuel) };
    else if (fuel) record = { k: "litFuelFree", light: item.name, fuel: fuel.name };
  } else if (countsUses(item)) {
    record = { k: "litUses", light: item.name, n: await spend(item) };
  }
  record ??= { k: "lit", light: item.name };
  if (!options?.abNoStatusCard) await postLightCard(actor, record);
};

/**
 * It went out: tell the table. The Warden putting out a light a PLAYER's
 * character holds gets its own line (2026-11-21, user ask: "The warden should
 * be able to put someone's lamp out and the notice in chat should notify
 * everyone").
 * @param {Item} item
 * @param {Object} options
 */
const putItOut = async (item, options) => {
  if (options?.abNoStatusCard) return;
  const actor = item.parent;
  const k = game.user.isGM && actor.hasPlayerOwner ? "wardenOut" : "out";
  await postLightCard(actor, { k, light: item.name });
};

/** Can Torch light it: a name it knows (the radius table it shares). A spent
 *  light never gets this far since 2026-11-21: lighting it is refused. */
const shinesInTorch = (item) => !!lightSource(item?.name);

/**
 * Keep Torch in step with whatever a light's HELD state does (review #35):
 * the switch, a row's hand, Broken (which unequips), a delete, a gift or a
 * drop to the pile (both delete the giver's copy), and a Role that makes the
 * holder a container or a transport (review #38). Only on the client that
 * made the change (`userId`), so the call is made once. The held state is
 * read before the write (`preUpdateItem`) and after it. Calls for one actor
 * run one after another: a single write can move two lights (a row's hand
 * puts the other away), and Torch's calls must not interleave.
 */
export const registerHeldLightSync = () => {
  const queues = new Map();
  const queue = (actor, item, held) => {
    const key = actor.uuid;
    const next = (queues.get(key) ?? Promise.resolve()).then(() => holdLight(actor, item, held));
    queues.set(key, next);
    next.finally(() => { if (queues.get(key) === next) queues.delete(key); });
  };
  // Spend and tell the table BEFORE Torch is asked, in the same queue, so a
  // light's calls stay in order.
  const turned = (item, held, options) => {
    const key = item.parent.uuid;
    const told = (queues.get(key) ?? Promise.resolve()).then(() => (held ? lightIt(item, options) : putItOut(item, options)))
      .catch((e) => console.error("air-bladder | light card:", e));
    queues.set(key, told);
    queue(item.parent, item, held);
  };
  Hooks.on("preUpdateItem", (item, changes, options) => {
    if (isHoldableLight(item) && item.parent) {
      // Lighting it (2026-11-21): a spent light, or the Lantern with no fuel,
      // is refused here, on the client making the change, whatever route
      // asked (the badge, a row's hand, the Warden). Core refuses THIS item
      // only and writes the rest of the batch, so a caller that stows the
      // burning light in the same write asks `lightingRefusal` first, as the
      // row's hand does (review #36): otherwise the stow lands and nothing
      // is lit.
      const lighting = !isHeldLight(item)
        && foundry.utils.getProperty(changes, "system.equipped") === true
        && !(foundry.utils.getProperty(changes, "system.broken") ?? item.system?.broken);
      if (lighting) {
        const why = lightingRefusal(item);
        if (why) {
          ui.notifications.warn(why.key, { format: why.format });
          return false;
        }
      }
      options.abHeldLight ??= {};
      options.abHeldLight[item.id] = isHeldLight(item);
    }
  });
  Hooks.on("updateItem", (item, _changes, options, userId) => {
    if (userId !== game.user.id || !item.parent || !isHoldableLight(item)) return;
    const was = options.abHeldLight?.[item.id];
    const now = isHeldLight(item);
    if (was === undefined || was === now) return;
    turned(item, now, options);
  });
  // A Role that makes the holder a container or a transport (review #38).
  // Nothing in a thing is equipped (`neverEquipped`, item.js), so its light
  // stops being held with no write to the item, and the hooks above never
  // heard: the light went on shining. It goes out as any other does, and its
  // stored flag goes with it, or it'd be in hand again, unlit and unpaid for,
  // the moment the Role went back. Other gear keeps its flag.
  //
  // Keyed by uuid: the tokens of one unlinked actor share its id, and core
  // hands a token actor's update the same options (ActorDelta#_onUpdate).
  Hooks.on("preUpdateActor", (actor, changes, options) => {
    if (foundry.utils.getProperty(changes, "system.role") === undefined) return;
    const lit = actor.items.filter(isHeldLight).map((i) => i.id);
    if (lit.length) (options.abLitBefore ??= {})[actor.uuid] = lit;
  });
  Hooks.on("updateActor", (actor, _changes, options, userId) => {
    if (userId !== game.user.id) return;
    const out = (options.abLitBefore?.[actor.uuid] ?? []).map((id) => actor.items.get(id)).filter((i) => i && !isHeldLight(i));
    if (!out.length) return;
    for (const item of out) turned(item, false, options);
    actor.updateEmbeddedDocuments("Item", out.map((i) => ({ _id: i.id, "system.equipped": false })), { abNoStatusCard: true })
      .catch((e) => console.error("air-bladder | a thing's light:", e));
  });
  Hooks.on("deleteItem", (item, _options, userId) => {
    if (userId !== game.user.id || !item.parent || !isHeldLight(item)) return;
    queue(item.parent, item, false);
  });
};
