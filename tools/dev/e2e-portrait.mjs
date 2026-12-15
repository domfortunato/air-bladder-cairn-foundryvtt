#!/usr/bin/env node
/**
 * Portrait acceptance probe: prove that character generation assigns a random
 * shipped portrait AND its token, that Roll Character leaves both alone unless
 * its Portrait box is ticked, and that the picker's swap keeps the two in step.
 *
 *   node tools/dev/e2e-portrait.mjs      (needs Foundry running, world launched)
 *
 * Steps, driven headless as GM:
 *   1. Fetch the shipped (Aspeheim) manifest; assert it lists paired basenames.
 *   2. Create a generated character; assert actor.img is one of the default
 *      folder's portraits (tlomdev's `humanoid`) and prototypeToken.texture.src
 *      is that same image, since tlomdev ships no token half.
 *   3. Roll Character the way the button does once its dialog has answered:
 *      `actor.sheet._applyRerollParts(parts)`, with every box the dialog
 *      offers this character ticked except Portrait. The box list is read off
 *      the dialog `_promptRerollParts` renders, then the dialog is cancelled.
 *      Assert BOTH survive unchanged, and that the run really re-rolled (it
 *      created items, found by id difference), so a run that did nothing
 *      can't pass. Until the refactor survey of 2026-12-14 (CRIT-1) this step
 *      called `regenerateActor`, the full wipe the checklist replaced on
 *      2026-09-02, which no button reaches.
 *   3b. Control: the same run with Portrait ticked has to change the portrait
 *      and move the token with it, so the claim in step 3 is seen refusing the
 *      one box it's about. randomPortraitInSameFolder never hands back the
 *      current image while its folder holds another, so the odds of landing
 *      on the old portrait are zero; the probe checks the folder holds at
 *      least two, and that the old portrait is in it, before it leans on that.
 *   4. Swap to a different portrait the way the picker does; assert the token
 *      follows.
 *   5. Set a portrait that is NOT shipped (a bare URL); assert the token falls
 *      back to that same image rather than staying on the old paired token.
 *   6. Delete the test actor.
 * Exits non-zero on any failed assertion or console error.
 */

import { chromium } from "playwright";
import { VIEWPORT, joinAsGM, watchErrors, watchdog, trackCreatedActors, sweepCreatedActors } from "./lib.mjs";

const browser = await chromium.launch();
// The fleet's hang guard (review #34): without it a hang runs to the runner's
// 65-minute cap and skips every restore. A bound on a hang, not a timing claim.
watchdog(900000, "dev:portrait");
const page = await browser.newContext({ viewport: VIEWPORT }).then((c) => c.newPage());
const errors = watchErrors(page);
let failed = false;
const fail = (m) => { console.error(`  FAIL  ${m}`); failed = true; };
const ok = (m) => console.log(`  ok    ${m}`);
let messagesAtStart = null;

