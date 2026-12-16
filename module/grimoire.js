/**
 * The GLOG cast flow — a DialogV2 raised from the carried Grimoire, a resolved
 * spell text, a public card and a private whisper (rulings 2026-08-09; the
 * GLOG Magic hack, cairnrpg.com/hacks/glog-magic/).
 *
 * Magic Dice are the caster's FREE INVENTORY SLOTS, read at the moment of
 * asking and never stored: fill a slot and the next cast's pool shrinks by
 * itself — the hack's feedback loop falls out of the slot math with no
 * bookkeeping to drift. They're read again when the dice window is answered
 * (`diceNow`), because a slot can be filled while it stands. The dice cap at
 * 4 (the hack's limit), the Roll is a real Foundry Roll (DSN animates it)
 * SPOKEN BY THE CHARACTER, and nothing mechanical is automated past the
 * report: the whisper offers ONE button — Add N Fatigue, never refused
 * (`ignoreCapacity`) — and on doubles it carries the drawn Mishap. The Mishaps table resolves WORLD-FIRST, the Faction-die
 * precedent, so a Warden customizes it by importing a world copy.
 *
 * Three ways in, one back half (`reportCast`): a Grimoire's page (Grimoires
 * on), a spellscroll (spent by the cast), and since 2026-11-20 a SPELLBOOK
 * cast from its own row while Grimoires are off (not spent: it is a book).
 * The Transmute that binds a book or scroll into the Grimoire as a page lives
 * here too (`transmuteToPage`), beside the casts, and shares the spent
 * scroll's one-copy split (`splitOneOff`).
 */
import { findTableByName, resultText, readsAsName } from "./compendium.js";
import { t, speakerDisplayName } from "./i18n-content.js";
import { cleanDescription, concealSecrets, formatCount } from "./utils.js";
import { SETTINGS_NS } from "./settings.js";
import { grimoiresEnabled } from "./glog.js";
import { castRefusal, isGrimoireBook } from "./in-hand.js";

/**
 * Both hands (2026-11-21, user ruling, in-hand.js `castRefusal`): the book,
 * scroll or Grimoire must be equipped, and no shield or light. Warns and
 * answers true when the cast is refused. Every cast asks it after its own
 * refusals, and again once its dice window is answered (`stillInHand`): the
 * window isn't modal, so the book may have been put away meanwhile.
 * @param {Actor} actor
 * @param {Item} item
 * @returns {Boolean}
 */
const refusedForHands = (actor, item) => {
  const why = castRefusal(actor, item);
  // Core translates a toast only when asked (`localize` or `format`): with
  // neither, the hands refusal showed its raw key (review #37).
  if (why) ui.notifications.warn(why.key, why.format ? { format: why.format } : { localize: true });
  return !!why;
};

/**
 * The second hands check, once a cast's dice window is answered: is the book,
 * scroll or Grimoire still on `actor`, and still castable in hand? Reads the
 * LIVE item, since the window isn't modal and the one the cast started from
 * may have been put away, dropped or given away meanwhile. A gone item answers
 * false with nothing said; one that's still there but no longer in hand gets
 * the hands refusal (`refusedForHands`). Each cast asks it after its own
 * post-answer checks (castScroll's ScrollSpent comes first). A book that's
 * been marked Broken or bound as a page meanwhile is refused here too, because
 * neither can be equipped (CairnItem's prepareData and _preUpdate).
 * @param {Actor} actor
 * @param {Item} item
 * @returns {Boolean}
 */
const stillInHand = (actor, item) => {
  const live = actor.items.get(item.id);
  return !!live && !refusedForHands(actor, live);
};

/** The shipped Mishaps table's stored English name (tables-glog). "GLoG"
 *  since 2026-11-20; a world copy still called "GLOG Magic: Mishaps" is found
 *  by the same lookup (compendium.js `tableNameKey`). */
export const MISHAPS_TABLE_NAME = "GLoG Magic: Mishaps";

/**
 * Every Grimoire `actor` holds. A CHARACTER carries at most one — the one-book
 * wall, enforced in CairnItem — but a pile, a crate or a mule may hold a
 * library, and that is the case every "the grimoire" lookup used to get wrong.
 * @param {CairnActor|null} actor
 * @returns {CairnItem[]}
 */
export const grimoiresOn = (actor) =>
  actor ? actor.items.filter(isGrimoireBook) : [];

/**
 * The pages belonging to ONE book (issue #17, fsmalecho, 2026-08-16).
 *
 * A page names its book by `system.boundTo`, matching the book's
 * `system.grimoireKey`. Both are `system` data rather than ids on purpose: a
 * book moving between sheets is a create-then-delete, so its `_id` changes
 * every journey while `system` copies across verbatim.
 *
 * An UNKEYED page — bound before the field existed, in a world
 * `migrateGrimoirePages` has not opened yet — belongs to the book only when the
 * actor holds exactly ONE. That was the whole rule before this fix, and it was
 * right in exactly that case: on a character it still is, because a character
 * may only ever carry one. On a multi-book actor an unkeyed page belongs to
 * nobody nameable, so it stays where it is. Guessing is what the bug did:
 * dragging one of two books out of a pile took all six pages with it, past the
 * book's own capacity, and left the other book empty.
 * @param {CairnActor} actor
 * @param {CairnItem} book
 * @returns {CairnItem[]}
 */
export const pagesOfGrimoire = (actor, book) => {
  if (!actor || !book) return [];
  const key = book.system?.grimoireKey ?? "";
  const sole = grimoiresOn(actor).length === 1;
  return actor.items.filter((i) => {
    if (i.type !== "spellbook" || !i.system.bound) return false;
    const to = i.system.boundTo ?? "";
    return to && key ? to === key : !to && sole;
  });
};

