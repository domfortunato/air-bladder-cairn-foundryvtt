#!/usr/bin/env node
/**
 * The player-usable connection verb and its ownership automation (2026-08-01).
 *
 * Connect/break is the Warden's always, or the OWNER OF BOTH ENDS'. Ownership
 * FOLLOWS the edge: connected → {default: OBSERVER, keeper's players: OWNER},
 * broken → {default: LIMITED, connection-granted OWNER stripped} — but a
 * player's client is forbidden by the SERVER to write either shape
 * (sanitizeDocumentOwnershipField refuses non-GM ownership updates), so the
 * player folds `flags.air-bladder.ownershipSyncPending` into their own write
 * and the active GM's client answers, recomputing the shape from DOCUMENT
 * STATE. The flag is the authorization: only the child's owners can set it,
 * and nothing in the socket message is trusted at all.
 *
 * What this probe owns, and no other does:
 *   1. the relay END TO END as a real player: connect → flag → GM sync →
 *      exact shape → flag cleared;
 *   2. the one-end-foreign differential — the both-ends wall's fail-witness
 *      (Alice owns her PC and not the foreign sack; nothing else refuses);
 *   3. the break, and its designed COST: default LIMITED, her OWNER entry
 *      stripped, and her next write really failing (the positive control);
 *   4. the GM-ready SWEEP: a flag set while NO GM client existed is processed
 *      when one loads — the socket emit died unheard, the flag did not;
 *   5. the cap refusal from the player's side;
 *   6. hostile emits: a FLAGLESS uuid must change nothing (its ownership is
 *      the observable — a default 0 the broken shape would have raised),
 *      and embedded-Item / compendium uuids are refused as targets;
 *   7. `_preCreate`'s LIMITED default: a bare npc arrives {default: LIMITED},
 *      a monster keeps NONE, explicit creation data wins, the global-Actor
 *      path gets it too — with the in-page prototype-swap control making the
 *      default vanish, so the assertions demonstrably can fail.
 *   8. the PARKED UI (2026-08-09): the tab, the attach affordance and
 *      drag-to-connect are gone by default; the in-page settings shadow
 *      brings them back; a stale sheet's control is refused by the handler;
 *      the vanished-tab reset lands a re-parked sheet on its Character page.
 *      Every other leg but 9 drives DOCUMENT METHODS, which is itself the
 *      witness that parking hid the UI without touching the plumbing; 9
 *      presses a sheet control under the same shadow.
 *   9. the DANGLING-keeper detach (refactor survey 2026-12-14, DOCS-2),
 *      pressed on Alice's own sheet: her write stores the cleared link and
 *      the sync flag together, her emit leaves after it, and the Warden's
 *      client lands brokenOwnershipShape and clears the flag. (Its
 *      keepOthersOwners pass keeps nobody else's Owner here: Alice is the
 *      child's only non-GM owner and its default is NONE.) The in-page
 *      control drops her emit, and the Warden never answers.
 *
 * MUST run with a live GM client for the relay legs, and deliberately WITHOUT
 * one for the sweep leg — the GM context is closed and reopened mid-probe.
 *
 * Usage: npm run dev:connections   (establishes Alice itself)
 */
import { chromium } from "playwright";
import { VIEWPORT, dismissChrome, joinAsGM, joinAs, watchErrors, watchdog, writeInPage } from "./lib.mjs";

const ok = (label, detail = "") => console.log(`  ok    ${label.padEnd(46)} ${detail}`);
const fail = (label, detail = "") => { console.log(`  FAIL  ${label.padEnd(46)} ${detail}`); failures++; };
let failures = 0;

const browser = await chromium.launch();
watchdog(420000, "dev:connections");

let gmContext = await browser.newContext({ viewport: VIEWPORT });
let gmPage = await gmContext.newPage();
let gmErrors = watchErrors(gmPage);
await joinAsGM(gmPage);
await dismissChrome(gmPage);

/* ---- GM seeds ------------------------------------------------------------ */

