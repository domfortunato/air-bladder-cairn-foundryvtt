// Import Modules
import { CairnActor, localizeStatusCard } from "./actor/actor.js";
import { localizeChangeLogCard } from "./change-log.js";
import { CairnActorSheet } from "./actor/actor-sheet.js";
import { CairnItem, registerSpellscrollTypeOption } from "./item/item.js";
import { CairnItemSheet } from "./item/item-sheet.js";
import { createCharacter, createActorInteractive, requestPcGeneration, enabledContentSources, FLAG_SCOPE, awaitDiceAnimation, findGenerationRollMessage, localizeGenerationCard, prewarmGenerationPacks } from "./character-generator.js";
import * as characterGenerator from "./character-generator.js";
import * as monsterGenerator from "./monster-generator.js";
import { createFactionInteractive } from "./faction-generator.js";
import { injectTakeOverButton } from "./take-over.js";
import { abTableRoleBanner, refreshTableBanners, onReadTableRowsChanged } from "./table-banner.js";
import { importKettlewrightCharacter, performKettlewrightImport, sanitizeKettlewrightExport, showImportSummary } from "./kettlewright-import.js";
import * as kettlewrightImport from "./kettlewright-import.js";
import { Cairn } from "./config.js";
import { CairnCombat, CairnCombatTracker, registerCombatOrderGuard, markInitiativeOutcome } from "./combat.js";
import { handleOfferSocket, bindOfferCard } from "./item-offer.js";
import { createCairnMacro, rollItemMacro } from "./macros.js";
import { localizeDamageCard } from "./damage.js";
import { CHOICE_QUERY, handleChoiceQuery, decorateDamageRollCard, nameDamageSource, bindSaveCardButtons, bindApplyDamage } from "./damage-card.js";
import { registerWardenDashboardControl, refreshDashboardTime, localizeDashboardCard, openShownTable, SHOW_TABLE_ACTION } from "./warden-dashboard.js";
import { handlePileQuery, localizePileCard, PILE_DROP_QUERY, partyFolderId, stripPlantedPileFlags } from "./party-pile.js";
import { registerHeldLightSync, registerBothHands, localizeLightCard } from "./gear.js";
import { installWorldCalendar, checkWorldCalendar } from "./game-time.js";
import { renderWatchClock, refreshWatchClock, pullCalendarBar } from "./watch-clock.js";
import { refreshValdCalendar } from "./vald-calendar.js";
import { registerSettings, SETTINGS_NS, migrateSettingsNamespace } from "./settings.js";
import { ACTOR_DATA_MODELS, ITEM_DATA_MODELS, deriveNpcRole, CONTAINER_LINE_ROLES } from "./data-models.js";
import { connectionHeadroom, connectedOwnershipShape, syncPendingOwnership, OWNERSHIP_SYNC_FLAG, worldActorByUuid } from "./connections.js";
import { loadContentOverlay, contentLocalized, speakerDisplayName } from "./i18n-content.js";
import { injectEncounterButton, localizeEncounterQty } from "./encounters.js";
import { registerContentDisplayHooks, localizeTableResults } from "./content-display.js";
import { bindGrimoireFatigueButton, localizeGlogCastCard } from "./grimoire.js";
import { resumeGlogConversion, seedGlogGrimoires } from "./glog.js";
import { localizeD20Card, localizeRollFlavor, damageDiceIcons, relayedLabel } from "./utils.js";
import { movedArt, movedFields, registerArtArrival } from "./art-paths.js";
import { openWelcome, welcomeDue, maybeOpenWelcome, guidePack, openGuide } from "./welcome.js";

Hooks.once("init", async function () {
  game.cairn = {
    CairnActor,
    CairnItem,
    config: Cairn,
    characterGenerator: characterGenerator,
    monsterGenerator: monsterGenerator,
    kettlewrightImport: kettlewrightImport,
    rollItemMacro,
    // The welcome window (module/welcome.js); `welcomeDue` is what the probes ask.
    openWelcome,
    welcomeDue,
  };

  // Define custom Entity classes
  CONFIG.Actor.documentClass = CairnActor;
  CONFIG.Item.documentClass = CairnItem;

  // Moved gallery art is repointed as a document ARRIVES, from any source the
  // ready sweep never reads (review #34 finding 158; module/art-paths.js).
  registerArtArrival();

  // Sub-type shapes. These replace template.json, which Foundry deprecated in v14
  // and removes in V16 — the sub-types themselves are declared in system.json
  // under documentTypes, and their schemas live in module/data-models.js.
  CONFIG.Actor.dataModels = ACTOR_DATA_MODELS;
  CONFIG.Item.dataModels = ITEM_DATA_MODELS;

  // configure combat
  CONFIG.Combat.documentClass = CairnCombat;
  // Set the formula only; assigning a fresh object would drop core's other
  // members (notably `decimals`, which the tracker reads unconditionally at
  // combat-tracker.mjs:263).
  CONFIG.Combat.initiative.formula = "1d20";
  // The tracker that prints Cairn's buckets as words — see module/combat.js.
  CONFIG.ui.combat = CairnCombatTracker;

  // Register sheet application classes.
  //
  // No `unregisterSheet("core", …)` calls: core's `_registerDefaultSheets`
  // (client/applications/sheets/_module.mjs:84) has no Actor or Item entry, so
  // there has never been a core sheet to unregister on this target — the two calls
  // that used to be here were no-ops that named `foundry.appv1.sheets.ActorSheet`
  // and `…ItemSheet`. Those are deprecated {since: 13, until: 16}; at removal they
  // become `undefined`, `unregisterSheet` reads `sheetClass.name`
  // (document-sheet-config.mjs:472) and the whole system fails to load out of
  // `init`. Removing them is the fix and it costs nothing today.
  //
  // The "cairn" scope is deliberate and must NOT be renamed to "air-bladder": it
  // is baked into the `core.sheetClasses` setting of every existing world as
  // `cairn.CairnActorSheet`, so changing it silently resets any sheet a Warden
  // chose by hand.
  //
  // `label` is what Configure Sheet shows in its dropdown. Without one, core
  // falls back to `<scope>.<class name>` (document-sheet-config.mjs) and the
  // Warden picking a sheet reads "cairn.CairnActorSheet" — the deliberately
  // frozen scope above, spelled out at them. The system NAME, not a localized
  // key: it is a proper noun, identical in every language, and one dropdown row
  // per document type needs nothing more to be unambiguous.
  const label = "Air Bladder";
  foundry.documents.collections.Actors.registerSheet("cairn", CairnActorSheet, { makeDefault: true, label });
  foundry.documents.collections.Items.registerSheet("cairn", CairnItemSheet, { makeDefault: true, label });

  registerSettings();
  // The calendar bar's key (2026-11-20): Y pulls a TUCKED bar down to stay and
  // tucks it again. On a bar that is not tucked it returns false, so the key
  // falls through to anything else bound to it. Keybindings must register at
  // init.
  game.keybindings.register(SETTINGS_NS, "pullCalendarBar", {
    name: "CAIRN.CalendarBarKey",
    editable: [{ key: "KeyY" }],
    onDown: () => pullCalendarBar(),
  });
  configureHandleBar();
  // The Warden's Dashboard's one button (above the scene navigation, GM only)
  // and the hooks that keep its pages current. Registered from `init` rather
  // than at import time so it sits with the rest of the system's
  // registrations; the button itself is drawn at the navigation's render.
  registerWardenDashboardControl();

  // The Vald calendar, if the hack is on. AFTER registerSettings() — it reads
  // the setting — and the ordering against core is the trick that makes this
  // a one-liner: `Hooks.callAll("init")` is client/game.mjs:652 while
  // `new GameTime()` is game.mjs:722, so the calendar object is built after
  // this hook returns and assigning CONFIG.time is enough. There is no
  // initializeCalendar() to call and no race to lose.
  installWorldCalendar();

  // Keep the watch clock in step. AT INIT rather than ready, for the socket
  // handler's reason: a world-time change that arrives while this client is
  // still connecting would otherwise land before anything was listening.
  const refreshTimeSurfaces = () => {
    refreshWatchClock();
    refreshValdCalendar();
    // The Dashboard's time band, if a Warden has the window open. It is a
    // no-op on a player's client, where the dashboard is never constructed.
    //
    // STATIC, and the dynamic `import()` that used to stand here was
    // theatre. Its comment claimed a player's client never loads the module —
    // false the moment it was written, because this same file imports it
    // statically at the top (`registerWardenDashboardControl`, the Dashboard
    // button's registration), and this file is the system's only `esmodules`
    // entry. The dynamic form resolved from the already-populated module
    // registry and bought nothing. The `cairnWeatherChanged` listener below
    // is the genuine article: it guards on `isGM` first and reaches a module
    // nothing else imports.
    refreshDashboardTime();
  };
  Hooks.on("updateWorldTime", refreshTimeSurfaces);

  // A row added to, or removed from, a WORLD table Air Bladder reads keeps
  // that table rollable (2026-09-13, user ask; the spell tables and then
  // every bannered table 2026-09-15): core appends at maxRoll + 1 and never
  // touches the formula, so a Warden's first drop landed at the bottom of an
  // alphabetical aisle — and a 21st bond sat at 21 under 1d20, where no
  // generator could reach it. The aisles and the spell tables re-sort by
  // name; everything else gets its flat die refitted. Creating or deleting
  // client only, world tables only — table-banner.js decides, off the same
  // predicate that decides the banner.
  Hooks.on("createTableResult", onReadTableRowsChanged);
  Hooks.on("deleteTableResult", onReadTableRowsChanged);

  // The Warden rolled the weather. A WORLD SETTING REACHES OTHER CLIENTS ONLY
  // THROUGH ITS OWN `onChange` — which is why `vald-weather-today` has one and
  // `enable-vald-calendar` deliberately does not: the calendar it picks is
  // installed at `init` and switching it requires a reload, while this lands
  // on three surfaces that are already on screen. The setting's handler fires
  // this hook; this is what listens for it.
  Hooks.on("cairnWeatherChanged", refreshTimeSurfaces);

  // ...and, on ONE client, write it down. The log is off by default; the
  // module is fetched only here, on a Warden's client — nothing else imports
  // it, so a player's client never loads it. (This used to cite the dashboard's
  // import as the precedent; that one is static now, see above.)
  Hooks.on("cairnWeatherChanged", () => {
    if (!game.user?.isGM) return;
    import("./weather-log.js")
      .then(({ recordWeather }) => recordWeather())
      .catch((err) => console.error("air-bladder | the weather log failed to write:", err));
  });

  // The Warden's own calendar events are journal PAGES, so the calendar has to
  // follow the journal. These fire on every client, which is how a player's
  // open calendar learns about an event the Warden just added — and how it
  // loses one that was removed.
  //
  // `updateJournalEntry` is on the list too (review #27): a page's visibility
  // is its ENTRY's ownership, so the one change that reveals or hides a whole
  // set of events at once — the Warden raising the hidden journal from NONE
  // through core's ownership dialog — fires on the entry and on no page. A
  // player's open calendar gained nothing until the next watch tick.
  for (const hook of ["createJournalEntryPage", "updateJournalEntryPage",
    "deleteJournalEntryPage", "updateJournalEntry", "deleteJournalEntry"]) {
    Hooks.on(hook, () => refreshValdCalendar());
  }
});

// The settings-namespace migration as a PROMISE the other ready callbacks can
// await. Hooks.callAll never awaits an async callback (hooks.mjs, the
// synchronous try/catch), so registration order is NOT execution order past
// the first `await`: the migration used to suspend at its first settings.set
// while the GM-rename callback below read `use-warden-title` synchronously —
// on the one load where the migration runs, always the default, never the
// migrated value. A Warden upgrading from the "cairn" namespace who had
// turned the title OFF got renamed to Warden for that session (review #9).
// The consumers now await this before reading; the `setup`-time role-label
// read cannot (setup precedes ready), so that single surface still lags one
// load on the migration load and self-corrects — recorded, not fixed.
let settingsNamespaceReady = Promise.resolve();
Hooks.once("ready", () => {
  // AT READY on purpose: this hook must register AFTER every module's
  // init-time hooks so it runs after them — see registerCombatOrderGuard.
  registerCombatOrderGuard();
  // The watch clock, and a check that we still own the calendar we installed.
  // WRAPPED, because `dev:smoke` asserts zero console errors on every world
  // and a throw out of a ready callback would fail it everywhere.
  try {
    checkWorldCalendar();
    renderWatchClock();
  } catch (err) {
    console.warn("air-bladder | the watch clock did not start:", err);
  }
  // Pre-warm the generation packs on the Warden's client (user ask
  // 2026-09-02): a client's FIRST generation of a session paid ~5s of
  // compendium loading, and on the relay that client is the Warden's — so
  // the first player to click Generate PC ate the whole cold start. GM
  // clients only (they answer the relay, and their own buttons benefit
  // too); a few seconds late so login rendering is not competing with it;
  // fire-and-forget, because nothing may wait on a warm-up.
  if (game.user.isGM) setTimeout(() => { prewarmGenerationPacks(); }, 3000);
  Hooks.on("hotbarDrop", (bar, data, slot) => {
    // A locked bar never reaches this hook: core tests the lock and returns
    // before it calls `hotbarDrop` (`Hotbar#onDragDrop`) on every supported build,
    // so the lock is core's rule alone and nothing here repeats it.
    // Let Foundry place an existing Macro normally; only Items (and other
    // documents) get a Cairn hotbar wrapper. Without this, dragging a Macro made
    // a wrapper that opened the macro's own edit sheet instead of running it.
    if (data?.type === "Macro") return true;
    // A RollTable too, and it is the same bug one document type along: core
    // builds a macro that DRAWS from the table (`Hotbar#onDragDrop`), the wrapper
    // below builds one that opens its SHEET. This system ships encounter, spell
    // and Scars tables, so a Warden dragging one to the bar wants to roll it.
    // Nothing ever recorded a reason to override core here — the wrapper's
    // catch-all simply swallowed the branch (review #14). Raised as a question
    // in case the override was deliberate and CONFIRMED by the user 2026-08-14:
    // a table on the bar rolls. Settled — do not re-litigate.
    if (data?.type === "RollTable") return true;
    // Not awaited: the hook's return value is read synchronously, so this cannot
    // be an async callback. Not left to reject either — `Hooks.#call` wraps a
    // callback in a SYNCHRONOUS try/catch, so a rejection out of an async one
    // escapes it as an unhandled rejection naming nothing, which is how a
    // failed hotbar drop reported itself as a blank console entry.
    createCairnMacro(data, slot).catch((err) =>
      console.error("Air Bladder | hotbar drop failed", err));
    return false;
  });
  // Settings used to be registered under the "cairn" namespace, which Foundry
  // could not map to this package — they rendered as "Unmapped" and a Warden
  // could not reach them. Carry any already-chosen value over to the real one.
  //
  // Caught here, not left to escape: Hooks.#call wraps a hook callback in a
  // SYNCHRONOUS try/catch, so a rejection out of an async one is not caught at
  // all — it surfaces as a bare unhandled rejection naming neither the system
  // nor the migration. (Same reasoning as the `phase` helper below.) The
  // assignment is synchronous — this callback runs first in the same callAll
  // pass, so every later ready callback sees the real promise.
  settingsNamespaceReady = (async () => {
    try {
      await migrateSettingsNamespace();
    } catch (err) {
      console.error("Air Bladder | settings namespace migration failed (continuing):", err);
    }
  })();
});

// Load the content-localization overlay (compendium names/descriptions) for the
// active language, as soon as i18n is up and before sheets render. An English
// world — or a language with no overlay shipped — gets none, and every content
// string stays English (module/i18n-content.js).
Hooks.once("i18nInit", loadContentOverlay);

// The content overlay's display hooks (module/content-display.js): names and
// search in the world sidebar and the compendium browser, the compendium
// sidebar's document search, a RollTable sheet in view mode, and the journal
// sheets with their page search. Called here, at the top level where those
// hooks sat until 2026-12-15, so each keeps its place among same-name
// listeners — ahead of the table banner just below and of the take-over doors
// and the actor directory's buttons further down.
registerContentDisplayHooks();

// The banner a table wears when Air Bladder reads it (module/table-banner.js):
// a world copy says what reads it and how a row is added, a shipped pack table
// says it is a template and names the button. Its OWN registration — the
// view-mode overlay hook registered above (content-display.js) returns on
// `!contentLocalized()`, and this is owed in every language.
Hooks.on("renderRollTableSheet", abTableRoleBanner);
// Two world tables of one name: the warning line on an OPEN sheet follows the
// other table's creation, rename or deletion without a reopen. DOM only — a
// re-render would drop unsaved edits on an edit-mode sheet.
// NAMED, so `withHookOff` can switch each off by name for its red-first leg.
Hooks.on("createRollTable", function abTableBannerOnCreate() { refreshTableBanners(); });
Hooks.on("deleteRollTable", function abTableBannerOnDelete() { refreshTableBanners(); });
Hooks.on("updateRollTable", function abTableBannerOnRename(doc, changes) { if ("name" in (changes ?? {})) refreshTableBanners(); });

// Cairn calls the Game Master the "Warden". When the setting is on, override
// the localized GM role labels before any UI that reads them renders (Players
// list, User Management, permission dialogs). Settings are readable by `setup`,
// which runs before those render.
Hooks.on("setup", () => {
  if (!game.settings.get(SETTINGS_NS, "use-warden-title")) return;
  foundry.utils.setProperty(game.i18n.translations, "USER.RoleGamemaster", game.i18n.localize("CAIRN.Warden"));
  foundry.utils.setProperty(game.i18n.translations, "USER.RoleAssistant", game.i18n.localize("CAIRN.AssistantWarden"));
});