/**
 * Re-order an already-sorted item list so each bound page follows the book it
 * belongs to. Display order only — nothing is written, and `sort` values are
 * untouched.
 *
 * Shared by the inventory tab and the printed page ON PURPOSE: those two
 * surfaces have drifted before (review #12, when print built rows in insertion
 * order while the sheet sorted), and the printed sheet showed it again the day
 * the sheet learned to group — pages scattered up and down the alphabet with
 * the Grimoire in the middle, reported 2026-08-16.
 *
 * An UNCLAIMED page — legacy and unkeyed, on an actor holding more than one
 * book — is left exactly where the sort put it rather than filed under a guess.
 * @param {CairnActor} actor  the OWNER of these items, not the sheet's actor:
 *                            print renders a connected companion's gear too
 * @param {Array} list        rows or documents, in display order
 * @param {(row:any)=>string} idOf  reads an item id off a list entry
 * @returns {Array} a new array; `list` is never mutated
 */
export const groupPagesUnderBooks = (actor, list, idOf) => {
  const claimed = new Map();
  for (const book of grimoiresOn(actor)) {
    for (const p of pagesOfGrimoire(actor, book)) {
      if (!claimed.has(p.id)) claimed.set(p.id, book.id);
    }
  }
  if (!claimed.size) return list;
  const out = [];
  for (const row of list) {
    if (claimed.has(idOf(row))) continue; // emitted under its own book, below
    out.push(row);
    const here = idOf(row);
    out.push(...list.filter((r) => claimed.get(idOf(r)) === here));
  }
  return out;
};

/**
 * The book's key, minting and persisting one if it predates the field. Called
 * at the moment a page is about to name it — the transmute — so a legacy book
 * acquires its identity on first use rather than waiting for the migration.
 * @param {CairnItem} book
 * @returns {Promise<string>}
 */
export const ensureGrimoireKey = async (book) => {
  const key = book?.system?.grimoireKey ?? "";
  if (key) return key;
  const minted = foundry.utils.randomID();
  await book.update({ "system.grimoireKey": minted });
  return minted;
};

/**
 * Resolve a spell's DISPLAYED text against the dice just rolled.
 *
 * The shape — per-power blocks and bracketed expressions — is adopted from
 * fsmalecho's cast macro (credit where the design was proven: he built the
 * resolved-text idea against the canon pack, Spanish `[dado]` markers
 * included, before this module existed):
 *
 * - `[1] … [2] …` blocks: when bare-digit markers are present, the block
 *   matching the invested dice replaces them (the text before the first
 *   marker is kept as preamble). No block for this power — or no markers at
 *   all — leaves the whole text standing: harmless when absent.
 * - `[sum]`, `[dice]` (and Malecho's Spanish `[dado]`) substitute the rolled
 *   values, and arithmetic like `[sum*10]` EVALUATES — but only when, after
 *   substitution, nothing but digits and arithmetic remains. Anything else
 *   (`[8 HP, 3 STR…]` stat blocks, the odd stray bracket the verbatim
 *   transcription preserves) is left exactly as written. A value that DID
 *   resolve is wrapped `<span class="grimoire-resolved" data-tooltip="[expr]">`
 *   so the card marks it as dice-made rather than authored prose, the original
 *   expression a hover away.
 *
 * Runs on whatever text it is handed, and both callers matter now: the STORED
 * card resolves the English source, while the rendered one resolves the
 * viewer's overlay copy — so a Spanish client reads a Spanish sentence
 * carrying the same numbers. Translating BEFORE substituting is the only order
 * that works: the overlay is keyed on the authored English, which `[sum*10]`
 * stops being the moment a rolled 12 has been written into it.
 *
 * @param {string} text   the displayed (localized) spell description, HTML
 * @param {number} dice   Magic Dice invested
 * @param {number} sum    their total
 * @returns {string}
 */
export const resolveSpellText = (text, dice, sum) => {
  let out = String(text ?? "");

  // Per-power blocks. Split keeps the captured digit at odd indices:
  // [preamble, "1", block1, "2", block2, …].
  if (/\[([1-4])\]/.test(out)) {
    const parts = out.split(/\[([1-4])\]/);
    for (let i = 1; i < parts.length; i += 2) {
      if (Number(parts[i]) === dice) {
        out = parts[0] + parts[i + 1];
        break;
      }
    }
  }

  // Bracketed expressions. Substitute the variables, then evaluate ONLY a
  // purely numeric residue — `Function` is safe here precisely because the
  // whitelist admits nothing but digits, arithmetic operators and parens.
  return out.replace(/\[([^\][]+)\]/g, (match, expr) => {
    // A bare digit 1-4 is a BLOCK MARKER, never arithmetic: when no block
    // matched the power above (or the markers were malformed), the markers
    // stay visible rather than collapsing into stray numbers.
    if (/^\s*[1-4]\s*$/.test(expr)) return match;
    const sub = expr
      .replace(/\bsum\b/gi, String(sum))
      .replace(/\bdice\b/gi, String(dice))
      .replace(/\bdado\b/gi, String(dice))
      .replace(/[×]/g, "*");
    if (!/^[\d+\-*/().\s]+$/.test(sub) || !/\d/.test(sub)) return match;
    try {
      const v = Function(`"use strict"; return (${sub});`)();
      // A resolved value comes back MARKED, at the one moment its provenance
      // is known: the card shows which number the dice made, and the tooltip
      // holds the authored expression behind it (ruling 2026-08-10). esc on
      // the attribute — the expression is pack/Warden-authored text.
      return Number.isFinite(v)
        ? `<span class="grimoire-resolved" data-tooltip="${esc(match)}">${v}</span>`
        : match;
    } catch {
      return match;
    }
  });
};

/** Document names go into dialog/card HTML; a name is user-authored text. */
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

/**
 * The most Magic Dice one cast can invest — and so the most Fatigue one cast
 * can owe, since each invested die that comes up 4-6 owes one. The Fatigue
 * button bounds the count it reads off a card by this.
 */
const MAX_MAGIC_DICE = 4;

/**
 * Magic Dice available to `actor` right now: min(4, free inventory slots).
 * Read at the moment of asking, never stored — see the module docblock.
 */
