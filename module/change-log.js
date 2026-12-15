/**
 * The manual-change log, the ledger: one card per hand change to an actor,
 * whispered to its owners and observers and every Warden. The "change-log"
 * world setting switches it, and the shipped "Toggle Change Log" macro flips
 * that.
 *
 * This file holds what the ledger tracks (the AUDIT_* tables), the card and its
 * per-viewer rebuild (`localizeChangeLogCard`), the two stashes that keep a
 * write's "before" side (`stashAudit`, `stashItemAudit`) and the three posters
 * (`postActorChanges`, `postItemChanges`, `postItemUpdates`). It was part of
 * actor.js until 2026-12-15.
 *
 * The SEAMS stayed in actor.js. CairnActor keeps every lifecycle override
 * (`_preUpdate`, `_onUpdate` and the four descendant-document callbacks) and
 * calls in here from each, in the order it always has. In `_onUpdate` that's
 * after the status cards, which stayed in actor.js too: they're table news,
 * whispered only when their token is hidden or secret (`concealmentWhisper`),
 * and the change-log setting never gates them.
 *
 * Nothing here knows what a Fatigue is. That's item.js's FATIGUE_NAME, and
 * importing item.js for one string would hang this file off the Item class, so
 * CairnActor hands `postItemChanges` the test instead.
 */
import { SETTINGS_NS } from "./settings.js";
import { t, MONSTER_ITEM_NAMESPACES, ITEM_NAMESPACES } from "./i18n-content.js";

/**
 * Document names go into the change-log HTML; a name is user-authored text.
 * For HTML only. Never a window title, an aria-label set as a property, or
 * textContent: those are text, and they'd show an apostrophe as "&#x27;"
 * (review #36). The same one-liner actor.js keeps for its dialogs, byte for
 * byte: the stored card is a contract, so this escapes exactly what it always
 * has.
 */
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

/**
 * What the change log tracks, exactly the user-facing list it was asked for
 * (2026-08-08): stats (value AND max), gold, the eight descriptive traits,
 * Panicked/Deprived and scars — plus inventory, which is CairnActor's
 * descendant-document seams (`postItemChanges` and `postItemUpdates` below),
 * not a field: add/remove, and since review
 * #13 (#21, user ruling — "when torches and rations are marked down a tick"
 * belongs on the ledger) quantity changes and uses ticks too. Equipped and
 * renames joined on 2026-11-21 with every other item action (AUDIT_ITEM_FLAGS,
 * user ask, reversing that ruling's exclusion); a reorder and a description
 * edit stay off (the user's pick). Rest and Restore need no
 * entry of their own: both are plain updates of HP/ability values, so they
 * surface as those lines — and since 2026-08-08 the two sheet buttons also
 * NAME themselves on the card, via the whitelisted `abChangeLogAction`
 * update option (AUDIT_ACTIONS below).
 *
 * "Manual" is defined NEGATIVELY, the same way CairnActor#announceStatusChange
 * (actor.js) defines it: an operation WITHOUT `abNoStatusCard`. Damage,
 * generation, regeneration and the grant machinery all set the flag (that is
 * what makes them programmatic); a sheet edit, a drag-drop, the Create Item
 * dialog and the Fatigue buttons do not. `ledgerOn` is where it's enforced.
 *
 * Labels are FUNCTIONS because this table is built at module load, before i18n
 * initializes — the same reason settings.js stores keys, not localize() calls.
 */
const AUDIT_LABELS = {
  "system.hp.value": () => game.i18n.localize("CAIRN.HitProtection"),
  "system.hp.max": () => game.i18n.format("CAIRN.ChangeLog.MaxOf", { label: game.i18n.localize("CAIRN.HitProtection") }),
  "system.gold": () => game.i18n.localize("CAIRN.Gold"),
};
for (const k of ["STR", "DEX", "WIL"]) {
  AUDIT_LABELS[`system.abilities.${k}.value`] = () => game.i18n.localize(k);
  AUDIT_LABELS[`system.abilities.${k}.max`] = () => game.i18n.format("CAIRN.ChangeLog.MaxOf", { label: game.i18n.localize(k) });
}
/** Trait paths need display translation (t) where numbers pass through. A SET
 *  rather than a startsWith on the path string, which doubles as keeping any
 *  quoted `system.…` literal out of this file that the field audit would read
 *  as a persisted write. */