/**
 * GM-side broker for the Actors a PLAYER's character generation grants.
 *
 * `Actor.create` needs ACTOR_CREATE, which players do not have, and granting it
 * world-wide to make one background work would let players create any actor at
 * all. So the player emits and exactly one GM client writes. This only works at
 * all because `system.json` declares `"socket": true` — the server binds no
 * handler for `system.<id>` without it and silently discards every emit, which
 * is exactly how this shipped doing nothing (review #5, critical).
 *
 * THIS IS A PRIVILEGE BOUNDARY AND IS TREATED AS ONE. Anything arriving here was
 * composed by a client we do not control: a player can emit whatever they like on
 * this socket, including a payload that is not a container at all. So the payload
 * is not trusted, it is REBUILT — only known fields are copied, the type is
 * forced, and the connection must point at an actor the SENDER can already
 * modify. Two identity rules make that check real (both learned from review #5,
 * which found the first version reading the requester out of the attacker's own
 * payload — a "guard" any player could satisfy with a GM's public user id,
 * because testUserPermission short-circuits to OWNER for any GM):
 *
 *   - WHO asked is `senderId`, the handler's second argument. Foundry's server
 *     re-emits a custom-socket event as (payload, this.user.id) with the id
 *     taken from the authenticated session — it is the one thing about the
 *     message a client cannot forge. Nothing inside `msg` names the sender.
 *   - WHAT it attaches to must be a WORLD Actor. `fromUuid` resolves more than
 *     those: an embedded Item resolves and delegates getUserLevel to its parent
 *     (so "OWNER" passes), and a compendium doc resolves too. Either would put
 *     a nonsense uuid in `connectedTo` on a document the Warden's client signed.
 *
 * Registered at init, not ready: the client buffers inbound socket events from
 * connect and REPLAYS them one line before the ready hook fires, so a listener
 * registered on ready misses anything a player sent while the GM's world was
 * still loading. `game.socket` exists from Game.connect, well before init ends.
 */

/** The only roles a grant payload may claim — the container line
 *  (`CONTAINER_LINE_ROLES`), the non-keeping ones. A payload saying anything
 *  else falls back to deriving from its class/legacy fields, clamped to
 *  `container` if even that derives a keeper. */
const grantableRole = (sys) => {
  const claimed = String(sys?.role ?? "");
  if (CONTAINER_LINE_ROLES.includes(claimed)) return claimed;
  const derived = deriveNpcRole(sys ?? {});
  return CONTAINER_LINE_ROLES.includes(derived) ? derived : "container";
};

/** Requesters with a generatePC currently running on this client. One request
 *  per player at a time: generation takes seconds, and without this a doubled
 *  click (or a hostile loop) has the Warden's client minting a PC per emit. */
const pcGenerationInFlight = new Set();

/** Requesters with an importKW currently running on this client — the same
 *  wall for the same reason. An import resolves its items one by one against
 *  the gear packs' indexes, which takes seconds (not the half-minute this
 *  note once claimed — see the broker below), so a doubled click can land
 *  inside it. */
const kwImportInFlight = new Set();

/** Requesters with a grantActors request running on this client. One at a time
 *  per sender, for the same reason pcGenerationInFlight exists: the connection
 *  ceiling is read after the handler's first await, so concurrent messages would
 *  each mint against the same headroom and blow past MAX_CONNECTIONS. */
const grantActorsInFlight = new Set();

/**
 * Mint the actors a player's background grant requested, on the active GM's
 * client. The socket handler has already confirmed this is the active GM and
 * taken the per-sender in-flight lock; this validates the request and writes.
 * @param {object} msg  the grantActors payload
 * @param {string} senderId  the server-authenticated sender (a client cannot forge it)
 */
async function handleGrantActors(msg, senderId) {
  const owner = await fromUuid(msg.ownerUuid);
  const user = game.users.get(senderId);
  if (!owner || !user) return;
  // A world Actor, not whatever else the uuid resolved to.
  if (!(owner instanceof getDocumentClass("Actor")) || owner.pack || owner.parent) {
    console.warn(`Air Bladder | refused a grant request from ${user.name}: ${msg.ownerUuid} is not a world Actor`);
    return;
  }
  // The SENDER must already own the character they are attaching to.
  if (!owner.testUserPermission(user, "OWNER")) {
    console.warn(`Air Bladder | refused a grant request from ${user.name}: not an owner of ${owner.name}`);
    return;
  }
  // ...and the target must be able to KEEP. Alice owns the mule her horse
  // grant minted (ownership is copied), so without this she could aim a
  // second request at the mule and chain-nest through the Warden's client.
  if (!owner.canKeepConnected) {
    console.warn(`Air Bladder | refused a grant request from ${user.name}: ${owner.name} cannot keep connected actors`);
    return;
  }
  // A background grants a handful; anything more is not a background. And
  // never past the connection ceiling: this handler runs on the WARDEN'S
  // client, so it is the wall — the matching clamp in grantContainers runs in
  // the player's browser, where a crafted message ignores it. Clamped rather
  // than refused so a request that is partly grantable grants that part; the
  // console names what was cut, because a wall that trims silently reads as
  // "generation lost my mule".
  const room = Math.min(8, connectionHeadroom(owner));
  const asked = Array.isArray(msg.payloads) ? msg.payloads : [];
  if (asked.length > room) {
    console.warn(`Air Bladder | grant request from ${user.name} clamped: ${owner.name} has room for ${room} of ${asked.length} (connection limit)`);
  }
  const payloads = asked.slice(0, room);
  // `img` comes off the wire into a FilePathField, which refuses an unknown
  // extension by THROWING — and createDocuments below is one batched call, so
  // a single malformed path rejected every grant in the request, not the one
  // payload carrying it. A path we cannot recognise is dropped instead, and
  // the document takes Foundry's own default art. Extension only: whether the
  // file EXISTS is the server's business, and a broken-but-plausible path
  // renders as a missing image rather than losing the actor.
  const imageOf = (v) => {
    const s = String(v ?? "");
    const ext = s.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
    return ext in CONST.IMAGE_FILE_EXTENSIONS ? s : "";
  };
  const clean = payloads.map((p) => ({
    type: "npc",                                   // forced, never taken from the wire
    name: String(p?.name ?? "").slice(0, 120),
    img: imageOf(p?.img),
    prototypeToken: { texture: { src: imageOf(p?.img) } },
    system: {
      connectedTo: owner.uuid,                     // forced to the verified owner
      slots: Number(p?.system?.slots) || 0,
      description: String(p?.system?.description ?? ""),
      // No `notes` here, deliberately: the grant's prose is bulleted onto the
      // KEEPER's notes, which the player writes on their own client (they own
      // their character), never onto the beast. Nothing crosses this wire for
      // it, so nothing needs whitelisting.
      // Grants mint beasts and things, never people: a role that can KEEP
      // would let a crafted message mint a keeper and chain further grants
      // through it — the same hole the canKeepConnected check above closes
      // for the TARGET, closed here for what the grant creates. Anything
      // else on the wire derives from the class, as a pre-roles payload did.
      role: grantableRole(p?.system),
      // The KIND, as grantContainers sends it (review #34 finding 62). Dropped
      // from this whitelist by ec1d17a3 while its message said the whitelist
      // was untouched, so a player's granted horse or cart arrived with a blank
      // Kind while the Warden's grant of the same beast read Horse or Cart: one
      // background, two creatures, by who clicked. A string, coerced; an
      // unknown one is a Warden-invented Kind, which the field allows.
      containerClass: String(p?.system?.containerClass ?? ""),
      cost: Number(p?.system?.cost) || 0,
      generationEnabled: false,
      ...(p?.system?.hp ? { hp: { value: Number(p.system.hp.value) || 0, max: Number(p.system.hp.max) || 0 } } : {}),
      ...(p?.system?.armorOverride != null ? { armorOverride: Number(p.system.armorOverride) || 0 } : {}),
      // The ABILITIES, same distrust as hp: numbers coerced field by field,
      // nothing else off the wire. Missing from this whitelist until
      // 2026-08-08, which the companions probe caught on its FIRST run — the
      // GM's own grant path copied the Falcon's DEX 16 while a player's
      // arrived through here as the schema's 10/10/10: the broker quietly
      // rebuilt a different creature depending on who rolled it.
      ...(p?.system?.abilities ? {
        abilities: Object.fromEntries(["STR", "DEX", "WIL"]
          .filter((k) => p.system.abilities[k])
          .map((k) => [k, {
            value: Number(p.system.abilities[k].value) || 0,
            max: Number(p.system.abilities[k].max) || 0,
          }])),
      } : {}),
    },
    // The ONE flag generation uses to find its own grants later: which roll
    // granted this. The note-id flag travelled beside it until 2026-08-16 and
    // went with the grant notes themselves; the whitelist is the wall, so a
    // retired flag must leave it rather than sit there accepting a value
    // nothing reads.
    flags: {
      [FLAG_SCOPE]: {
        grantSource: String(p?.flags?.[FLAG_SCOPE]?.grantSource ?? "background"),
      },
    },
  })).filter((p) => p.name);
  if (!clean.length) return;

  // Caught, not left to reject an async socket handler nobody awaits. A throw
  // here loses the player's whole background grant with no console line and
  // no notification on either screen — the same silence generatePC used to
  // have, one handler down.
  try {
    const made = await getDocumentClass("Actor").createDocuments(clean);
    // The CONNECTED ownership shape, not the old wholesale copy of the
    // owner's ownership: {default: OBSERVER, the keeper's players: OWNER}.
    // This client is the active GM's, so the write cannot be refused.
    // ONE batched write (review 2026-08-04, same rule as the orphan sweep in
    // actor.js): a per-document loop that throws midway leaves grant 1
    // connected and grants 2-3 on the LIMITED default — a player staring at
    // silhouettes of half their background's animals with nothing naming
    // which. A batch lands or fails as one.
    await getDocumentClass("Actor").updateDocuments(made.map((a) => ({
      _id: a.id,
      ownership: foundry.data.operators.ForcedReplacement.create(connectedOwnershipShape(owner)),
    })));
  } catch (err) {
    console.error(`Air Bladder | grant request from ${user.name} for ${owner.name} failed:`, err);
    ui.notifications.error("CAIRN.Notify.GrantFailedFor", { format: { player: user.name } });
  }
}