const scene = await gmPage.evaluate(async () => {
  const Cls = CONFIG.Actor.documentClass;
  // A prior aborted run must not satisfy (or trip) this one's assertions.
  for (const a of game.actors.filter((x) => x.name.startsWith("ZZ Conn"))) await a.delete();

  let alice = game.users.getName("Alice");
  if (!alice) alice = await User.create({ name: "Alice", role: CONST.USER_ROLES.PLAYER });
  if (alice.role !== CONST.USER_ROLES.PLAYER) return { error: `Alice is role ${alice.role}, not PLAYER` };
  const own = { default: 0, [alice.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER };
  const sackSys = { role: "container", containerClass: "sack", hp: { value: 0, max: 0 }, generationEnabled: false };

  const pc = await Cls.create({ name: "ZZ Conn PC", type: "character", ownership: own });
  const free = await Cls.create({ name: "ZZ Conn Free", type: "npc", ownership: own, system: sackSys });
  const sack = await Cls.create({
    name: "ZZ Conn Sack", type: "npc", ownership: own,
    system: { ...sackSys, connectedTo: pc.uuid },
  });
  const foreign = await Cls.create({ name: "ZZ Conn Foreign", type: "npc", ownership: { default: 0 }, system: sackSys });
  const sweep = await Cls.create({ name: "ZZ Conn Sweep", type: "npc", ownership: own, system: sackSys });
  // Explicit {default: 0} so _preCreate leaves it — the broken shape would
  // raise it to LIMITED, which is what makes "nothing happened" observable.
  const flagless = await Cls.create({ name: "ZZ Conn Flagless", type: "npc", ownership: { default: 0 }, system: sackSys });
  const [bait] = await pc.createEmbeddedDocuments("Item", [{ name: "ZZ Conn Bait", type: "item" }]);

  // The cap pair: a PC of Alice's at the ceiling, and the extra she will try.
  const { maxConnections } = await import("/systems/air-bladder/module/connections.js");
  const capPc = await Cls.create({ name: "ZZ Conn Cap PC", type: "character", ownership: own });
  for (let i = 0; i < maxConnections(); i++) {
    await Cls.create({ name: `ZZ Conn Cap Kid ${i}`, type: "npc", system: { ...sackSys, connectedTo: capPc.uuid } });
  }
  const capExtra = await Cls.create({ name: "ZZ Conn Cap Extra", type: "npc", ownership: own, system: sackSys });

  // The crafted-connect pair: an npc Alice DOES own, and a PC she does not.
  // `connectActor` would refuse this on her client (both ends), so the leg
  // writes system.connectedTo raw -- which is exactly what a crafted client
  // does, and what `system.*` having no server wall permits.
  const crafted = await Cls.create({ name: "ZZ Conn Crafted", type: "npc", ownership: own, system: sackSys });
  const strangerPc = await Cls.create({ name: "ZZ Conn Stranger PC", type: "character", ownership: { default: 0 } });

  const packActor = game.packs.get("air-bladder.mounts-transports")?.index.contents[0];
  return {
    aliceId: alice.id,
    pcUuid: pc.uuid, freeUuid: free.uuid, sackUuid: sack.uuid, foreignUuid: foreign.uuid,
    sweepUuid: sweep.uuid, flaglessUuid: flagless.uuid, flaglessTime: flagless._stats.modifiedTime,
    baitUuid: bait.uuid, capPcUuid: capPc.uuid, capExtraUuid: capExtra.uuid,
    craftedUuid: crafted.uuid, strangerPcUuid: strangerPc.uuid,
    compendiumUuid: packActor?.uuid ?? null,
    max: maxConnections(),
  };
});
if (scene.error) {
  console.log(`  FAIL  setup: ${scene.error}`);
  await browser.close();
  process.exit(1);
}

/* ---- 7. _preCreate LIMITED default (GM page, independent) ----------------- */

console.log("\n_preCreate: an unconnected npc arrives LIMITED");
const pre = await gmPage.evaluate(async () => {
  const Cls = CONFIG.Actor.documentClass;
  const L = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  const mk = async (data, cls = Cls) => {
    const a = await cls.create(data);
    const d = a.ownership.default;
    await a.delete();
    return d;
  };
  const npc = await mk({ name: "ZZ Conn Pre NPC", type: "npc" });
  const monster = await mk({ name: "ZZ Conn Pre Monster", type: "npc", system: { role: "monster" } });
  const explicit = await mk({ name: "ZZ Conn Pre Explicit", type: "npc", ownership: { default: L.OBSERVER } });
  // The importAll-shaped path: the global Actor is NOT CONFIG.Actor.documentClass,
  // but _preCreate is an instance method and must fire for it too.
  const viaGlobal = await mk({ name: "ZZ Conn Pre Global", type: "npc" }, Actor);
  // NEGATIVE CONTROL: swap the override off the prototype; the default must
  // vanish, or the three greens above hold for some other reason entirely.
  const proto = Cls.prototype;
  const original = proto._preCreate;
  proto._preCreate = Object.getPrototypeOf(proto)._preCreate;
  const control = await mk({ name: "ZZ Conn Pre Control", type: "npc" });
  proto._preCreate = original;
  return { npc, monster, explicit, viaGlobal, control, L: { NONE: L.NONE, LIMITED: L.LIMITED, OBSERVER: L.OBSERVER } };
});
pre.npc === pre.L.LIMITED
  ? ok("a bare npc defaults to LIMITED", "a stranger's silhouette")
  : fail("a bare npc defaults to LIMITED", `default=${pre.npc}`);
pre.monster === pre.L.NONE
  ? ok("a monster keeps NONE", "the automation never touches a monster")
  : fail("a monster keeps NONE", `default=${pre.monster}`);
pre.explicit === pre.L.OBSERVER
  ? ok("explicit creation data wins", "OBSERVER stays OBSERVER")
  : fail("explicit creation data wins", `default=${pre.explicit}`);
pre.viaGlobal === pre.L.LIMITED
  ? ok("the global-Actor path gets the default too", "the importAll-shaped case")
  : fail("the global-Actor path gets the default too", `default=${pre.viaGlobal}`);
pre.control === pre.L.NONE
  ? ok("   control: with _preCreate swapped off it vanishes", "the assertions can fail")
  : fail("   control: with _preCreate swapped off it vanishes", `default=${pre.control} — not load-bearing`);

/* ---- the parked UI (2026-08-09) -------------------------------------------- */

// The Connections UI is PARKED: the internal `connections-ui-enabled` flag
// defaults false, so the tab, the npc header connection controls and
// drag-to-connect are hidden while every document method above and below this
// section keeps working — which is exactly what the rest of this probe
// witnesses. The enabled state is exercised by SHADOWING the settings read
// in-page (the dev:print failed-career pattern), never by writing the flag
// into the world.
console.log("\nthe Connections UI is parked; the plumbing is not");
const parked = await gmPage.evaluate(async ({ pcUuid, freeUuid }) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pc = await fromUuid(pcUuid);
  const free = await fromUuid(freeUuid);
  const out = {};

  // Parked default: a rendered PC sheet has neither the nav entry nor the
  // panel, and the drag spelling of Connect refuses silently. The nav entry
  // is the thumb-tab RAIL's button since 2026-11-19 (the character's text
  // strip went); the absence below is only meaningful because the shadow leg
  // finds the SAME selector present, which it must.
  await pc.sheet.render(true);
  await sleep(600);
  out.tabGone = !pc.sheet.element.querySelector('nav.cairn-tab-rail button[data-tab="containers"]');
  out.panelGone = !pc.sheet.element.querySelector('.tab[data-tab="containers"]');
  out.dropRefused = (await pc.sheet._onDropActor(new Event("drop"), free)) === null
    && !free.system.connectedTo;

  // Under the shadow the whole UI returns: the tab on the PC sheet, the
  // attach affordance on an unconnected child's header line.
  const origGet = game.settings.get;
  game.settings.get = function (ns, key, ...rest) {
    // A DOCUMENT request is never shadowed (review #27): core's #setWorld asks
    // get(ns, key, {document: true}) for the Setting document it will update by
    // id, and a value handed back here makes it CREATE a duplicate instead.
    if (rest[0]?.document) return foundry.helpers.ClientSettings.prototype.get.call(this, ns, key, ...rest);
    if (key === "connections-ui-enabled") return true;
    return origGet.call(this, ns, key, ...rest);
  };
  let attachEl = null;
  try {
    pc.prepareData();                       // showContainersTab derives here
    await pc.sheet.render(true);
    await sleep(600);
    out.tabBackUnderShadow = !!pc.sheet.element.querySelector('nav.cairn-tab-rail button[data-tab="containers"]');
    // Stand on the tab, so the re-park below exercises the vanished-tab reset.
    pc.sheet.element.querySelector('nav.cairn-tab-rail button[data-tab="containers"]')?.click();
    await sleep(300);
    out.stoodOnTab = pc.sheet.tabGroups.primary === "containers";
    await free.sheet.render(true);
    await sleep(600);
    attachEl = free.sheet.element.querySelector('[data-action="connectionAttach"]');
    out.attachOfferedUnderShadow = !!attachEl;
  } finally {
    game.settings.get = origGet;
  }

  // THE STALE-SHEET WALL: the shadow is gone but the attach control is still
  // in the child sheet's DOM. The hidden control is the affordance; the
  // handler refusal is the enforcement — no picker may open, nothing written.
  attachEl?.click();
  await sleep(800);
  const dialogOpen = [...foundry.applications.instances.values()]
    .some((a) => a instanceof foundry.applications.api.DialogV2);
  out.staleClickRefused = !dialogOpen && !free.system.connectedTo;

  // Re-park the PC sheet while it stands on the Connections tab: the
  // vanished-tab reset must land it on a real tab, not a blank body.
  pc.prepareData();
  await pc.sheet.render(true);
  await sleep(600);
  out.tabGoneAgain = !pc.sheet.element.querySelector('nav.cairn-tab-rail button[data-tab="containers"]');
  // The reset lands on the group's INITIAL (`_getTabsConfig`), which on a
  // character is its Character page since 2026-11-19 — it was Items, when
  // Items led the character's list. Same mechanism, new answer.
  out.resetLandsOnInitial = pc.sheet.tabGroups.primary === "character"
    && !!pc.sheet.element.querySelector('.tab.active[data-tab="character"]');
  await pc.sheet.close();
  await free.sheet.close();
  return out;
}, scene);
parked.tabGone && parked.panelGone
  ? ok("parked: the Connections tab is gone", "nav and panel both")
  : fail("parked: the Connections tab is gone", JSON.stringify(parked));