const AUDIT_TRAIT_PATHS = new Set();
for (const k of ["physique", "skin", "hair", "face", "speech", "clothing", "virtue", "vice"]) {
  // The trait-category label IS a tables-2e table name (the sheet's pick-list
  // labels them the same way), so the capitalized key localizes through the
  // same table.name namespace and the audit line agrees with the sheet.
  const p = `system.traits.${k}`;
  AUDIT_LABELS[p] = () => t("table.name", k[0].toUpperCase() + k.slice(1));
  AUDIT_TRAIT_PATHS.add(p);
}

/** Booleans read "marked"/"cleared" rather than "false → true". */
const AUDIT_BOOLEANS = {
  "system.deprived": "CAIRN.Deprived",
  "system.panicked": "CAIRN.Panicked",
};

/** Arrays are diffed as add/remove lines, never dumped whole. `system.features`
 *  left this list with the Features UI (2026-08-09) — the field survives,
 *  orphaned, but nothing writes it, so its ledger lines were dead code. */
const AUDIT_ARRAYS = ["system.scars"];

/**
 * i18n keys an operation may use to NAME itself on its ledger card (the
 * `abChangeLogAction` update option — Rest and Restore Abilities so far).
 *
 * ADVISORY, and it trusts the acting client (review #13, user ruling —
 * marketplace.js's playerMarketClosed states the same footing). This docblock
 * used to call the Set "the security half", which was wrong twice over: the
 * whole ledger posts from the client that made the change (`ledgerOn`'s
 * userId gate), so a crafted client can withhold its own cards outright — and
 * "CAIRN.Rest" is IN the Set, so the very spoof the old comment warned about
 * passes it. What the Set actually does is keep the header VOCABULARY closed:
 * an unknown or free-typed key renders no header at all, so no wire-supplied
 * prose — escaped or not — reaches the Warden's ledger, and a future call
 * site cannot drift into posting un-localized text. A table aid on the same
 * footing as every client-side rule here; do not harden it into GM-side
 * posting unasked.
 */
const AUDIT_ACTIONS = new Set(["CAIRN.Rest", "CAIRN.RestoreAbilities"]);

/**
 * The item booleans the ledger records (2026-11-21, user ask: "All actions on
 * inventory items, including breaking and unbreaking them, should show in the
 * chat log" — the user's pick, everything but a drag-reorder (`sort`) and a
 * description save). This REVERSES review #13's ruling that kept equipped and
 * renames off the ledger. Each flag's on / off line; `label` is set for the
 * three that read "{label} marked / cleared: {name}". Also the whitelist the
 * reader checks `f` against (flag data is player-authorable).
 */
const AUDIT_ITEM_FLAGS = {
  broken: { on: "CAIRN.ChangeLog.Broken", off: "CAIRN.ChangeLog.Repaired" },
  equipped: { on: "CAIRN.ChangeLog.Equipped", off: "CAIRN.ChangeLog.Unequipped" },
  // A book bound into the Grimoire (Transmute); there is no way back.
  bound: { on: "CAIRN.ChangeLog.Transmuted", off: null },
  bulky: { label: "CAIRN.Bulky" },
  weightless: { label: "CAIRN.Weightless" },
  shield: { label: "CAIRN.Shield" },
};

/**
 * The OLD side of an item write, for the ledger: the audited fields the diff
 * `flat` touches, read from the item's SOURCE (the ledger records what was
 * written; prepareData clamps derived uses and derives `equipped`). Null when
 * the write touches none. ONE function for both seams that see item writes —
 * `stashItemAudit` (from CairnActor's `_preUpdateDescendantDocuments`) and
 * `stashAudit`, for a parent update's `changed.items` (from
 * CairnActor._preUpdate) — so the two cannot audit different fields.
 */
const itemAuditOf = (item, flat) => {
  const src = item.toObject();
  const a = {};
  if ("system.quantity" in flat) a.quantity = src.system.quantity ?? 1;
  if ("system.uses.value" in flat) a.uses = src.system.uses?.value ?? 0;
  if ("name" in flat) a.name = src.name;
  for (const f of Object.keys(AUDIT_ITEM_FLAGS)) {
    if (`system.${f}` in flat) a[f] = !!src.system?.[f];
  }
  return foundry.utils.isEmpty(a) ? null : a;
};