const magicDice = (actor) =>
  Math.min(MAX_MAGIC_DICE, Math.max(0, (actor.system.slotsMax ?? 0) - (actor.system.slotsUsed ?? 0)));

/**
 * The Magic Dice a cast can offer (`magicDice`), or 0 once it has warned that
 * there are none. The one spelling of that refusal for all three casts; each
 * asks `< 1` and stops. The toast names the CASTER, raw: a character's name is
 * never localized.
 * @param {CairnActor} actor
 * @returns {Number}
 */
const diceFor = (actor) => {
  const maxDice = magicDice(actor);
  if (maxDice < 1) {
    ui.notifications.warn("CAIRN.Notify.GrimoireNoDice", { format: { name: actor.name } });
    return 0;
  }
  return maxDice;
};

/**
 * The Magic Dice an answered cast rolls (review #38): what was picked, or what
 * the caster's slots still allow if that's fewer. The dice window isn't modal,
 * so the pack may have filled up while it stood. 0 when no slot is left, once
 * `diceFor` has said so; every cast asks `< 1` and stops, as it does before
 * the window.
 * @param {CairnActor} actor
 * @param {{dice: Number}} picked  the window's answer
 * @returns {Number}
 */
const diceNow = (actor, picked) => Math.min(picked.dice, diceFor(actor));

/**
 * Where the public cast card keeps its ENGLISH source. Read by
 * `localizeGlogCastCard` on every render; see the card's own comment for why
 * the stored HTML is not the authority.
 */
const GLOG_CAST_FLAG = "glogCast";

/**
 * Both tiles identify themselves as spellcasting in the flavor line — the
 * speaker name alone reads as ordinary chat (user wording, 2026-08-10:
 * "Salina's Spell" / "Salina's spell triggered a magical mishap!") — and every
 * GLOG card opens it with a lit "GLOG" tag (same day's ruling: the Die of Fate
 * treatment in its own colour). A future GLOG card must carry the tag too;
 * today these two messages are the only ones.
 *
 * The NAME is whatever the caller resolved. At COMPOSE time that is the raw
 * speaker alias — the stored card is English, like every stored card here.
 * At RENDER time (`localizeGlogCastCard`) it is the same display name the
 * card header now carries: since review #19 `cairn.js` translates
 * `.message-sender` per viewer, so a flavor left raw would put two names on
 * one header, the reverse of the reason this comment used to give for
 * leaving it alone. A character's name never localizes either way.
 */
const glogCastFlavor = (key, name) =>
  `<span class="glog-flavor-tag">GLoG</span> — ${game.i18n.format(key, { name: esc(name) })}`;

/**
 * The public card's body, from a display-ready name and description. ONE
 * builder, so the copy STORED (English) and the copy RENDERED (the viewer's
 * language) cannot drift into two different cards.
 *
 * The description is SANITIZED here, not trusted. At compose time it is the
 * spell's `system.description`, already sanitized at rest by the spellbook's
 * declared htmlFields — a harmless second pass. At RENDER time it is the
 * translated `glogCast.desc` FLAG, and a message's flags are player-authorable
 * and never server-sanitized, so this is the wall: without it a crafted flag
 * put an `on*` handler on every viewer's card (review #24 finding 1).
 *
 * Cleaned AFTER `resolveSpellText`, never before: the cleaner must be the last
 * thing to touch the string before it is parsed for display. `resolveSpellText`
 * is string surgery — the block split cuts between two markers and the
 * substitution writes a span in — and run on already-cleaned, SERIALIZED HTML
 * that surgery re-arms what the cleaner disarmed. Review #24 cleaned first, and
 * a `[1]` inside an allowed `title` with `[2]` in the text after it let the cut
 * take the title's closing quote, so the text's raw `"` characters became a
 * live `onerror` (review #34 finding 8; 0.1.17-0.1.25; `cleanDescription`'s
 * docblock records the same rule from its own iframe splice). The spans the
 * substitution adds survive the clean: `class` and `data-*` are on core's
 * allow-list for every tag (`ALLOWED_HTML_ATTRIBUTES["*"]`).
 */
const glogCastBody = (name, desc, dice, sum) => [
  `<div class="grimoire-cast-card">`,
  `<h3>${esc(name)}</h3>`,
  `<div class="grimoire-cast-effect">${cleanDescription(resolveSpellText(desc, dice, sum))}</div>`,
  `</div>`,
].join("\n");

/**
 * The shared back half of every cast: roll the invested dice and report —
 * the resolved effect publicly, the mechanics privately. One function on
 * purpose: a scroll "works exactly the same as spells recorded in your
 * Grimoire" (the hack's own sentence, shipped verbatim in the handout), so a
 * second copy of the fatigue/mishap machinery would be a place for the two
 * casts to drift apart.
 * @param {CairnActor} actor
 * @param {CairnItem} spell   a bound page, or a spellscroll
 * @param {number} dice       Magic Dice invested (1..4)
 * @returns {Promise<ChatMessage>} the public card
 */
