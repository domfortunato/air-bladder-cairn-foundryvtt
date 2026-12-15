#!/usr/bin/env node
/**
 * Document-lifecycle probe: the two ways a batch operation can lie to the rest
 * of the world, both from review #2's tail.
 *
 * 1. ROLLING A CHARACTER OR AN NPC MUST FIRE createItem HOOKS. Writing a new
 *    inventory as `items` inside `actor.update(...)` creates the embedded
 *    documents server-side and fires not one createItem hook, so anything
 *    listening (a module, a world script) saw an actor whose inventory changed
 *    with no item ever created. The old character wipe and `regenerateNpc`
 *    both did that once; every path below goes through
 *    `createEmbeddedDocuments` now.
 *
 *    The character half drives Roll Character the way the button does once
 *    its dialog has answered: `actor.sheet._applyRerollParts(parts)`, with
 *    every box the dialog offers that character ticked. The box list is read
 *    off the dialog `_promptRerollParts` renders, then the dialog is
 *    cancelled, so a setting that hides a row (bonds, traits) hides it here
 *    too. Until the refactor survey of 2026-12-14 (CRIT-1) this half called
 *    `regenerateActor`, the full wipe the checklist replaced on 2026-09-02,
 *    which no button reaches. The NPC half calls `regenerateNpc`, which is
 *    what an NPC's own Roll button runs.
 *
 *    The checklist touches only what it lists, so an untagged item survives
 *    it. The probe plants one, and counts hooks against the items the run
 *    CREATED, found by id difference, never against `items.size`. Two
 *    controls put the same assertion where it has to refuse: the abandoned
 *    update({items}) route, which creates an item and fires no hook, and the
 *    checklist with every box unticked, which creates nothing.
 *
 * 2. DELETING A KEEPER MUST UNLINK ITS CHILDREN BEFORE THE DELETE RESOLVES.
 *    `_onDeleteOperation` is awaited by the delete workflow
 *    (client-backend.mjs:478); a per-document `_onDelete` is NOT
 *    (client-backend.mjs:472). So the same work in the wrong hook leaves a
 *    caller that awaits `deleteDocuments` reading a child that still points at
 *    a corpse. The negative control reconstructs the old shape in-page —
 *    operation hook swapped to the base class's, the walk moved to a
 *    `_onDelete` prototype shim — and must see the child still linked at the
 *    moment the delete resolves. If it cannot, the fix is not proven
 *    load-bearing and the probe says so rather than passing.
 *
 *    This leg used to test the same guarantee about a different write: pruning
 *    the deleted container's uuid out of the KEEPER's `system.containers`
 *    array, where the unawaited per-document shape lost a read-modify-write
 *    race with itself and re-dangled the other container's uuid permanently.
 *    That array — and the `container` type that was the other half of it — was
 *    retired on 2026-07-31, so the race is now unreachable by construction and
 *    the surviving batch write is the child-side unlink.
 *
 * Usage: npm run dev:doc-lifecycle
 */
import { chromium } from "playwright";
import { VIEWPORT, joinAsGM, watchErrors, dismissChrome, watchdog } from "./lib.mjs";

let failed = false;
const ok = (m) => console.log(`  ok    ${m}`);
const fail = (m) => { console.error(`  FAIL  ${m}`); failed = true; };
const stage = (name) => console.log(`  stage ${name}`);

const browser = await chromium.launch();
watchdog(240000, "doc-lifecycle probe");
const page = await browser.newContext({ viewport: VIEWPORT }).then((c) => c.newPage());
const errors = watchErrors(page);
await joinAsGM(page);
await dismissChrome(page);

// Stale state must not be able to satisfy a precondition: sweep BEFORE the
// assertions as well as after. Node-side, so a throw in an evaluate cannot
// skip it. By name for the fixtures the probe names itself; by stamp for the
// Roll Character leg's, whose character a ticked Name box renames, and whose
// old background grants are orphaned rather than deleted.
const STAMP = "doc-lifecycle";
const sweepLitter = async () => {
  const swept = await page.evaluate(async (stamp) => {
    const names = [];
    const litter = game.actors.filter((x) => x.name?.startsWith("ZZ Lifecycle")
      || x.getFlag("air-bladder", "probeFixture") === stamp);
    // A rolled background can grant connected containers with PLAIN names
    // (a "Mule"), so sweeping by our prefix alone would strand them. Take a
    // litter actor's kept containers with it, containers first.
    const uuids = new Set(litter.map((a) => a.uuid));
    for (const c of game.actors.filter((x) => uuids.has(x.system?.connectedTo))) {
      names.push(`${c.name} (kept by litter)`);
      await c.delete();
    }
    for (const a of litter) {
      if (!game.actors.get(a.id)) continue;
      names.push(a.name);
      await a.delete();
    }
    return names;
  }, STAMP);
  if (swept.length) console.log(`  note  swept litter: ${swept.join(", ")}`);
};