/**
 * The ledger lines for one item write: `before` (itemAuditOf) against the
 * item's source now. Breaking an item strips its equip in the SAME write
 * (CairnItem._preUpdate), and the broken line says so: no separate
 * "Unequipped" line then.
 */
const itemAuditEntries = (d, before, monster) => {
  const src = d.toObject();
  const out = [];
  if (before.name !== undefined && src.name !== before.name) {
    out.push({ k: "rename", monster, from: before.name, to: src.name });
  }
  if (before.quantity !== undefined) {
    const now = src.system.quantity ?? 1;
    if (now !== before.quantity) out.push({ k: "qty", name: d.name, monster, from: before.quantity, to: now });
  }
  if (before.uses !== undefined) {
    const now = src.system.uses?.value ?? 0;
    if (now !== before.uses) out.push({ k: "uses", name: d.name, monster, from: before.uses, to: now });
  }
  const brokeNow = before.broken === false && !!src.system?.broken;
  for (const f of Object.keys(AUDIT_ITEM_FLAGS)) {
    if (before[f] === undefined) continue;
    const now = !!src.system?.[f];
    if (now === before[f]) continue;
    if (f === "equipped" && brokeNow && !now) continue;
    out.push({ k: "itemFlag", f, on: now, name: d.name, monster });
  }
  return out;
};

/**
 * THE LEDGER CARD IS REBUILT PER VIEWER (review #30). It is whispered to the
 * actor's owners AND every Warden, so it has as many readers as the table has
 * languages — and it stored the acting client's rendering, so a Spanish
 * player's slot edit reached the English Warden's log as "Fuerza: 10 → 8".
 * The class rule (docs/working-notes/content-translation-chat-cards.md, "A stored
 * chat card is rebuilt per viewer"): the flag carries a KIND
 * per line and the values that made it, never text, and each client renders.
 * The stored content is still the composer's rendering, for a client without
 * the hook.
 *
 * Every field is coerced or whitelisted on the way back out — a message's
 * flags are player-authorable and never server-sanitized (review #24's
 * class): a `p` must be a key of AUDIT_LABELS / AUDIT_BOOLEANS, a `k` one of
 * the nine kinds (an itemFlag's `f` a key of AUDIT_ITEM_FLAGS), numbers pass a finite gate, names are strings run through
 * the overlay, and the whole line is escaped at assembly exactly as before.
 */
const CHANGE_LOG_FLAG = "changeLog";
/** Bounds a crafted flag; a real card carries a handful of lines. */
const CHANGE_LOG_MAX_LINES = 200;

const changeLogValue = (v, trait = false) => {
  if (v === "" || v === undefined || v === null) return "—";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "—";
  if (typeof v !== "string") return "—";
  // Trait values are stored English and displayed through the overlay, so
  // the ledger shows what the pick-list shows; numbers pass through.
  return trait ? t("table.result", v) : v;
};

const changeLogLine = (e) => {
  if (!e || typeof e !== "object") return null;
  const name = typeof e.name === "string" ? e.name : "";
  const ns = (e.monster === true ? MONSTER_ITEM_NAMESPACES : ITEM_NAMESPACES).nameNs;
  switch (e.k) {
    case "field": {
      if (typeof e.p !== "string" || !Object.hasOwn(AUDIT_LABELS, e.p)) return null;
      const trait = AUDIT_TRAIT_PATHS.has(e.p);
      return game.i18n.format("CAIRN.ChangeLog.Field",
        { label: AUDIT_LABELS[e.p](), from: changeLogValue(e.from, trait), to: changeLogValue(e.to, trait) });
    }
    case "bool":
      if (typeof e.p !== "string" || !Object.hasOwn(AUDIT_BOOLEANS, e.p)) return null;
      return game.i18n.format(e.on === true ? "CAIRN.ChangeLog.Marked" : "CAIRN.ChangeLog.Cleared",
        { label: game.i18n.localize(AUDIT_BOOLEANS[e.p]) });
    case "scar":
      if (!name) return null;
      return game.i18n.format(e.added === true ? "CAIRN.ChangeLog.ScarAdded" : "CAIRN.ChangeLog.ScarRemoved",
        { name: t("table.result", name) });
    case "fatigue":
      return game.i18n.localize(e.added === true ? "CAIRN.ChangeLog.FatigueAdded" : "CAIRN.ChangeLog.FatigueRemoved");
    case "item":
      if (!name) return null;
      return game.i18n.format(e.added === true ? "CAIRN.ChangeLog.ItemAdded" : "CAIRN.ChangeLog.ItemRemoved",
        { name: t(ns, name) });
    case "qty":
      if (!name) return null;
      return game.i18n.format("CAIRN.ChangeLog.Field",
        { label: t(ns, name), from: changeLogValue(Number(e.from)), to: changeLogValue(Number(e.to)) });
    case "uses":
      if (!name) return null;
      return game.i18n.format("CAIRN.ChangeLog.Uses",
        { name: t(ns, name), from: changeLogValue(Number(e.from)), to: changeLogValue(Number(e.to)) });
    case "rename":
      if (typeof e.from !== "string" || typeof e.to !== "string") return null;
      return game.i18n.format("CAIRN.ChangeLog.Renamed", { from: t(ns, e.from), to: t(ns, e.to) });
    case "itemFlag": {
      if (!name || typeof e.f !== "string" || !Object.hasOwn(AUDIT_ITEM_FLAGS, e.f)) return null;
      const spec = AUDIT_ITEM_FLAGS[e.f];
      if (spec.label) {
        return game.i18n.format(e.on === true ? "CAIRN.ChangeLog.ItemMarked" : "CAIRN.ChangeLog.ItemCleared",
          { label: game.i18n.localize(spec.label), name: t(ns, name) });
      }
      const key = e.on === true ? spec.on : spec.off;
      return key ? game.i18n.format(key, { name: t(ns, name) }) : null;
    }
    default:
      return null;
  }
};