const reportCast = async (actor, spell, dice) => {
  const L = (k) => game.i18n.localize(k);
  const roll = new Roll(`${dice}d6`);
  await roll.evaluate();
  const faces = roll.dice[0].results.map((r) => r.result);
  const sum = faces.reduce((a, b) => a + b, 0);
  const fatigue = faces.filter((v) => v >= 4).length;
  const doubles = new Set(faces).size < faces.length;

  // THE PUBLIC CARD: the spell's effect with real numbers — what the table
  // sees happen. The description is pack/Warden-authored HTML and renders as
  // HTML the same way the inventory's description dropdowns render it.
  //
  // STORED IN ENGLISH and translated per VIEWER at render — the damage card's
  // rule, and this is the case it was written for. A ChatMessage is composed
  // once, on the CASTER's client, and then read in everyone's log, so a name
  // or a sentence localized on the way IN freezes the caster's language onto
  // every other reader's screen for good: nothing re-renders stored HTML into
  // another language. This card localized both, so a Spanish table watching an
  // English player cast read an English spell name and an English effect, and
  // an English table watching a Spanish player read Spanish (review #16).
  //
  // The flag carries the English source plus the dice — everything a viewer
  // needs to rebuild the card — and the stored HTML is the English fallback
  // for the moment before the hook runs, or if it never does. Cards cast
  // before this shipped carry no flag and keep what they were written with;
  // there is nothing to migrate on a chat log, and no way to tell what
  // language an old card's HTML is in.
  const speaker = ChatMessage.getSpeaker({ actor });
  const alias = speaker.alias ?? actor.name;
  const publicCard = await ChatMessage.create({
    speaker,
    flavor: glogCastFlavor("CAIRN.GrimoireCastFlavor", alias),
    rolls: [roll],
    content: glogCastBody(spell.name, spell.system.description ?? "", dice, sum),
    flags: { "air-bladder": { [GLOG_CAST_FLAG]: {
      name: spell.name,
      desc: spell.system.description ?? "",
      alias,
      dice,
      sum,
    } } },
  });

  // THE PRIVATE WHISPER: the mechanics — dice, sum, the Fatigue the caster
  // owes (with the one button, never refused), and on doubles the Mishap,
  // drawn here from the world-first table so the caster reads their fate
  // without the table's own card announcing it to the room.
  const lines = [
    `<div class="grimoire-cast-whisper">`,
    // "Rolled 2 magic dice, result is 4, 4 (8)" — or "Rolled 1 magic die,
    // result is 1" (user wording, 2026-08-10, refined live): the left side
    // names what was invested, the right lists what the dice made with the
    // sum in parentheses — one die IS its sum, so the singular skips it.
    // _one form via formatCount, the fatigue line's mechanism.
    `<p>${formatCount("CAIRN.GrimoireWhisperDice", dice, {
      count: dice,
      faces: dice === 1 ? String(faces[0]) : `${faces.join(", ")} (${sum})`,
    })}</p>`,
  ];
  if (fatigue > 0) {
    lines.push(`<p>${formatCount("CAIRN.GrimoireFatigueLine", fatigue, { count: fatigue })}</p>`);
    lines.push(`<button type="button" class="grimoire-add-fatigue"`
      + ` data-actor-uuid="${esc(actor.uuid)}" data-count="${fatigue}">`
      // weight-hanging, NOT a battery: the same icon Fatigue wears in the
      // inventory (item.js stamps it on the Fatigue item), so the button
      // shows the thing it mints (user ask, 2026-08-10).
      + `<i class="fas fa-weight-hanging"></i> `
      + `${game.i18n.format("CAIRN.GrimoireAddFatigue", { count: fatigue })}</button>`);
  }
  if (doubles) {
    lines.push(`<p class="grimoire-mishap"><strong>${L("CAIRN.GrimoireMishapLine")}</strong></p>`);
    const table = await findTableByName(MISHAPS_TABLE_NAME);
    if (table) {
      // THE ROW THE CAST'S SUM LANDS ON (review #34 finding 229), by range —
      // core's getResultsForRoll, the lookup roll() itself ends in. This called
      // `table.roll()` with no roll, which rolled the table's own 2d12
      // independently of the cast, so the row printed under the dice and sum
      // was any row at all. Never draw(): it posts its own PUBLIC card and
      // marks a world table's rows, and a mishap belongs in this whisper.
      const results = table.getResultsForRoll(sum);
      for (const r of results) {
        const text = t("table.result", resultText(r));
        lines.push(`<div class="grimoire-mishap-text">${readsAsName(r) ? esc(text) : text}</div>`);
      }
    } else {
      lines.push(`<p>${game.i18n.format("CAIRN.GrimoireMishapNoTable",
        { name: MISHAPS_TABLE_NAME })}</p>`);
    }
  } else if (dice > 1) {
    // Silence reads as an unfinished card — the whisper SAYS no mishap
    // happened (user ask, 2026-08-10). But only where a mishap was POSSIBLE:
    // one die cannot double, so on a single-die cast the sentence is noise
    // (same day's ruling).
    lines.push(`<p>${L("CAIRN.GrimoireNoMishapLine")}</p>`);
  }
  lines.push(`</div>`);
  // The whisper needs none of that. `ChatMessage#visible` returns true for a
  // whispered NON-roll message only to its author and its recipients
  // (`documents/chat-message.mjs:101-107`, read rather than assumed), and this
  // one whispers to its own author — so it has exactly ONE reader and the
  // language it was composed in is that reader's. The rolls ride the public
  // card, so `isRoll` is false and the wider branch above never applies.
  await ChatMessage.create({
    speaker,
    flavor: glogCastFlavor(
      doubles ? "CAIRN.GrimoireMishapFlavor" : "CAIRN.GrimoireCastFlavor", alias),
    whisper: [game.user.id],
    content: lines.join("\n"),
  });

  return publicCard;
};

/**
 * Can this spellbook cast from its own row (GLoG without Grimoires)? A plain
 * book: a spellbook that isn't a scroll, isn't bound as a page and isn't
 * Broken. castSpellbook refuses anything else without a word, and the sheet
 * draws the row's Cast on the same answer. Takes a document or a row's plain
 * copy of one.
 * @param {Item|Object} item
 * @returns {Boolean}
 */
export const bookCastable = (item) => item?.type === "spellbook"
  && !item.system.scroll && !item.system.bound && !item.system.broken;

/**
 * Could this scroll cast, going by what it is: a spellbook marked as a
 * scroll, not bound as a page and not Broken? castScroll refuses anything
 * else without a word. Its charge isn't part of the test, because castScroll
 * answers a spent scroll with ScrollSpent rather than silence; the sheet adds
 * `uses > 0` itself before it draws the row's Cast. Takes a document or a
 * row's plain copy of one.
 * @param {Item|Object} item
 * @returns {Boolean}
 */
export const scrollCastable = (item) => item?.type === "spellbook"
  && !!item.system.scroll && !item.system.bound && !item.system.broken;

