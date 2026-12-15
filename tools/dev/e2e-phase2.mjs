#!/usr/bin/env node
/**
 * Phase 2 acceptance probe: prove that a generated 2e character's gear is a live
 * COPY of the editable pool item — so editing the pool and re-dealing the gear
 * shows the change. This is the capability the whole rebuild exists to restore.
 *
 *   node tools/dev/e2e-phase2.mjs        (needs Foundry running, world launched)
 *
 * Steps, driven headless as GM:
 *   1. Find a background whose FIXED startingGear resolves to an armor item.
 *   2. Generate a character with that background; assert the embedded armor item
 *      matches the pool item's armor value AND is equipped (proves clone-from-pool,
 *      not an inline rebuild). Give it one untagged Petty item of its own, a
 *      player's purchase.
 *   3. Edit the pool armor item in place — bump system.armor, stamp a description
 *      marker — with the pack unlocked. (Name is NOT changed: references resolve by
 *      name, so renaming would correctly orphan the reference.)
 *   4. Tick Starting gear on the sheet's Roll Character checklist, as the button
 *      does it: `actor.sheet._applyRerollParts({gear: true})`, the button's own
 *      second step, with the part _promptRerollParts builds for that row (refactor
 *      survey 2026-12-14, CRIT-1; this used to call regenerateActor, which no
 *      button reaches since the checklist replaced that wipe on 2026-09-02). The
 *      armor it re-deals, found by id difference, must carry BOTH edits; the old
 *      copy must be gone, and the background and the purchase kept, because the
 *      box re-deals the current background's grants and leaves the background
 *      and untagged gear alone.
 *      The control runs first, on the same character with the pool already
 *      edited: re-rolling STR alone must deal no armor and leave the old copy
 *      unedited, or the edit checks couldn't tell the Starting gear box from any
 *      re-roll, or from a copy that follows the pool live.
 *   5. Revert the pool item and delete the test actor.
 * Exits non-zero on any failed assertion or console error.
 */

import { chromium } from "playwright";
import { VIEWPORT, joinAsGM, watchErrors, watchdog, trackCreatedActors, sweepCreatedActors } from "./lib.mjs";

const browser = await chromium.launch();
// The fleet's hang guard (review #34): without it a hang runs to the runner's
// 65-minute cap and skips every restore. A bound on a hang, not a timing claim.
watchdog(900000, "dev:phase2");
const page = await browser.newContext({ viewport: VIEWPORT }).then((c) => c.newPage());
const errors = watchErrors(page);
let failed = false;
const fail = (m) => { console.error(`  FAIL  ${m}`); failed = true; };
const ok = (m) => console.log(`  ok    ${m}`);