try {
  await sweepLitter();

  // Two page helpers, so the checklist leg and both of its controls are read
  // the same way.
  await page.evaluate(() => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // The boxes Roll Character offers this actor, read off the dialog its own
    // builder renders, then cancelled. Cancel resolves null and touches
    // nothing. The answer is raced against a timeout, because a dialog that
    // never opened leaves nothing to cancel and the await would hang.
    window.__lifecycleBoxes = async (actor) => {
      // A closing DialogV2 lingers for a tick; wait the old one out first.
      for (let i = 0; i < 20 && document.querySelector("dialog.dialog .reroll-dialog"); i++) await sleep(100);
      const pending = actor.sheet._promptRerollParts();
      let dlg = null;
      for (let i = 0; i < 40 && !dlg; i++) {
        dlg = document.querySelector("dialog.dialog .reroll-dialog");
        if (!dlg) await sleep(150);
      }
      const names = dlg ? [...dlg.querySelectorAll('.reroll-row input[type="checkbox"]')].map((i) => i.name) : [];
      document.querySelector('dialog.dialog button[data-action="cancel"]')?.click();
      const answer = await Promise.race([pending.catch(() => "threw"), sleep(5000).then(() => "timed out")]);
      return { names, cancelled: answer === null };
    };
    // What one write did to an actor's items: the ones it CREATED, found by id
    // difference, against the createItem hooks it fired. An item created and
    // deleted inside the same write fired its hook honestly and is gone by the
    // end, so it counts as transient, not stray.
    window.__lifecycleMeasure = async (actor, write) => {
      const before = new Set(actor.items.map((i) => i.id));
      const hooked = [];
      const deleted = new Set();
      const onCreate = Hooks.on("createItem", (doc) => { if (doc.parent === actor) hooked.push(doc.id); });
      const onDelete = Hooks.on("deleteItem", (doc) => { if (doc.parent === actor) deleted.add(doc.id); });
      try {
        await write();
      } finally {
        Hooks.off("createItem", onCreate);
        Hooks.off("deleteItem", onDelete);
      }
      const created = new Set(actor.items.map((i) => i.id).filter((id) => !before.has(id)));
      const times = (id) => hooked.filter((h) => h === id).length;
      const unique = [...new Set(hooked)];
      return {
        created: created.size,
        hooks: hooked.length,
        missing: [...created].filter((id) => times(id) === 0).length,
        doubled: unique.filter((id) => times(id) > 1).length,
        transient: unique.filter((id) => !created.has(id) && deleted.has(id)).length,
        stray: unique.filter((id) => !created.has(id) && !deleted.has(id)).length,
        size: actor.items.size,
      };
    };
  });

  stage("Roll Character, every box ticked, fires createItem hooks");
  const charRegen = await page.evaluate(async (stamp) => {
    const cg = game.cairn.characterGenerator;
    // Every actor this leg creates is stamped in its create data: the
    // character, the containers its first background grants, and the ones the
    // re-dealt background grants. The sweep finds them by that, since a ticked
    // Name renames the character and the old grants are orphaned, not deleted.
    const stampHook = Hooks.on("preCreateActor", (doc, _data, _options, userId) => {
      if (userId === game.user.id) doc.updateSource({ "flags.air-bladder.probeFixture": stamp });
    });
    try {
      // Source passed explicitly. It USED to be load-bearing: a bare
      // generateCharacter() fell through to the content-source dialog and hung
      // a headless page forever. Since 2026-09-11 the generators open no dialog
      // at all, so this pins the edition rather than dodging a modal.
      const actor = await cg.createActorWithCharacter(await cg.generateCharacter(null, "2e"));
      await actor.update({ name: "ZZ Lifecycle Char" });
      // Untagged, the way a bought or gifted item is. No box reaches it, so it
      // has to come through with its id, and it's why the hooks are counted
      // against the items the run created rather than against items.size.
      const [kept] = await actor.createEmbeddedDocuments("Item", [{ name: "ZZ Lifecycle Untagged", type: "item" }]);
      const offered = await window.__lifecycleBoxes(actor);
      const parts = (ticked) => Object.fromEntries(offered.names.map((n) => [n, ticked]));
      // The control goes first: every box unticked returns before any write
      // (the same early return as {}), so the real run starts from the same
      // actor it would have started from anyway.
      const control = await window.__lifecycleMeasure(actor, () => actor.sheet._applyRerollParts(parts(false)));
      const run = await window.__lifecycleMeasure(actor, () => actor.sheet._applyRerollParts(parts(true)));
      return { id: actor.id, offered, control, run, keptSurvives: actor.items.has(kept.id) };
    } finally {
      Hooks.off("preCreateActor", stampHook);
    }
  }, STAMP);

  stage("mechanism control: the update({items}) route is hook-silent");
  const updateRoute = await page.evaluate(async (id) => {
    const actor = game.actors.get(id);
    return window.__lifecycleMeasure(actor,
      () => actor.update({ items: [{ name: "ZZ Lifecycle Update-Route", type: "item" }] }));
  }, charRegen.id);

  stage("npc regenerate fires createItem hooks");
  // Re-rolled until the NPC is handed something: a Lord or a Politician is
  // handed nothing by ruling, and "hooks 0, items 0" is then no evidence either
  // way (fleet run 20261030T202049Z). Hooks are counted per attempt.
  const npcRegen = await page.evaluate(async () => {
    const cg = game.cairn.characterGenerator;
    const h = await cg.createNpc();
    await h.update({ name: "ZZ Lifecycle NPC" });
    let hooks = 0;
    let tries = 0;
    const hid = Hooks.on("createItem", (doc) => { if (doc.parent === h) hooks++; });
    try {
      do { hooks = 0; tries++; await cg.regenerateNpc(h); } while (!h.items.size && tries < 8);
    } finally {
      Hooks.off("createItem", hid);
    }
    return { hooks, items: h.items.size, tries };
  });

  stage("deleting a keeper unlinks its children before the delete resolves");
  const bulk = await page.evaluate(async () => {
    const Cls = CONFIG.Actor.documentClass;
    const keeper = await Cls.create({ name: "ZZ Lifecycle Keeper", type: "character" });
    const mk = (n) => Cls.create({
      name: `ZZ Lifecycle Crate ${n}`, type: "npc",
      system: { slots: 4, role: "container", connectedTo: keeper.uuid },
    });
    const c1 = await mk("A");
    const c2 = await mk("B");
    keeper.prepareData();
    const linked = keeper.connectedActors().length;
    await Cls.deleteDocuments([keeper.id]);
    // No poll on purpose: _onDeleteOperation is awaited by the delete workflow,
    // so the unlink must already be visible when deleteDocuments resolves.
    const state = [c1, c2].map((c) => ({
      link: game.actors.get(c.id)?.system.connectedTo ?? null,
      former: game.actors.get(c.id)?.system.formerlyBelongedTo ?? null,
    }));
    for (const c of [c1, c2]) await game.actors.get(c.id)?.delete().catch(() => {});
    return { linked, state };
  });

  stage("negative control: the same walk in _onDelete is not awaited");
  const control = await page.evaluate(async () => {
    const Cls = CONFIG.Actor.documentClass;
    const fixedOp = Cls._onDeleteOperation;
    // The WRONG hook, reconstructed: the same child-unlink walk, moved to a
    // per-document callback the workflow fires without awaiting, with the
    // batch-wise fix switched to the base class's no-op.
    Cls._onDeleteOperation = Object.getPrototypeOf(Cls)._onDeleteOperation;
    Cls.prototype._onDelete = async function (options, userId) {
      Object.getPrototypeOf(Object.getPrototypeOf(this))._onDelete.call(this, options, userId);
      if (userId !== game.user.id) return;
      for (const child of game.actors) {
        if (child.system?.connectedTo !== this.uuid) continue;
        await child.update({
          "system.formerlyBelongedTo": this.name,
          "system.connectedTo": "",
        });
      }
    };
    try {
      const keeper = await Cls.create({ name: "ZZ Lifecycle Keeper 2", type: "character" });
      const c1 = await Cls.create({
        name: "ZZ Lifecycle Crate C", type: "npc",
        system: { slots: 4, role: "container", connectedTo: keeper.uuid },
      });
      await Cls.deleteDocuments([keeper.id]);
      // Read IMMEDIATELY. The walk above is in flight: it has yielded at its
      // first `await child.update(...)`, which is a server round-trip and
      // cannot have resolved in the caller's own continuation. That is the
      // whole difference between the two hooks, and it is the reason a caller
      // which awaits a delete can still read a link to a corpse.
      const atResolve = game.actors.get(c1.id)?.system.connectedTo ?? null;
      // Then let it finish, so the cleanup below is not racing it.
      await new Promise((r) => setTimeout(r, 1500));
      const eventually = game.actors.get(c1.id)?.system.connectedTo ?? null;
      await game.actors.get(c1.id)?.delete().catch(() => {});
      return { atResolve, eventually, keeperUuid: keeper.uuid };
    } finally {
      Cls._onDeleteOperation = fixedOp;
      delete Cls.prototype._onDelete;
    }
  });

  console.log("\ndocument lifecycle");
  // The leg's one assertion, put to the checklist run and to both controls:
  // the write created something, every item it created fired exactly one
  // createItem hook, and no hook fired for an item it didn't create.
  const hooksMatch = (r) => r.created > 0 && r.missing === 0 && r.doubled === 0 && r.stray === 0;
  const hookDetail = (r) => `hooks ${r.hooks}, created ${r.created} (by id difference), missing ${r.missing}, `
    + `doubled ${r.doubled}, transient ${r.transient}, stray ${r.stray}, items on the actor ${r.size}`;
  const checks = [
    ["the Roll Character dialog offered this character its boxes, Background among them, and Cancel answered",
      charRegen.offered.cancelled && charRegen.offered.names.includes("background"),
      `boxes ${charRegen.offered.names.join(", ") || "none"}; cancelled ${charRegen.offered.cancelled}`],
    ["Roll Character with every box ticked fires one createItem per item it created",
      hooksMatch(charRegen.run), hookDetail(charRegen.run)],
    ["the planted untagged item comes through the checklist with its id",
      charRegen.keptSurvives, `kept ${charRegen.keptSurvives}`],
    ["control: with every box unticked the checklist creates nothing, and the same assertion refuses it",
      charRegen.control.created === 0 && charRegen.control.hooks === 0 && !hooksMatch(charRegen.control),
      hookDetail(charRegen.control)],
    ["control: the abandoned update({items}) route creates an item and fires no hook, and the same assertion refuses it",
      updateRoute.created === 1 && updateRoute.hooks === 0 && !hooksMatch(updateRoute),
      hookDetail(updateRoute)],
    ["npc regenerate fires one createItem per item",
      npcRegen.hooks > 0 && npcRegen.hooks === npcRegen.items,
      `hooks ${npcRegen.hooks}, items ${npcRegen.items}, ${npcRegen.tries} roll(s)`],
    ["deleting a keeper unlinks and stamps both children, before the delete resolves",
      bulk.linked === 2 && bulk.state.every((s) => s.link === "" && s.former === "ZZ Lifecycle Keeper"),
      `linked ${bulk.linked}, after ${JSON.stringify(bulk.state)}`],
    ["negative control: the same walk in _onDelete is still in flight at resolve",
      control.atResolve === control.keeperUuid && control.eventually === "",
      `atResolve ${JSON.stringify(control.atResolve)}, eventually ${JSON.stringify(control.eventually)}`],
  ];
  for (const [label, pass, detail] of checks) {
    if (pass) ok(`${label} — ${detail}`);
    else fail(`${label} — ${detail}`);
  }

  if (errors.length) { console.log(""); for (const e of errors) fail(`console error: ${e}`); }
} finally {
  await sweepLitter().catch((e) => console.error(`  note  sweep failed: ${e.message}`));
}

console.log(`\n${failed ? "DOC-LIFECYCLE PROBE FAILED" : "doc-lifecycle probe passed"}`);
await browser.close();
process.exit(failed ? 1 : 0);