Hooks.once("init", () => {
  // The two request-and-reply brokers (review #33): core routes a `User#query`
  // to the named user and returns the handler's value to the asker, which the
  // bare socket below cannot do. Registered here, where the socket is.
  CONFIG.queries[PILE_DROP_QUERY] = handlePileQuery;
  CONFIG.queries[CHOICE_QUERY] = handleChoiceQuery;

  game.socket.on(`system.${game.system.id}`, async (msg, senderId) => {
    // The item-offer protocol (item-offer.js): peer-to-peer, answered by the
    // offer message's AUTHOR (the giver's client) or a pending acceptor —
    // never by the GM broker below, which is why it dispatches before the
    // activeGM-gated actions. Caught here for the same reason ownershipSync
    // is: a throw out of an un-awaited async socket handler names nothing.
    if (typeof msg?.action === "string" && msg.action.startsWith("offer")) {
      try {
        await handleOfferSocket(msg, senderId);
      } catch (err) {
        console.error(`Air Bladder | offer socket (${msg.action}) from ${game.users.get(senderId)?.name ?? senderId} failed:`, err);
      }
      return;
    }
    // The Warden showed a table. EVERY client opens the popup, including other
    // GMs — the point is that the table is on screen.
    //
    // `senderId` is the guard and the only field the server authenticates;
    // nothing in `msg` is trusted. It does not need to be: the payload carries
    // a uuid and no text, and `openShownTable` resolves it against the real
    // document, so a crafted emit can at worst name a table that already
    // exists. No markup ever crosses this wire.
    //
    // Caught for the handler's standing reason (review #17): fromUuid THROWS
    // on a malformed uuid, and a throw here escapes an async socket handler
    // nothing awaits, as an anonymous unhandled rejection.
    //
    // The action name and the popup come from the static import at the top,
    // the same one `refreshTimeSurfaces` reads (an `import()` stood here once
    // and bought nothing, for the reason that comment gives).
    if (msg?.action === SHOW_TABLE_ACTION) {
      if (!game.users.get(senderId)?.isGM) return;
      try {
        await openShownTable(msg.uuid);
      } catch (err) {
        console.error(`Air Bladder | showing a table from ${game.users.get(senderId)?.name ?? senderId} failed:`, err);
      }
      return;
    }
    // A player's connect/break asks the active GM's client to apply the
    // ownership shape their own client is forbidden to write. NOTHING in the
    // message is trusted: the sync flag on the document is the authorization
    // (only the child's owners can have set it), and syncPendingOwnership
    // recomputes the shape from the document's own connectedTo. A flagless
    // uuid is a no-op; an embedded or compendium uuid is refused the same way
    // grantActors refuses one.
    //
    // `senderId` is passed as well now — not as the authorization, which is
    // still the flag, but so the BOTH-ENDS rule can be re-checked where a
    // crafted client cannot skip it. It is the one field the server
    // authenticates. See syncPendingOwnership for what it refuses and why a
    // refusal must clear the flag.
    //
    // (This block sat above the showTable branch for two days, because that
    // branch was inserted between a comment and its code — so a paragraph
    // saying the FLAG is the authorization introduced a branch whose guard is
    // `senderId`. A correct-sounding comment on contradicting code reads as
    // verification; review #28 caught it, and this file records the same
    // failure twice elsewhere — and a third time: the pile-drop branch was
    // inserted here too, and when review #33 moved the pile to a `User#query`
    // (`handlePileQuery`, registered in the init hook above) its paragraph was
    // left behind on this branch until review #34.)
    if (msg?.action === "ownershipSync") {
      if (game.users.activeGM !== game.user) return;
      // Caught, the handler's own standing rule (review #17): a throw here —
      // fromUuid THROWS on a malformed uuid rather than returning null, and
      // the ownership write itself can be refused — otherwise escapes an
      // async socket handler nothing awaits, as an anonymous unhandled
      // rejection. Console only, no toast: a missed sync self-heals, because
      // the ready sweep re-syncs every pending flag on the next GM load.
      try {
        const child = await fromUuid(msg.childUuid);
        if (!(child instanceof getDocumentClass("Actor")) || child.pack || child.parent) return;
        await syncPendingOwnership(child, { requester: game.users.get(senderId) ?? null });
      } catch (err) {
        console.error(`Air Bladder | ownershipSync request from ${game.users.get(senderId)?.name ?? senderId} failed:`, err);
      }
      return;
    }
    // A permission-less player's Generate PC. The payload carries NOTHING and
    // nothing in it is read: who gets the character is senderId, the one fact
    // a client cannot forge. The requester is stamped OWNER in the CREATE
    // data (createActorWithCharacter threads it through), so a background's
    // granted mule derives its ownership from a keeper that already names
    // them. GM senders are refused — they hold the direct button, and a
    // request claiming to be one could only be console-crafted.
    if (msg?.action === "generatePC") {
      if (game.users.activeGM !== game.user) return;
      const user = game.users.get(senderId);
      if (!user || user.isGM) return;
      // The Warden's allow-player-generate switch, enforced where it is real:
      // hiding the button is the affordance, but this broker is what actually
      // mints for a player, so a crafted (or merely stale) client emitting
      // past the hidden button must be refused HERE, on the answering GM
      // client — the one place a player's request cannot script around.
      if (!game.settings.get(SETTINGS_NS, "allow-player-generate")) {
        ui.notifications.info("CAIRN.Notify.PcGenRefusedFor", { format: { player: user.name } });
        game.socket.emit(`system.${game.system.id}`, {
          action: "pcGenerated", userId: senderId, uuid: null, refused: true,
        });
        return;
      }
      if (pcGenerationInFlight.has(senderId)) return;
      pcGenerationInFlight.add(senderId);
      try {
        // Everything below is inside a try that CATCHES, not merely a finally.
        // It was a bare try/finally, so a throw anywhere in generation — a pack
        // that would not open, a background whose grant failed — released the
        // in-flight lock and then propagated out of an async socket handler,
        // where nothing awaits it. No emit was ever sent, so the player sat on
        // "rolling your character…" for the rest of the session with no way to
        // ask again: the lock was clear, but they had no reason to press
        // anything. The comment below already called that outcome unacceptable
        // for the null case; a throw is the same outcome by a worse route.
        // The wire names a content source (the player answered the picker on
        // their own client — a prompt HERE would hang their request on this
        // screen's modal), but the wire is not trusted: anything not currently
        // enabled clamps to the only enabled source, or to 2e when everything
        // is off (nothing then to choose between). A source is
        // always passed, so generateCharacter never prompts on this client.
        const enabled = enabledContentSources().map((s) => s.key);
        const source = enabled.includes(msg.source) ? msg.source : (enabled[0] ?? "2e");
        // The empty-sheet choice the player made on their own client. Coerced
        // rather than passed through: the wire is not trusted, and anything
        // other than a literal true means roll.
        //
        // AND ONLY WHERE THE PLAYER COULD FILL IT IN (review #27). The box
        // is withheld on the clicking client from a player whose sheet would
        // render no pickers (`blankIsFillableBy`: a character, and only
        // while allow-player-randomization is on), but that is the
        // affordance half, and this broker is the enforcement half — the
        // one place a crafted or stale client cannot script around, as the
        // allow-player-generate refusal above already says. A character is
        // the only kind this relay mints, so the test is that one switch.
        //
        // A BLANK IT CANNOT HONOUR IS REFUSED WHOLE (review #34 finding 246,
        // ruled 2026-11-01). It used to be rolled into a character instead —
        // one she never asked for, from a stale dialog opened while the
        // switch was on and answered after the Warden turned it off — and
        // the answer echoed the request, so her sheet opened over the
        // still-rolling dice and nothing told her. Now nothing is made, and
        // `blankRefused` tells her why so she can choose again.
        const blank = msg.blank === true
          && game.settings.get(SETTINGS_NS, "allow-player-randomization") === true;
        if (msg.blank === true && !blank) {
          game.socket.emit(`system.${game.system.id}`, {
            action: "pcGenerated", userId: senderId, uuid: null, blankRefused: true,
          });
          return;
        }
        const actor = await createCharacter({
          source,
          // THE PARTY FOLDER, which only `createActorInteractive` applied until
          // review #33 — and a player's own Create PC never reaches that
          // wrapper, because players lack ACTOR_CREATE and always come through
          // this relay. So the commonest character in any world, a player's
          // own, landed at the root of the directory while the Warden's test
          // characters filed themselves. This runs on the GM's client, which
          // may make the folder.
          folder: await partyFolderId(),
          blank,
          // An empty sheet's name in the REQUESTER's language (review #34
          // finding 244); off the wire, this client composes its own.
          blankName: relayedLabel(msg.blankName),
          ownership: { [senderId]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER },
          // The generation chat card is headed by the ROLLER's name, and the
          // roller is the PLAYER who asked -- this branch runs on the Warden's
          // client, so leaving it to default would head every character a player
          // rolled with the Warden's name instead.
          roller: user,
          // No sheet opens on THIS client, so a dice wait here buys nothing and
          // only delays the answer — before 2026-09-02 the Warden's client sat
          // out its own full animation before emitting, and the player then
          // waited out theirs: the animation paid twice, in series, on a click
          // whose actual generation takes about a second. The player's client
          // gives the dice their two seconds (the pcGenerated handler below).
          waitForDice: false,
        });
        // A NULL ACTOR IS A FAILURE (review #34 finding 178). This said "the
        // Warden dismissed the content-source picker", but the relay always
        // passes a source, so no picker opens and nothing here can be
        // cancelled: a null is an empty pool or a create that wrote nothing.
        // It was answered as neither refused nor failed, so her client said
        // the Warden had cancelled it and the Warden was told nothing. It is
        // answered as the throw below is, on both screens.
        if (!actor) {
          ui.notifications.error("CAIRN.Notify.PcGenFailedFor", { format: { player: user.name } });
          game.socket.emit(`system.${game.system.id}`, {
            action: "pcGenerated", userId: senderId, uuid: null, failed: true,
          });
          return;
        }
        ui.notifications.info("CAIRN.Notify.PcGeneratedFor", { format: {
          name: actor.name, player: user.name,
        } });
        game.socket.emit(`system.${game.system.id}`, {
          // WHETHER A CARD WAS POSTED travels BACK (review #26; review #34
          // finding 220), or the asking client polls ten times at 150ms for a
          // message that can never arrive: ~1.5s of dead wait between the
          // toast and their own sheet opening. None is posted for an empty
          // sheet, which rolled nothing, nor with "Show character generation
          // dice rolls" off (postGenerationRolls). What THIS client made: a
          // blank the randomization switch refuses never gets this far.
          action: "pcGenerated", userId: senderId, uuid: actor.uuid,
          noCard: blank || !game.settings.get(SETTINGS_NS, "show-generation-rolls"),
        });
      } catch (err) {
        console.error(`Air Bladder | generatePC failed for ${user.name}:`, err);
        ui.notifications.error("CAIRN.Notify.PcGenFailedFor", { format: { player: user.name } });
        // `failed`: the player is told to ask again.
        game.socket.emit(`system.${game.system.id}`, {
          action: "pcGenerated", userId: senderId, uuid: null, failed: true,
        });
      } finally {
        pcGenerationInFlight.delete(senderId);
      }
      return;
    }
    // The answer to a generatePC, addressed by userId. Only a GM client ever
    // sends one — an emit from anyone else is a player trying to pop windows
    // on another player's screen, and is dropped on the sender check.
    if (msg?.action === "pcGenerated") {
      if (msg.userId !== game.user.id) return;
      if (!game.users.get(senderId)?.isGM) return;
      if (!msg.uuid) {
        // Three answers, each its own reason. There is no "cancelled": the
        // relay always names a source, so nothing on it can be (finding 178).
        ui.notifications.warn(game.i18n.localize(msg.refused
          ? "CAIRN.Notify.PcGenDisabled" // the Warden's switch is off
          : msg.blankRefused
            ? "CAIRN.Notify.PcGenBlankRefused" // an empty sheet, with the tools off (finding 246)
            : "CAIRN.Notify.PcGenFailed"));
        return;
      }
      // The custom emit can outrun the document broadcast that carries the
      // actor itself — poll briefly rather than racing it.
      for (let i = 0; i < 20; i++) {
        const actor = await fromUuid(msg.uuid);
        if (actor) {
          // Give the dice their two seconds before the sheet covers them — the
          // same glimpse the local paths get from postGenerationRolls, except
          // that here the card was posted by the WARDEN's client and this one
          // only received the broadcast, so there is no message id to hand
          // over: find it by actor.
          // Poll briefly, because the custom emit can outrun the chat broadcast
          // exactly as it can outrun the actor's (that is why this loop exists).
          // Skipped when the broker posted no card (`noCard`: an empty sheet,
          // or the rolls card switched off). Coerced the same way the request
          // was: only a literal true skips the wait, so a malformed answer
          // still waits rather than opening the sheet over an animation.
          if (msg.noCard !== true) {
            for (let j = 0; j < 10; j++) {
              const rollMessage = findGenerationRollMessage(actor);
              if (rollMessage) { await awaitDiceAnimation(rollMessage.id); break; }
              await new Promise((r) => setTimeout(r, 150));
            }
          }
          actor.sheet?.render(true);
          return;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      return;
    }
    // A permission-less player's Import from Kettlewright — the generatePC
    // shape with one necessary difference: the payload CARRIES the parsed
    // export, because the file lives on the player's machine. It is treated
    // as inert data only: this client runs the same performKettlewrightImport
    // the direct path runs, so a crafted payload can produce nothing a GM's
    // own import of that JSON could not. WHO gets the character is senderId,
    // the one fact a client cannot forge; the requester is stamped OWNER in
    // the CREATE data. GM senders are refused — they hold the direct button.
    if (msg?.action === "importKW") {
      if (game.users.activeGM !== game.user) return;
      const user = game.users.get(senderId);
      if (!user || user.isGM) return;
      // The Warden's switch, enforced where it is real: hiding the button is
      // the affordance, this broker is the wall a crafted (or merely stale)
      // client cannot script around. The refusal ANSWERS — a player must
      // never be left waiting on a request that was silently dropped.
      if (!game.settings.get(SETTINGS_NS, "allow-player-generate")) {
        ui.notifications.info("CAIRN.KWImport.RefusedFor", { format: { player: user.name } });
        game.socket.emit(`system.${game.system.id}`, {
          action: "kwImported", userId: senderId, uuid: null, refused: "disabled",
        }, { recipients: [senderId] });
        return;
      }
      // Every answer below is addressed {recipients: [senderId]} — it carries
      // the requester's own import (the report most of all) and a bare emit
      // is a broadcast to every client. And every toast that interpolates a
      // value uses the key + {format} form, which escapes each value: a
      // pre-formatted message goes through cleanHTML whole, so a name like
      // "Kaid <the Unlucky>" — read verbatim from a hand-editable file —
      // would truncate the Warden's only oversight notice.
      if (kwImportInFlight.has(senderId)) {
        // Answered, not dropped: an import takes long enough to double-click
        // (seconds, not the half-minute this comment used to claim — that
        // figure described the pre-2026-07-27 resolver and was stale when
        // written), so a second click is likelier innocent than hostile, and
        // a player whose second click vanishes cannot tell it from a hang.
        game.socket.emit(`system.${game.system.id}`, {
          action: "kwImported", userId: senderId, uuid: null, refused: "busy",
        }, { recipients: [senderId] });
        return;
      }
      kwImportInFlight.add(senderId);
      try {
        // The clicking client already shape-checked, but this side re-checks
        // everything a crafted emit could skip: a size cap a real export (a
        // few KB) sits far under, then the grantActors doctrine — the wire's
        // payload is not trusted, it is REBUILT field by field with every
        // scalar coerced (sanitizeKettlewrightExport). The refusal is
        // answered AND logged: the player's failure toast points at this
        // console, so this console must have something to say.
        const raw = msg.json;
        const json = (raw && typeof raw === "object" && !Array.isArray(raw)
          && JSON.stringify(raw).length <= 1_000_000)
          ? sanitizeKettlewrightExport(raw) : null;
        if (!json) {
          console.warn(`Air Bladder | refused a Kettlewright import from ${user.name}: not a plausible character export`);
          game.socket.emit(`system.${game.system.id}`, {
            action: "kwImported", userId: senderId, uuid: null, failed: true,
          }, { recipients: [senderId] });
          return;
        }
        const outcome = await performKettlewrightImport(json, {
          ownership: { [senderId]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER },
          // The requester's own language for what lands in their character
          // (review #34 finding 244); anything else on the wire, this
          // client composes its own.
          labels: {
            defaultName: relayedLabel(msg.labels?.defaultName),
            traitsLabel: relayedLabel(msg.labels?.traitsLabel),
          },
        });
        if (!outcome.actor) {
          // create() resolved undefined: a validation error core caught and
          // logged on THIS client, so this screen gets the pointer to it.
          ui.notifications.error("CAIRN.KWImport.ImportFailedFor", { format: { player: user.name } });
          game.socket.emit(`system.${game.system.id}`, {
            action: "kwImported", userId: senderId, uuid: null, failed: true,
          }, { recipients: [senderId] });
          return;
        }
        // The Warden is told: a player import lands a full inventory and a
        // statline read verbatim from a file the Warden never saw, so it
        // must never be invisible on this screen.
        ui.notifications.info("CAIRN.KWImport.ImportedFor", {
          format: { player: user.name, name: outcome.actor.name },
        });
        game.socket.emit(`system.${game.system.id}`, {
          action: "kwImported", userId: senderId, uuid: outcome.actor.uuid, report: outcome.report,
        }, { recipients: [senderId] });
      } catch (err) {
        // Caught, answered, and released — the generatePC lesson: a throw out
        // of an async socket handler nothing awaits loses the player's import
        // with no console line and no toast on either screen.
        console.error(`Air Bladder | importKW failed for ${user.name}:`, err);
        ui.notifications.error("CAIRN.KWImport.ImportFailedFor", { format: { player: user.name } });
        game.socket.emit(`system.${game.system.id}`, {
          action: "kwImported", userId: senderId, uuid: null, failed: true,
        }, { recipients: [senderId] });
      } finally {
        kwImportInFlight.delete(senderId);
      }
      return;
    }
    // The answer to an importKW, addressed by userId — the pcGenerated shape,
    // plus the report, so the summary renders on the screen of the player who
    // imported rather than the Warden's.
    if (msg?.action === "kwImported") {
      if (msg.userId !== game.user.id) return;
      if (!game.users.get(senderId)?.isGM) return;
      // Caught like its three siblings, and for the file's standing reason: a
      // throw here — fromUuid on a mangled uuid, the summary dialog — escapes
      // an async socket handler nothing awaits, as an anonymous unhandled
      // rejection.
      try {
        if (!msg.uuid) {
          if (msg.refused === "disabled") {
            ui.notifications.warn("CAIRN.KWImport.NotAllowed", { localize: true });
          } else if (msg.refused === "busy") {
            ui.notifications.warn("CAIRN.KWImport.Busy", { localize: true });
          } else {
            ui.notifications.warn("CAIRN.KWImport.ImportFailed", { localize: true });
          }
          return;
        }
        // The custom emit can outrun the document broadcast — poll, don't race.
        for (let i = 0; i < 20; i++) {
          const actor = await fromUuid(msg.uuid);
          if (actor) {
            actor.sheet?.render(true);
            // The summary AFTER the render call: showImportSummary's own
            // bringToFront dance already handles the sheet racing it.
            if (msg.report) await showImportSummary(actor, msg.report);
            return;
          }
          await new Promise((r) => setTimeout(r, 150));
        }
      } catch (err) {
        console.error("Air Bladder | kwImported answer failed:", err);
      }
      return;
    }
    if (msg?.action !== "grantActors") return;
    // Exactly ONE client acts, or every logged-in GM mints its own copy.
    if (game.users.activeGM !== game.user) return;
    // One grant request per sender at a time — the same synchronous wall
    // pcGenerationInFlight puts on generatePC, and for the same reason: the
    // connection ceiling (connectionHeadroom) is read only AFTER handleGrantActors'
    // first await, so without this N concurrent messages from one sender each read
    // the same headroom and mint past MAX_CONNECTIONS. The flag serializes them;
    // the finally releases it however handleGrantActors exits, so a throw cannot
    // wedge a sender out of ever granting again.
    if (grantActorsInFlight.has(senderId)) return;
    grantActorsInFlight.add(senderId);
    try {
      await handleGrantActors(msg, senderId);
    } catch (err) {
      // handleGrantActors catches its own CREATION phase, but its validation
      // phase — fromUuid THROWS on a malformed ownerUuid — ran bare, and a
      // throw there escaped this async handler anonymously: the player's
      // whole grant lost with nothing on either screen, the exact silence
      // the inner catch was built to prevent (review #17).
      const player = game.users.get(senderId)?.name ?? senderId;
      console.error(`Air Bladder | grant request from ${player} failed:`, err);
      ui.notifications.error("CAIRN.Notify.GrantFailedFor", { format: { player } });
    } finally {
      grantActorsInFlight.delete(senderId);
    }
  });
});

// Rename the default GM account to "Warden". Only the acting GM writes (avoids
// multi-GM races).
//
// The name is a WORLD value but the label is localized per CLIENT, so whichever
// GM logs in first decides what every other player sees. That used to be
// one-way and unrecoverable: the rename matched only the two default names, so
// the moment it wrote, nothing matched again -- a GM who then switched language,
// or turned the setting off, was stuck with the old name and no way back short
// of editing the user by hand.
//
// Remembering the name we replaced fixes both halves. `renamedFrom` marks the
// accounts this system renamed (so a deliberately-named GM is never touched),
// lets a language switch re-apply the new label, and lets the original name come
// back if the setting is turned off. Idempotent: it writes only when the stored
// name and the wanted name actually differ.
Hooks.once("ready", async () => {
  if (!game.user.isGM) return;
  if (game.users.activeGM && game.users.activeGM !== game.user) return;
  // The migrated value, not the default — see settingsNamespaceReady's comment.
  await settingsNamespaceReady;

  const on = game.settings.get(SETTINGS_NS, "use-warden-title");
  const warden = game.i18n.localize("CAIRN.Warden");
  const defaults = ["gamemaster", "game master"];

  // Foundry enforces UNIQUE user names and rejects the update outright. A world
  // with two GMs -- or one where somebody already typed "Warden" by hand -- would
  // otherwise throw out of this hook on the second account, aborting the loop and
  // leaving a half-applied rename. Skip a name that is already spoken for, and
  // keep going if a write fails for any other reason.
  const nameTaken = (name, self) => game.users.some((x) => x.id !== self.id && x.name === name);

  for (const u of game.users) {
    if (u.role !== CONST.USER_ROLES.GAMEMASTER) continue;
    const previous = u.getFlag(FLAG_SCOPE, "renamedFrom");
    const ours = previous !== undefined;
    try {
      if (!on) {
        // Setting off: hand back the name we took, and only that.
        if (!ours) continue;
        if (!nameTaken(previous, u)) await u.update({ name: previous });
        await u.unsetFlag(FLAG_SCOPE, "renamedFrom");
        continue;
      }

      if (!ours && !defaults.includes(u.name.trim().toLowerCase())) continue;
      if (u.name === warden || nameTaken(warden, u)) continue;
      // Read the old name BEFORE the update -- u.name is the new one afterwards.
      const original = u.name;
      await u.update({ name: warden });
      if (!ours) await u.setFlag(FLAG_SCOPE, "renamedFrom", original);
    } catch (err) {
      console.warn(`Air Bladder | could not rename user "${u.name}":`, err);
    }
  }
});

/* The "container art migration" phase lived here (a LEGACY_CONTAINER_ART set of
   Foundry core paths, remapped to our class icons on every container-TYPED
   actor). It went with the type on 2026-07-31: it selected on
   `a.type === "container"`, so with the type retired it could only ever match
   nothing. An npc that came through the built type migration already carries a
   systems/air-bladder/icons/ path, which was never in the set anyway. */

// GM-only, single-writer, like the rename above.
Hooks.once("ready", async () => {
  if (!game.user.isGM) return;
  if (game.users.activeGM && game.users.activeGM !== game.user) return;
  // The custom-portrait phase reads `custom-portrait-folder`; nothing but this
  // await guarantees it reads the MIGRATED value on the migration load.
  await settingsNamespaceReady;

  // Each phase is isolated, because Foundry cannot catch a failure here for us:
  // Hooks.#call wraps a hook callback in a SYNCHRONOUS try/catch, so a rejected
  // promise from an async callback escapes it entirely. Unguarded, one bad document
  // in a migration became a bare unhandled rejection AND silently skipped every phase
  // after it — custom portraits would simply stop working with no visible cause and
  // nothing in the log tying it to the migration. Failing one phase must not cost the
  // others; every phase is independent of every other.
  const phase = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      console.error(`Air Bladder | ${label} failed (continuing):`, err);
    }
  };

  await phase("icon .png -> .svg migration", migrateIconsToSvg);

  await phase("gallery art -> art/ path migration", migrateArtPaths);

  await phase("spellscroll -> flagged spellbook migration", migrateScrollsToSpellbooks);

  await phase("npc role migration", migrateNpcRoles);

  await phase("mount -> companion restamp", migrateMountToCompanion);

  // AFTER the two restamps above, and the order is not arbitrary: both write
  // back the value they READ, and a document this phase has already turned into
  // a hireling would simply be rewritten as one. Running it first would be
  // harmless too — but this way the two blind passes never see a value that
  // only exists because of this one.
  await phase("npc -> hireling split", migrateHirelingSplit);

  await phase("grimoire page keys", migrateGrimoirePages);

  await phase("shield flags", migrateShieldFlags);

  await phase("gnarled staff unbulked", migrateGnarledStaff);

  await phase("grant notes removal", removeGrantNotes);

  await phase("connections flatten + ownership migration", flattenConnections);

  // Stray sync flags: a player can connect or break while NO GM client is
  // open, and the flag then waits for one. Every GM load processes whatever
  // accumulated — NOT marker-gated, because it is not a migration; it is the
  // relay's catch-up half, and it must run every time. Idempotent and cheap:
  // a flagless world is one pass over game.actors reading a flag.
  await phase("pending ownership sync sweep", async () => {
    for (const a of game.actors) {
      if (a.getFlag(FLAG_SCOPE, OWNERSHIP_SYNC_FLAG) === undefined) continue;
      // The both-ends re-check must survive the OFFLINE route too. This used
      // to pass no requester at all, which skipped the check entirely — so a
      // crafted client could dodge it by simply not emitting and waiting for
      // the next GM load, the exact walk-around the old connections.js
      // comment claimed this sweep closed (review #9). `_stats.lastModifiedBy`
      // is server-stamped (a client cannot write it as another user), and for
      // a flag waiting on this sweep the last writer IS the requesting player.
      // A GM's own later edit can still launder the id — accepted, the harm
      // is nuisance-grade either way (see syncPendingOwnership's docblock).
      const requester = game.users.get(a._stats?.lastModifiedBy ?? "") ?? null;
      await syncPendingOwnership(a, { requester });
    }
  });

  // Custom character portraits: make sure the GM's folder exists, then refresh the
  // cached image list so players (who cannot scan folders) see the current set.
  // Both are non-fatal — a host that forbids folder ops just leaves the pool empty
  // and generation falls back to the shipped art.
  await phase("custom portrait folder", async () => {
    await characterGenerator.ensureCustomPortraitFolder();
    await characterGenerator.refreshCustomPortraits();
  });

  // An UNFINISHED GLOG conversion (review #34 finding 219): the sweep runs from
  // the setting's onChange, and the hacks menu's reload prompt from the same
  // Save can cut it off. While GLOG is on and `glog-converted` is unset, the
  // active Warden resumes it here; the sweep is idempotent, so a world that
  // was in fact finished writes nothing and gains the marker. LAST, on
  // purpose: while GLOG is on and the marker unset, the sweep reads every
  // world actor and every world pack, and as a middle phase it would hold every
  // later phase (the portrait scan) behind it. (a1cb97a9's message blamed this
  // phase for a dev:review-batch2 red; that was the probe's own election race,
  // fixed in the probe — GLOG is off on the fleet and this returns at once.)
  // glog.js comes in with the static imports at the top: the Actor class
  // already loads it, so the `import()` that stood here fetched nothing.
  await phase("GLOG conversion resume", async () => {
    // Grimoires for a world that already had GLOG on when the option arrived
    // (2026-11-20), FIRST, so a resumed sweep converts with them in force.
    await seedGlogGrimoires();
    await resumeGlogConversion();
  });
});