/** The card's whole body, in THIS client's language, from the flag's data. */
const changeLogBody = ({ user, action, entries }) => {
  const id = String(user ?? "");
  const who = game.users.get(id)?.name ?? id;
  // Whitelisted or dropped — never a wire-supplied key through raw.
  const actionKey = AUDIT_ACTIONS.has(action) ? action : null;
  const lines = (Array.isArray(entries) ? entries.slice(0, CHANGE_LOG_MAX_LINES) : [])
    .map(changeLogLine).filter((l) => typeof l === "string" && l);
  return `<div class="change-log">`
    + `<p class="change-log-user">${esc(game.i18n.format("CAIRN.ChangeLog.By", { user: who }))}</p>`
    + (actionKey ? `<p class="change-log-action">${esc(game.i18n.localize(actionKey))}</p>` : "")
    + `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`;
};

/**
 * Rebuild a ledger card's body in THIS viewer's language (renderChatMessageHTML).
 * A card from before the flag existed keeps its stored body.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 * @returns {boolean} whether the body was rebuilt
 */
export const localizeChangeLogCard = (message, html) => {
  // Hidden stays hidden. The ledger never carries a Roll, so a non-recipient
  // never renders it at all — but the guard is the rule, not the exception.
  if (!message?.isContentVisible) return false;
  const data = message?.getFlag?.("air-bladder", CHANGE_LOG_FLAG);
  if (!data || typeof data !== "object" || !Array.isArray(data.entries)) return false;
  // A USER WHO IS GONE keeps the stored body (review #34 finding 243): it was
  // composed while they existed and names them, where the rebuild could only
  // print their 16-character id. The composer's language is the price, the
  // one every card older than the flag already pays.
  if (!game.users.get(String(data.user ?? ""))) return false;
  const body = html.querySelector(".message-content");
  if (!body?.querySelector(".change-log")) return false;
  body.innerHTML = changeLogBody(data);
  return true;
};

/**
 * The gate all three posters share, and the one place "manual" is enforced.
 * The change was made on THIS client: the update and descendant callbacks run
 * on every connected client, so without it the table would get one card per
 * logged-in user. The write isn't machinery (`abNoStatusCard`, see
 * AUDIT_LABELS). And the "change-log" setting is on, read LIVE, so the shipped
 * macro needs no reload.
 *
 * NEVER the status cards' gate. CairnActor#announceStatusChange (actor.js)
 * makes the first two of these tests itself, but not the third: a death card
 * posts with the ledger switched off.
 * @param {object} options  the operation's options
 * @param {string} userId   the user who made the change
 */
const ledgerOn = (options, userId) => userId === game.user.id
  && !options.abNoStatusCard
  && game.settings.get(SETTINGS_NS, "change-log");