parked.dropRefused
  ? ok("parked: drag-to-connect refuses silently", "null, nothing written")
  : fail("parked: drag-to-connect refuses silently", JSON.stringify(parked));
parked.tabBackUnderShadow && parked.attachOfferedUnderShadow
  ? ok("   shadow: the whole UI returns", "tab + attach affordance")
  : fail("   shadow: the whole UI returns", JSON.stringify(parked));
parked.stoodOnTab && parked.tabGoneAgain && parked.resetLandsOnInitial
  ? ok("re-parked mid-stand: the reset lands on Character", "no blank sheet body")
  : fail("re-parked mid-stand: the reset lands on Character", JSON.stringify(parked));
parked.staleClickRefused
  ? ok("a stale sheet's control is refused by the handler", "no picker, nothing written")
  : fail("a stale sheet's control is refused by the handler", JSON.stringify(parked));

/* ---- Alice joins ---------------------------------------------------------- */

const aliceContext = await browser.newContext({ viewport: VIEWPORT });
const alicePage = await aliceContext.newPage();
const aliceErrors = watchErrors(alicePage);
await joinAs(alicePage, "Alice");
await dismissChrome(alicePage);

/* ---- 1+2+3+5. the verb, both directions, and its walls ------------------- */

console.log("\nthe player verb, with a live GM client answering");
const verb = await alicePage.evaluate(async ({ aliceId, pcUuid, freeUuid, sackUuid, foreignUuid, capPcUuid, capExtraUuid }) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const L = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  const pc = await fromUuid(pcUuid);
  const free = await fromUuid(freeUuid);
  const sack = await fromUuid(sackUuid);
  const foreign = await fromUuid(foreignUuid);
  const capPc = await fromUuid(capPcUuid);
  const capExtra = await fromUuid(capExtraUuid);

  // 1. Connect, both ends owned: link + flag in ONE write, then the GM
  //    answers. Poll for the SETTLED state, never the first observable.
  const connectReturned = await pc.connectActor(free);
  const linkWritten = free.system.connectedTo === pc.uuid;
  let settled = false;
  for (let i = 0; i < 40 && !settled; i++) {
    await sleep(250);
    settled = free.ownership.default === L.OBSERVER
      && free.ownership[aliceId] === L.OWNER
      && free.getFlag("air-bladder", "ownershipSyncPending") === undefined;
  }
  const connectedShape = { ...free.ownership };
  const shapeClean = Object.keys(connectedShape).every((id) =>
    id === "default" || id === aliceId || game.users.get(id)?.isGM);

  // 2. One end foreign: refused, nothing written anywhere.
  const foreignReturned = await pc.connectActor(foreign);
  const foreignState = {
    link: foreign.system.connectedTo || "",
    dflt: foreign.ownership.default ?? 0,
    flag: foreign.getFlag("air-bladder", "ownershipSyncPending"),
  };

  // 5. The cap, from the player's side: she owns both ends, so only the
  //    ceiling refuses — and it does so without writing.
  const capReturned = await capPc.connectActor(capExtra);
  const capUntouched = !capExtra.system.connectedTo;

  // 3. Break: lands, and costs her OWNER — the designed outcome.
  const DialogV2 = foundry.applications.api.DialogV2;
  const origConfirm = DialogV2.confirm;
  DialogV2.confirm = async () => true;
  await pc.unlinkOwnedContainer(sack.uuid);
  DialogV2.confirm = origConfirm;
  const breakLanded = sack.system.connectedTo === "";
  let broke = false;
  for (let i = 0; i < 40 && !broke; i++) {
    await sleep(250);
    broke = sack.ownership.default === L.LIMITED && sack.ownership[aliceId] === undefined;
  }
  const brokenShape = { ...sack.ownership };
  // POSITIVE CONTROL for the loss: her next write must actually fail — not
  // merely read as forbidden. The rejection is caught; nothing is left
  // hanging.
  let writeRefused = false;
  try {
    await sack.update({ "system.slots": 9 });
  } catch {
    writeRefused = true;
  }
  const slotsUnchanged = sack.system.slots !== 9;

  return { connectReturned, linkWritten, settled, connectedShape, shapeClean,
    foreignReturned, foreignState, capReturned, capUntouched,
    breakLanded, broke, brokenShape, writeRefused, slotsUnchanged };
}, scene);

verb.connectReturned && verb.linkWritten
  ? ok("her connect lands", "one write: link + sync flag")
  : fail("her connect lands", JSON.stringify(verb));
verb.settled && verb.shapeClean
  ? ok("the GM answers with the EXACT shape, flag cleared", JSON.stringify(verb.connectedShape))
  : fail("the GM answers with the EXACT shape, flag cleared", JSON.stringify(verb.connectedShape));
!verb.foreignReturned && verb.foreignState.link === "" && verb.foreignState.dflt === 0
  && verb.foreignState.flag === undefined
  ? ok("one end foreign → refused, nothing written", "the both-ends wall's fail-witness")
  : fail("one end foreign → refused, nothing written", JSON.stringify(verb.foreignState));
verb.capReturned === false && verb.capUntouched
  ? ok(`the cap refuses her ${scene.max + 1}th connection`, "player-side, nothing written")
  : fail(`the cap refuses her ${scene.max + 1}th connection`, JSON.stringify(verb));