/** Our own class icon's old .png path, and its .svg successor (null if not ours). */
const ICON_PNG = /^systems\/air-bladder\/icons\/([a-z-]+)\.png$/;
const toSvg = (src) => (ICON_PNG.test(src ?? "") ? src.replace(/\.png$/, ".svg") : null);

/**
 * The class icons shipped as 512x512 PNGs up to 0.1.6 and are SVGs from 0.1.7 on
 * (492 KB -> 25 KB, and crisp at token size). An image path is COPIED onto a
 * document when it is created, so every item, container and monster already in a
 * world still points at a .png that the update deleted — a broken image on every
 * sheet, every token and every marketplace row.
 *
 * Rewrite only our own icons/*.png paths, so an uploaded or hand-picked image is
 * never touched. Idempotent by construction: a rewritten path no longer matches.
 * Batched per collection so a failure cannot leave half a world remapped.
 */
const migrateIconsToSvg = async () => {
  let count = 0;

  const itemUpdates = game.items.filter((i) => toSvg(i.img)).map((i) => ({ _id: i.id, img: toSvg(i.img) }));
  if (itemUpdates.length) { await Item.updateDocuments(itemUpdates); count += itemUpdates.length; }

  const actorUpdates = [];
  for (const a of game.actors) {
    const img = toSvg(a.img);
    const tok = toSvg(a.prototypeToken?.texture?.src);
    if (img || tok) {
      const u = { _id: a.id };
      if (img) u.img = img;
      if (tok) u["prototypeToken.texture.src"] = tok;
      actorUpdates.push(u);
    }
    // Owned items carry their own copy of the path.
    const owned = a.items.filter((i) => toSvg(i.img)).map((i) => ({ _id: i.id, img: toSvg(i.img) }));
    if (owned.length) { await a.updateEmbeddedDocuments("Item", owned); count += owned.length; }
  }
  if (actorUpdates.length) { await Actor.updateDocuments(actorUpdates); count += actorUpdates.length; }

  // Unlinked tokens hold their own texture rather than the actor's.
  for (const scene of game.scenes) {
    const tokens = scene.tokens
      .filter((t) => toSvg(t.texture?.src))
      .map((t) => ({ _id: t.id, "texture.src": toSvg(t.texture.src) }));
    if (tokens.length) { await scene.updateEmbeddedDocuments("Token", tokens); count += tokens.length; }
  }

  if (count) console.log(`Air Bladder | moved ${count} document(s) from .png to .svg class icons`);
};

/**
 * Bump this when ART_MOVES or ART_REENCODED (module/art-paths.js) gains a rule. The stored
 * `art-migration-generation` marker is what stops migrateArtPaths re-reading
 * every world pack on every GM load (review #17), so a NEW rule must
 * invalidate every stamp made before it existed — a marker stamped before a
 * rule is the inverse of the "predicate stayed true while its set grew"
 * family, and just as silent. The 2026-08-04 art/ move plus the WebP
 * re-encode are generation 1; the 2026-09-05 move of Lydia Comer's 17
 * monsters into the -monsters folders is generation 2. Generation 3 adds no
 * rule but new SURFACES (review #34 finding 158): world Scene and Adventure
 * compendiums and a world table's own icon, which every earlier sweep skipped.
 * A new surface re-opens the sweep for the same reason a new rule does.
 */
const ART_MIGRATION_GENERATION = 3;

/**
 * Compendium types whose art sits DEEP in each document's source rather than on
 * a field of its own (review #34 finding 158): a Scene's placed tokens (each
 * one's texture, an unlinked one's ActorDelta portrait and items), tiles and
 * notes, and an Adventure's whole bundle of actors, items, scenes and tables,
 * held as plain data. Both are swept by walking the source.
 */
const WHOLE_SOURCE_PACKS = ["Scene", "Adventure"];

/**
 * Sweep one world Scene or Adventure compendium: walk each document's source
 * and write back the fields that moved. A locked pack is unlocked for the
 * write and relocked, whatever happens.
 *
 * A Scene's placed things (tokens, tiles, notes, its levels and every other
 * EMBEDDED collection) go back as embedded updates, one per scene and type,
 * never inside the scene's own update. Core answers a Scene update naming
 * `tokens` with a DEFERRED region write (client scene.mjs `#onUpdateRegions`
 * → `updateRegionShapeConstraints`: throttled 250 ms onto a ticker frame,
 * never awaited, sent even with no region to write), so it reached the pack
 * after the relock and every connected client logged "You may not update
 * documents in the locked compendium" (fleet 20261031T190758Z). An embedded
 * Token update schedules nothing. An Adventure has no embedded collections
 * (its bundle is plain data), so its fields stay in ONE batched write.
 * @param {CompendiumCollection} pack
 * @returns {Promise<number>} documents and rows rewritten
 */
const repointPackSources = async (pack) => {
  const embedded = Object.entries(pack.documentClass.metadata.embedded ?? {});
  const updates = [];
  const rows = [];   // [document, embedded type, row updates]
  for (const d of await pack.getDocuments()) {
    const src = d.toObject();
    for (const [type, key] of embedded) {
      const moved = (src[key] ?? []).map((row) => ({ _id: row._id, ...movedFields(row) }))
        .filter((row) => Object.keys(row).length > 1);
      if (moved.length) rows.push([d, type, moved]);
      delete src[key];
    }
    const u = movedFields(src);
    if (Object.keys(u).length) updates.push({ _id: d.id, ...u });
  }
  if (!updates.length && !rows.length) return 0;
  const wasLocked = pack.locked;
  if (wasLocked) await pack.configure({ locked: false });
  try {
    if (updates.length) await pack.documentClass.updateDocuments(updates, { pack: pack.collection });
    for (const [d, type, moved] of rows) await d.updateEmbeddedDocuments(type, moved);
  } finally {
    if (wasLocked) await pack.configure({ locked: true });
  }
  return updates.length + rows.reduce((n, [, , moved]) => n + moved.length, 0);
};

/**
 * The four picker galleries moved under `art/` (2026-08-04): Aspeheim's split
 * `character_portraits/` + `character_tokens/` became `art/jon-aspeheim/
 * portraits|tokens/`, and tlomdev's, game-icons' and Lydia Comer's folders each
 * gained the `art/` prefix. `icons/` did NOT move — it is stamped class art, not
 * a browsable gallery, and it is deliberately absent from the move tables
 * (module/art-paths.js, `ART_MOVES` and `ART_REENCODED`).
 *
 * SAME PROBLEM AS THE .png -> .svg MIGRATION ABOVE, and it is the reason a
 * cosmetic-looking folder move is not cosmetic: an image path is COPIED onto a
 * document when it is created, never read live off the system. So every actor
 * in every existing world still points at where its portrait used to be, and
 * without this a 0.1.9 world upgrades to a broken image on every sheet, every
 * canvas token and every re-arted monster — including art the Warden picked by
 * hand, which is exactly the art they would mind losing.
 *
 * Prefix rewrite rather than a lookup, so it carries hand-picked images too:
 * anything under a moved folder moves with it, and nothing else is touched. A
 * pasted URL, a custom upload and anything under icons/ all fail the prefix and
 * are left alone. Idempotent by construction — a rewritten path begins
 * `systems/air-bladder/art/…` and matches no `from` — so a re-opened sweep
 * (a new `ART_MIGRATION_GENERATION`, above) rewrites nothing twice.
 *
 * IT RUNS ONCE PER GENERATION, NOT ON EVERY LOAD (review #34 finding 158; this
 * said "every GM load" until then, true only before review #17's marker). So a
 * document that reaches the world AFTER the sweep, from a source it never read,
 * keeps its old path for good, which is why this sweeps the world's items,
 * actors and their owned items, scene tokens (an unlinked one's delta too),
 * tables and macros, and every world Actor, Item, RollTable, Macro, Scene and
 * Adventure compendium a Warden can import from (a placed token COPIES its
 * texture at creation, so a scene filed into a compendium carries the old
 * path inside). What it never reads, a MODULE's compendium or a JSON file
 * exported from an older world, is caught on ARRIVAL instead
 * (module/art-paths.js `registerArtArrival` and `repointWholeWrite`), with one
 * stated gap there.
 *
 * Covers ROLLTABLE RESULTS as well, which the .svg migration above does not
 * need to: a result stores its own `img` as a SNAPSHOT rather than reading the
 * referenced document, so a Warden's own gear or monster table keeps pointing
 * at the old path after every actor in the world has been fixed.
 */
const migrateArtPaths = async () => {
  // Generation-gated (review #17): this sweep ran on EVERY GM load, forever —
  // including a `pack.getDocuments()` round trip per world pack, the recorded
  // per-call cost — while its rationale only ever argued why it must sweep,
  // never why it must sweep again. Stamped only after the writes land (the
  // migrateMountToCompanion shape), so a failed run retries; a new rule in
  // art-paths.js's tables must bump ART_MIGRATION_GENERATION to re-open it.
  if (game.settings.get(SETTINGS_NS, "art-migration-generation") >= ART_MIGRATION_GENERATION) return;
  let count = 0;

  const itemUpdates = game.items.filter((i) => movedArt(i.img)).map((i) => ({ _id: i.id, img: movedArt(i.img) }));
  if (itemUpdates.length) { await Item.updateDocuments(itemUpdates); count += itemUpdates.length; }

  const actorUpdates = [];
  for (const a of game.actors) {
    const img = movedArt(a.img);
    const tok = movedArt(a.prototypeToken?.texture?.src);
    if (img || tok) {
      const u = { _id: a.id };
      if (img) u.img = img;
      if (tok) u["prototypeToken.texture.src"] = tok;
      actorUpdates.push(u);
    }
    const owned = a.items.filter((i) => movedArt(i.img)).map((i) => ({ _id: i.id, img: movedArt(i.img) }));
    if (owned.length) { await a.updateEmbeddedDocuments("Item", owned); count += owned.length; }
  }
  if (actorUpdates.length) { await Actor.updateDocuments(actorUpdates); count += actorUpdates.length; }

  // Unlinked tokens hold their own texture rather than the actor's — and their
  // own ActorDELTA, which is a second, separate copy of the art (review
  // 2026-08-04). The scene-token loop below fixes what the CANVAS draws;
  // without the delta pass the token's SHEET portrait — and any item created
  // directly on the token, which lives only in the delta — kept the old path,
  // rendering blank with no error. The base-actor sweep above cannot reach
  // these: a synthetic actor's update routes to the delta, not the world actor.
  //
  // Reading through `token.actor` is deliberately self-limiting: a delta that
  // does NOT override a field shows the base actor's value, which the loops
  // above already migrated — movedArt() returns null on it and nothing is
  // written, so no needless override is minted. Only a genuinely stale
  // delta-held path matches. Same pattern as migrateIconsToSvg's token pass.
  for (const scene of game.scenes) {
    const tokens = scene.tokens
      .filter((t) => movedArt(t.texture?.src))
      .map((t) => ({ _id: t.id, "texture.src": movedArt(t.texture.src) }));
    if (tokens.length) { await scene.updateEmbeddedDocuments("Token", tokens); count += tokens.length; }

    for (const token of scene.tokens) {
      if (token.actorLink || !token.actor) continue;
      const img = movedArt(token.actor.img);
      if (img) { await token.actor.update({ img }); count++; }
      const owned = token.actor.items
        .filter((i) => movedArt(i.img))
        .map((i) => ({ _id: i.id, img: movedArt(i.img) }));
      if (owned.length) { await token.actor.updateEmbeddedDocuments("Item", owned); count += owned.length; }
    }
  }

  for (const table of game.tables) {
    const results = table.results
      .filter((r) => movedArt(r.img))
      .map((r) => ({ _id: r.id, img: movedArt(r.img) }));
    if (results.length) { await table.updateEmbeddedDocuments("TableResult", results); count += results.length; }
  }
  // A table's OWN icon too, which the pack pass below already read and this
  // one did not (review #34 finding 158): a Warden can pick it off a gallery.
  const tableUpdates = game.tables.filter((t) => movedArt(t.img)).map((t) => ({ _id: t.id, img: movedArt(t.img) }));
  if (tableUpdates.length) { await RollTable.updateDocuments(tableUpdates); count += tableUpdates.length; }

  // Macros snapshot an item's img on drag-to-hotbar (module/macros.js), the
  // same copy-at-creation rule as everything above.
  const macroUpdates = game.macros.filter((m) => movedArt(m.img)).map((m) => ({ _id: m.id, img: movedArt(m.img) }));
  if (macroUpdates.length) { await Macro.updateDocuments(macroUpdates); count += macroUpdates.length; }

  // WORLD compendium packs — a Warden's own curated compendia. Documents there
  // are exactly the copy-at-creation case, and unlike world documents nothing
  // ever re-migrates them; skipping them turns a curated monster pack into
  // blank art with no recovery, since the old files are gone from disk and a
  // second run has nothing left to match. System packs need no pass — they are
  // rebuilt from src/packs, whose paths were rewritten at the move.
  // A locked pack is unlocked for the write and restored, whatever happens.
  for (const pack of game.packs) {
    if (pack.metadata.packageType !== "world") continue;
    if (WHOLE_SOURCE_PACKS.includes(pack.documentName)) { count += await repointPackSources(pack); continue; }
    if (!["Actor", "Item", "RollTable", "Macro"].includes(pack.documentName)) continue;
    const docs = await pack.getDocuments();
    const stale = docs.some((d) =>
      movedArt(d.img) || movedArt(d.prototypeToken?.texture?.src)
      || d.items?.some((i) => movedArt(i.img)) || d.results?.some((r) => movedArt(r.img)));
    if (!stale) continue;
    const wasLocked = pack.locked;
    if (wasLocked) await pack.configure({ locked: false });
    try {
      // Top-level art in ONE batched write per pack — `updateDocuments` with
      // `{pack}` is how a compendium's documents are updated together, and
      // the world passes above batch the same way. This wrote one round trip
      // per document until review #18; latency only, the result is identical.
      const topLevel = [];
      for (const d of docs) {
        const u = {};
        if (movedArt(d.img)) u.img = movedArt(d.img);
        if (movedArt(d.prototypeToken?.texture?.src)) u["prototypeToken.texture.src"] = movedArt(d.prototypeToken.texture.src);
        if (Object.keys(u).length) topLevel.push({ _id: d.id, ...u });
      }
      if (topLevel.length) {
        await pack.documentClass.updateDocuments(topLevel, { pack: pack.collection });
        count += topLevel.length;
      }
      for (const d of docs) {
        const owned = (d.items ?? []).filter((i) => movedArt(i.img)).map((i) => ({ _id: i.id, img: movedArt(i.img) }));
        if (owned.length) { await d.updateEmbeddedDocuments("Item", owned); count += owned.length; }
        const results = (d.results ?? []).filter((r) => movedArt(r.img)).map((r) => ({ _id: r.id, img: movedArt(r.img) }));
        if (results.length) { await d.updateEmbeddedDocuments("TableResult", results); count += results.length; }
      }
    } finally {
      if (wasLocked) await pack.configure({ locked: true });
    }
  }

  if (count) console.log(`Air Bladder | repointed ${count} document(s) at the art/ gallery folders`);
  await game.settings.set(SETTINGS_NS, "art-migration-generation", ART_MIGRATION_GENERATION);
};

/**
 * Spellscrolls were generated as `type: "item"` named "Spellscroll — X" until they
 * became spellbooks with `system.scroll` ticked. Convert the old shape so there is
 * ONE representation of a scroll: otherwise a character's existing scrolls are
 * invisible to everything that now keys off the flag (the sheet's Scroll box, the
 * display prefix, the not-equippable rule), and a Warden looking at two scrolls
 * side by side would find only one of them editable as such.
 *
 * A document's `type` is immutable in Foundry, so this is a create-then-delete, not
 * an update — the trap the hireling merge hit. Create first, and delete only the
 * scrolls whose replacement came back, so a failure can never lose a scroll (a
 * refused create does not throw — review #34 finding 177); the transient duplicate
 * costs nothing, since a scroll is petty at both ends and no slot count moves.
 *
 * Carried across: the name (with the prefix stripped, since the inventory row adds
 * it back at display time), the spell text, cost, quantity, whether the use was
 * already spent, `sort` (so drag-ordered inventories keep their order), `folder`
 * and `ownership` (a world scroll stays where the Warden filed it and stays
 * visible to whoever could already see it) and ALL flags —
 * `flags.air-bladder.grantSource` is how a bond or question re-roll finds the
 * items it granted, so dropping it would orphan them.
 *
 * Idempotent: a converted scroll is no longer `type: "item"`, so a re-run matches
 * nothing.
 */
const STORED_SCROLL_PREFIXES = ["Spellscroll — ", "Spellscroll ("];

/** True for a pre-flag scroll. The name prefix is the only marker the old shape
 *  had — which is the defect being fixed, and it also catches a Warden's
 *  hand-built "Spellscroll — X" generic item, the only authoring path there was. */
const isLegacyScroll = (item) =>
  item.type === "item" && STORED_SCROLL_PREFIXES.some((p) => item.name?.startsWith(p));