/**
 * Post one ledger card. ALWAYS whispered — audience is the actor's
 * owners/observers plus the Warden(s) (user ruling 2026-08-08), and a GM
 * passes every permission test, so the filter needs no isGM branch. Never
 * attach a Roll here: `ChatMessage#visible` returns true for any whispered
 * message that isRoll (chat-message.mjs:101-104), which would silently
 * publish the ledger to the whole table — the same caveat concealmentWhisper
 * documents. `esc()` at assembly is what makes a user-authored item name or
 * scar safe in the markup.
 *
 * `actionKey` (already vetted against AUDIT_ACTIONS by the caller) names
 * the operation — "Rest", "Restore Abilities" — between the user line and
 * the diff, so a button's card stops being indistinguishable from a hand
 * edit.
 *
 * The ENTRIES ride a flag and every reader renders them (review #30 —
 * `localizeChangeLogCard`); the stored content is this client's rendering,
 * kept for a client without the hook. For a month this stored the composer's
 * language for the owners AND the Wardens who read it.
 * @param {Actor} actor  the actor the card is about, and its speaker
 * @param {object[]} entries
 * @param {string} userId  the user the card names
 * @param {string|null} [actionKey]
 * @returns {Promise<ChatMessage>|null}
 */
const postChangeLogCard = (actor, entries, userId, actionKey = null) => {
  // The ledger is the table's record of hand changes to actors IN PLAY. A
  // compendium entry is reference content (review #34 finding 168): each
  // Warden edit to a world-pack entry, or a Replace re-export over one,
  // whispered a card to every player the pack lets observe, spoken under the
  // world actor sharing its id. The one poster, so every ledger path stops.
  if (actor.pack) return null;
  const speaker = actor.token
    ? ChatMessage.getSpeaker({ token: actor.token })
    : ChatMessage.getSpeaker({ actor });
  const whisper = game.users.filter((u) => actor.testUserPermission(u, "OBSERVER")).map((u) => u.id);
  const data = { user: userId, action: actionKey, entries };
  return ChatMessage.create({
    speaker, content: changeLogBody(data), whisper,
    flags: { "air-bladder": { [CHANGE_LOG_FLAG]: data } },
  });
};

/**
 * The field half's "before" side, taken in CairnActor._preUpdate after every
 * write into `changed` and written onto that actor's own `options.airBladder`
 * entry: `stash.audit` (audited path → source value) when the write touches an
 * audited field, and `stash.itemAudit` (item id → itemAuditOf) when it carries
 * item diffs. `postActorChanges` reads both back.
 * @param {Actor} actor
 * @param {object} changed  the update's `changed`, for a parent write's `items`
 * @param {object} flat     `changed` flattened, the one flatten _preUpdate took
 *   for its status stashes
 * @param {object} stash    this actor's `options.airBladder` entry
 */
export const stashAudit = (actor, changed, flat, stash) => {
  // The change log wants "old → new" lines, and by _onUpdate the old values
  // are gone — the same shape as _preUpdate's status stashes. Stash on the
  // REQUEST and diff strictly at post time: a sheet submit resends every
  // field whether or not it changed, so the request over-approximates, and
  // an unchanged field stashes equal to its post-value and produces no line.
  // Values come from SOURCE (toObject — damage.js reads HP the same way and
  // says why): _prepareCharacterData pins the derived system.hp.value to 0
  // while the actor is encumbered or panicked, so reading derived here made
  // a real write diff 0 → 0 and the card never posted. The ledger records
  // what was WRITTEN, not what the rules currently display. toObject() is a
  // deep clone already, which also covers what deepClone on the array paths
  // was for.
  const audit = {};
  const src = actor.toObject();
  for (const p of Object.keys(AUDIT_LABELS)) {
    if (p in flat) audit[p] = foundry.utils.getProperty(src, p);
  }
  for (const p of Object.keys(AUDIT_BOOLEANS)) {
    if (p in flat) audit[p] = foundry.utils.getProperty(src, p) === true;
  }
  for (const p of AUDIT_ARRAYS) {
    if (p in flat) audit[p] = foundry.utils.getProperty(src, p) ?? [];
  }
  if (!foundry.utils.isEmpty(audit)) stash.audit = audit;

  // A PARENT update may carry EMBEDDED diffs (`changed.items`), and those
  // never reach _preUpdateDescendantDocuments — MEASURED 2026-10-03: a
  // parent-carried item diff fires no item hook and no descendant callback,
  // only the actor's own `_preUpdate`/`_onUpdate`, with the item's source
  // changing all the same. A write shaped this way posts ONE ledger card
  // carrying the actor's lines and the item's quantity/uses lines together.
  // (The ration-eating Rest was its first caller and is gone since
  // 2026-11-06; the seam is kept for any parent write that carries items.)
  // The item-side stash cannot see such a diff, so the actor side takes the
  // same audited fields here, through the same itemAuditOf.
  if (Array.isArray(changed.items)) {
    const itemAudit = {};
    for (const change of changed.items) {
      const item = change?._id ? actor.items.get(change._id) : null;
      if (!item) continue;
      const a = itemAuditOf(item, foundry.utils.flattenObject(change));
      if (a) itemAudit[change._id] = a;
    }
    if (!foundry.utils.isEmpty(itemAudit)) stash.itemAudit = itemAudit;
  }
};