verb.breakLanded && verb.broke
  ? ok("her break lands and strips her OWNER", `default LIMITED — ${JSON.stringify(verb.brokenShape)}`)
  : fail("her break lands and strips her OWNER", JSON.stringify(verb.brokenShape));
verb.writeRefused && verb.slotsUnchanged
  ? ok("   control: her next write really fails", "the loss is enforced, not cosmetic")
  : fail("   control: her next write really fails", `refused=${verb.writeRefused} unchanged=${verb.slotsUnchanged}`);

/* ---- 6. hostile emits ------------------------------------------------------ */

console.log("\nhostile emits change nothing");
await alicePage.evaluate(async ({ flaglessUuid, baitUuid, compendiumUuid }) => {
  game.socket.emit(`system.${game.system.id}`, { action: "ownershipSync", childUuid: flaglessUuid });
  game.socket.emit(`system.${game.system.id}`, { action: "ownershipSync", childUuid: baitUuid });
  if (compendiumUuid) game.socket.emit(`system.${game.system.id}`, { action: "ownershipSync", childUuid: compendiumUuid });
}, scene);
await gmPage.waitForTimeout(3000);
const hostile = await gmPage.evaluate(async ({ flaglessUuid, flaglessTime, pcUuid, aliceId }) => {
  const flagless = await fromUuid(flaglessUuid);
  const pc = await fromUuid(pcUuid);
  return {
    // The observable with teeth: a default 0 the broken shape WOULD have
    // raised to LIMITED had the handler acted on a flagless doc.
    flaglessDefault: flagless.ownership.default,
    flaglessUntouched: flagless._stats.modifiedTime === flaglessTime,
    // The bait's parent must keep its seeded ownership — an embedded-Item
    // uuid resolves and delegates ownership, and must be refused as a target.
    pcDefault: pc.ownership.default,
    pcAliceOwner: pc.ownership[aliceId],
  };
}, scene);
hostile.flaglessDefault === 0 && hostile.flaglessUntouched
  ? ok("a flagless uuid is a no-op", "default still 0, modifiedTime unmoved")
  : fail("a flagless uuid is a no-op", JSON.stringify(hostile));
hostile.pcDefault === 0 && hostile.pcAliceOwner === 3
  ? ok("embedded/compendium uuids are refused as targets", "the bait's parent is untouched")
  : fail("embedded/compendium uuids are refused as targets", JSON.stringify(hostile));

/* ---- 6b. a CRAFTED connect to a stranger's PC ------------------------------ */

// The both-ends rule lives entirely in the client, and `system.*` has no server
// wall -- so Alice can point her own npc at a PC she does not own, raise the
// sync flag she IS allowed to set, and ask the Warden's client to sign the
// ownership shape for it. The flag alone cannot tell that apart from a
// legitimate connect; `senderId` can, and was simply unused (review #7 #15).
//
// Driven by CALLING syncPendingOwnership with a requester rather than by
// emitting, and that is deliberate: an emit is answered by whichever client
// holds activeGM, and in a world a human has open that can be a stale tab
// running pre-change code -- measured, on a stash differential, identically on
// HEAD. The relay's wiring is covered end-to-end by the legitimate legs above;
// what is new here is one argument, so it is asserted where the answer cannot
// come from somebody else's browser.
console.log("\na crafted connect to a stranger's PC is refused");
const crafted = await gmPage.evaluate(async ({ craftedUuid, strangerPcUuid, pcUuid, aliceId }) => {
  const conn = await import("/systems/air-bladder/module/connections.js");
  const c = await fromUuid(craftedUuid);
  const alice = game.users.get(aliceId);
  const arm = (link) => c.update({
    "system.connectedTo": link,
    "flags.air-bladder.ownershipSyncPending": true,
    ownership: foundry.data.operators.ForcedReplacement.create({
      default: 0, [aliceId]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER,
    }),
  });

  // 1. A stranger's PC as keeper: Alice owns the child and not the other end.
  await arm(strangerPcUuid);
  await conn.syncPendingOwnership(c, { requester: alice });
  const refused = {
    dflt: c.ownership.default,
    flag: c.getFlag("air-bladder", "ownershipSyncPending"),
    stillLinked: c.system.connectedTo,
  };

  // 2. THE CONTROL, same document and same requester, pointed at HER OWN PC:
  //    it must be signed. Without this "nothing happened" would pass on a
  //    check that refuses everything, which is the easiest way to be wrong here.
  await arm(pcUuid);
  await conn.syncPendingOwnership(c, { requester: alice });
  const signed = {
    dflt: c.ownership.default,
    aliceLevel: c.ownership[aliceId] ?? null,
    flag: c.getFlag("air-bladder", "ownershipSyncPending"),
  };
  return { refused, signed };
}, scene);
crafted.refused?.dflt === 0
  ? ok("the Warden refuses to sign it", "ownership default untouched")
  : fail("the Warden refuses to sign it", JSON.stringify(crafted.refused));
crafted.refused?.flag === undefined
  ? ok("   and the flag is cleared, so the ready sweep cannot re-apply it later")
  : fail("   the flag is still set — bypassable by waiting for a GM reload", JSON.stringify(crafted.refused));
crafted.signed?.dflt === 2 && crafted.signed?.aliceLevel === 3 && crafted.signed?.flag === undefined
  ? ok("   control: the same requester on HER OWN PC is signed", JSON.stringify(crafted.signed))
  : fail("   control: the same requester on her own PC", JSON.stringify(crafted.signed));

/* ---- 6c. an automatic rewrite takes Owner only from those the edge gave it to -- */

