#!/usr/bin/env node
/**
 * What an import does regardless of what the export says:
 *
 *   1. A background that matches nothing still imports — kept as plain text,
 *      no questions — and the summary says what that cost. (The "Require a
 *      matching background" gate RETIRED 2026-09-01, user ruling: the import
 *      always proceeds, and the options dialog + summary warn instead. Its
 *      refusal leg retired with it.)
 *   2. An imported age is VERBATIM (2026-08-21). The min-age floor and the
 *      max-age ceiling are RETIRED with the age-formula setting: the formula
 *      governs the DICE, and an imported age was never rolled — it joins the
 *      hand-typed age under "nobody's business but the player's". The old
 *      bounds are SHADOWED at their old keys in-page (a read shadow, never a
 *      write), so this leg witnesses the retirement both ways: red while any
 *      bound still clamps, green when the parse lands untouched.
 *
 *   npm run dev:kw-guards        (dev world on :30000, which runs the working tree)
 *
 * All of it goes through the real button — including the options dialog that
 * precedes the file picker — because the rules live in the flow, not the mapping.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  VIEWPORT, joinAsGM, watchErrors, confirmImportOptions, watchdog,
  plantNamesakes, missingNamesakes, removeNamesakes, trackCreatedActors, sweepCreatedActors,
  stampNewActors, deleteStampedActors,
} from "./lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const fixture = path.join(ROOT, "tools", "dev", "fixtures", "kettlewright-solene.json");
const base = JSON.parse(fs.readFileSync(fixture, "utf8"));
const FIXTURE_AGE = 36; // as written in the export's traits sentence
// Shadow values for the RETIRED bounds — both would bind if any bound still
// applied. Derived from the fixture rather than written as literals, so a
// fixture whose age changes keeps them binding instead of silently not.
const FLOOR = FIXTURE_AGE + 4;
const CEILING = FIXTURE_AGE - 4;

// A background no world can have. Derived from the real export so everything else
// about it stays valid — only the one field under test changes.
const bogus = path.join(os.tmpdir(), "kw-guard-bogus.json");
fs.writeFileSync(bogus, JSON.stringify({ ...base, name: "Guardrail", background: "Cheesemonger" }));

const browser = await chromium.launch();

// The fleet's hang guard (review #34 finding 25): without it a hang runs to

// the runner's 65-minute cap, skips every restore, and the box is never

// marked suspect. A bound on a hang, not a timing claim.

watchdog(600000, "kettlewright-guards probe", () => browser.close());
const page = await browser.newPage({ viewport: VIEWPORT });
const errors = watchErrors(page);
await joinAsGM(page);

// A WARDEN'S OWN SOLENE AND GUARDRAIL MUST SURVIVE (survey 2026-12-14,
// PROBE-3). Solene is a real player's export, so a Warden may hold one.
// A killed run never reached its finally: clear what it left, BY STAMP.
await deleteStampedActors(page, ["kw-namesake", "kw-guards"]);
const planted = await plantNamesakes(page, ["Solene", "Guardrail"]);

// BY ID DIFFERENCE, never by name (survey 2026-12-14, PROBE-3). This probe
// used to delete every "Solene" and "Guardrail" in the world before and after
// the run, so a Warden's own imported Solene went with it. The probe's imports
// are now the actors whose ids are new: a stale one from an aborted run can no
// longer satisfy the waits below (the reason the by-name clear existed), and
// the finally sweeps only the actors this page created, whatever a leg threw.
// Each (the WrongDoor pair included) is stamped kw-guards at creation, for the
// clear above.
let chooserOpened = false, cancelState, madeUngated, ungated, madeSolene, aged, wrongDoor, wrongDoorText;
let lostNamesakes = null;
try {
  await stampNewActors(page, "kw-guards");
  await trackCreatedActors(page);
  const beforeIds = await page.evaluate(() => game.actors.map((a) => a.id));
  await page.evaluate(() => ui.sidebar.changeTab?.("actors", "primary") ?? ui.sidebar.activateTab?.("actors"));
  await page.waitForTimeout(600);

  /* 0. Cancel is a refusal (review #9 finding 13) ------------------------------
   * DialogV2 resolves a button as `(await callback(...)) ?? button.action`
   * (dialog.mjs:273), so a Cancel with no callback fell through to the string
   * "cancel" — truthy at the call site — and the Cancel BUTTON proceeded to the
   * file picker with the safety gate silently off. The observable is the picker:
   * this runs BEFORE the answering filechooser listener below is registered, so
   * a wrongly-opened picker is detected, not fed. Fail-witness (run 2026-08-06):
   * with `callback: () => false` removed, chooserOpened=true and this leg is the
   * only red in the run. */
  const detectChooser = () => { chooserOpened = true; };
  page.on("filechooser", detectChooser);
  await page.evaluate(() => document.querySelector(".import-kettlewright-button")?.click());
  await page.waitForSelector(".kwi-options", { timeout: 15000 });
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll(".dialog-v2 button, .application.dialog button, dialog.application button")]
      .find((b) => b.dataset.action === "cancel");
    btn?.click();
  });
  await page.waitForTimeout(2500);
  cancelState = await page.evaluate((ids) => ({
    dialogGone: !document.querySelector(".kwi-options"),
    actors: game.actors.filter((a) => ["Solene", "Guardrail"].includes(a.name) && !ids.includes(a.id)).length,
  }), beforeIds);
  page.off("filechooser", detectChooser);

  let file = bogus;
  page.on("filechooser", (fc) => fc.setFiles(file).catch((e) => console.log("setFiles failed:", e.message)));

  // The button opens an options dialog before the file picker. Answer it the way
  // a Warden would: press the import button (informational since the gate retired).
  const importAndWait = async (expectName) => {
    await page.evaluate(() => document.querySelector(".import-kettlewright-button")?.click());
    await confirmImportOptions(page);
    // ~25s cold (resolveGearItem re-reads the gear packs per item), ~3s warm.
    return page
      .waitForFunction(({ n, ids }) => game.actors.some((a) => a.name === n && !ids.includes(a.id)),
        { n: expectName, ids: beforeIds }, { timeout: 60000 })
      .then(() => true)
      .catch(() => false);
  };

  /* 1. An unmatched background imports anyway, as plain text ------------------- */
  madeUngated = await importAndWait("Guardrail");
  ungated = await page.evaluate((ids) => {
    const a = game.actors.find((x) => x.name === "Guardrail" && !ids.includes(x.id));
    return {
      background: a?.system?.background ?? "",
      uuid: a?.system?.backgroundUuid ?? "",
      questions: (a?.system?.questions ?? []).length,
      // The LAST one: summaries from earlier steps are still on screen, and
      // querySelector would keep returning the first for the rest of the run.
      summary: [...document.querySelectorAll(".kwi-summary")].pop()?.textContent ?? "",
    };
  }, beforeIds);
  // This run's Guardrail goes before the next leg imports; a Warden's stays.
  await page.evaluate(async (ids) => {
    for (const a of game.actors.filter((x) => x.name === "Guardrail" && !ids.includes(x.id))) await a.delete();
  }, beforeIds);

  /* 2. an imported age is VERBATIM (2026-08-21) ---------------------------------
   * A read SHADOW at the retired keys, never a write: the retired settings are no
   * longer registered, so game.settings.set on them would throw — and a shadow is
   * how a probe defeats a fix in-page anyway. Pre-retirement code read min-age /
   * max-age here and would clamp the fixture's 36 to the 40 floor; the fixed
   * importer reads neither, so the age lands as exported and the summary carries
   * no raised/lowered line. Restored in a Node-level finally-equivalent below the
   * read, so a throw inside the import cannot leave the page's settings.get
   * wrapped. */
  file = fixture;
  await page.evaluate(({ floor, ceiling }) => {
    const orig = game.settings.get;
    window.__kwAgeShadow = orig;
    game.settings.get = function (ns, key, ...rest) {
      // A DOCUMENT request is never shadowed (review #27): core's #setWorld asks
      // get(ns, key, {document: true}) for the Setting document it will update by
      // id, and a value handed back here makes it CREATE a duplicate instead.
      if (rest[0]?.document) return foundry.helpers.ClientSettings.prototype.get.call(this, ns, key, ...rest);
      if (ns === "air-bladder" && key === "min-age") return floor;
      if (ns === "air-bladder" && key === "max-age") return ceiling;
      return orig.call(this, ns, key, ...rest);
    };
  }, { floor: FLOOR, ceiling: CEILING });
  try {
    madeSolene = await importAndWait("Solene");
    aged = await page.evaluate((ids) => {
      const a = game.actors.find((x) => x.name === "Solene" && !ids.includes(x.id));
      return { age: a?.system?.age ?? "", summary: [...document.querySelectorAll(".kwi-summary")].pop()?.textContent ?? "" };
    }, beforeIds);
  } finally {
    await page.evaluate(() => {
      if (window.__kwAgeShadow) { game.settings.get = window.__kwAgeShadow; delete window.__kwAgeShadow; }
    });
  }

  // This run's imports go before the last leg; a Warden's stay.
  await page.evaluate(async (ids) => {
    for (const a of game.actors.filter((x) => ["Solene", "Guardrail"].includes(x.name) && !ids.includes(x.id))) await a.delete();
  }, beforeIds);

  /* 3. core's Import Data fed a Kettlewright export refuses with directions ----
   * People confuse the directory's right-click Import Data (a Foundry document
   * dump, replaces the actor) with Import from Kettlewright (a foreign format,
   * mints a new one) — reported 2026-09-02. Feed the REAL fixture to
   * importFromJSON on a planted actor: the override must toast WrongDoor and
   * leave the actor byte-identical, and must NOT throw (the core dialog calls
   * this in a bare .then, so a throw is an unhandled rejection). The control
   * half proves a genuine Foundry export still imports through the same
   * override — refusing everything would pass the first half just as well. */
  wrongDoor = await page.evaluate(async (kw) => {
    const target = await Actor.implementation.create({ name: "ZZ WrongDoor", type: "character" });
    const before = { name: target.name, mtime: target._stats.modifiedTime };
    const warns = [];
    const shadow = (msg, opts) => { warns.push(opts?.format ? game.i18n.format(String(msg), opts.format) : String(msg)); };
    Object.defineProperty(ui.notifications, "warn", { value: shadow, configurable: true, writable: true });
    let threw = null;
    try {
      await target.importFromJSON(JSON.stringify(kw));
    } catch (e) {
      threw = String(e?.message ?? e);
    } finally {
      delete ui.notifications.warn;
    }
    const untouched = target.name === before.name && target._stats.modifiedTime === before.mtime;

    // Control: a real Foundry export (type + system present) still round-trips.
    const source = await Actor.implementation.create({ name: "ZZ WrongDoor Source", type: "character" });
    await source.update({ "system.gold": 77 });
    let controlThrew = null;
    try {
      await target.importFromJSON(JSON.stringify(source.toObject()));
    } catch (e) {
      controlThrew = String(e?.message ?? e);
    }
    const out = {
      warns, threw, untouched,
      shadowLifted: !Object.hasOwn(ui.notifications, "warn"),
      controlThrew,
      controlName: target.name,
      controlGold: target.system.gold,
    };
    await target.delete();
    await source.delete();
    return out;
  }, base);
  wrongDoorText = await page.evaluate(() => game.i18n.localize("CAIRN.KWImport.WrongDoor"));
} finally {
  // The probe's own cleanup FIRST, then the check: a by-name delete in the
  // cleanup itself must still turn the namesake leg red.
  await sweepCreatedActors(page);
  lostNamesakes = await missingNamesakes(page, planted).catch(() => null);
  await removeNamesakes(page, planted);
  await browser.close();
  fs.rmSync(bogus, { force: true });
}