try {
  await joinAsGM(page);
  await trackCreatedActors(page);

  const r = await page.evaluate(async () => {
    const CG = game.cairn.characterGenerator;
    const gear = await import("/systems/air-bladder/module/gear.js");
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

    const findPoolDoc = async (name) => {
      const lower = String(name).toLowerCase();
      for (const key of gear.CANONICAL_GEAR_PACKS) {
        const p = game.packs.get(key);
        if (!p) continue;
        const d = (await p.getDocuments()).find((x) => x.name.toLowerCase() === lower);
        if (d) return d;
      }
      return null;
    };

    // 1. A background whose fixed startingGear yields an armor item.
    const bgs = await game.packs.get("air-bladder.backgrounds-2e").getDocuments();
    let bg = null, armorName = null;
    for (const b of bgs) {
      for (const ref of b.system.startingGear ?? []) {
        const it = await gear.resolveGearItem(ref.name);
        if (it && it.type === "armor") { bg = b; armorName = it.name; break; }
      }
      if (bg) break;
    }
    if (!bg) return { error: "no background grants an armor item in startingGear" };

    const poolDoc = await findPoolDoc(armorName);
    const packKey = poolDoc.pack;
    const origArmor = poolDoc.system.armor;
    const origDesc = poolDoc.system.description ?? "";

    // 2. Generate with that background; inspect the embedded armor item.
    const data1 = await CG.generate2eCharacter(bg);
    const actor = await CG.createActorWithCharacter(data1);
    const e1 = actor.items.find((i) => i.type === "armor" && i.name.toLowerCase() === armorName.toLowerCase());
    const gen1 = {
      backgroundPersisted: actor.system.backgroundUuid === bg.uuid,
      hasArmor: !!e1,
      equipped: e1?.system.equipped === true,
      matchesPoolValue: e1?.system.armor === origArmor,
      traits: Object.values(actor.system.traits ?? {}).filter(Boolean).length,
      bonds: (actor.system.bonds ?? []).length,
      questions: (actor.system.questions ?? []).length,
      itemCount: actor.items.size,
    };
    // A player's own purchase: no grant tag, and Petty, so it moves no slot
    // count. The Starting gear box re-deals what the background granted, so
    // this has to come through it. Kept by its id; it goes with the actor.
    const [purchase] = await actor.createEmbeddedDocuments("Item",
      [{ name: "ZZ Phase2 Purchase", type: "item", system: { weightless: true } }], { abNoStatusCard: true });

    // 3. Edit the pool item in place (unlock, bump armor, stamp description).
    const pack = game.packs.get(packKey);
    const wasLocked = pack.locked;
    const newArmor = origArmor + 5;
    const marker = "PROBE-EDIT-MARKER-42";
    // Reverted in a finally (review #34): a leg that throws mid-edit would leave
    // the shipped armor edited for the next probe on the same fleet box.
    let gen2, control;
    try {
      if (wasLocked) await pack.configure({ locked: false });
      await poolDoc.update({ "system.armor": newArmor, "system.description": marker });

      // 4. The Roll Character button's second step, called as the button calls
      // it once the checklist is answered. The sheet is open because the
      // button lives on an open sheet: a re-deal ends in `this.render(false)`,
      // which does nothing on a sheet that was never rendered.
      await actor.sheet.render(true);
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline && !actor.sheet.element?.querySelector(".window-content")) await sleep(150);
      // The armor a call dealt: on the actor now and not before it, by id.
      // Not by name alone, because the box leaves everything it doesn't own
      // in place, so an armor of the same name from a question would survive.
      const dealtSince = (ids) => actor.items.filter((i) => !ids.has(i.id) && i.type === "armor"
        && i.name.toLowerCase() === armorName.toLowerCase());

      // THE CONTROL FIRST, with the pool already edited: STR alone, Starting
      // gear unticked, must deal no armor and leave the old copy as it was.
      let ids = new Set(actor.items.map((i) => i.id));
      await actor.sheet._applyRerollParts({ STR: true });
      const old = e1 ? actor.items.get(e1.id) : null;
      control = {
        dealt: dealtSince(ids).length,
        oldKept: !!old,
        oldArmor: old?.system.armor,
        oldHasMarker: (old?.system.description ?? "") === marker,
      };

      ids = new Set(actor.items.map((i) => i.id));
      await actor.sheet._applyRerollParts({ gear: true });
      const dealt = dealtSince(ids);
      const e2 = dealt[0];
      gen2 = {
        hasArmor: dealt.length >= 1,
        armorValue: e2?.system.armor,
        reflectsArmorEdit: e2?.system.armor === newArmor,
        reflectsDescEdit: (e2?.system.description ?? "") === marker,
        oldGone: !!e1 && !actor.items.has(e1.id),
        purchaseKept: actor.items.has(purchase?.id),
        backgroundKept: actor.system.backgroundUuid === bg.uuid,
      };
    } finally {
      // 5. Revert + cleanup.
      await poolDoc.update({ "system.armor": origArmor, "system.description": origDesc });
      if (wasLocked) await pack.configure({ locked: true });
      await actor.sheet?.close();
    }
    await actor.delete();

    return { backgroundName: bg.name, armorName, packKey, origArmor, newArmor, gen1, gen2, control };
  });

  if (r.error) {
    fail(r.error);
  } else {
    console.log(`  bg "${r.backgroundName}" grants "${r.armorName}" (pool ${r.packKey}, armor ${r.origArmor})`);
    r.gen1.backgroundPersisted ? ok("background persisted on generated actor") : fail("backgroundUuid not set");
    r.gen1.hasArmor ? ok("generated character has the armor item") : fail("armor item missing from generated character");
    r.gen1.equipped ? ok("starting armor is equipped") : fail("starting armor not equipped");
    r.gen1.matchesPoolValue ? ok(`armor value matches pool (${r.origArmor}) — a clone, not an inline build`) : fail("armor value does not match pool item");
    r.gen1.traits === 8 ? ok("8 traits generated") : fail(`expected 8 traits, got ${r.gen1.traits}`);
    r.gen1.bonds >= 1 ? ok(`${r.gen1.bonds} bond(s) generated`) : fail("no bonds generated");
    r.gen1.questions >= 1 ? ok(`${r.gen1.questions} question(s) generated`) : fail("no questions generated");

    // Roll Character, Starting gear ticked (the checklist's `gear` part).
    r.gen2.hasArmor ? ok("ticking Starting gear deals the armor item afresh (a new item, by id)") : fail("no armor item dealt by ticking Starting gear");
    r.gen2.reflectsArmorEdit
      ? ok(`EDIT FLOWS THROUGH: armor value is now ${r.newArmor} (was ${r.origArmor})`)
      : fail(`armor edit did NOT flow through (got ${r.gen2.armorValue}, expected ${r.newArmor})`);
    r.gen2.reflectsDescEdit ? ok("EDIT FLOWS THROUGH: description marker present on the re-dealt item") : fail("description edit did NOT flow through");
    // The same read, `items.has(id)`, says one thing went and the other stayed:
    // the old copy was the background's grant, the purchase is nobody's.
    r.gen2.oldGone ? ok("the old armor copy is gone: the box re-deals the background's gear, it doesn't stack another") : fail("the old armor copy is still on the character beside the new one");
    r.gen2.purchaseKept ? ok("the player's untagged item survives: the box deletes only what the background granted") : fail("ticking Starting gear deleted an untagged item it doesn't own");
    r.gen2.backgroundKept ? ok("the background is unchanged: Starting gear re-deals the current background's gear") : fail("ticking Starting gear changed the background");
    r.control.dealt === 0 && r.control.oldKept && r.control.oldArmor === r.origArmor && !r.control.oldHasMarker
      ? ok(`control: re-rolling STR alone deals no armor and leaves the old copy at ${r.origArmor}, unedited, so the edit reaches the character through the Starting gear box and nothing else`)
      : fail(`control: re-rolling STR alone dealt ${r.control.dealt} armor, old copy kept=${r.control.oldKept} at ${r.control.oldArmor}, marker=${r.control.oldHasMarker} — the edit checks above can't tell the box from any re-roll`);
  }
} catch (e) {
  fail(`${e.name}: ${e.message}`);
} finally {
  // Every actor this run created, generated children included (review #34
  // findings 150, 256, 259) — whatever a leg threw.
  await sweepCreatedActors(page);
  if (errors.length) {
    console.error("\nconsole errors:");
    errors.slice(0, 15).forEach((e) => console.error("  " + e));
    failed = true;
  }
  await browser.close();
}

console.log(failed ? "\nPHASE 2 PROBE FAILED\n" : "\nphase 2 probe passed\n");
process.exit(failed ? 1 : 0);