try {
  await joinAsGM(page);
  await trackCreatedActors(page);
  messagesAtStart = await page.evaluate(() => game.messages.map((msg) => msg.id));

  const r = await page.evaluate(async () => {
    const CG = game.cairn.characterGenerator;

    // 1. The shipped manifest.
    const m = await CG.getPortraitManifest();
    if (!m?.names?.length) return { error: "portrait manifest is empty or unreachable" };
    const manifest = { count: m.names.length, portraitDir: m.portraitDir, tokenDir: m.tokenDir };

    // 2. Generate a character and inspect the assigned art.
    // Pass the source EXPLICITLY. This once dodged a hang: a bare
    // generateCharacter() fell through to promptContentSource(), a
    // DialogV2.wait() that blocks until a human answers, so inside
    // page.evaluate it never returned and the renderer was killed with "Target
    // crashed" rather than anything naming a dialog. It only bit with >1
    // content source enabled, which is why it looked intermittent. That whole
    // class went on 2026-09-11, when the prompt moved out to
    // `createActorInteractive` and the four generators became non-interactive
    // — this hazard, across twenty call sites, is why. Kept because pinning the
    // edition is worth doing for its own sake.
    //
    // The custom-portrait list read is SHADOWED across this create and across
    // both Roll Character runs below, so these legs test the SHIPPED default
    // instead of the Warden's own folder. A non-empty custom folder wins by
    // design, so without this the assertions below are decided by world state
    // rather than by the generator — and in a world carrying custom portraits
    // they simply fail, naming a path that is not a defect. It also keeps the
    // portrait die in 3b inside one known folder, which is what its odds rest
    // on. Read-shadow only, never a write.
    //
    // A DOCUMENT request is never shadowed (review #27): core's #setWorld asks
    // get(ns, key, {document: true}) for the Setting document it will update by
    // id, and the [] below, handed back for that call, made it CREATE a
    // duplicate custom-portrait-list document on every run of this probe.
    const tl = await CG.getTlomdevManifest();
    const defDir = `${tl?.artDir ?? "systems/air-bladder/art/tlomdev"}/humanoid`;
    const defNames = (tl?.categories ?? []).find((c) => c.key === "humanoid")?.names ?? [];
    const origGet = game.settings.get;
    const withShippedPortraits = async (fn) => {
      game.settings.get = function (ns, key, ...rest) {
        if (rest[0]?.document) return foundry.helpers.ClientSettings.prototype.get.call(this, ns, key, ...rest);
        if (key === "custom-portrait-list") return [];
        return origGet.call(this, ns, key, ...rest);
      };
      try {
        return await fn();
      } finally {
        game.settings.get = origGet;
      }
    };
    const actor = await withShippedPortraits(async () =>
      CG.createActorWithCharacter(await CG.generateCharacter(null, "2e")));
    const img1 = actor.img;
    const tok1 = actor.prototypeToken.texture.src;
    const base1 = img1.split("/").pop();
    // The generated default is tlomdev's `humanoid` folder since 2026-08-18
    // (user ruling) — it was the Aspeheim PAIRS before, which is why the token
    // test flipped from "paired art" to "its own token": tlomdev ships no token
    // half, exactly as a custom upload does not.
    const gen = {
      defaultDir: defDir,
      defaultCount: defNames.length,
      imgFromPack: img1.startsWith(defDir + "/"),
      imgIsShipped: defNames.includes(base1),
      tokenPaired: tok1 === img1,
      img: img1,
      token: tok1,
    };

    // 3. Roll Character, the button's second step, with the boxes its dialog
    //    offers. The list is read off the dialog `_promptRerollParts` builds,
    //    then the dialog is cancelled; Cancel resolves null and touches
    //    nothing. The answer is raced against a timeout, because a dialog that
    //    never opened leaves nothing to cancel and the await would hang.
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    const offeredBoxes = async () => {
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
    // Every offered box ticked, Portrait as asked. The box list is read again
    // for each run: the first run deals a new background, and the question
    // rows follow the background's own tables.
    const rollCharacter = async (portrait) => {
      const offered = await offeredBoxes();
      const parts = Object.fromEntries(offered.names.map((n) => [n, n === "portrait" ? portrait : true]));
      const before = new Set(actor.items.map((i) => i.id));
      const imgBefore = actor.img;
      const tokenBefore = actor.prototypeToken.texture.src;
      await withShippedPortraits(() => actor.sheet._applyRerollParts(parts));
      return {
        offered,
        created: actor.items.filter((i) => !before.has(i.id)).length,
        imgBefore,
        tokenBefore,
        img: actor.img,
        token: actor.prototypeToken.texture.src,
      };
    };
    const keep = await rollCharacter(false);

    // 3b. Control: the same run with Portrait ticked. The die's pool is the
    //     folder the current portrait sits in, less the current portrait, so
    //     it can't land on the old one while that folder holds two or more.
    const folderBefore = actor.img.startsWith(defDir + "/") && defNames.includes(actor.img.split("/").pop());
    const reroll = await rollCharacter(true);
    reroll.folderBefore = folderBefore;
    reroll.folderSize = defNames.length;
    reroll.inFolderAfter = reroll.img.startsWith(defDir + "/") && defNames.includes(reroll.img.split("/").pop());

    // 4. Swap to a DIFFERENT shipped portrait the way the picker does, via the
    //    sheet's _setPortrait, and assert the paired token follows.
    const other = m.names.find((n) => n !== base1);
    const otherImg = `${m.portraitDir}/${other}`;
    await actor.sheet._setPortrait(otherImg);
    const swap = {
      img: actor.img === otherImg,
      token: actor.prototypeToken.texture.src === `${m.tokenDir}/${other}`,
      gotToken: actor.prototypeToken.texture.src,
    };

    // 5. A custom (non-shipped) image has no paired token: the token must fall
    //    back to the image itself, never linger on the previous pairing.
    const custom = "https://example.invalid/portrait.png";
    await actor.sheet._setPortrait(custom);
    const fallback = {
      img: actor.img === custom,
      tokenFollows: actor.prototypeToken.texture.src === custom,
      gotToken: actor.prototypeToken.texture.src,
    };

    await actor.delete();
    return { manifest, gen, keep, reroll, swap, fallback };
  });

  if (r.error) {
    fail(r.error);
  } else {
    console.log(`  manifest: ${r.manifest.count} paired images (${r.manifest.portraitDir} / ${r.manifest.tokenDir})`);
    console.log(`  default pool: ${r.gen.defaultCount} images (${r.gen.defaultDir})`);
    r.gen.imgFromPack ? ok("generated portrait comes from the default shipped folder") : fail(`portrait not from ${r.gen.defaultDir}: ${r.gen.img}`);
    r.gen.imgIsShipped ? ok("generated portrait is one of that folder's images") : fail(`portrait not in the default folder's manifest: ${r.gen.img}`);
    r.gen.tokenPaired ? ok(`token is the portrait itself (${r.gen.token.split("/").pop()}) — tlomdev ships no token half`) : fail(`token is not the portrait: ${r.gen.token}`);

    // Step 3's claim, put to both runs: the checklist re-rolled something (it
    // created items), and the portrait and token are what they were. A run
    // that did nothing at all can't pass it.
    const untouched = (run) => run.created > 0 && run.img === run.imgBefore && run.token === run.tokenBefore;
    const file = (p) => String(p ?? "none").split("/").pop();
    const runDetail = (run) => `created ${run.created} item(s) by id difference; `
      + `portrait ${file(run.imgBefore)} -> ${file(run.img)}, token ${file(run.tokenBefore)} -> ${file(run.token)}`;
    const { keep, reroll } = r;
    keep.offered.cancelled && keep.offered.names.includes("portrait") && keep.offered.names.includes("background")
      ? ok(`the Roll Character dialog offered ${keep.offered.names.length} boxes, Portrait and Background among them, and Cancel answered`)
      : fail(`the Roll Character dialog didn't offer what step 3 needs: boxes ${keep.offered.names.join(", ") || "none"}; cancelled ${keep.offered.cancelled}`);
    keep.created > 0
      ? ok(`Roll Character with every box but Portrait re-rolled the character — ${keep.created} item(s) created`)
      : fail("Roll Character with every box but Portrait created no item, so it re-rolled nothing and step 3 proves nothing");
    keep.img === keep.imgBefore
      ? ok("ROLL CHARACTER WITHOUT PORTRAIT KEEPS the portrait")
      : fail(`Roll Character without Portrait changed the portrait — ${runDetail(keep)}`);
    keep.token === keep.tokenBefore
      ? ok("ROLL CHARACTER WITHOUT PORTRAIT KEEPS the token")
      : fail(`Roll Character without Portrait changed the token — ${runDetail(keep)}`);
    // The red-first witness: the same claim, with the one box it's about
    // ticked, has to see the portrait change and the token go with it. Zero
    // odds of landing on the old portrait, but only while the old portrait is
    // in a folder of two or more, so that's part of what this checks.
    const odds = reroll.folderBefore && reroll.folderSize >= 2
      ? `odds of landing on the old portrait 0, its folder holds ${reroll.folderSize}`
      : `the old portrait isn't in the default folder of ${reroll.folderSize}, so the odds of landing on it aren't known`;
    reroll.offered.names.includes("portrait") && reroll.folderBefore && reroll.folderSize >= 2
      && !untouched(reroll) && reroll.created > 0 && reroll.img !== reroll.imgBefore && reroll.token === reroll.img
      ? ok(`control: the same run with Portrait ticked changes the portrait and the token follows it — ${odds}; ${runDetail(reroll)}; still in the folder ${reroll.inFolderAfter}`)
      : fail(`control: the same run with Portrait ticked should change the portrait and move the token with it — ${odds}; ${runDetail(reroll)}; boxes ${reroll.offered.names.join(", ") || "none"}`);

    r.swap.img ? ok("picker swap sets the new portrait") : fail("picker swap did not set the portrait");
    r.swap.token ? ok("picker swap moves the token to the new pairing") : fail(`token did not follow the swap (${r.swap.gotToken})`);

    r.fallback.img ? ok("custom (non-shipped) portrait accepted") : fail("custom portrait not set");
    r.fallback.tokenFollows ? ok("unpaired portrait falls back to itself as the token") : fail(`stale token after custom portrait: ${r.fallback.gotToken}`);
  }
} catch (e) {
  fail(`${e.name}: ${e.message}`);
} finally {
  // Both Roll Character runs tick the whole statline, so each posts the
  // five-roll generation card. Take back the ones this run posted, as
  // dev:barebones does, whatever a leg threw.
  if (messagesAtStart) {
    await page.evaluate(async (before) => {
      const seen = new Set(before);
      const cards = game.messages.filter((msg) => !seen.has(msg.id) && msg.getFlag("air-bladder", "generationRolls"));
      if (cards.length) await ChatMessage.deleteDocuments(cards.map((msg) => msg.id));
    }, messagesAtStart).catch(() => {});
  }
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

console.log(failed ? "\nPORTRAIT PROBE FAILED\n" : "\nportrait probe passed\n");
process.exit(failed ? 1 : 0);