/**
 * The manual-change log, field half (the "change-log" setting; the shipped
 * "Toggle Change Log" macro flips it). One whispered message per UPDATE,
 * listing every tracked change the operation made — so Restore is one card
 * with three ability lines, not three cards. CairnActor._onUpdate calls this
 * AFTER CairnActor#announceStatusChange on purpose: where both fire (a hand
 * edit that drops STR to 0), the public status card leads and the ledger line
 * follows it.
 *
 * The gate (`ledgerOn`) mirrors #announceStatusChange's — one poster, then the
 * suppression flag — plus the setting, read LIVE so the macro needs no
 * reload. Diffs are strict: the stash (`stashAudit`) over-approximates (a sheet
 * submit resends everything), so equality here is what keeps an untouched
 * field silent. BOTH sides of the diff read SOURCE, never the prepared
 * document — see the stash comment in `stashAudit`: derived HP is pinned to 0
 * under encumbrance/panic, and a derived read here diffed 0 → 0 across a
 * real write.
 * @param {Actor} actor
 * @param {object} stash   the actor's `options.airBladder` entry
 * @param {object} options the update's options
 * @param {string} userId  the user who made the update
 */
export const postActorChanges = (actor, stash, options, userId) => {
  // Either half may be absent: a parent update carrying ONLY an embedded
  // item diff (its actor fields a no-op) has an itemAudit and no field
  // audit, and must still post its one card.
  const before = stash?.audit ?? {};
  const itemAudit = stash?.itemAudit;
  if (!stash?.audit && !itemAudit) return;
  if (!ledgerOn(options, userId)) return;

  const src = actor.toObject();
  // ENTRIES, not lines: a kind and the values, rendered per viewer by
  // `changeLogLine` (review #30). Trait display and the "—" for an empty
  // value live there now, once, for every reader.
  const entries = [];
  for (const p of Object.keys(AUDIT_LABELS)) {
    if (!(p in before)) continue;
    const now = foundry.utils.getProperty(src, p);
    if (now === before[p]) continue;
    entries.push({ k: "field", p, from: before[p] ?? null, to: now ?? null });
  }
  for (const p of Object.keys(AUDIT_BOOLEANS)) {
    if (!(p in before)) continue;
    const now = foundry.utils.getProperty(src, p) === true;
    if (now === before[p]) continue;
    entries.push({ k: "bool", p, on: now });
  }
  // Scars are free-typed strings and may repeat, so the diff is a MULTISET
  // one: matching occurrences cancel, whatever their positions.
  if (before["system.scars"]) {
    const old = [...before["system.scars"]];
    for (const s of src.system.scars ?? []) {
      const i = old.indexOf(s);
      if (i >= 0) old.splice(i, 1);
      else entries.push({ k: "scar", added: true, name: s });
    }
    for (const s of old) entries.push({ k: "scar", added: false, name: s });
  }
  // Item diffs carried by THIS parent update (see stashAudit): the same
  // audited fields the item-side half logs, through the same
  // itemAuditEntries, so the item's lines sit on the parent write's own card.
  if (itemAudit) {
    const monster = actor.npcRole === "monster";
    for (const [id, b] of Object.entries(itemAudit)) {
      const d = actor.items.get(id);
      if (d) entries.push(...itemAuditEntries(d, b, monster));
    }
  }
  if (entries.length) {
    // Whitelisted or dropped — never pass a wire-supplied key through raw.
    const actionKey = AUDIT_ACTIONS.has(options.abChangeLogAction) ? options.abChangeLogAction : null;
    postChangeLogCard(actor, entries, userId, actionKey);
  }
};