// Review #34 findings 107 and 121, ruled 2026-11-01: an AUTOMATIC ownership
// rewrite removes Owner only from the users the connection gave it to (the
// keeper's owners, and whoever asked), never from anyone else, and never
// lowers a default of OWNER. Three paths broke that: a player-requested
// CONNECT replaced every other owner (F121), a player-requested BREAK
// preserved explicit co-owners but not owners through `default` (F107), and a
// GM deleting ANY actor re-owned every actor whose writable `connectedTo`
// named it (F121). Driven as 6b is — calling syncPendingOwnership with a
// requester, and deleting on the GM page — so no other browser can answer.
// Bob is the bystander whose access must not move. The relay legs above are
// the controls: a plain connect still lands the connected shape, a plain
// break still strips the breaker; (iv) is the delete hook's own.
console.log("\nan automatic rewrite takes Owner only from those the connection gave it to");
const others = await gmPage.evaluate(async ({ pcUuid, aliceId }) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const L = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  const conn = await import("/systems/air-bladder/module/connections.js");
  const Cls = CONFIG.Actor.documentClass;
  const alice = game.users.get(aliceId);
  let bob = game.users.getName("Bob");
  if (!bob) bob = await User.create({ name: "Bob", role: CONST.USER_ROLES.PLAYER });
  const owns = (a, u) => !!a && a.testUserPermission(u, "OWNER");
  const sackSys = { role: "container", containerClass: "sack", hp: { value: 0, max: 0 }, generationEnabled: false };
  const out = { bob: !!bob && !bob.isGM };

  // (i) F121: Alice connects a party-wide hireling to her own PC.
  const hire = await Cls.create({ name: "ZZ Conn F121 Party Hireling", type: "hireling",
    ownership: { default: L.OWNER } });
  await hire.update({ "system.connectedTo": pcUuid, "flags.air-bladder.ownershipSyncPending": true });
  await conn.syncPendingOwnership(hire, { requester: alice });
  out.connect = { bobOwns: owns(hire, bob), aliceOwns: owns(hire, alice), dflt: hire.ownership.default,
    linked: hire.system.connectedTo === pcUuid };

  // (ii) F107: Bob breaks a party-wide npc that is connected to nothing.
  const npc = await Cls.create({ name: "ZZ Conn F107 Party Sack", type: "npc",
    ownership: { default: L.OWNER }, system: sackSys });
  await npc.update({ "flags.air-bladder.ownershipSyncPending": true });
  await conn.syncPendingOwnership(npc, { requester: bob });
  out.brk = { aliceOwns: owns(npc, alice), dflt: npc.ownership.default };

  // (iii) F121: a party-wide mule pointed at a monster; the Warden deletes the monster.
  const goblin = await Cls.create({ name: "ZZ Conn F121 Goblin", type: "npc", system: { role: "monster" } });
  const mule = await Cls.create({ name: "ZZ Conn F121 Party Mule", type: "npc",
    ownership: { default: L.OWNER }, system: { ...sackSys, connectedTo: goblin.uuid } });
  await goblin.delete();
  for (let i = 0; i < 30 && mule.system.connectedTo; i++) await sleep(100);
  out.monsterDeleted = { unlinked: !mule.system.connectedTo, aliceOwns: owns(mule, alice), bobOwns: owns(mule, bob),
    dflt: mule.ownership.default };

  // (iv) a dead PC's mule: Alice's by the connection, Bob's by the Warden's own grant.
  const deadPc = await Cls.create({ name: "ZZ Conn F121 Dead PC", type: "character",
    ownership: { default: 0, [aliceId]: L.OWNER } });
  const deadMule = await Cls.create({ name: "ZZ Conn F121 Dead PC Mule", type: "npc",
    ownership: { default: L.OBSERVER, [aliceId]: L.OWNER, [bob.id]: L.OWNER },
    system: { ...sackSys, connectedTo: deadPc.uuid } });
  await deadPc.delete();
  for (let i = 0; i < 30 && deadMule.system.connectedTo; i++) await sleep(100);
  out.keeperDeleted = { unlinked: !deadMule.system.connectedTo, formerly: deadMule.system.formerlyBelongedTo,
    aliceOwns: owns(deadMule, alice), bobOwns: owns(deadMule, bob), dflt: deadMule.ownership.default };
  return out;
}, scene);
others.bob
  ? ok("precondition: Bob is a player, the bystander")
  : fail("precondition: no player Bob", JSON.stringify(others));
others.connect?.linked && others.connect.bobOwns && others.connect.aliceOwns && others.connect.dflt >= 3
  ? ok("a player's connect of a party-wide hireling leaves it party-wide", JSON.stringify(others.connect))
  : fail("a player's connect of a party-wide hireling", JSON.stringify(others.connect));
others.brk?.aliceOwns && others.brk.dflt >= 3
  ? ok("a player's break of a party-wide npc leaves everyone else's Owner", JSON.stringify(others.brk))
  : fail("a player's break of a party-wide npc", JSON.stringify(others.brk));
others.monsterDeleted?.unlinked && others.monsterDeleted.aliceOwns && others.monsterDeleted.bobOwns
  && others.monsterDeleted.dflt >= 3
  ? ok("deleting a monster a shared mule pointed at strips nobody", JSON.stringify(others.monsterDeleted))
  : fail("deleting a monster a shared mule pointed at", JSON.stringify(others.monsterDeleted));
others.keeperDeleted?.unlinked && others.keeperDeleted.formerly === "ZZ Conn F121 Dead PC"
  && !others.keeperDeleted.aliceOwns && others.keeperDeleted.bobOwns && others.keeperDeleted.dflt === 1
  ? ok("a dead PC's mule: its player loses it, the Warden's own grant to Bob survives", JSON.stringify(others.keeperDeleted))
  : fail("a dead PC's mule after the PC is deleted", JSON.stringify(others.keeperDeleted));

/* ---- 9. the DANGLING-keeper detach, as Alice ------------------------------ */

// #onConnectionDetach's dangling branch (actor-sheet.js): the child's
// `connectedTo` names a keeper that no longer exists, so there's no other end
// to own, and the child's owner may break the link alone. Alice's client
// can't write the broken shape (the server refuses a player's ownership
// write), so her detach stores the cleared link and the sync flag in one
// write and then emits `ownershipSync`, and the Warden's client answers with
// keepOthersOwners(brokenOwnershipShape) and clears the flag
// (syncPendingOwnership). For these children that's brokenOwnershipShape
// itself: Alice, who asked, is their only non-GM owner and their default is
// NONE, so there's no other Owner to keep. Give a bystander Owner and the
// expected shape has to go through keepOthersOwners too. It's
// pressed on her rendered sheet, the control a player uses, under the
// parked-UI shadow the legs above use.
//
// The keeper dies BEFORE its children are made. Deleting a keeper with a live
// child leaves nothing dangling: CairnActor._onDeleteOperation, on the
// deleting client, unlinks every child that named it. A child made afterwards
// pointing at the dead uuid is exactly what the sheet and the handler call
// dangling: a `connectedTo` that worldActorByUuid can't resolve.
//
// (a) is read in Alice's own updateActor hook for her write. Core fires that
// hook before her update() resolves (client-backend.mjs: #handleUpdateDocuments
// calls it, and _updateDocuments awaits that), and the handler only emits once
// the update has resolved, so the Warden can't have answered when it's read.
// A fast broker can't red it. The emit lands in the same log, which shows it
// left after the write was stored.
//
// THE CONTROL, in-page: a second dangling child, the same press, with Alice's
// `ownershipSync` emits dropped by a wrapper on game.socket.emit. Her write
// must still store the flag, and the Warden mustn't answer within the same
// wait, so (b) and (c) are seen to hang on her emit. Left alone, that child
// would keep its flag until the next GM load, whose ready sweep would sign it
// the same way (its requester is `_stats.lastModifiedBy`, Alice, who owns it,
// and no keeper is left to check), so the cleanup deletes both children
// before the sweep leg below reopens the Warden's client.
console.log("\nthe dangling-keeper detach: Alice presses it, the Warden answers");
const DANGLING = "connections-dangling";   // the probeFixture stamp on this leg's actors
const SYNC_WAIT_MS = 10000;
const sameShape = (a, b) => !!a && !!b && Object.keys(a).length === Object.keys(b).length
  && Object.entries(b).every(([id, level]) => a[id] === level);