/** "Spellscroll — Adhere" / "Spellscroll (Adhere)" -> "Adhere". */
const bareScrollName = (name) => {
  const s = String(name ?? "");
  for (const p of STORED_SCROLL_PREFIXES) {
    if (!s.startsWith(p)) continue;
    const rest = s.slice(p.length);
    return (p.endsWith("(") ? rest.replace(/\)\s*$/, "") : rest).trim();
  }
  return s;
};

const asFlaggedScroll = (old) => {
  const o = old.toObject();
  return {
    name: bareScrollName(o.name),
    type: "spellbook",
    img: o.img,                       // already the scroll art, or a Warden's own
    sort: o.sort ?? 0,
    // Where it LIVES and who may see it, both of which are on the Item schema
    // (common/documents/item.mjs:55,57) and were both being dropped. A world
    // scroll filed under "Scrolls" came back at the sidebar root — `sort` was
    // preserved, so it kept its position within a folder it was no longer in —
    // and a scroll a Warden had shared with one player came back at the pack
    // default. Embedded items ignore their own ownership (item.mjs:94) so this
    // is inert for a character's scrolls and load-bearing for world ones; both
    // are handled by the same `convert` below, so both must be carried.
    ...(o.folder ? { folder: o.folder } : {}),
    ...(o.ownership ? { ownership: o.ownership } : {}),
    flags: o.flags ?? {},
    system: {
      description: o.system?.description ?? "",
      cost: o.system?.cost ?? 0,
      quantity: o.system?.quantity ?? 1,
      scroll: true,
      weightless: true,
      equipped: false,
      // A spent scroll stays spent. `max` is pinned at 1 by the invariant anyway.
      uses: { value: Math.min(o.system?.uses?.value ?? 1, 1), max: 1 },
    },
  };
};

const migrateScrollsToSpellbooks = async () => {
  let count = 0;
  const ItemCls = getDocumentClass("Item");

  /** @param {Document|null} parent  the owning Actor, or null for world items */
  const convert = async (parent, items) => {
    const legacy = items.filter(isLegacyScroll);
    if (!legacy.length) return;
    // ONLY A SCROLL WHOSE REPLACEMENT LANDED IS DELETED (review #34 finding
    // 177). Creating first protects only against a create that THROWS; core
    // skips a document a preCreateItem hook refuses, or one that fails
    // construction, and resolves a shorter array. Every legacy id used to be
    // deleted regardless. Each replacement gets a fresh id (keepId) — a batch
    // returns in no promised order — and maps back to the scroll it replaces.
    // A refused one stays in its old shape and is tried again next load.
    const copyOf = new Map();
    const payload = legacy.map((old) => {
      const data = asFlaggedScroll(old);
      data._id = foundry.utils.randomID();
      copyOf.set(data._id, old.id);
      return data;
    });
    let landed;
    if (parent) {
      // abNoStatusCard: this is a MIGRATION — without it, a world upgrading
      // through it would greet the Warden with one change-log card per actor
      // that ever owned a scroll.
      landed = await parent.createEmbeddedDocuments("Item", payload, { abNoStatusCard: true, keepId: true });
    } else {
      landed = await ItemCls.createDocuments(payload, { keepId: true });
    }
    const ids = (landed ?? []).map((d) => copyOf.get(d.id)).filter(Boolean);
    if (!ids.length) return;
    if (parent) await parent.deleteEmbeddedDocuments("Item", ids, { abNoStatusCard: true });
    else await ItemCls.deleteDocuments(ids);
    count += ids.length;
  };

  await convert(null, [...game.items]);
  for (const actor of game.actors) await convert(actor, [...actor.items]);

  // An unlinked token keeps its own copy of the actor's items in its delta, so the
  // world actor's inventory says nothing about it. Writing through the synthetic
  // `token.actor` updates that delta. Linked tokens are skipped — they ARE the
  // world actor already handled above, and converting twice would duplicate.
  //
  // SELECTED ON RAW SOURCE, before `token.actor` is read (review #36). This
  // sweep has no marker and runs on every Warden load, and `TokenDocument#actor`
  // BUILDS an unlinked token's ActorDelta and synthetic Actor the first time it
  // is read — core leaves them unbuilt until something needs them. Reading it
  // for every token cost a large world one Actor construction per unlinked
  // token per login. Nothing is lost by looking at the delta alone: a scroll
  // the token merely inherits was converted on its base actor one line up, so
  // only a scroll the delta itself holds is left, and a delta's item entry is
  // a whole item record — `isLegacyScroll` reads just its `type` and `name`.
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink) continue;
      if (!(token._source.delta?.items ?? []).some(isLegacyScroll)) continue;
      if (!token.actor) continue;
      await convert(token.actor, [...token.actor.items]);
    }
  }

  if (count) console.log(`Air Bladder | converted ${count} spellscroll(s) to flagged spellbooks`);
};


/**
 * Persist `system.role` on every npc-typed world actor, whatever it currently
 * derives to. ONE migration doing what two used to attempt: it stamps the role
 * on pre-roles documents (which store `forHire`/`inanimate` and no role at all).
 * Until 2026-08-20 it ALSO folded `role: "hireling"` into `npc`, because a
 * `migrateData` shim substituted that on every read; the split re-admitted
 * `hireling` to NPC_ROLES, deleted the shim, and `migrateHirelingSplit` writes
 * "hireling" back onto the people it covers — so this pass stamps whatever the
 * document derives to and converts nothing (review #18 caught this paragraph
 * still describing the fold).
 *
 * **It selects on NOTHING, and that is the entire design.** Both states it fixes
 * are invisible from a running client:
 *
 *   - `migrateData` rewrites `_source` during construction (the mount→companion
 *     shim still does), so a stored legacy value and its replacement read
 *     identically — the hireling→npc shim did exactly this until the split.
 *   - `cleanData` PRUNES unknown keys out of `_source`
 *     (`common/data/fields.mjs` `#cleanKeys`), so a legacy `inanimate` sitting in
 *     the database is not there to be found either.
 *
 * That second one killed its predecessor. `migrateNpcRoles` selected on
 * `"inanimate" in _source.system` and therefore matched **nothing, ever** — it
 * ran to completion, logged nothing, and set its marker, while the key it was
 * looking for sat in the database untouched. Nobody could see it, because the
 * probe that covered it read `_source` too and read the same pruned object. It
 * only surfaced once the migration probe started planting state through the raw
 * socket and reading the raw server record back. A selection is only as good as
 * the view it selects through; this one has no selection to be wrong.
 *
 * Blind is affordable because of what `{diff: false}` does, measured against
 * 14.365 rather than assumed:
 *
 *   - It skips the empty-diff `continue` in `client/data/client-backend.mjs:262`,
 *     so the key is TRANSMITTED even though the client can see no change. A
 *     value diverged in memory (updateSource) and then written this way lands on
 *     the server and survives a reload — which is precisely this migration's
 *     shape, and it was confirmed that way before this was written.
 *   - The server still answers with a real diff, so a document that already held
 *     the same role is echoed back as `{_id}` alone: no write, no `modifiedTime`
 *     bump. Re-stamping every npc costs nothing on the ones that did not need it.
 *
 * Only `role`. `forHire` is deliberately NOT written: its schema initial is
 * `true`, which is exactly what the shim gives a converted hireling, so storing
 * it would touch every npc, mount, transport, container and monster in the world
 * to record a value they already read. The one case that needs it stored — a
 * Warden unticking the box — writes itself through the sheet. A retired
 * `inanimate` is likewise left where it lies: with `role` now stored beside it,
 * `migrateData`'s guard never looks at it again, so it is inert.
 *
 * Gated on a marker, not on state — role is a pick-list, so any state test would
 * re-stamp whatever the Warden changed away from (untick, reload, it is back).
 * The marker is set even when nothing matched, and only after the writes land:
 * a throw leaves it unset so a failed migration is retried rather than recorded
 * as done.
 *
 * World actors only, like every sibling phase. An unlinked token's delta stores
 * DIFFERENCES from its base actor, so flipping the base is enough — no
 * scene-token walk (see the spellscroll migration above for the shape that DOES
 * need one). Compendium documents are read through the same shim.
 */
const migrateNpcRoles = async () => {
  if (game.settings.get(SETTINGS_NS, "roles-restamped")) return;
  const updates = game.actors
    .filter((a) => ["npc", "hireling"].includes(a.type))
    .map((a) => ({ _id: a.id, "system.role": a.system.role }));
  if (updates.length) {
    await Actor.updateDocuments(updates, { diff: false });   // one batch, so it can't half-finish
    console.log(`Air Bladder | stamped role on ${updates.length} npc(s)`);
  }
  await game.settings.set(SETTINGS_NS, "roles-restamped", true);
};

/**
 * The NPC/Hireling split (2026-08-20): every person stored as `role: "npc"`
 * becomes `role: "hireling"`, because that is what `npc` MEANT until this
 * release — a Career, a For Hire box and a Day Rate — and the key is being
 * reused for the new NPC role, which has none of those.
 *
 * User ruling: EVERY one of them, not a split on `forHire`. The 2026-08-01
 * collapse demoted the hireling role to that boolean precisely so the
 * distinction survived, so `forHire ? hireling : npc` was available and was
 * deliberately not taken — a person made BEFORE that date had `forHire`
 * deleted by the 2026-07-31 migration and reads the schema initial `true`, so
 * the signal is exact only for the last three weeks of documents. Converting
 * everything means nothing on any sheet disappears and no Warden is handed an
 * NPC they did not ask for; they re-role the handful that should be.
 *
 * THIS ONE SELECTS, AND ITS SIBLINGS CANNOT. `migrateNpcRoles` and
 * `migrateMountToCompanion` are blind restamps because `migrateData` rewrites
 * their source value at initialization, so a stored "hireling" or "mount" is
 * unobservable from a client and a filter on it matches nothing, ever. Nothing
 * rewrites a stored "npc", so `_source.system.role` reads it honestly here.
 *
 * And selecting is not a nicety, it is the whole safety property: after this
 * runs, a genuine NEW npc stores exactly the value this converts. A blind
 * restamp would turn every real NPC in the world into a hireling on the second
 * pass. The marker is what stops there being a second pass, and it is set only
 * after the world's writes land, so a failed run retries rather than recording
 * itself done. A world pack that fails retries on its own, recorded in
 * `hireling-split-pending`, and every retry is limited to documents created
 * before the first attempt began (review #34 finding 3).
 *
 * DELTAS NEED THEIR OWN WALK, for the same reason the selection works. Both
 * siblings argue that unlinked-token deltas need no pass "because they store
 * differences from a base this flips" — true only while `migrateData` does the
 * flipping. It does not here, so a delta that explicitly stores `role: "npc"`
 * would keep it and the token would come back a new-style NPC while its world
 * actor is a hireling.
 *
 * WORLD COMPENDIA TOO. A Warden's own NPC pack is not in `game.actors`, and an
 * unswept one imports as the new NPC role for the rest of the world's life —
 * with the day rate still stored and no longer shown. Only world-scoped packs:
 * the system's own ship no `role: "npc"` document at all (205 monster, 11
 * companion, 4 transport, 2 container — checked), and a module's pack is not
 * ours to write.
 */
const migrateHirelingSplit = async () => {
  const done = game.settings.get(SETTINGS_NS, "hireling-split");
  const pending = foundry.utils.deepClone(game.settings.get(SETTINGS_NS, "hireling-split-pending") ?? {});
  if (done && !pending.packs?.length) return;

  // THE FIRST ATTEMPT'S START, in the server's clock, kept until the split is
  // wholly done (review #34 finding 3). A retry used to re-run every selection
  // from the top. Since the split, a genuine NPC stores exactly the
  // `role: "npc"` it selects on, so an NPC the Warden made between a failed
  // first attempt and the retry was converted into a hireling. Every selection
  // below asks `createdBefore` too, so a retry reaches only what existed when
  // the split first ran. A document with no stamp (packed before Foundry kept
  // one) counts as old.
  //
  // THE LIMIT, STATED (review #34 finding 234, ruled 2026-11-01). Only THIS
  // code writes `started`. A world whose split had been failing under
  // 0.1.18–0.1.25 holds the marker false and no start at all (the setting did
  // not exist), so its first load of this code records THAT load as the
  // start, and every NPC the Warden made since the old first attempt is
  // converted into a hireling, once. Nothing the world holds dates that
  // attempt reliably — an existing hireling, the 0.1.18 date and the NPC-only
  // fields each misjudge some world — so it is said here rather than guessed,
  // and dev:role-migration pins it. A world whose split succeeded, or whose
  // first attempt is made by this code, is not reached by it.
  //
  // ON THE CLOCK THAT STAMPED THE DOCUMENTS. This read `game.time.serverTime`,
  // which despite its name is the server's UPTIME in ms (the server's
  // `Activity#serverTime` is `Date.now()` minus the world's launch,
  // dist/components/activity.mjs), so beside an epoch `createdTime` it read as
  // the first hour of 1970: no stamped document was ever "created before", and
  // the split's first run converted nothing (finding 234's pin caught it; the
  // finding-3 legs plant their own start and never ran this line). Nor the
  // client's `Date.now()`, which is not the server's clock. The server's own
  // stamp of a write is: record an unfinished start, and take the Setting's
  // `_stats.modifiedTime`. A load that dies between the two writes leaves the
  // placeholder, which is not finite, so the next load re-takes it — and an
  // unchanged placeholder is no write at all, which keeps the dead load's
  // stamp: the first attempt's, as it should be.
  if (!Number.isFinite(pending.started)) {
    const marked = await game.settings.set(SETTINGS_NS, "hireling-split-pending",
      { ...pending, started: "unset" }, { document: true });
    const stamp = marked?._stats?.modifiedTime;
    pending.started = Number.isFinite(stamp) ? stamp : Date.now();
    await game.settings.set(SETTINGS_NS, "hireling-split-pending", pending);
  }
  const createdBefore = (doc) => {
    const t = doc?._source?._stats?.createdTime;
    return !Number.isFinite(t) || t <= pending.started;
  };
  let count = 0;

  // `_source`, never the prepared value: the prepared one has already been
  // through migrateData and the schema, and the question here is what the
  // DATABASE holds.
  const storedNpc = (doc) => doc?._source?.system?.role === "npc";

  if (!done) {
    const updates = game.actors
      .filter((a) => ["npc", "hireling"].includes(a.type) && storedNpc(a) && createdBefore(a))
      .map((a) => ({ _id: a.id, "system.role": "hireling" }));
    if (updates.length) {
      await Actor.updateDocuments(updates, { diff: false });   // one batch, so it can't half-finish
      count += updates.length;
    }

    // Unlinked tokens: writing through the synthetic `token.actor` updates the
    // delta. Linked tokens ARE the world actor already handled above. A delta
    // carries no creation stamp of its own, so it is read through its BASE
    // actor's.
    for (const scene of game.scenes) {
      for (const token of scene.tokens) {
        if (token.actorLink || !token.actor) continue;
        if (!storedNpc(token.delta) || !createdBefore(token.baseActor)) continue;
        await token.actor.update({ "system.role": "hireling" }, { diff: false });
        count += 1;
      }
    }

    // THE MARKER, as soon as the world's own documents land (review #34
    // finding 3). It used to wait for every pack too, so one pack that failed
    // re-ran the WORLD selection on every later load. What is left after this
    // line is per pack, and retries per pack.
    await game.settings.set(SETTINGS_NS, "hireling-split", true);
  }

  // World compendia. Unlocked around the write and locked back exactly as it
  // was found — a Warden who keeps their NPC pack locked must not discover it
  // unlocked afterwards. ONE batched write per pack (review #17), the same
  // rule the world-actor batch above follows: the per-document loop this
  // replaces was a server round trip per NPC and could throw midway, leaving
  // a pack half-converted. Each pack still fails independently — one bad pack
  // must not cost the others their conversion. On a retry only the packs
  // that failed are visited.
  const retryOnly = done ? new Set(pending.packs) : null;
  const failed = [];
  for (const pack of game.packs) {
    if (pack.metadata.packageType !== "world" || pack.metadata.type !== "Actor") continue;
    if (retryOnly && !retryOnly.has(pack.collection)) continue;
    try {
      const docs = await pack.getDocuments();
      const stale = docs.filter((d) => ["npc", "hireling"].includes(d.type) && storedNpc(d) && createdBefore(d));
      if (!stale.length) continue;
      const wasLocked = pack.locked;
      try {
        if (wasLocked) await pack.configure({ locked: false });
        await getDocumentClass("Actor").updateDocuments(
          stale.map((d) => ({ _id: d.id, "system.role": "hireling" })),
          { pack: pack.collection, diff: false });
        count += stale.length;
      } finally {
        if (wasLocked) await pack.configure({ locked: true });
      }
    } catch (err) {
      failed.push(pack.collection);
      console.warn(`Air Bladder | could not split roles in world pack "${pack.metadata.label}":`, err);
    }
  }

  if (count) console.log(`Air Bladder | npc -> hireling on ${count} document(s)`);
  // A failed pack is recorded BY ID, with the start it is still judged
  // against, and retried alone on the next GM load. A pack deleted in the
  // meantime simply is not found again, and drops off the list.
  if (failed.length) {
    console.warn(`Air Bladder | hireling split incomplete in ${failed.length} world pack(s) — they retry on the next GM load`);
    await game.settings.set(SETTINGS_NS, "hireling-split-pending", { ...pending, packs: failed });
    return;
  }
  await game.settings.set(SETTINGS_NS, "hireling-split-pending", {});
};

/**
 * Restamp `role: "mount"` as `"companion"` (2026-08-08 — the role evolved; see
 * NPC_ROLES). The hireling retirement's exact machinery, reused rather than
 * rewritten: reading an actor routes the stored value through `migrateData`
 * (which already answers "companion"), so writing the READ value back with
 * `diff: false` is the whole restamp, and unlinked-token deltas need no walk
 * because they store differences from a base this flips.
 *
 * BLIND, like its sibling above, and the reason bears repeating because the
 * first draft of this function got it wrong: a stored "mount" is UNOBSERVABLE
 * from a client — migrateData rewrites the source object at initialization, so
 * `_source.system.role` already reads "companion" on every document the
 * database still holds as "mount". A filter on the stored value matches
 * nothing, ever, and the migration it guards stamps nothing while reporting
 * itself done. So: every npc, no test.
 *
 * Its own marker, not `roles-restamped` — that one is long true in every
 * existing world. Set even when nothing matched, and only after the writes
 * land, so a failed run retries instead of recording itself done.
 */