/**
 * Cast from `actor`'s carried Grimoire: pick a bound page and a power
 * (1..min(4, free slots)), roll, and report — the resolved effect publicly,
 * the mechanics privately. Returns the public ChatMessage, or null when the
 * cast could not happen (the GLOG hack off, no book, no pages, no dice, dialog
 * dismissed).
 * @param {CairnActor} actor
 * @returns {Promise<ChatMessage|null>}
 */
export const castFromGrimoire = async (actor, { windowId } = {}) => {
  if (actor?.type !== "character") return null;
  // Gated like castScroll below, for its reason: the setting is what makes
  // Magic Dice a rule of this world at all (review #34 finding 223). And on
  // GRIMOIRES (2026-11-20): without them a Grimoire is an ordinary bulky book
  // and its pages are not cast from it.
  if (!grimoiresEnabled()) return null;
  const book = grimoiresOn(actor)[0];
  // A broken Grimoire casts nothing (2026-11-20), whoever calls (review #35).
  // This is the one check, silent like every refusal above it; the sheet's
  // Cast handler doesn't keep a copy of its own.
  if (!book || book.system.broken) return null;
  // This book's pages, not every page on the actor. Identical on a character
  // (the one-book wall), and it is the wall that is doing that work — reading
  // the actor's whole shelf here would be a second place to fix if it ever
  // moved.
  // A broken page gives no benefit (review #35): it still fills a page of
  // the book (pagesOfGrimoire, the capacity count), but it is not cast.
  const pages = pagesOfGrimoire(actor, book).filter((p) => !p.system.broken);
  if (!pages.length) {
    // Through the overlay, like the page names in the dice window's picker
    // (askMagicDice): this refusal and that list name the same book. The
    // no-dice refusal under it (diceFor) names the CASTER and stays raw.
    ui.notifications.warn("CAIRN.Notify.GrimoireNoPages",
      { format: { name: t("item.name", book.name) } });
    return null;
  }
  const maxDice = diceFor(actor);
  if (maxDice < 1) return null;
  if (refusedForHands(actor, book)) return null;

  const picked = await askMagicDice({
    title: game.i18n.format("CAIRN.GrimoireCastFrom", { book: t("item.name", book.name) }),
    maxDice, windowId, pages,
  });
  if (!picked) return null;
  // Gone, or marked Broken, since the window listed it (review #38): the list
  // above leaves a broken page out without a word, and so does this.
  const page = actor.items.get(picked.pageId);
  if (!page || page.system.broken) return null;
  if (!stillInHand(actor, book)) return null;
  const dice = diceNow(actor, picked);
  if (dice < 1) return null;

  return reportCast(actor, page, dice);
};

/**
 * Cast a SPELLSCROLL — no Grimoire needed, by the hack's own rule: "Scrolls
 * contain a single spell and are destroyed after a single use. Otherwise,
 * they work exactly the same as spells recorded in your Grimoire." So the
 * whole cast machinery runs — full Magic Dice, Fatigue, Mishaps — and the
 * one difference is the spend at the end: the scroll's single use is marked
 * (uses 1 -> 0, the strike-through every spent scroll already wears), never
 * deleted, so the paid 50gp transmute into a book someone later finds is
 * still the player's to weigh against a spent piece of vellum.
 *
 * Gated on `enable-glog-magic` — a RULES setting (the use-panic class): the
 * setting is what makes Magic Dice a rule of this world at all. The row
 * control is the affordance; every guard re-derives here.
 * @param {CairnActor} actor
 * @param {CairnItem} scroll
 * @returns {Promise<ChatMessage|null>}
 */
export const castScroll = async (actor, scroll, { windowId } = {}) => {
  if (actor?.type !== "character") return null;
  if (!game.settings.get(SETTINGS_NS, "enable-glog-magic")) return null;
  // A broken scroll casts nothing (2026-11-20), whoever calls (review #35):
  // scrollCastable is the one check, and the sheet's Cast handler doesn't keep
  // a copy of its own. A spent scroll is told why, below.
  if (!scrollCastable(scroll)) return null;
  if ((scroll.system.uses?.value ?? 0) < 1) {
    ui.notifications.warn(game.i18n.localize("CAIRN.Notify.ScrollSpent"));
    return null;
  }
  const maxDice = diceFor(actor);
  if (maxDice < 1) return null;
  if (refusedForHands(actor, scroll)) return null;

  const picked = await askMagicDice({
    title: game.i18n.format("CAIRN.GrimoireCastTitle", { spell: t("item.name", scroll.name) }),
    maxDice, windowId,
  });
  if (!picked) return null;
  // Re-asked: the dialog is seconds wide and NOT modal (review #34 finding
  // 133). A second press on the row's Cast opened a second dialog on the same
  // scroll, and answering both cast it twice; the charge was read only above.
  // The live row decides, and a cast already running on this scroll holds it
  // (the check and the claim are one synchronous step, so two answers inside
  // one round trip cannot both pass).
  if ((scroll.system.uses?.value ?? 0) < 1 || !actor.items.get(scroll.id)) {
    ui.notifications.warn(game.i18n.localize("CAIRN.Notify.ScrollSpent"));
    return null;
  }
  if (!stillInHand(actor, scroll)) return null;
  const dice = diceNow(actor, picked);
  if (dice < 1) return null;
  if (scrollCastInFlight.has(scroll.uuid)) return null;
  scrollCastInFlight.add(scroll.uuid);
  try {
    return await spendScrollCast(actor, scroll, dice);
  } finally {
    scrollCastInFlight.delete(scroll.uuid);
  }
};