// Playwright's own polling, which lib.mjs's joins wait with too. Running out
// of time is an answer here (false); any other error is thrown.
const waitFor = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: SYNC_WAIT_MS, polling: 100 })
  .then(() => true, (err) => {
    if (err?.name === "TimeoutError") return false;
    throw err;
  });

/**
 * Press the detach control on one planted child's sheet, on Alice's page, and
 * wait for her write, then for the Warden's answer. In mode "drop" (the
 * control) her `ownershipSync` emits never leave the page. Every shadow comes
 * off in the finally, and the log comes back with them.
 */
const pressDanglingDetach = async (child, mode, flagKey) => {
  const run = { mode };
  try {
    // Made on the Warden's page a moment ago: wait for it to reach hers.
    run.seen = await waitFor(alicePage, (id) => !!game.actors.get(id), child.id);
    if (!run.seen) return run;
    run.armed = await alicePage.evaluate(async ({ childId, mode, flagKey }) => {
      const child = game.actors.get(childId);
      if (!child) return { error: "the planted child isn't on Alice's client" };
      const rec = { log: [], asked: 0, undo: [] };
      globalThis.__abDangling = rec;
      // (a)'s reading: her client's stored copy, by id, in the hook core
      // fires for every write to it, hers and the Warden's.
      const hookId = Hooks.on("updateActor", (doc, _change, _options, userId) => {
        if (doc.id !== childId) return;
        const src = game.actors.get(childId)?._source;
        rec.log.push({
          kind: "update", userId,
          flag: src?.flags?.["air-bladder"]?.[flagKey] ?? null,
          link: src?.system?.connectedTo ?? null,
          formerly: src?.system?.formerlyBelongedTo ?? null,
        });
      });
      rec.undo.push(() => Hooks.off("updateActor", hookId));
      // The emit tap. Every `ownershipSync` this page sends is logged, and in
      // "drop" mode none of them leaves; everything else goes straight through.
      const sock = game.socket;
      const ownEmit = Object.hasOwn(sock, "emit");
      const origEmit = sock.emit;
      sock.emit = function (event, ...args) {
        if (event === `system.${game.system.id}` && args[0]?.action === "ownershipSync") {
          rec.log.push({ kind: "emit", childUuid: args[0].childUuid, dropped: mode === "drop" });
          if (mode === "drop") return this;
        }
        return origEmit.call(this, event, ...args);
      };
      rec.undo.push(() => {
        if (ownEmit) sock.emit = origEmit;
        else delete sock.emit;
      });
      // The parked UI comes back on this page only, as in the legs above.
      const origGet = game.settings.get;
      game.settings.get = function (ns, key, ...rest) {
        // A DOCUMENT request is never shadowed (review #27): core's #setWorld asks
        // get(ns, key, {document: true}) for the Setting document it will update by
        // id, and a value handed back here makes it CREATE a duplicate instead.
        if (rest[0]?.document) return foundry.helpers.ClientSettings.prototype.get.call(this, ns, key, ...rest);
        if (key === "connections-ui-enabled") return true;
        return origGet.call(this, ns, key, ...rest);
      };
      rec.undo.push(() => { game.settings.get = origGet; });
      // Yes to the unlink question, stubbed as the verb leg's break is: a
      // settled DialogV2 outlives its promise in the DOM, so a poll for the
      // live one can find the dead one (dev:container-unlink's note).
      const DialogV2 = foundry.applications.api.DialogV2;
      const origConfirm = DialogV2.confirm;
      DialogV2.confirm = async () => {
        rec.asked++;
        return true;
      };
      rec.undo.push(() => { DialogV2.confirm = origConfirm; });
      rec.undo.push(() => child.sheet.close());
      await child.sheet.render(true);
      return { link: child.system.connectedTo, owner: child.isOwner, flag: child.getFlag("air-bladder", flagKey) ?? null };
    }, { childId: child.id, mode, flagKey });
    if (run.armed.error) return run;
    run.rendered = await waitFor(alicePage, (id) =>
      !!game.actors.get(id)?.sheet?.element?.querySelector(".connection-line .connection-detach"), child.id);
    if (!run.rendered) return run;
    run.pressed = await alicePage.evaluate((id) => {
      const el = game.actors.get(id).sheet.element;
      const label = el.querySelector(".connection-line .connection-label")?.textContent?.trim() ?? "";
      const missing = game.i18n.localize("CAIRN.ConnectedToMissing");
      const control = el.querySelector(".connection-line .connection-detach");
      // Pressed only on the dangling line: on a live keeper's line the same
      // control goes through unlinkOwnedContainer instead.
      if (label === missing && control) control.click();
      return { label, missing, control: !!control };
    }, child.id);
    if (run.pressed.label !== run.pressed.missing || !run.pressed.control) return run;
    run.wrote = await waitFor(alicePage, (aliceId) => {
      const log = globalThis.__abDangling?.log ?? [];
      return log.some((e) => e.kind === "update" && e.userId === aliceId && e.link === "")
        && log.some((e) => e.kind === "emit");
    }, scene.aliceId);
    run.settled = await waitFor(gmPage, ({ id, flagKey, expected }) => {
      const c = game.actors.get(id);
      const own = c?._source.ownership;
      return !!own && Object.keys(own).length === Object.keys(expected).length
        && Object.entries(expected).every(([uid, level]) => own[uid] === level)
        && c.getFlag("air-bladder", flagKey) === undefined;
    }, { id: child.id, flagKey, expected: child.expected });
    run.warden = await gmPage.evaluate(({ id, flagKey }) => {
      const c = game.actors.get(id);
      return {
        exists: !!c,
        ownership: { ...(c?._source.ownership ?? {}) },
        flag: c?.getFlag("air-bladder", flagKey) ?? null,
        link: c?._source.system?.connectedTo ?? null,
      };
    }, { id: child.id, flagKey });
  } finally {
    run.after = await alicePage.evaluate(async () => {
      const rec = globalThis.__abDangling;
      delete globalThis.__abDangling;
      if (!rec) return null;
      const stuck = [];
      for (const undo of rec.undo.reverse()) {
        try {
          await undo();
        } catch (err) {
          stuck.push(err?.message ?? String(err));
        }
      }
      return { log: rec.log, asked: rec.asked, stuck };
    }).catch((err) => ({ log: [], asked: 0, stuck: [err.message] }));
  }
  return run;
};