/**
 * The manual-change log, inventory half. Items added to or removed from an
 * actor do NOT pass _onUpdate — embedded CRUD has its own workflow — so
 * CairnActor's descendant-document callbacks (`_onCreateDescendantDocuments`,
 * `_onDeleteDescendantDocuments`) are the seam: they check the parent and the
 * collection and call this. Same gate as the field half; `options` here are
 * the EMBEDDED operation's options, which is exactly what lets
 * generation/regeneration/grant writes opt out with `abNoStatusCard`.
 * Fatigue gets its own wording: "Item added: Fatigue" reads like gear, and
 * the − button's whole point is that it is not. `isFatigue` is the caller's
 * test for one (by name, FATIGUE_NAME: see the top of this file).
 * @param {Actor} actor
 * @param {boolean} added  true for a create, false for a delete
 * @param {Item[]} documents
 * @param {object} options  the embedded operation's options
 * @param {string} userId   the user who made the change
 * @param {(item: Item) => boolean} isFatigue
 */
export const postItemChanges = (actor, added, documents, options, userId, isFatigue) => {
  if (!ledgerOn(options, userId)) return;
  // The overlay namespace is decided by the READER from the `monster` bit;
  // the ENGLISH name travels (the overlay is keyed on the source string).
  const monster = actor.npcRole === "monster";
  const entries = documents.map((d) => (isFatigue(d)
    ? { k: "fatigue", added }
    : { k: "item", added, name: d.name, monster }));
  // A WARDEN'S write made FOR another user names that user (review #34
  // finding 245): a brokered Drop runs on the active Warden's client, and its
  // ledger card read "Changed by Warden" for a player's own rope. Only a GM's
  // write may claim it — a player cannot sign a card as somebody else.
  const by = options.abChangeLogBy && game.users.get(userId)?.isGM && game.users.get(options.abChangeLogBy)
    ? options.abChangeLogBy : userId;
  if (entries.length) postChangeLogCard(actor, entries, by);
};

/**
 * Stash the ledger's "old" side for item updates: each audited item's
 * itemAuditOf, onto `options.airBladder` under the ITEM's id, for
 * `postItemUpdates` to read back. CairnActor's `_preUpdateDescendantDocuments`
 * calls it (its docblock says when that runs and why the stash holds); one
 * shared options object serves the whole batch, hence the per-id key.
 * @param {Actor} actor
 * @param {object[]} changes  the embedded update's per-item changes
 * @param {object} options    the embedded operation's options
 */
export const stashItemAudit = (actor, changes, options) => {
  for (const change of changes) {
    const item = actor.items.get(change._id);
    if (!item) continue;
    const audit = itemAuditOf(item, foundry.utils.flattenObject(change));
    if (!audit) continue;
    ((options.airBladder ??= {})[change._id] ??= {}).itemAudit = audit;
  }
};

/**
 * The manual-change log, inventory-UPDATE half: quantity changes and uses
 * ticks (review #13 #21, user ruling — a torch marked down a tick belongs on
 * the ledger like a torch dropped), and since 2026-11-21 every other action
 * on an item (user ask, REVERSING review #13's exclusion of equipped and
 * renames): Mark broken / repaired, equip / unequip (the hand, or any of the
 * three Equip badges), a rename, the Bulky / Weightless / Shield boxes, a
 * book bound into the Grimoire (AUDIT_ITEM_FLAGS). NOT a reorder (`sort`) or a
 * description save — the user's two exclusions. Quantity rides the shared
 * Field line with the item's overlay name as the label; the rest have their
 * own keys. Old values come from the per-id stash
 * `stashItemAudit` wrote — by the time this runs the document
 * already holds the new state. Same gate as the add/remove half;
 * CairnActor's `_onUpdateDescendantDocuments` checks the parent and the
 * collection and calls this.
 * @param {Actor} actor
 * @param {Item[]} documents
 * @param {object} options  the embedded operation's options
 * @param {string} userId   the user who made the change
 */
export const postItemUpdates = (actor, documents, options, userId) => {
  if (!ledgerOn(options, userId)) return;
  const monster = actor.npcRole === "monster";
  const entries = [];
  for (const d of documents) {
    const before = options.airBladder?.[d.id]?.itemAudit;
    if (before) entries.push(...itemAuditEntries(d, before, monster));
  }
  if (entries.length) postChangeLogCard(actor, entries, userId);
};