/**
 * The dice window every cast asks: how many Magic Dice, 1..`maxDice`, and for
 * a Grimoire which page first. ONE window for all three casts so they can't
 * drift: the Grimoire passes its castable `pages` and gets the page picker
 * above the dice, while a scroll or a spellbook passes none and gets the dice
 * alone. The caller words the title, because the Grimoire's names the book
 * and the other two name the spell.
 *
 * Resolves `{pageId, dice}`, with `pageId` "" when no pages were offered, or a
 * refusal: `false` from Cancel, `null` when the window is closed with × or
 * Escape (core's dismissal, `DialogV2.wait` with `rejectClose: false`). Every
 * caller reads both refusals the same way, `if (!picked)`.
 * @param {object} ask
 * @param {String} ask.title
 * @param {Number} ask.maxDice
 * @param {String} [ask.windowId]  the launching sheet's window, when popped out
 * @param {CairnItem[]} [ask.pages]  a Grimoire's castable pages
 * @returns {Promise<{pageId: String, dice: Number}|false|null>}
 */
const askMagicDice = ({ title, maxDice, windowId, pages }) => {
  const L = (k) => game.i18n.localize(k);
  // Display names through the overlay; the VALUE stays the item id.
  const pageOptions = (pages ?? []).map((p) =>
    `<option value="${esc(p.id)}">${esc(t("item.name", p.name))}</option>`).join("");
  const pagePicker = pages ? `
      <div class="form-group">
        <label>${L("CAIRN.GrimoireCastSpell")}</label>
        <select name="page">${pageOptions}</select>
      </div>` : "";
  const powerOptions = Array.from({ length: maxDice }, (_, i) =>
    `<option value="${i + 1}">${i + 1}</option>`).join("");
  // Looked up on every ask, never cached: dev:glog-flags counts dialogs by
  // stubbing `wait` on the class.
  return foundry.applications.api.DialogV2.wait({
    // The launching sheet's own window when it is popped out (review #34
    // finding 1; the reasoning is at `confirmYesNo` in utils.js).
    renderOptions: { window: { windowId } },
    window: { title, icon: "fas fa-hand-sparkles" },
    position: { width: 400 },
    content: `${pagePicker}
      <div class="form-group">
        <label>${game.i18n.format("CAIRN.GrimoireCastPick", { max: maxDice })}</label>
        <select name="dice">${powerOptions}</select>
      </div>`,
    buttons: [
      {
        action: "cast", label: L("CAIRN.GrimoireCast"), icon: "fas fa-hand-sparkles", default: true,
        callback: (_ev, button) => ({
          pageId: String(button.form?.elements?.page?.value ?? ""),
          dice: Number(button.form?.elements?.dice?.value) || 1,
        }),
      },
      // `false`, never `null`: DialogV2 resolves a button as
      // `(await callback(...)) ?? button.action` (dialog.mjs:273), so `null` is
      // indistinguishable from NO callback and falls through to the string
      // "cancel", truthy at every call site. The kettlewright-import options
      // dialog was fixed for this in review #9 and the same line was written
      // three more times afterwards; `false` survives the `??` and reads as the
      // refusal it is. While the Grimoire had its own copy of this window the
      // damage there was masked ("cancel".pageId is undefined, so its page
      // lookup bailed by accident), which is how it survived to be copied into
      // the scroll's window, where it bit: that answer was read as the dice
      // count with no shape test, so Cancel reached `new Roll("canceld6")`,
      // which throws `Unresolved StringTerm` into an action handler core never
      // awaits. The player saw a dialog close and nothing else, with the error
      // only in their console. A scroll's charge survived by its ordering (the
      // spend follows the card), not by any guard.
      { action: "cancel", label: L("CAIRN.Cancel"), callback: () => false },
    ],
    rejectClose: false,
  });
};

/**
 * Cast a SPELLBOOK from its own row: GLOG Magic WITHOUT Grimoires (2026-11-20,
 * user ask: spellbooks "should instead stay spell books but use the GloG magic
 * dice"). The whole cast machinery runs — Magic Dice up to min(4, free slots),
 * the resolved card, Fatigue, Mishaps — through the shared dice window
 * (`askMagicDice`, as a scroll asks it) and the one `reportCast`, and nothing
 * is spent: a book is not a scroll. A carried book is not petty, so it costs a
 * Magic Die like anything else in a slot; that is the hack's own arithmetic.
 *
 * With Grimoires on there is no such cast (books there are scrolls, pages or
 * Transmute fodder); the row control is the affordance, every guard is here.
 * @param {CairnActor} actor
 * @param {CairnItem} book
 * @returns {Promise<ChatMessage|null>}
 */
export const castSpellbook = async (actor, book, { windowId } = {}) => {
  if (actor?.type !== "character") return null;
  if (!game.settings.get(SETTINGS_NS, "enable-glog-magic") || grimoiresEnabled()) return null;
  if (!bookCastable(book)) return null;
  const maxDice = diceFor(actor);
  if (maxDice < 1) return null;
  if (refusedForHands(actor, book)) return null;
  const picked = await askMagicDice({
    title: game.i18n.format("CAIRN.GrimoireCastTitle", { spell: t("item.name", book.name) }),
    maxDice, windowId,
  });
  if (!picked) return null;
  if (!stillInHand(actor, book)) return null;
  const dice = diceNow(actor, picked);
  if (dice < 1) return null;
  return reportCast(actor, book, dice);
};

/** Scrolls whose cast is between its answer and its spend on this client,
 *  keyed by uuid — castScroll's twin of fatigueApplyInFlight below. */
const scrollCastInFlight = new Set();

/** castScroll's report and spend, once the cast is answered and claimed, for
 *  the `dice` invested. */
const spendScrollCast = async (actor, scroll, dice) => {
  const card = await reportCast(actor, scroll, dice);
  // The spend, AFTER the report so a failed card never eats the scroll.
  // `_preUpdate`'s scroll pin deliberately leaves `uses.value` alone, which is
  // exactly what lets this stick.
  //
  // ONE scroll is spent, not the row: a bare `uses.value: 0` on a stack of two
  // spent both (review #34 finding 95). A spent scroll is kept, not deleted
  // (castScroll's docblock), so `splitOneOff` splits it off as its own row and
  // the rest stay castable. If the split's create fails, a scroll is gone,
  // which is what the rule does to a scroll anyway.
  await splitOneOff(scroll, { "system.uses.value": 0 });
  return card;
};