const migrateMountToCompanion = async () => {
  if (game.settings.get(SETTINGS_NS, "companion-restamped")) return;
  const updates = game.actors
    .filter((a) => ["npc", "hireling"].includes(a.type))
    .map((a) => ({ _id: a.id, "system.role": a.system.role }));
  if (updates.length) {
    await Actor.updateDocuments(updates, { diff: false });
    console.log(`Air Bladder | role restamped on ${updates.length} npc(s) (mount -> companion)`);
  }
  await game.settings.set(SETTINGS_NS, "companion-restamped", true);
};

/**
 * Give every Grimoire an identity and every bound page its book's name
 * (issue #17, fsmalecho 2026-08-16).
 *
 * Before this, `bound` was a boolean and nothing recorded WHICH book a page was
 * in. That is the whole question on a character — the one-book wall means there
 * is only one answer — and unanswerable on a pile, so dragging one of two books
 * out of a crate took every page in it. The code now matches pages to books by
 * `boundTo`/`grimoireKey`; this stamps what already exists.
 *
 * Two cases, and the split is the point:
 *
 *   - **One book on the actor** — every unkeyed page is that book's, by
 *     construction. That is the whole of a character (the one-book wall) and
 *     of most piles, and no ordering is consulted: a page transmuted from a
 *     scroll the character already carried can sit anywhere in the inventory.
 *   - **Two or more** — the data does not say, so NOTHING is matched and the
 *     actor is named in the log. A first draft assigned each page to the
 *     nearest preceding book in the actor's item order, reasoning that the only
 *     route that puts pages on a multi-book actor is the travel bundle, which
 *     creates the book and then its pages. `dev:grimoire` refuted it flat:
 *     an embedded collection does NOT come back in creation order after a
 *     reload (a page planted first came back between two planted later), so the
 *     rule filed pages under whichever book the read order happened to reach —
 *     a guess wearing the clothes of evidence, and permanent once written.
 *     Left alone, those pages stay put when a book moves, which a Warden can
 *     see and undo.
 *
 * World items and unlinked-token deltas are covered too — a Grimoire in the
 * Items directory gets its key here rather than at first use.
 *
 * Marker-gated (`grimoire-keys-stamped`), set only after the writes land so a
 * failed run retries rather than recording itself done.
 */
const migrateGrimoirePages = async () => {
  if (game.settings.get(SETTINGS_NS, "grimoire-keys-stamped")) return;
  let books = 0;
  let pages = 0;
  const unresolved = [];

  /** @param {Document|null} parent  the owning Actor, or null for world items */
  const stamp = async (parent, items) => {
    const updates = [];
    const shelf = items.filter((i) => i.type === "item" && i.system?.grimoire);
    if (!shelf.length) return;
    // Key the books first: a page's assignment below reads the key back off the
    // pending update, not off the document, which has not been written yet.
    const keyOf = new Map();
    for (const b of shelf) {
      const key = b.system.grimoireKey || foundry.utils.randomID();
      keyOf.set(b.id, key);
      if (!b.system.grimoireKey) {
        updates.push({ _id: b.id, "system.grimoireKey": key });
        books++;
      }
    }
    // Pages are matched to books only INSIDE AN INVENTORY, and only where the
    // inventory holds ONE book. The Items directory is not an inventory: a
    // loose book and a loose page sitting in the sidebar are not a library, so
    // "there is only one book here" says nothing about them. World books still
    // get their key above — that half is unconditional.
    const sole = parent && shelf.length === 1 ? keyOf.get(shelf[0].id) : null;
    const loose = parent
      ? items.filter((i) => i.type === "spellbook" && i.system.bound && !i.system.boundTo)
      : [];
    for (const i of loose) {
      if (!sole) continue;
      updates.push({ _id: i.id, "system.boundTo": sole });
      pages++;
    }
    if (!sole && loose.length) unresolved.push(`${parent.name} (${loose.length})`);
    if (!updates.length) return;
    // abNoStatusCard: a migration must not greet the Warden with a change-log
    // card per book it touched (the spellscroll migration's precedent).
    if (parent) await parent.updateEmbeddedDocuments("Item", updates, { abNoStatusCard: true });
    else await getDocumentClass("Item").updateDocuments(updates, { abNoStatusCard: true });
  };

  await stamp(null, [...game.items]);
  for (const actor of game.actors) await stamp(actor, [...actor.items]);
  // An unlinked token carries its own item copies in its delta; the world
  // actor's inventory says nothing about them. Linked tokens ARE the world
  // actor already handled above.
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink || !token.actor) continue;
      await stamp(token.actor, [...token.actor.items]);
    }
  }

  if (books || pages) {
    console.log(`Air Bladder | grimoire keys: ${books} book(s) stamped, ${pages} page(s) matched to theirs`);
  }
  if (unresolved.length) {
    console.warn(`Air Bladder | bound pages sitting with SEVERAL Grimoires, where nothing in the`
      + ` data says which book each belongs to: ${unresolved.join(", ")}. They are left as they`
      + ` are — they stay put when a book moves, rather than travelling with the wrong one. Move`
      + ` the books out one at a time: the last book on the shelf takes what is left.`);
  }
  await game.settings.set(SETTINGS_NS, "grimoire-keys-stamped", true);
};

/**
 * Tick `system.shield` on existing copies of the shipped shields (2026-11-20,
 * the "Hold shield" switch; the user's pick: "matched once by name").
 *
 * A copy made before the field existed stores nothing, so it reads false and
 * the character holding it would get no switch. Two signals mark a copy, and
 * either is enough: its stored ENGLISH name is exactly one of the three
 * shipped names (stored names are English; the content overlay is display-
 * only), or its `_stats.compendiumSource` is one of the three pack documents
 * — which also catches a copy the Warden has renamed. Exact names, never a
 * substring: "Shield Spikes" is not a shield. Armor type only, so the GLOG
 * "Shield" spellbook is never touched.
 *
 * World items, every actor's items, unlinked-token deltas and WORLD
 * compendiums (`stampWorldPacks`, review #35: a copy kept in a Warden's own
 * pack was missed, then the marker closed for good). Marker-gated
 * (`shield-flag-stamped`), set only after the writes land, so a shield a
 * Warden unticks afterwards stays unticked.
 *
 * EXPORTED for dev:shield, which runs it in-page with its marker shadowed.
 */
const SHIPPED_SHIELD_NAMES = new Set(["Shield", "Hacked Shield", "Steadymade Buckler"]);
const SHIPPED_SHIELD_SOURCES = new Set([
  "Compendium.air-bladder.armor.Item.7r2YpGYPQI2SarO3",
  "Compendium.air-bladder.background-items.Item.CBziqgsnPhtbysXq",
  "Compendium.air-bladder.background-items.Item.3QHTT61bXqb2dAeB",
]);
/**
 * The world-compendium leg of a one-off item stamp (review #35). `pick` turns
 * a list of items into the updates they need ([] when none). A WORLD Item
 * pack's documents are written in one batch; a world Actor pack's actors have
 * their embedded items written. System packs are left alone: shipped content
 * is replaced on update and is not the world's to rewrite. A locked pack is
 * unlocked for the write and locked again; a pack that fails is skipped with
 * a console warning, so one bad pack does not cost the others theirs.
 * @param {(items: Item[]) => Object[]} pick
 * @param {String} label   for the warning
 * @returns {Promise<Number>} how many items were written
 */
const stampWorldPacks = async (pick, label) => {
  let count = 0;
  for (const pack of game.packs) {
    const type = pack.metadata.type;
    if (pack.metadata.packageType !== "world" || (type !== "Item" && type !== "Actor")) continue;
    try {
      const docs = await pack.getDocuments();
      const writes = type === "Item"
        ? [{ parent: null, updates: pick(docs) }]
        : docs.map((a) => ({ parent: a, updates: pick([...a.items]) }));
      const todo = writes.filter((w) => w.updates.length);
      if (!todo.length) continue;
      const wasLocked = pack.locked;
      if (wasLocked) await pack.configure({ locked: false });
      try {
        for (const { parent, updates } of todo) {
          if (parent) await parent.updateEmbeddedDocuments("Item", updates, { abNoStatusCard: true });
          else await getDocumentClass("Item").updateDocuments(updates, { pack: pack.collection, abNoStatusCard: true });
          count += updates.length;
        }
      } finally {
        if (wasLocked) await pack.configure({ locked: true });
      }
    } catch (err) {
      console.warn(`Air Bladder | ${label}: could not stamp world pack "${pack.metadata.label}":`, err);
    }
  }
  return count;
};

export const migrateShieldFlags = async () => {
  if (game.settings.get(SETTINGS_NS, "shield-flag-stamped")) return;
  let count = 0;
  const isShippedShield = (i) => i.type === "armor" && i._source.system?.shield !== true
    && (SHIPPED_SHIELD_NAMES.has(i._source.name) || SHIPPED_SHIELD_SOURCES.has(i._stats?.compendiumSource));

  const pick = (items) => items.filter(isShippedShield).map((i) => ({ _id: i.id, "system.shield": true }));
  /** @param {Document|null} parent  the owning Actor, or null for world items */
  const stamp = async (parent, items) => {
    const updates = pick(items);
    if (!updates.length) return;
    // abNoStatusCard: a migration must not post a change-log card per shield.
    if (parent) await parent.updateEmbeddedDocuments("Item", updates, { abNoStatusCard: true });
    else await getDocumentClass("Item").updateDocuments(updates, { abNoStatusCard: true });
    count += updates.length;
  };

  await stamp(null, [...game.items]);
  for (const actor of game.actors) await stamp(actor, [...actor.items]);
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink || !token.actor) continue;
      await stamp(token.actor, [...token.actor.items]);
    }
  }
  count += await stampWorldPacks(pick, "shield flags");
  if (count) console.log(`Air Bladder | shield flags: ${count} shield(s) ticked`);
  await game.settings.set(SETTINGS_NS, "shield-flag-stamped", true);
};

/**
 * Unbulk the Gnarled Staff ONCE (2026-11-20, the weapon data review, user
 * ask). Foundling grants "a Gnarled Staff (d8)" with no "bulky", but the pack
 * shipped it Bulky; the pack is corrected, and this fixes the copies already
 * made from it. migrateShieldFlags' shape: a copy is a WEAPON whose stored
 * English name is exactly "Gnarled Staff", or whose `_stats.compendiumSource`
 * is the pack's staff (a renamed copy); world items, every actor's items,
 * unlinked-token deltas and world compendiums (`stampWorldPacks`, review
 * #35). Marker-gated (`gnarled-staff-unbulked`), set after
 * the writes land, so a staff a Warden ticks Bulky again stays Bulky.
 *
 * EXPORTED for dev:shield, which runs it in-page with its marker shadowed —
 * never a real marker write. Importing cairn.js from the page returns this
 * already-loaded module; it does not run it again.
 */
const GNARLED_STAFF_SOURCE = "Compendium.air-bladder.background-items.Item.TSn8DasTWv7D9gWy";
export const migrateGnarledStaff = async () => {
  if (game.settings.get(SETTINGS_NS, "gnarled-staff-unbulked")) return;
  let count = 0;
  const isBulkyStaff = (i) => i.type === "weapon" && i._source.system?.bulky === true
    && (i._source.name === "Gnarled Staff" || i._stats?.compendiumSource === GNARLED_STAFF_SOURCE);

  const pick = (items) => items.filter(isBulkyStaff).map((i) => ({ _id: i.id, "system.bulky": false }));
  /** @param {Document|null} parent  the owning Actor, or null for world items */
  const unbulk = async (parent, items) => {
    const updates = pick(items);
    if (!updates.length) return;
    if (parent) await parent.updateEmbeddedDocuments("Item", updates, { abNoStatusCard: true });
    else await getDocumentClass("Item").updateDocuments(updates, { abNoStatusCard: true });
    count += updates.length;
  };

  await unbulk(null, [...game.items]);
  for (const actor of game.actors) await unbulk(actor, [...actor.items]);
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink || !token.actor) continue;
      await unbulk(token.actor, [...token.actor.items]);
    }
  }
  count += await stampWorldPacks(pick, "Gnarled Staff");
  if (count) console.log(`Air Bladder | Gnarled Staff: ${count} copy(ies) no longer Bulky`);
  await game.settings.set(SETTINGS_NS, "gnarled-staff-unbulked", true);
};

/**
 * Take the grant bullets back off every character that has them (user ruling
 * 2026-08-16: "I want this gone").
 *
 * Generation used to write one line onto a character's Background & Notes for
 * each thing a background, question or bond granted them — "Companion: Raven
 * [Question] — A Raven Familiar…" — and keep a LEDGER of exactly what it wrote
 * in `flags.air-bladder.grantNotes` so a deleted beast could take its own line
 * away again. The feature is gone; the granted Actors are NOT, and are not
 * touched here.
 *
 * The ledger is what makes the removal safe, and it is the only reason this can
 * be done at all. `notes` is an htmlField the PLAYER owns, so nothing here
 * recomputes what an earlier version of the code would have written and matches
 * on that — it deletes the exact string the ledger recorded. A player who has
 * since edited a line by hand simply keeps it, which is the right way round for
 * a field that is theirs.
 *
 * NO MARKER SETTING, unlike every migration above, and the difference is real:
 * those undo states a Warden can put BACK (a role, an ownership default), so a
 * state test would re-answer the question on every load. This one selects on the
 * flag, and once the flag is gone nothing in the system writes another — the
 * state cannot recur, so a state test is exact and free.
 *
 * WHICH IS ONLY TRUE IF THE MISS OUTLIVES THE FLAG (review #15). The first
 * version pushed the notes AND the flag deletion unconditionally, so a record
 * whose string did not match lost its bullet's only description in the same
 * write that failed to use it — leaving a bullet nothing could ever find again,
 * no marker to clear, no flag to select on, and a console line reporting
 * success. The accepted case above and the unrecoverable case were the same
 * case. So a record that missed is KEPT, and whatever is left over is NAMED —
 * the shape `migrateGrimoirePages` already uses for what it cannot resolve.
 *
 * KEEPING IT IN `grantNotes` HAD NO TERMINAL STATE (review #16). That fix left
 * the record where this migration SELECTS, and skipped the write entirely when
 * nothing matched — so a total miss met the identical state on the next load
 * and warned again, and again, for the life of the world. The warning's own
 * advice could not stop it either: deleting the line by hand is precisely what
 * makes a match impossible, which is the condition that keeps it coming.
 *
 * So the two jobs are split across two flags. `grantNotes` is what this selects
 * on and it ALWAYS goes, on the single load that reads it; the records that
 * missed move to `grantNotesUnmatched`, which nothing selects on and nothing
 * ever writes again. The description stays where a person can read it, the
 * state cannot recur, and the warning is said once. The notes field itself is
 * still touched only when a bullet actually left it, so an actor nothing
 * matched on is still byte-identical afterwards.
 */

/**
 * Strip the recorded bullets from one actor's notes.
 * @param {CairnActor} actor
 * @returns {{notes: string, unmatched: object[], removed: number}|null}
 *   null only when this actor carries no ledger at all. Anything else is
 *   written exactly once, including the actor NOTHING matched on: that one is
 *   both the most in need of naming and the one that used to be skipped, which
 *   is what left the warning with no way to ever stop.
 */
const grantNoteRemoval = (actor) => {
  const ledger = actor.getFlag("air-bladder", "grantNotes");
  if (!Array.isArray(ledger) || !ledger.length) return null;
  const before = String(actor.system.notes ?? "");
  let notes = before;
  const unmatched = [];
  let removed = 0;
  for (const rec of ledger) {
    const body = String(rec?.html ?? "").trim();
    // A record with no html describes no bullet, so there is nothing to miss:
    // it is dropped rather than kept as permanent unfinished business.
    if (!body) continue;
    const bullet = `<li>${body}</li>`;
    if (!notes.includes(bullet)) { unmatched.push(rec); continue; }
    notes = notes.split(bullet).join("");
    removed += 1;
  }
  // A list left holding nothing goes with its last bullet; a list still
  // holding the player's own items stays exactly as they left it.
  notes = notes.split("<ul></ul>").join("").trim();
  return { notes, unmatched, removed };
};

/** The change to write for one removal. The ledger flag always goes with it. */
const grantNoteUpdate = ({ notes, unmatched, removed }) => ({
  // The notes are the PLAYER'S field. Touch them only when a bullet actually
  // left, so an actor nothing matched on comes through byte-identical rather
  // than merely unchanged-looking — the trim above would otherwise rewrite it.
  ...(removed ? { "system.notes": notes } : {}),
  // ForcedDeletion, not the legacy `-=key: null` spelling: the shipped client
  // marks that `@deprecated since v14 until v16` (common/data/fields.mjs), and
  // under this repo's own FAILURE trip-wire the warning THROWS — swallowed by
  // `phase`, so the migration would silently do nothing, forever, with no
  // marker to say it had tried. connections.js writes it this way already.
  //
  // UNCONDITIONAL, and the second flag is why that is safe now: the ledger is
  // the selector, so leaving it behind is what made a miss permanent business.
  "flags.air-bladder.grantNotes": new foundry.data.operators.ForcedDeletion(),
  // What missed, kept where nothing selects on it. Read by no code, ever — it
  // exists so the bullet on the sheet still has a description somewhere.
  ...(unmatched.length ? { "flags.air-bladder.grantNotesUnmatched": unmatched } : {}),
});