let bad = 0;
const check = (label, ok, detail) => {
  if (!ok) bad++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label.padEnd(16)} ${detail}`);
};

console.log("Cancel on the options dialog");
check("dialog closed", cancelState.dialogGone, "the options dialog is gone");
check("no file picker", !chooserOpened, `chooserOpened=${chooserOpened}`);
check("nothing created", cancelState.actors === 0, `actors=${cancelState.actors}`);

console.log("\nunmatched background imports anyway");
check("imported", madeUngated, `background=${JSON.stringify(ungated.background)}`);
check("kept as text", ungated.background === "Cheesemonger" && !ungated.uuid, `uuid=${JSON.stringify(ungated.uuid)}`);
// No background means no question list to split the answers against.
check("no questions", ungated.questions === 0, `questions=${ungated.questions}`);
check("summary warns", /re-rolled|plain text/i.test(ungated.summary), ungated.summary ? "warning rendered" : "no summary");

console.log("\nimported age is verbatim (the bounds are retired)");
check("imported", madeSolene, `export says ${FIXTURE_AGE}; retired bounds shadowed at ${FLOOR}/${CEILING}`);
check("age verbatim", aged.age === String(FIXTURE_AGE), `age=${JSON.stringify(aged.age)}`);
check("no bound line", !/raised|lowered/i.test(aged.summary) && !!aged.summary,
  aged.summary ? "summary carries no age warning" : "no summary");

console.log("\ncore Import Data fed a Kettlewright export");
check("refused with directions", wrongDoor.warns.some((w) => w === wrongDoorText || w === "CAIRN.KWImport.WrongDoor"),
  `warns=${JSON.stringify(wrongDoor.warns)}`);
check("no throw", wrongDoor.threw === null, `threw=${JSON.stringify(wrongDoor.threw)}`);
check("actor untouched", wrongDoor.untouched, "name and _stats.modifiedTime unchanged");
check("shadow lifted", wrongDoor.shadowLifted, "ui.notifications.warn restored to the prototype");
check("a real Foundry export still imports", wrongDoor.controlThrew === null
  && wrongDoor.controlName === "ZZ WrongDoor Source" && wrongDoor.controlGold === 77,
  `threw=${JSON.stringify(wrongDoor.controlThrew)} name=${JSON.stringify(wrongDoor.controlName)} gold=${JSON.stringify(wrongDoor.controlGold)}`);

console.log("\na Warden's own namesakes");
check("namesakes kept", lostNamesakes?.length === 0,
  lostNamesakes === null
    ? "could not check the planted Solene/Guardrail (the page was gone)"
    : `${planted.length - lostNamesakes.length} of ${planted.length} planted Solene/Guardrail survived the run`);

// No expected console errors remain: the gate refusal that used to log one
// retired with the gate.
if (errors.length) { bad++; console.log("Console errors:\n" + errors.join("\n")); }
console.log(bad === 0 ? "\nguards e2e passed" : `\nguards e2e FAILED — ${bad}`);
process.exit(bad === 0 ? 0 : 1);