/**
 * Write `diff` to ONE copy of `item`. Scrolls and spellbooks stack
 * (findMatchingStack), so a write meant for one copy would land on the whole
 * row: on a stack, the stack shrinks by one and one copy splits off carrying
 * `diff`, written over the item's own data at the same dotted paths. A single
 * copy takes `diff` in place. The two gestures that change one copy share it:
 * the spent scroll (spendScrollCast) and the page a Transmute binds, from a
 * book or a scroll (transmuteToPage). They
 * used to be two copies kept in step by hand: the Transmute's split (review
 * #34 finding 213) copied the scroll's (finding 95), and the card fix
 * (finding 235) had to land in both.
 *
 * The stack shrinks FIRST: if the create then fails, a copy is gone, where the
 * other order could leave one for free (a cast that spent nothing, a page
 * that cost nothing). The copy lands on the item's own actor (`parent`).
 *
 * abNoStatusCard on the create only (review #34 finding 235): the copy
 * splitting off is the system's bookkeeping, not an "Item added". The stack's
 * "2 → 1" is the gesture's one ledger card, as a single copy's own update is
 * (a scroll's "1 → 0", a page's "Bound into the Grimoire"), so the shrink
 * keeps its card.
 * @param {CairnItem} item  one of an actor's items, one copy or a stack
 * @param {Object} diff     the update for that one copy, as dotted paths
 * @returns {Promise<void>}
 */
const splitOneOff = async (item, diff) => {
  const quantity = Math.max(1, Number(item.system.quantity) || 1);
  if (quantity > 1) {
    await item.update({ "system.quantity": quantity - 1 });
    const copy = item.toObject();
    delete copy._id;
    copy.system.quantity = 1;
    // Not in hand: the rest of the stack still is, and a create is the one
    // route `registerBothHands` never sees (one book in hand, user ruling
    // 2026-12-15).
    copy.system.equipped = false;
    for (const [key, value] of Object.entries(diff)) foundry.utils.setProperty(copy, key, value);
    await item.parent.createEmbeddedDocuments("Item", [copy], { abNoStatusCard: true });
  } else {
    await item.update(diff);
  }
};

/**
 * Transmute a spellbook or spellscroll into `actor`'s carried Grimoire: the
 * item becomes a BOUND PAGE (weightless, grouped under the book, no way back —
 * CairnItem holds the invariant). The sheet's row control is the affordance,
 * and its pageTransmute action calls this. Every precondition is re-derived
 * here because a sheet rendered before the book filled up, or before the book
 * left, must not be a way through. The scroll's conversion is the hack's paid
 * one — 50gp and 6 hours — and the cost STAYS PROSE in the confirm (no
 * automation of mechanical text; trust players).
 *
 * Unlike a cast after its dice window, nothing is read again once the confirm
 * is answered: the confirm is modal, so only another client can change the
 * book meanwhile.
 * @param {CairnActor} actor
 * @param {CairnItem} item  the row's item, one of `actor`'s
 * @param {object} [options]
 * @param {String} [options.windowId]  the launching sheet's window, when popped out
 * @returns {Promise<void>}
 */
export const transmuteToPage = async (actor, item, { windowId } = {}) => {
  if (!item || item.type !== "spellbook" || item.system.bound) return;
  if (actor?.type !== "character") return;
  // The hack's gesture, gated as castScroll is (review #34 finding 223), and
  // on its Grimoires option (2026-11-20): the row control is the affordance,
  // this is the enforcement.
  if (!grimoiresEnabled()) return;
  const grimoire = grimoiresOn(actor)[0];
  // A broken Grimoire takes no new page (review #35), whatever a stale row
  // offered.
  if (!grimoire || grimoire.system.broken) return;
  const pageCount = pagesOfGrimoire(actor, grimoire).length;
  if (pageCount >= (grimoire.system.grimoirePages ?? 0)) {
    ui.notifications.warn("CAIRN.Notify.GrimoireFull",
      { format: { name: t("item.name", grimoire.name) } });
    return;
  }
  // Names go into dialog HTML and are user-authored text (esc).
  //
  // Both are shipped Items — the Grimoire out of the Reliquary, the spell out
  // of a spellbook pack — so both read through the content overlay, exactly as
  // the page picker in askMagicDice does. Without it a Spanish player clicks
  // Transmute on a row reading "Cuerda" and is asked to bind "Rope": the same
  // item wearing two names in one gesture. Translate first, escape second —
  // the overlay is keyed on the authored English, and escaping first would
  // hand it entity-mangled text that can never match.
  //
  // Looked up on every ask, never cached: dev:glog-flags and dev:grimoire
  // answer it by stubbing `confirm` on the class.
  const proceed = await foundry.applications.api.DialogV2.confirm({
    renderOptions: { window: { windowId } },   // see confirmYesNo in utils.js
    // A TITLE (review #34 finding 60; the Drop confirm's, review #33): the
    // row control's own label, so the window names the gesture that opened it.
    window: { title: game.i18n.localize("CAIRN.GrimoireTransmute") },
    content: game.i18n.format(
      item.system.scroll ? "CAIRN.GrimoireTransmuteScrollQ" : "CAIRN.GrimoireTransmuteQ",
      { spell: esc(t("item.name", item.name)), book: esc(t("item.name", grimoire.name)) }),
    rejectClose: false,
    modal: true,
  });
  if (!proceed) return;
  // The page names ITS book (issue #17). The key is minted here if the book
  // predates the field, so a legacy Grimoire acquires an identity the first
  // time a page needs to name it rather than waiting for the migration.
  const boundTo = await ensureGrimoireKey(grimoire);
  // ONE copy binds, not the row (review #34 finding 213). Books and scrolls
  // stack (findMatchingStack) and the confirm offers one copy for one
  // conversion's cost, but a ×2 row became one page carrying quantity 2 —
  // counted as one page, the other copy no longer castable. `splitOneOff`
  // shrinks the stack and splits one copy off as the page, as it does a spent
  // scroll; the item seam pins the arriving page.
  await splitOneOff(item, { "system.bound": true, "system.boundTo": boundTo });
};