const removeGrantNotes = async () => {
  const updates = [];
  const leftovers = [];
  let removed = 0;

  // UNLINKED TOKENS FIRST, and the order is the whole of this pass. An unlinked
  // token keeps its own copy of the actor in its delta, and the world actor says
  // nothing about it — the same reason migrateGrimoirePages walks the scenes.
  // But a delta is a SPARSE overlay merged onto the base actor
  // (`common/documents/actor-delta.mjs`, applyDelta -> mergeObject over a plain
  // ObjectField), so a token that diverged only in its notes still reads its
  // LEDGER off the world actor. Clear the world actors first and that ledger is
  // gone before this loop looks: the synthetic actor reports no flag, the walk
  // skips it, and the bullet this walk exists for stays on the token for good.
  // Reversed, the flag is still there to select on and the batch below cleans
  // the base a beat later. These cannot ride that batch either way — a token
  // actor is addressed through its own document, not by `_id` in game.actors.
  let tokenActors = 0;
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink) continue;
      // Only a delta carrying its OWN notes needs this. A token that inherits
      // them is already covered by the batch below, and writing it here would
      // MINT an override that did not exist — pinning that token's notes away
      // from the actor they still follow, to say a thing the base actor is
      // about to say anyway.
      //
      // Asked of the token's RAW source first, before `token.actor` or
      // `token.delta` is read (review #36): either read BUILDS the token's
      // ActorDelta and synthetic Actor, which core leaves unbuilt until needed,
      // and this pass has no marker — it was building one per unlinked token in
      // the world on every Warden load to throw nearly all of them away here.
      if (token._source.delta?.system?.notes === undefined) continue;
      if (!token.actor) continue;
      if (token.delta?._source?.system?.notes === undefined) continue;
      const r = grantNoteRemoval(token.actor);
      if (!r) continue;
      removed += r.removed;
      if (r.unmatched.length) {
        leftovers.push(`${token.name} on ${scene.name} (${r.unmatched.length})`);
      }
      await token.actor.update(grantNoteUpdate(r), { abNoStatusCard: true });
      tokenActors += 1;
    }
  }

  for (const actor of game.actors) {
    const r = grantNoteRemoval(actor);
    if (!r) continue;
    removed += r.removed;
    if (r.unmatched.length) leftovers.push(`${actor.name} (${r.unmatched.length})`);
    updates.push({ _id: actor.id, ...grantNoteUpdate(r) });
  }
  if (updates.length) {
    // abNoStatusCard: a migration must not greet the Warden with a change-log
    // card per character it touched.
    await Actor.implementation.updateDocuments(updates, { abNoStatusCard: true });
  }

  const touched = updates.length + tokenActors;
  if (touched) {
    console.log(`Air Bladder | removed ${removed} grant note(s) from ${touched} character(s)`);
  }
  // NAMED, never a bare count: the bullet is still on the sheet and this is the
  // only way anyone finds out. Said ONCE — the ledger it selects on has just
  // gone, so there is no load after this one that can say it again.
  if (leftovers.length) {
    console.warn(`Air Bladder | grant notes whose recorded line no longer matches what is on the `
      + `sheet, left exactly as they are: ${leftovers.join(", ")}. A line edited by hand is the `
      + `player's now — delete it on the sheet if it is not wanted. What generation originally `
      + `wrote is kept on each of them under flags.air-bladder.grantNotesUnmatched, because this `
      + `is the last time anything reports it.`);
  }
};

/**
 * Flatten the connection graph and normalize connection-driven ownership —
 * Phase B of the 2026-08-01 redesign, running after the role re-stamp above.
 *
 * The FLAT rule ("every `connectedTo` points at a character") shipped with
 * the code the day before this migration; the data a world accumulated under
 * Round 2 can still say PC → hireling → sack. For each npc/hireling-typed
 * world actor with a link, walk UP from its immediate keeper with a seen-set:
 *
 *   - immediate keeper is a character           → already flat, keep it;
 *   - the chain ROOTS in a character            → re-point at that root — the
 *     sack a hireling carried belongs to the hireling's PC, which is what the
 *     table always meant by it;
 *   - npc root / dangling uuid / cycle          → clear the link and stamp
 *     `formerlyBelongedTo` with the immediate keeper's name when it still
 *     resolves — the same labelled-loot-pile shape every other break leaves.
 *
 * Ownership rides the same batch, because the shape needs the FINAL keeper
 * and only the flatten knows it (the reason this is ONE phase, ONE marker):
 * a connected non-monster takes the connected shape from its final keeper; an
 * unconnected non-monster whose STORED default is NONE is raised to LIMITED —
 * and never lowered from anything else, because a default the Warden raised
 * is a grant, and fighting the Warden's grants is exactly what the
 * transitions-only rule forbids. Monsters are untouched throughout.
 *
 * The CAP is deliberately NOT enforced here: a PC may come out of the flatten
 * keeping more than maxConnections(). The cap gates NEW connections only —
 * a migration never destroys data.
 *
 * World actors only, one batched update, marker set only after success, like
 * every sibling phase. Unlinked-token deltas inherit from their base actor;
 * no scene-token walk (see migrateNpcRoles' docblock for why not).
 */
const flattenConnections = async () => {
  if (game.settings.get(SETTINGS_NS, "connections-migrated")) return;
  const L = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  const ops = foundry.data.operators;
  const updates = [];
  for (const a of game.actors) {
    if (!["npc", "hireling"].includes(a.type)) continue;
    const u = { _id: a.id };
    let keeper = null;
    const link = a.system.connectedTo || "";
    if (link) {
      const immediate = worldActorByUuid(link);
      // Walk up until a character, a chain end, or a repeat. The seen-set is
      // what keeps a pre-existing A→B→A corruption from hanging the phase.
      let cur = immediate;
      const seen = new Set();
      while (cur && cur.type !== "character") {
        if (seen.has(cur.uuid)) { cur = null; break; }   // cycle → treat as rootless
        seen.add(cur.uuid);
        const up = cur.system?.connectedTo || "";
        cur = worldActorByUuid(up);
      }
      if (immediate?.type === "character") {
        keeper = immediate;
      } else if (cur?.type === "character") {
        keeper = cur;
        u["system.connectedTo"] = cur.uuid;
      } else {
        u["system.connectedTo"] = "";
        // The stored formerlyBelongedTo survives when the immediate keeper is
        // gone — a dangling uuid preserves nothing worth overwriting it with.
        if (immediate) u["system.formerlyBelongedTo"] = immediate.name;
      }
    }
    if (a.system.role !== "monster") {
      if (keeper) {
        u.ownership = ops.ForcedReplacement.create(connectedOwnershipShape(keeper));
      } else if ((a._source.ownership?.default ?? 0) === L.NONE) {
        u["ownership.default"] = L.LIMITED;
      }
    }
    if (Object.keys(u).length > 1) updates.push(u);
  }
  if (updates.length) {
    await Actor.updateDocuments(updates);                 // one batch, so it can't half-finish
    console.log(`Air Bladder | flattened/ownership-normalized ${updates.length} connected actor(s)`);
  }
  await game.settings.set(SETTINGS_NS, "connections-migrated", true);
};

// Two hooks used to tag every dialog world-wide with `.cairn-dialog` so
// css/cairn.css could give it the sheet's black-and-white chrome. f00e72c
// (2026-07-23) reverted dialogs to Foundry's own theme-aware look and deleted
// that CSS, but left these behind -- so they ran on every dialog any package
// opened, to add a class that styled nothing, under a comment claiming styles
// that no longer existed. Removed 2026-07-28. Dialogs are Foundry's surface now;
// if that is ever revisited, re-add BOTH hooks (AppV1 `renderDialog` and V2
// `renderDialogV2`) alongside the CSS, not one without the other.

// "Spellscroll" in core's Create Item type list, from a renderDialogV2 hook
// (`registerSpellscrollTypeOption` in item.js, where its reasons are written).
registerSpellscrollTypeOption();

/* `abHideHirelingType` stood here and is GONE (2026-08-02). It removed the
   retired `hireling` TYPE from core's Create Actor dialog by surgery on the
   rendered DOM — necessary while core's type-picker rendered at all, because a
   registered subtype is always offered and there is no manifest flag to hide
   one. `CairnActor.createDialog` (actor.js) replaces that dialog with the role
   SWITCHBOARD now, so core's picker never renders on the world path and there
   is no option to remove; the one fallback that still shows it (a compendium
   target) is restricted to real types, which excludes hireling structurally.
   The type itself stays registered and aliased to NpcData — ids are immutable
   — exactly as before. */

Hooks.on("renderActorDirectory", (app, html) => {
  // Core's own Create Actor button goes (2026-08-02, ruled: "unnecessary and
  // an invitation for trouble") — every creation path below carries a complete
  // workflow instead of core's bare type-picker. The folder "+" STAYS: it
  // routes through CairnActor.createDialog, which is the role switchboard now.
  // Removal runs per-render on THIS directory root, so the docked and
  // popped-out instances are both covered.
  html.querySelector(".directory-header .create-entry")?.remove();
  // The Warden's switch for the player-facing Generate PC button
  // (allow-player-generate, flipped live by its shipped macro). GM always
  // keeps the button — the OR is what makes "off" mean players only.
  const allowGen = game.user.isGM || game.settings.get(SETTINGS_NS, "allow-player-generate");
  // Remove any persisted injection BEFORE the branches below rebuild it. The
  // injected section is not a template part, so a re-render leaves it in the
  // DOM — which is exactly what the setting's onChange relies on this hook to
  // fix: without this line a flip re-rendered the directory and changed
  // nothing, because the "already injected?" tests underneath saw the stale
  // section and skipped. Rebuilding fresh each render also re-binds every
  // listener onto live nodes, so the dedupe tests below now only guard
  // against a double-fire WITHIN one render pass.
  html.querySelector("#cairn-character-gen-button")?.closest("header.character-generator")?.remove();
  if (game.user.can("ACTOR_CREATE")) {
    // Scope the "already injected?" test to THIS directory, not the document.
    // Foundry renders a second, independent ActorDirectory when the tab is
    // popped out, and a document-wide getElementById sees the docked one's
    // button and skips injection -- so the popped-out window had no Generate,
    // NPC or Import buttons at all. The id is duplicated across the two
    // windows by design; the class is what the click handlers below bind to.
    if (!html.querySelector("#cairn-character-gen-button")) {
      const section = document.createElement("header");
      section.classList.add("character-generator");
      section.classList.add("directory-header");
      const dirHeader = html.querySelector(".directory-header");
      dirHeader.parentNode.insertBefore(section, dirHeader);
      section.insertAdjacentHTML(
        "afterbegin",
        `
        <div class="header-actions action-buttons flexrow" id="cairn-character-gen-button">
          ${allowGen ? `<button class="create-character-generator-button"><i class="fas fa-dice-d6"></i>${game.i18n.localize(
          "CAIRN.CharacterGenerator"
        )}</button>` : ""}
          <button class="create-npc-button"><i class="fas fa-user-plus"></i>${game.i18n.localize(
          "CAIRN.CreateNpc"
        )}</button>
          <button class="create-hireling-button"><i class="fas fa-hand-holding-dollar"></i>${game.i18n.localize("CAIRN.CreateHireling")}</button>
          ${game.user.isGM ? `<button class="create-monster-button"><i class="fas fa-dragon"></i>${game.i18n.localize("CAIRN.CreateMonster")}</button>` : ""}
          <button class="create-mount-button"><i class="fas fa-horse"></i>${game.i18n.localize("CAIRN.CreateCompanion")}</button>
          <button class="create-transport-button"><i class="fas fa-cart-flatbed"></i>${game.i18n.localize("CAIRN.CreateTransport")}</button>
          <button class="create-container-button"><i class="fas fa-box-open"></i>${game.i18n.localize("CAIRN.CreateContainer")}</button>
          ${game.user.isGM ? `<button class="create-faction-button"><i class="fas fa-flag"></i>${game.i18n.localize("CAIRN.CreateFaction")}</button>` : ""}
          ${allowGen ? `<button class="import-kettlewright-button"><i class="fas fa-file-import"></i>${game.i18n.localize("CAIRN.KWImport.Button")}</button>` : ""}
        </div>
        `
      );
      // The two person roles get a button each (2026-08-20). Two buttons rather
      // than one that asks: a Warden knows which they are making before they
      // reach for the mouse.
      //
      // All four go through createActorInteractive, the same route the Create
      // Actor switchboard takes, so the creation dialog — roll one, or open an
      // empty sheet to fill in by hand — has one definition and the two routes
      // cannot drift. Every one of them is dismissible, and a dismiss creates
      // nothing. The monster's tier lives in that dialog too.
      for (const [cls, kind] of [
        ["create-character-generator-button", "character"],
        ["create-npc-button", "npc"],
        ["create-hireling-button", "hireling"],
        ["create-monster-button", "monster"], // Warden-only: monsters are the Warden's to mint
      ]) {
        section.querySelector(`.${cls}`)?.addEventListener("click", async () => {
          const actor = await createActorInteractive(kind);
          if (actor) actor.sheet.render(true);
        });
      }
      // The three thing roles share one name+Type workflow
      // (CairnActor.createThing): pre-filtered kinds plus Other, minting an
      // unconnected npc of that role. ACTOR_CREATE-gated like Create NPC —
      // players who may create actors may create the things they own.
      for (const [cls, role] of [
        ["create-container-button", "container"],
        ["create-mount-button", "companion"],
        ["create-transport-button", "transport"],
      ]) {
        section.querySelector(`.${cls}`)?.addEventListener("click", async () => {
          const actor = await CairnActor.createThing(role);
          if (actor) actor.sheet.render(true);
        });
      }
      // Warden-only: a faction dossier (a JournalEntry — a faction is campaign
      // machinery, not an Actor). It ASKS FIRST like the four above (2026-09-12,
      // user ask), and its dialog is where the parts are picked when the box
      // is cleared, since a journal has no sheet to carry pickers. Nothing is
      // ever overwritten; a dismiss creates nothing.
      section
        .querySelector(".create-faction-button")
        ?.addEventListener("click", async () => {
          const entry = await createFactionInteractive();
          if (entry) entry.sheet.render(true);
        });
      // Import a Kettlewright character export into a new Actor. GM-only
      // until 2026-09-01; now it rides allow-player-generate like Generate PC
      // — a player HERE holds ACTOR_CREATE, so the import runs directly on
      // their client and returns the actor to open.
      section
        .querySelector(".import-kettlewright-button")
        ?.addEventListener("click", async () => {
          const actor = await importKettlewrightCharacter();
          if (actor) actor.sheet.render(true);
        });
    }
  } else if (allowGen && !html.querySelector("#cairn-character-gen-button")) {
    // A player with no ACTOR_CREATE at all still gets Generate PC — the one
    // creation the game owes every player. Their client cannot create an
    // Actor (a server wall, not a UI gate), so the click asks the active
    // Warden's client to run the same generator and stamp them OWNER — the
    // generatePC relay above, the grantActors shape. Same section id as the
    // full row: it is the injected-already test, and the two variants are
    // mutually exclusive per user. Since 2026-09-01 the row carries Import
    // from Kettlewright too (importKettlewrightCharacter relays for a player
    // without ACTOR_CREATE — the importKW broker above); both buttons ride
    // the Warden's allow-player-generate switch, which gates the whole
    // section — off, this player's directory simply has no generator row.
    const section = document.createElement("header");
    section.classList.add("character-generator");
    section.classList.add("directory-header");
    const dirHeader = html.querySelector(".directory-header");
    dirHeader.parentNode.insertBefore(section, dirHeader);
    section.insertAdjacentHTML(
      "afterbegin",
      `
      <div class="header-actions action-buttons flexrow" id="cairn-character-gen-button">
        <button class="create-character-generator-button"><i class="fas fa-dice-d6"></i>${game.i18n.localize(
        "CAIRN.CharacterGenerator"
      )}</button>
        <button class="import-kettlewright-button"><i class="fas fa-file-import"></i>${game.i18n.localize("CAIRN.KWImport.Button")}</button>
      </div>
      `
    );
    section
      .querySelector(".create-character-generator-button")
      .addEventListener("click", () => requestPcGeneration());
    // No sheet render here: the relay path returns null and the kwImported
    // answer handler opens the sheet when the document lands.
    section
      .querySelector(".import-kettlewright-button")
      .addEventListener("click", () => importKettlewrightCharacter());
    // The OFFER tells the relay's truth: both buttons need an active Warden's
    // client to answer, and rendering them live while none is online sells a
    // click that can only refuse. Marketplace rule — the greying is the
    // affordance, the refusal is the enforcement: the click-time guards in
    // requestPcGeneration and importKettlewrightCharacter stay, for the
    // rendered-then-the-Warden-drops race. A bare KEY in data-tooltip (core's
    // TooltipManager localizes it at hover, and disabled controls still get
    // pointerenter); the userConnected hook below re-renders this row the
    // moment the answer changes, so the greying is live, not a snapshot.
    if (!game.users.activeGM) {
      for (const b of section.querySelectorAll("button")) {
        b.disabled = true;
        b.dataset.tooltip = "CAIRN.WardenRequired";
      }
    }
  }
  const actors = html.querySelectorAll('.actor');
  actors.forEach((a) => {
    const aid = a.dataset.entryId;
    const actor = game.actors.get(aid);
    if (!actor) return;
    // Container/transport art (packs, mounts, vehicles) is Foundry's colour core
    // icons; the sheet shows it grayscale to match the black-and-white look, so
    // the directory thumbnail must match — the same actor should not read colour
    // in the list and grey on its sheet.
    //
    // ROLE, not type. This test read `type == "container"` until 2026-07-31,
    // which under the roles model matched nothing at all: the conversion had
    // already made every container an npc, so no thumbnail was ever greyed.
    // The mapping is the old `transportKind` vocabulary one-for-one.
    //
    // The `show-container-actors` hide rule that lived beside this is GONE
    // (2026-08-02, by ruling): every container actor is always listed.
    const containerLine = CONTAINER_LINE_ROLES.includes(actor.npcRole);
    a.classList.toggle('cairn-grayscale-portrait', containerLine);
  });
});

/**
 * Keep the bare player's greyed generator row honest LIVE. The hook above
 * disables Generate PC / Import from Kettlewright while no Warden is online,
 * and a directory rendered in that state would otherwise hold it until the
 * player refreshed — worse than the click-time toast it replaced. Core fires
 * `userConnected` on every client whenever any user's active flag flips,
 * either direction (users.mjs:131-137), which is exactly and only when
 * `activeGM` can change, so a re-render here makes the buttons wake the
 * moment the Warden arrives and grey again when they leave.
 *
 * Scoped twice, because the event fires for EVERY user's connect and
 * disconnect: only a GM's flip can change activeGM, and only a client
 * without ACTOR_CREATE renders the relay variant at all (a Warden's or
 * trusted player's buttons run locally and never depend on another GM being
 * online — and their directory hook does real per-row work each render).
 * After both gates the extra render happens only when a Warden actually
 * arrives or leaves, on the clients whose row is wrong without it. The
 * re-render itself is safe to repeat: core's directory preserves the typed
 * search query and scroll across renders (document-directory.mjs:455-466),
 * and the injection hook rebuilds the row from scratch every pass. One call
 * covers both instances — `AbstractSidebarTab#render` forwards a docked
 * tab's render to its rendered popout (sidebar-tab.mjs:114-117), so an
 * explicit popout render here drew the popped-out directory twice per flip
 * (review #22; the "independent application" comment that justified it was
 * the half core contradicts).
 */