try {
  const dangling = await writeInPage(gmPage, async ({ aliceId, fixture }) => {
    const Cls = CONFIG.Actor.documentClass;
    const L = CONST.DOCUMENT_OWNERSHIP_LEVELS;
    // An aborted run's leftovers go first, by their stamp.
    for (const a of game.actors.filter((x) => x.getFlag("air-bladder", "probeFixture") === fixture)) await a.delete();
    let bob = game.users.getName("Bob");
    if (!bob) bob = await User.create({ name: "Bob", role: CONST.USER_ROLES.PLAYER });
    const flags = { "air-bladder": { probeFixture: fixture } };
    const keeper = await Cls.create({ name: "ZZ Conn Dangling Keeper", type: "character",
      ownership: { default: 0, [aliceId]: L.OWNER }, flags });
    const deadUuid = keeper.uuid;
    await keeper.delete();
    // Alice owns each child. Bob's OBSERVER stands for a Warden's own grant,
    // which the broken shape keeps, so the shape the Warden has to land is
    // more than a bare default.
    const sackSys = { role: "container", containerClass: "sack", hp: { value: 0, max: 0 }, generationEnabled: false };
    const plant = async (name) => {
      const c = await Cls.create({ name, type: "npc", flags,
        ownership: { default: 0, [aliceId]: L.OWNER, [bob.id]: L.OBSERVER },
        system: { ...sackSys, connectedTo: deadUuid } });
      return { id: c.id, uuid: c.uuid };
    };
    return {
      deadUuid, keeperGone: !game.actors.get(keeper.id),
      leg: await plant("ZZ Conn Dangling Sack"),
      control: await plant("ZZ Conn Dangling Control Sack"),
    };
  }, { aliceId: scene.aliceId, fixture: DANGLING }, { label: "planting the dangling children" });
  // Read on the Warden's client, by id, off the code itself: the flag's key,
  // each child's ownership as planted, and brokenOwnershipShape for it, from
  // the ownership the broker will read (Alice's write doesn't touch it).
  const shapes = await gmPage.evaluate(async ({ ids }) => {
    // eslint-disable-next-line import/no-unresolved -- a path the page serves, not one Node resolves
    const { brokenOwnershipShape, OWNERSHIP_SYNC_FLAG } = await import("/systems/air-bladder/module/connections.js");
    const read = (id) => {
      const c = game.actors.get(id);
      return c ? { planted: { ...c._source.ownership }, expected: brokenOwnershipShape(c) } : {};
    };
    return { flagKey: OWNERSHIP_SYNC_FLAG, leg: read(ids[0]), control: read(ids[1]) };
  }, { ids: [dangling.leg.id, dangling.control.id] });
  dangling.flagKey = shapes.flagKey;
  Object.assign(dangling.leg, shapes.leg);
  Object.assign(dangling.control, shapes.control);
  const changes = (c) => !!c.expected && !sameShape(c.planted, c.expected);
  dangling.keeperGone && changes(dangling.leg) && changes(dangling.control)
    ? ok("precondition: the keeper's gone, the broken shape is a change", JSON.stringify(dangling.leg.expected))
    : fail("precondition: the keeper's gone, the broken shape is a change", JSON.stringify(dangling));

  // Pressed on the dangling branch: her client holds the child with the dead
  // link, she owns it, there's no flag yet, and her sheet says the keeper's gone.
  const dangles = (run) => !!run.armed && !run.armed.error && run.armed.link === dangling.deadUuid
    && run.armed.owner && run.armed.flag === null && run.rendered
    && !!run.pressed?.control && run.pressed.label === run.pressed.missing;
  // Her own write as her client stored it: the one that cleared the link.
  const herWrite = (run) => run.after?.log.find((e) => e.kind === "update" && e.userId === scene.aliceId && e.link === "");
  const emitsAfterHerWrite = (run, uuid) => {
    const log = run.after?.log ?? [];
    const at = log.indexOf(herWrite(run));
    return at >= 0 && log.findIndex((e) => e.kind === "emit" && e.childUuid === uuid) > at;
  };

  const leg = await pressDanglingDetach(dangling.leg, "pass", dangling.flagKey);
  dangles(leg)
    ? ok("precondition: on Alice's client the child dangles", `"${leg.pressed.label}", her detach offered`)
    : fail("precondition: on Alice's client the child dangles",
      JSON.stringify({ armed: leg.armed, rendered: leg.rendered, pressed: leg.pressed }));
  const legWrite = herWrite(leg);
  legWrite?.flag === true && legWrite.formerly === "" && leg.after?.asked === 1
    ? ok("(a) her detach writes the cleared link and the flag together", "read in her own update hook, by id")
    : fail("(a) her detach writes the cleared link and the flag together", JSON.stringify(leg.after));
  emitsAfterHerWrite(leg, dangling.leg.uuid)
    ? ok("   her ownershipSync leaves after that write is stored")
    : fail("   her ownershipSync leaves after that write is stored", JSON.stringify(leg.after?.log));
  leg.settled && leg.warden?.link === "" && sameShape(leg.warden.ownership, dangling.leg.expected)
    ? ok("(b) the Warden's client lands brokenOwnershipShape", JSON.stringify(leg.warden.ownership))
    : fail("(b) the Warden's client lands brokenOwnershipShape",
      JSON.stringify({ warden: leg.warden, expected: dangling.leg.expected }));
  legWrite?.flag === true && leg.warden?.exists && leg.warden.flag === null
    ? ok("(c) and clears the flag she set", "set in her write, gone on the Warden's client")
    : fail("(c) and clears the flag she set", JSON.stringify({ hers: legWrite, warden: leg.warden }));

  const ctl = await pressDanglingDetach(dangling.control, "drop", dangling.flagKey);
  const ctlWrite = herWrite(ctl);
  const dropped = !!ctl.after?.log.some((e) => e.kind === "emit" && e.childUuid === dangling.control.uuid && e.dropped);
  dangles(ctl) && ctlWrite?.flag === true && ctlWrite.formerly === "" && dropped
    ? ok("   control: her write still stores the flag", "her ownershipSync dropped on her own page")
    : fail("   control: her write still stores the flag",
      JSON.stringify({ armed: ctl.armed, pressed: ctl.pressed, after: ctl.after }));
  leg.settled && !ctl.settled && ctl.warden?.flag === true && sameShape(ctl.warden.ownership, dangling.control.planted)
    ? ok(`   control: then the Warden doesn't answer in ${SYNC_WAIT_MS / 1000} s`, "(b) and (c) hang on her emit")
    : fail(`   control: then the Warden doesn't answer in ${SYNC_WAIT_MS / 1000} s`,
      JSON.stringify({ legSettled: leg.settled, settled: ctl.settled, warden: ctl.warden, planted: dangling.control.planted }));
  const stuck = [leg, ctl].flatMap((run) => run.after?.stuck ?? []);
  stuck.length === 0
    ? ok("   Alice's page is put back", "the hook, the emit, the settings read and the confirm")
    : fail("   Alice's page is put back", JSON.stringify(stuck));
} catch (err) {
  fail("the dangling-keeper detach leg ran to its end", err?.message ?? String(err));
} finally {
  // Both children go, flagged or not, before the sweep leg's GM load could
  // sign one.
  const left = await writeInPage(gmPage, async (fixture) => {
    for (const a of game.actors.filter((x) => x.getFlag("air-bladder", "probeFixture") === fixture)) await a.delete();
    return game.actors.filter((x) => x.getFlag("air-bladder", "probeFixture") === fixture).length;
  }, DANGLING, { label: "removing the dangling children" }).catch((err) => err.message);
  if (left !== 0) fail("the dangling children are removed", `${left}`);
}