/** Cast whispers whose Fatigue button is currently running on this client,
 *  keyed by message id. The fatigueApplied stamp lands only after the create's
 *  round trip, so this serializes a doubled click across that window; the
 *  finally releases it however the handler exits. The grimoire twin of
 *  damageApplyInFlight (damage.js). */
const fatigueApplyInFlight = new Set();

/**
 * Wire the whisper's Add-N-Fatigue button on a rendered chat message. Called
 * from the renderChatMessageHTML hook in cairn.js. Spent is recorded on the
 * MESSAGE (`flags.air-bladder.fatigueApplied`) — the damage-card precedent:
 * the disabled button is the affordance, the flag check here is the
 * enforcement, and a card scrolled back to hours later is still spent.
 *
 * Everything the button says is read off the message HTML, and a player can
 * post a `<button>` with any class and any `data-*` (the server's clean keeps
 * both). So TWO ownership tests, not one (review #34 finding 7):
 * - the CLICKER owns the actor, or the click writes nothing it could not
 *   write by hand;
 * - the card's AUTHOR owns it too. A real cast whisper is posted by the
 *   caster's own client, which owns the caster; a card that names somebody
 *   else's actor is a forgery, and the Warden's click on it was a confused
 *   deputy writing to a character its author cannot touch.
 * The count is bounded by what a cast can owe (`MAX_MAGIC_DICE`), so even an
 * author's crafted card on their own actor cannot mint thousands in one write.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export const bindGrimoireFatigueButton = (message, html) => {
  const btn = html.querySelector(".grimoire-add-fatigue");
  if (!btn) return;
  if (message.getFlag("air-bladder", "fatigueApplied")) {
    btn.setAttribute("disabled", "disabled");
    return;
  }
  btn.onclick = async () => {
    if (message.getFlag("air-bladder", "fatigueApplied")) return;
    // Sealed synchronously, before the first await: the stamp below lands a
    // round trip later, and a second click inside that window passed the
    // check above and paid the Fatigue twice (review #34 finding 93).
    if (fatigueApplyInFlight.has(message.id)) return;
    const actor = fromUuidSync(btn.dataset.actorUuid);
    if (!actor?.isOwner) return;
    if (!message.author || !actor.testUserPermission(message.author, "OWNER")) return;
    const count = Math.min(MAX_MAGIC_DICE, Math.max(1, Number(btn.dataset.count) || 1));
    fatigueApplyInFlight.add(message.id);
    try {
      // Fatigue is a COST, never refused for load: addFatigue takes it with
      // ignoreCapacity, all N in ONE batched create (its `count`), not N awaits
      // that each wrote a document and re-rendered the sheet. It refuses a
      // thing, which only a crafted card names; the card is stamped either
      // way, as before, and whether a refusal should leave it live is unruled.
      await actor.addFatigue({ count });
      await message.setFlag("air-bladder", "fatigueApplied", true);
    } finally {
      fatigueApplyInFlight.delete(message.id);
    }
  };
};

/**
 * Rebuild a public GLOG cast card in the VIEWER's language. Called from the
 * renderChatMessageHTML hook in cairn.js, beside the fatigue button.
 *
 * Display-only, like every other content-overlay surface: the message document
 * is never written, so this runs on a player's client with no permission at
 * all, and re-runs idempotently on every re-render because it rebuilds from
 * the flag rather than editing what is on screen.
 *
 * BOTH halves, or the card contradicts itself: the flavor is the caster's
 * interface language and the body is the content overlay, and a reader handed
 * one without the other gets a header and an effect that disagree.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export const localizeGlogCastCard = (message, html) => {
  // isContentVisible FIRST, the standing rule for every rebuild in the hook.
  // The card is posted public, but core's Conceal Message whispers it to the
  // Wardens afterwards, and a whispered ROLL stays `visible` to everyone
  // (chat-message.mjs `visible`), so this still runs on a player who may not
  // read it — after core has written "<user> rolled privately" into the flavor.
  // Writing the flavor below would name the caster under the GLOG tag over
  // core's line (review #34 finding 94). The body was safe only because core
  // drops it from a private copy; that is ordering, not a guard.
  if (!message?.isContentVisible) return;
  const f = message.getFlag("air-bladder", GLOG_CAST_FLAG);
  if (!f) return;
  const card = html.querySelector(".grimoire-cast-card");
  if (card) {
    // Core's secrets rule for chat content (chat-message.mjs `renderHTML`:
    // `secrets: speakerActor?.isOwner ?? game.user.isGM`), made deliberately
    // STRICTER. Core's `speakerActor` getter falls back to the AUTHOR's
    // assigned character when the speaker no longer resolves (a deleted
    // caster, say); this asks `getSpeakerActor` alone, so in that case only a
    // GM sees the Secret blocks, where core would also show them to whoever
    // owns the author's character. Core had already removed the spell's
    // Secret blocks for everyone not owning the caster, and this rebuild from
    // the flag put them back for the whole table (review #34 finding 126).
    const speakerActor = ChatMessage.implementation.getSpeakerActor(message.speaker);
    const owner = speakerActor?.isOwner ?? game.user.isGM;
    card.outerHTML = glogCastBody(
      t("item.name", f.name), concealSecrets(t("item.desc", f.desc), owner), f.dice, f.sum);
  }
  // The flavor is the message HEADER, outside `.message-content`
  // (`templates/sidebar/chat-message.hbs:23-25`), so it is not reached by the
  // rebuild above and needs its own write.
  // The caster's name resolves per viewer through the SHARED resolver
  // (i18n-content.js `speakerDisplayName` — it moved there when the
  // initiative save cards needed the identical rule, review #23 finding 8).
  const flavor = html.querySelector(".flavor-text");
  if (flavor) flavor.innerHTML = glogCastFlavor("CAIRN.GrimoireCastFlavor", speakerDisplayName(message, f.alias));
};