Hooks.on("userConnected", (user, _connected) => {
  if (!game.ready || !user.isGM) return;
  if (game.user.can("ACTOR_CREATE")) return;
  if (!game.settings.get(SETTINGS_NS, "allow-player-generate")) return;
  ui.actors.render();
});

// The Dropped Item Pile's flag, taken off any actor a PLAYER wrote, by the
// active GM (party-pile.js `stripPlantedPileFlags`, review #34 finding 5). The
// identity test there already refuses a plant while its planter is its last
// writer; this takes the flag off before a Warden's own later write — an
// Apply of damage, a rename — can vouch for it. `ready` covers a plant made
// while no Warden was connected.
Hooks.on("createActor", (actor, _options, userId) => stripPlantedPileFlags(actor, userId));
Hooks.on("updateActor", (actor, _changes, _options, userId) => stripPlantedPileFlags(actor, userId));
Hooks.once("ready", () => stripPlantedPileFlags());

// The welcome window at each Warden login, unless they unticked "Show each time
// a Game Master loads the world" (module/welcome.js).
Hooks.once("ready", () => maybeOpenWelcome());

// The Settings sidebar: a button that opens the welcome window, for anyone,
// under the system's own heading below Foundry's game details (as Base Knavery),
// and directly under it System Docs, which opens the guides (user, 2026-11-21):
// the same words and the same opener as the window's own guide button.
Hooks.on("renderSettings", (_app, html) => {
  html.querySelector(".air-bladder-sidebar-tools")?.remove();
  const info = html.querySelector("section.info");
  if (!info) return;
  const section = document.createElement("section");
  section.className = "air-bladder-sidebar-tools flexcol";
  const heading = document.createElement("h4");
  heading.className = "divider";
  heading.textContent = game.system.title;
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.abWelcome = "";
  button.innerHTML = `<i class="fa-solid fa-dungeon" inert></i> ${game.i18n.localize("CAIRN.Welcome.Sidebar")}`;
  button.addEventListener("click", () => openWelcome());
  section.append(heading, button);
  if (guidePack()) {
    const docs = document.createElement("button");
    docs.type = "button";
    docs.dataset.abDocs = "";
    docs.innerHTML = `<i class="fa-solid fa-book-atlas" inert></i> ${game.i18n.localize("CAIRN.Welcome.OpenGuide")}`;
    docs.addEventListener("click", () => openGuide());
    section.append(docs);
  }
  info.after(section);
});

/**
 * The card HEADER — `.message-sender`, `templates/sidebar/chat-message.hbs:4`
 * — is the raw speaker alias. Core prints it, nothing here rewrote it, and the
 * attack line two lines beneath it went through the overlay: one creature, one
 * card, two names (review #19, observed as "Mule" over a sheet reading "Mula";
 * the 2026-08-14 ruling names exactly this). Display-only, like everything in
 * this hook: the message is never written.
 *
 * The name is `speakerDisplayName`'s (i18n-content.js), the one rule the
 * per-viewer flavors read too, so a card's flavor and its header can't
 * disagree: the token's display name while the alias is the token's own name,
 * else the world actor's while the alias is the actor's, else the alias as
 * core printed it (a player's character never localizes). Its docblock has the
 * rule's history. What stays here is the header's alone: nothing happens
 * without a content overlay, or unless the header reads exactly the stored
 * alias; and the token is the one the hook resolved (the scene the message was
 * spoken in, else the viewed one), handed over as resolved, so a speaker with
 * a token and no scene is looked up where it always was.
 *
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 * @param {TokenDocument} [token]  the speaker's token as the hook resolved it
 *   (on the scene it spoke in, else the viewed one)
 */
const localizeSpeakerName = (message, html, token) => {
  if (!contentLocalized()) return;
  const header = html.querySelector(".message-sender");
  if (!header) return;
  const alias = message.speaker?.alias ?? "";
  if (!alias || header.textContent.trim() !== alias) return;
  // `?? null`: resolved and missing means no token, never a second lookup.
  const display = speakerDisplayName(message, alias, token ?? null);
  if (display !== alias) header.textContent = display;
};

// The four "Create a Custom …" doors (module/take-over.js): NAMED handlers,
// so a probe can switch each off in-page (lib.mjs withHookOff finds a hook by
// its fn.name). All four sit at the top of the Rollable Tables sidebar — the
// spells door first, where "Reseed a Spell Table…" sat until 2026-09-14 (user
// ruling: one mechanism for every table, the Copy button's), the backgrounds
// door fourth (user ruling 2026-09-15) — and the backgrounds door ALSO sits at
// the top of the Compendium tab, where its 27 copies land (user ruling an hour
// later, looking at that tab: "what are the implications of having it in
// both?" — none but this second registration; the per-root guard keeps each
// directory to one button and `running` keeps two clicks to one run). The
// compendium one is its own registration because the search-wrap hook
// (content-display.js) returns early on `!contentLocalized()`, and this button
// must not.
Hooks.on("renderRollTableDirectory", function abTakeOverTablesButton(app, html) {
  injectTakeOverButton(html, { kind: "spells" });
  injectTakeOverButton(html, { kind: "marketplace" });
  injectTakeOverButton(html, { kind: "barebones" });
  injectTakeOverButton(html, { kind: "cairn2e" });
});
Hooks.on("renderCompendiumDirectory", function abTakeOverCompendiumButton(app, html) {
  injectTakeOverButton(html, { kind: "cairn2e" });
});

Hooks.on("renderChatMessageHTML", (message, html, data) => {
  // Display-only content overlay for RollTable draw cards (content-display.js),
  // the flavor line included.
  localizeTableResults(message, html);

  // Three older cards composed in the ACTING client's language and stored —
  // the status bar, the encounter quantity, the scar (that one lives in
  // localizeTableResults, since it is a draw card). Rebuilt per viewer from a
  // flag that carries a kind or an English source string, never text
  // (review #27; the class review #26 fixed on the Dashboard's cards).
  localizeStatusCard(message, html);
  localizeEncounterQty(message, html);
  // The change-log ledger (module/change-log.js): whispered to owners AND
  // Wardens, so it has readers in every language at the table (review #30).
  localizeChangeLogCard(message, html);
  // The light card (module/gear.js): the same class, the sentence rebuilt
  // from a kind and the stored English names (review #36).
  localizeLightCard(message, html);

  // The initiative save's total, coloured by outcome (module/combat.js).
  markInitiativeOutcome(message, html);

  // The item-offer card (module/item-offer.js): body rebuilt in THIS viewer's
  // language off the flag, and the Accept/Decline/Cancel buttons injected for
  // exactly the viewers who may press them — never stored in the content.
  bindOfferCard(message, html);

  // A table-draw card whose drawn rows PARSE as encounters grows the Warden's
  // "Add to scene" button (module/encounters.js). Injected per viewer, never
  // stored — a player's copy has nothing to trim. Async, and deliberately not
  // awaited: a pack-drawn table resolves through getDocument, and the hook
  // chain must not stall on it; the button lands when it lands. Caught, not
  // left to reject — Hooks.#call's try/catch is synchronous, so a rejection
  // out of an async callback escapes it naming nothing (the hotbar-drop
  // precedent at the top of this file).
  injectEncounterButton(message, html).catch((err) =>
    console.error("Air Bladder | encounter button injection failed", err));

  // The GLOG cast whisper's Add-N-Fatigue button (module/grimoire.js): wired
  // per render, spent-state read from the message flag, ownership re-checked
  // in the handler.
  bindGrimoireFatigueButton(message, html);

  // The GLOG public cast card, rebuilt in THIS viewer's language out of the
  // English it was stored with (module/grimoire.js). Display-only, no write —
  // the same footing as the table-draw localization at the top of this hook.
  localizeGlogCastCard(message, html);

  // The generation-rolls card, the same way (module/character-generator.js):
  // rebuilt from the numbers in its flag in THIS viewer's language — the stored
  // content is the composer's, and on the player-request relay the composer is
  // the Warden's client (review #18).
  localizeGenerationCard(message, html);

  // The Dashboard's two hand-built cards, the same way (module/warden-dashboard.js):
  // the reveal card rebuilt from a bare table uuid, the combined draw from the
  // ENGLISH sources in its flag. Both were composed once on the Warden's client
  // and stored, so review #25's overlay fix reached the author and nobody else.
  localizeDashboardCard(message, html);

  // The Dropped Item Pile's record of a Fatigue-driven drop. Composed on
  // whichever client ran the move — the Warden's, for a player's drop — so the
  // stored flag carries a NAME and the sentence is rebuilt here.
  localizePileCard(message, html);

  // Roll Str Save.
  //
  // Resolve the token from the scene the message was SPOKEN in, not from whatever
  // scene the viewer is currently looking at. `canvas.scene` is a property of the
  // viewer, not of the message, so reading it meant that the moment the party
  // changed scene the lookup missed and the button was hidden on every damage card
  // already in the log — for the owner and the GM alike, and permanently, since
  // the chat log re-renders against the new scene too. `speaker.scene` is recorded
  // on the message itself and does not move.
  const speaker = message.speaker ?? {};
  const scene = speaker.scene ? game.scenes?.get(speaker.scene) : canvas?.scene;
  const token = scene?.tokens?.get(speaker.token);

  // The header, in this viewer's language, before the body rewrites below
  // read it — see the docblock.
  localizeSpeakerName(message, html, token);

  // The damage ROLL card's lines and its Apply control (module/damage-card.js),
  // in the order decorateDamageRollCard's own comments give. Before the
  // player-trim at the bottom of this hook: the trim removes that control from
  // a player's copy, and these build it and read the target ids off it.
  decorateDamageRollCard(message, html, scene);
  // A DETAIL card, not the roll card decorateDamageRollCard rewrites, so this
  // is independent of the order inside it. It is still run beside it and before
  // the player-trim below, because it must reach a player's copy too: knowing
  // what hit you is not Warden-only information.
  //
  // ORDER IS LOAD-BEARING FOR THESE TWO. localizeDamageCard REPLACES the whole
  // body from the card's numbers, so it must run BEFORE nameDamageSource, which
  // PREPENDS the attribution line to the same element and would otherwise have
  // it thrown away — and before the STR-save and Critical Damage bindings
  // below, which bind to elements it replaces.
  localizeDamageCard(message, html);
  nameDamageSource(message, html, scene);
  // The d20 save card — the damage flow's STR save and the sheet's ability
  // roll, one shared builder. Also before the binding below: it replaces the
  // Mark Critical Damage button.
  localizeD20Card(message, html);
  // Die of Fate and anything else whose only localized surface is the flavour
  // line. Cheap and unconditional: it returns on the first line for every
  // message that does not carry the flag.
  localizeRollFlavor(message, html);

  // Roll STR save on the damage detail card, and Mark Critical Damage and the
  // Fatigue instead on a failed STR save (module/damage-card.js). After
  // localizeDamageCard and localizeD20Card above, which replace the elements
  // these bind to.
  bindSaveCardButtons(message, html, token);

  // Apply damage: bound for the Warden, REMOVED from a player's copy
  // (module/damage-card.js). LAST, because that trim takes away the control
  // the roll card's rewrites above build and read.
  bindApplyDamage(message, html, data, scene);
});

// The sheets' partials are not preloaded here: the actor sheet's
// _configureRenderParts lists them under its form part's `templates`, which
// core loads before each render (HandlebarsApplicationMixin#_preRender), and
// no other template includes them.
const configureHandleBar = () => {
  Handlebars.registerHelper("boldIf", function (cond, options) {
    return cond
      ? "<strong>" + options.fn(this) + "</strong>"
      : options.fn(this);
  });

  Handlebars.registerHelper("ifPrint", (cond, v1) => (cond ? v1 : ""));
  Handlebars.registerHelper("ifPrintElse", (cond, v1, v2) => (cond ? v1 : v2));

  // One glyph per die a damage formula rolls, for the roll control on every
  // inventory row. A HELPER rather than a prepared context value, because the
  // rows are rendered by ONE partial that four sheets include and a prepared
  // field would have to be computed in each of them -- and `items-list.html` is
  // also handed container contents, which no sheet context walks.
  Handlebars.registerHelper("damageDiceIcons", (formula) => damageDiceIcons(formula));

  // BOUNDED (review #34 finding 54). Both callers are driven by a number an
  // owner types — coin rows by gold, use pips by uses.max — with no ceiling in
  // the schema, so one keystroke (gold 1e9) built millions of rows and stalled,
  // then broke, the sheet on every client that had it open: the Warden's
  // included. Review #33 bounded the damage-dice glyph loop for the same
  // reason. A hundred is far past any real inventory or counter, and the
  // stored value is untouched; only the drawing stops.
  const TIMES_CEILING = 100;
  Handlebars.registerHelper("times", function (count, block) {
    var accum = "";
    var n = Math.min(Number(count) || 0, TIMES_CEILING);
    for (var i = 0; i < n; ++i) {
      block.data.index = i;
      block.data.first = i === 0;
      block.data.last = i === n - 1;
      accum += block.fn(this);
    }
    return accum;
  });

  Handlebars.registerHelper("isNotNull", function (val) {
    return val !== null && val != undefined;
  });

  // The display prefix for a spellbook row — "Spellbook — " for a book,
  // "Spellscroll — " for a scroll — or "" when the name already carries one.
  // Keeping this idempotent needs EVERY form tested, which is why it is a helper
  // rather than an {{#unless startsWith}} in the template:
  //
  //   - the stored name is English, and the content overlay translates it only
  //     where it has an entry — so `item.name` here may be either language;
  //   - the original guard compared that name against the TRANSLATED prefix
  //     alone, so on a Spanish client it never matched and every spellbook
  //     rendered "Hechizo — Spellbook — Detect Magic".
  //
  // The English forms are stored-data constants, like FATIGUE_NAME — not UI
  // strings. A scroll is checked against BOTH families, not just its own: scrolls
  // were stored as "Spellscroll — X" before they became flagged spellbooks, the
  // migration strips that, and a hand-typed name may carry either.
  const STORED_SPELLBOOK_PREFIXES = ["Spellbook — ", "Spellbook (", "Spellscroll — ", "Spellscroll ("];

  // Both shapes a prefix takes in front of a name: "Kind — X" and "Kind (X)".
  // The English list above carries both by hand; the LOCALIZED side used to carry
  // only the em-dash one, and that asymmetry was the bug. Five shipped 2e
  // backgrounds spell their grant "Spellbook (Detect Magic)" — Bonekeeper,
  // Foundling, Half-Witch, Hexenbane, Mountebank — so the parenthesised shape is
  // the one a content overlay is most likely to be translating, and a translated
  // "Hechizo (Detectar Magia)" matched nothing and got a second "Hechizo — "
  // bolted on. Observed, not reasoned: dev:i18n-render rendered
  // "ZZ-hechizo — ZZ-hechizo (Aro de Cáñamo)".
  //
  // Derived from the prefix rather than asking translators for a second key: a
  // language file that carries "CAIRN.SpellbookPrefix" alone stays complete, and
  // there is no way for the two keys to drift apart.
  //
  // The trailing separator is stripped by what it is NOT — anything that is not a
  // letter or a digit — rather than by a list of the punctuation we happened to
  // think of. That list was `[\s—:(-]`, i.e. whitespace, EM dash, colon, paren,
  // hyphen; it did not include the EN dash U+2013, which is visually near-identical
  // to the em dash `en.json` ships and is the conventional dash in several of the
  // languages this system has files for. A translator writing "Hechizo – " got
  // bare "Hechizo –", so the parenthesised form came out "Hechizo – (" and never
  // matched a translated "Hechizo (Detectar Magia)" — re-creating exactly the
  // doubled prefix this helper exists to prevent, in the one shape five shipped
  // backgrounds use. A comma had the same problem. Nothing told a translator: no
  // doc mentions these keys, and a punctuation constraint nobody states is a
  // constraint nobody keeps.
  const prefixForms = (prefix) => {
    const bare = String(prefix ?? "").replace(/[^\p{L}\p{N}]+$/u, "");
    return bare ? [prefix, `${bare} (`, `${bare}(`] : [];
  };

  // A BOUND PAGE is a third kind, and it reads "Spell — " (user ruling
  // 2026-08-16). A scroll written into a Grimoire stops being a scroll — the
  // transmute clears the flag — so it fell through to the book wording and a
  // page rendered "Spellbook — Animate Object", which names the object it is
  // no longer and says nothing about the book it is now in. There is no
  // spellbook on that row at all; there is a Grimoire, one line above it.
  Handlebars.registerHelper("spellbookPrefix", function (name, scroll, bound) {
    const n = String(name ?? "");
    const key = bound ? "CAIRN.SpellPagePrefix"
      : scroll ? "CAIRN.SpellscrollPrefix" : "CAIRN.SpellbookPrefix";
    const localized = game.i18n.localize(key);
    const localizedForms = [
      ...prefixForms(game.i18n.localize("CAIRN.SpellbookPrefix")),
      ...prefixForms(game.i18n.localize("CAIRN.SpellscrollPrefix")),
      ...prefixForms(game.i18n.localize("CAIRN.SpellPagePrefix")),
    ];
    // `p &&` is load-bearing: "".startsWith("") is true, so one language file
    // shipping an empty prefix would strip the prefix off every row in the game.
    const carried = [...STORED_SPELLBOOK_PREFIXES, ...localizedForms].some((p) => p && n.startsWith(p));
    return carried ? "" : localized;
  });

  Handlebars.registerHelper("markItemUsed", function (item, options) {
    const usable =
      item.system.uses &&
      item.system.uses.max;
    return usable && item.system.uses.value <= 0
      ? '<span style="opacity: 0.65;">' +
      options.fn(this) +
      "</span>"
      : options.fn(this);
  });
};

/**
 * Torch follows a light into and out of the hand by every route (review
 * #35): the switch, a row's hand, Broken, a delete, a gift, a drop to the
 * pile. gear.js `registerHeldLightSync`.
 */
Hooks.once("init", registerHeldLightSync);

/**
 * Casting takes both hands (2026-11-21, user ruling): a book equipped puts
 * the shield and light away, and either of those puts the book away, by
 * every route. gear.js `registerBothHands`.
 */
Hooks.once("init", registerBothHands);