/* ---- 4. the GM-ready sweep -------------------------------------------------- */

// The flag must be processable with NO GM client alive when it was set: the
// socket emit dies unheard, and the sweep in the ready hook is what catches
// it on the next GM load. Close the GM context FIRST, then let Alice connect.
console.log("\nthe GM-ready sweep catches a flag set while no GM was online");
await gmContext.close();

// "No GM online" is ESTABLISHED here, not assumed: any OTHER live GM session —
// a parked human Warden tab, an orphaned probe process still holding a GM
// login — answers the relay the moment Alice connects, and this leg then reds
// with the SIGNED shape ({flagStillSet:false, dflt:2}). That exact signature
// sat undiagnosed as an intermittent from 2026-08-13 until 2026-09-07, when a
// deliberately parked second Warden session reproduced it byte-for-byte. Poll
// past our own closed context's disconnect broadcast; a GM still active after
// that is somebody else's session, so fail NAMING it rather than measuring a
// world it invalidates.
const gmGone = await alicePage.evaluate(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 48; i++) {
    if (!game.users.some((u) => u.isGM && u.active)) return { gone: true };
    await sleep(250);
  }
  return { gone: false, active: game.users.filter((u) => u.isGM && u.active).map((u) => u.name) };
});
if (gmGone.gone) {
  const sweepSet = await alicePage.evaluate(async ({ pcUuid, sweepUuid }) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const pc = await fromUuid(pcUuid);
    const sweepChild = await fromUuid(sweepUuid);
    const returned = await pc.connectActor(sweepChild);
    // Give any straggler GM three seconds to (wrongly) exist and answer; the
    // flag surviving is the precondition the sweep leg stands on.
    await sleep(3000);
    return {
      returned,
      linked: sweepChild.system.connectedTo === pc.uuid,
      flagStillSet: sweepChild.getFlag("air-bladder", "ownershipSyncPending") === true,
      dflt: sweepChild.ownership.default,
    };
  }, scene);
  sweepSet.returned && sweepSet.linked && sweepSet.flagStillSet
    ? ok("with no GM online the flag WAITS", "link written, nobody answered")
    : fail("with no GM online the flag WAITS", JSON.stringify(sweepSet));
} else {
  fail("with no GM online the flag WAITS",
    `a GM session other than the probe's is still online (${gmGone.active.join(", ")}) — `
    + "a parked Warden tab or an orphaned probe process holds a login; close it and re-run");
  // Still write the link so the rejoin leg below has its document to poll —
  // the foreign GM will sign it instantly, which that leg's shape accepts.
  await alicePage.evaluate(async ({ pcUuid, sweepUuid }) => {
    const pc = await fromUuid(pcUuid);
    await pc.connectActor(await fromUuid(sweepUuid));
  }, scene);
}

gmContext = await browser.newContext({ viewport: VIEWPORT });
gmPage = await gmContext.newPage();
const gmErrors2 = watchErrors(gmPage);
await joinAsGM(gmPage);
await dismissChrome(gmPage);

const swept = await gmPage.evaluate(async ({ sweepUuid, aliceId }) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const L = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  const child = await fromUuid(sweepUuid);
  let done = false;
  for (let i = 0; i < 40 && !done; i++) {
    await sleep(250);
    done = child.ownership.default === L.OBSERVER
      && child.ownership[aliceId] === L.OWNER
      && child.getFlag("air-bladder", "ownershipSyncPending") === undefined;
  }
  return { done, shape: { ...child.ownership } };
}, scene);
swept.done
  ? ok("the next GM load processes it", JSON.stringify(swept.shape))
  : fail("the next GM load processes it", JSON.stringify(swept.shape));

/* ---- cleanup ---------------------------------------------------------------- */

await gmPage.evaluate(async () => {
  for (const a of game.actors.filter((x) => x.name.startsWith("ZZ Conn"))) await a.delete();
});

/* One console error is EXPECTED and is the positive control's own evidence:
   after her break, Alice's attempted write must be refused by the server, and
   Foundry logs that refusal as a console error. So it is filtered here rather
   than in `watchErrors`' global ignore list — a system-wide "lacks permission"
   exemption would blind every other probe to exactly the failures they exist to
   catch. It is REQUIRED, not merely tolerated: if the message stops appearing,
   the write stopped being refused, and the assertion above is passing on a read
   of stale client state. */
const EXPECTED = /User Alice lacks permission to update Actor/i;
const expectedSeen = aliceErrors.some((e) => EXPECTED.test(e));
expectedSeen
  ? ok("   control: the server itself logged the refusal", "her write was refused server-side, not client-side")
  : fail("   control: the server itself logged the refusal", "no permission error — the refusal never reached the server");

const consoleErrors = [...gmErrors, ...gmErrors2, ...aliceErrors].filter((e) => !EXPECTED.test(e));
if (consoleErrors.length) {
  console.error("\nconsole errors:");
  consoleErrors.slice(0, 15).forEach((e) => console.error("  " + e));
  failures++;
}
await browser.close();

console.log(failures ? "\nCONNECTIONS PROBE FAILED\n" : "\nconnections probe passed\n");
process.exit(failures ? 1 : 0);
