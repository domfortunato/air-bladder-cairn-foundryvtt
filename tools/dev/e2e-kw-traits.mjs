#!/usr/bin/env node
/**
 * End-to-end check that a real Kettlewright export's traits sentence lands in the
 * eight typed slots plus system.age — the bug where an imported character arrived
 * with empty trait dropdowns and no age, and the whole sentence sitting in Notes.
 *
 *   npm run dev:kw-traits           (dev world on :30000, which runs the working tree)
 *
 * Uses the actual export the bug was reported from
 * (tools/dev/fixtures/kettlewright-solene.json), driven through the real importer
 * in a real Foundry — tools/dev/trait-parse-check.mjs already covers the parser in
 * isolation, so what this adds is the Foundry half: the table lookup that tells
 * virtue from vice, and the values actually reaching the actor.
 *
 * Also holds the summary's question line to its two branches (2026-09-03): a
 * fully-matched run says "matched to their answers." and never mentions Notes,
 * while a second import with one question's wording drifted past the tolerant
 * matcher takes the warn branch ("1 of 2 … kept as text in Notes").
 *
 * The fixture can't prove the virtue/vice lookup on its own: it says "You are
 * Honorable and Craven", Kettlewright's order, which is also what
 * resolveVirtueVice falls back to when the tables can't decide. So the lookup
 * is also asked vice first, which only a working lookup gets right, beside a
 * control pair the tables can't decide (refactor survey 2026-12-14, GEN-11).
 */
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  VIEWPORT, joinAsGM, watchErrors, confirmImportOptions, watchdog,
  plantNamesakes, missingNamesakes, removeNamesakes, trackCreatedActors, sweepCreatedActors,
  stampNewActors, deleteStampedActors,
} from "./lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const fixture = path.join(ROOT, "tools", "dev", "fixtures", "kettlewright-solene.json");

const EXPECTED = {
  physique: "Stout", skin: "Birthmarked", hair: "Long", face: "Pale",
  speech: "Precise", clothing: "Rancid", virtue: "Honorable", vice: "Craven",
};
const EXPECTED_AGE = "36";

const browser = await chromium.launch();

// The fleet's hang guard (review #34 finding 25): without it a hang runs to
// the runner's 65-minute cap, skips every restore, and the box is never
// marked suspect. A bound on a hang, not a timing claim.
watchdog(600000, "kw-traits probe", () => browser.close());
const page = await browser.newPage({ viewport: VIEWPORT });
const errors = watchErrors(page);
await joinAsGM(page);

// A WARDEN'S OWN SOLENE MUST SURVIVE (survey 2026-12-14, PROBE-3). The fixture
// is a real player's export, so a Warden may hold a Solene of their own.
// A killed run never reached its finally: clear what it left, BY STAMP.
await deleteStampedActors(page, ["kw-namesake", "kw-traits"]);
const planted = await plantNamesakes(page, ["Solene"]);

// BY ID DIFFERENCE, never by name (survey 2026-12-14, PROBE-3). This probe
// used to delete every "Solene" in the world before and after the run, so a
// Warden's own imported Solene went with it. The probe's Solene is now the one
// whose id is new, which also keeps a Solene stranded by an aborted run from
// satisfying the waits below, and the finally sweeps only the actors this page
// created (the Shortfall import included), whatever a leg threw. Each is
// stamped kw-traits at creation, for the clear above.
let out, short, vv, lostNamesakes = null;
try {
  await stampNewActors(page, "kw-traits");
  await trackCreatedActors(page);
  const beforeIds = await page.evaluate(() => game.actors.map((a) => a.id));
  await page.evaluate(() => ui.sidebar.changeTab("actors", "primary"));
  await page.waitForTimeout(600);

  page.on("filechooser", (fc) => fc.setFiles(fixture).catch(() => {}));
  await page.evaluate(() => document.querySelector(".import-kettlewright-button")?.click());
  await confirmImportOptions(page);
  // Generous, because resolveGearItem re-reads the gear packs per item: the first
  // import after a pack rebuild or server restart takes ~25s cold, ~3s warm.
  await page.waitForFunction((ids) => game.actors.some((a) => a.name === "Solene" && !ids.includes(a.id)),
    beforeIds, { timeout: 60000 }).catch(() => {});
  // Both windows must be on screen before z-order can be judged: the sheet renders
  // asynchronously after create() resolves, so measuring too early reads a missing
  // sheet as z-index 0 and the assertion passes vacuously.
  //
  // The sheet selector is `.application.cairn.sheet`, not AppV1's `.app.window-app`
  // -- and it is qualified with `.cairn` on purpose, since `.application.sheet`
  // alone would also match a core sheet that happened to be open.
  await page.waitForFunction(
    () => !!document.querySelector(".application.dialog") && !!document.querySelector(".application.cairn.sheet"),
    null, { timeout: 15000 },
  ).catch(() => {});
  await page.waitForTimeout(1200); // let the deferred bringToFront land

  out = await page.evaluate((ids) => {
    const a = game.actors.find((x) => x.name === "Solene" && !ids.includes(x.id));
    const dlg = document.querySelector(".dialog-v2, .application.dialog, dialog.application");
    return {
      created: !!a,
      traits: a?.system?.traits ?? null,
      age: a?.system?.age ?? "",
      // The sentence must NOT also be dumped into Notes once it parsed.
      notesHasTraitBlob: /Physique/i.test(a?.system?.notes ?? ""),
      questions: a?.system?.questions ?? [],
      notes: a?.system?.notes ?? "",
      // This fixture carries no usable portrait URL, so the import must fall back to
      // a random shipped portrait + its paired token rather than the blank default.
      img: a?.img ?? "",
      tokenImg: a?.prototypeToken?.texture?.src ?? "",
      summary: dlg?.textContent?.replace(/\s+/g, " ").trim() ?? "",
      // The summary must sit ABOVE the auto-rendered sheet. The sheet renders after
      // create() resolves and would otherwise bury it — see showImportSummary.
      zDialog: Number(getComputedStyle(dlg ?? document.body).zIndex) || 0,
      zSheet: Number(getComputedStyle(document.querySelector(".application.cairn.sheet") ?? document.body).zIndex) || 0,
    };
  }, beforeIds);

  const dlg = await page.$(".dialog-v2, .application.dialog, dialog.application");
  if (dlg) await dlg.screenshot({ path: "tools/dev/out/kw-traits-summary.png" });

  // Shortfall run (2026-09-03): the same export with ONE question's wording
  // drifted past the tolerant matcher ("keepsake" -> "memento" in the notes
  // blob, a WORD change — spacing and punctuation are forgiven, words are not).
  // The summary must then take the warn branch and point at Notes, which the
  // fully-matched run above must NOT mention. Driven through the exported
  // performKettlewrightImport + showImportSummary pair rather than a second
  // file-chooser dance — same code the button path runs after the file is read.
  const fixtureJson = JSON.parse(readFileSync(fixture, "utf8"));
  short = await page.evaluate(async (json) => {
    const mod = await import("/systems/air-bladder/module/kettlewright-import.js");
    const mutated = { ...json, name: "Solene Shortfall", notes: String(json.notes).replaceAll("keepsake", "memento") };
    const { actor, report } = await mod.performKettlewrightImport(mutated);
    if (!actor) return { error: "shortfall import created no actor" };
    await mod.showImportSummary(actor, report);
    await new Promise((r) => setTimeout(r, 400));
    const summary = [...document.querySelectorAll(".kwi-summary")].pop();
    const qs = actor.system.questions ?? [];
    return {
      report: { questions: report.questions, questionsTotal: report.questionsTotal },
      warnTexts: [...(summary?.querySelectorAll("p.kwi-warn") ?? [])].map((p) => p.textContent.replace(/\s+/g, " ").trim()),
      okTexts: [...(summary?.querySelectorAll("p.kwi-ok") ?? [])].map((p) => p.textContent.replace(/\s+/g, " ").trim()),
      qCount: qs.length,
      a0: qs[0]?.answer ?? "",
      a1: qs[1]?.answer ?? "",
    };
  }, fixtureJson);

  // VIRTUE AND VICE BY THE TABLES, NOT BY POSITION (refactor survey
  // 2026-12-14, GEN-11). Every fixture says "You are <Virtue> and <Vice>",
  // and that's also the order resolveVirtueVice falls back to when the tables
  // can't decide, so a lookup that found nothing still passed every trait
  // check above. Asked vice first, only a working lookup puts each word in its
  // place. The control is the same Craven beside a word neither table holds:
  // the tables can't decide that pair, so it comes back by position with
  // Craven as the virtue, which is the answer a broken lookup would give the
  // vice-first pair. The shipped tables are read first, straight off the pack,
  // so a red means the code and not tables that have changed.
  vv = await page.evaluate(async () => {
    const items = game.cairn.config?.characterGenerator2e?.biography?.items ?? {};
    const words = async (ref) => {
      const [packName, tableName] = String(ref ?? "").split(";");
      const pack = game.packs.get(packName);
      const entry = (await pack?.getIndex())?.find((e) => e.name === tableName);
      const table = entry ? await pack.getDocument(entry._id) : null;
      return Array.from(table?.results ?? [])
        .map((r) => String((r.type === "text" ? r.description || r.name : r.name) ?? "").trim().toLowerCase());
    };
    const [virtues, vices] = await Promise.all([words(items.virtue), words(items.vice)]);
    const kw = game.cairn.kettlewrightImport;
    return {
      tables: {
        honorableIsVirtue: virtues.includes("honorable") && !vices.includes("honorable"),
        cravenIsVice: vices.includes("craven") && !virtues.includes("craven"),
        probeWordInNeither: !virtues.includes("zzprobe") && !vices.includes("zzprobe"),
      },
      viceFirst: await kw.resolveVirtueVice(["Craven", "Honorable"]),
      undecided: await kw.resolveVirtueVice(["Craven", "Zzprobe"]),
    };
  });
} finally {
  // The probe's own cleanup FIRST, then the check: a by-name delete in the
  // cleanup itself must still turn the namesake leg red.
  await sweepCreatedActors(page);
  lostNamesakes = await missingNamesakes(page, planted).catch(() => null);
  await removeNamesakes(page, planted);
  await browser.close();
}

let bad = 0;
const check = (label, got, want) => {
  const ok = got === want;
  if (!ok) bad++;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label.padEnd(10)} ${JSON.stringify(got)}${ok ? "" : `  expected ${JSON.stringify(want)}`}`);
};

if (!out.created) { console.log("  FAIL  no actor was created"); process.exit(1); }
for (const [k, v] of Object.entries(EXPECTED)) check(k, out.traits?.[k] ?? "", v);
check("age", String(out.age), EXPECTED_AGE);
if (out.notesHasTraitBlob) { bad++; console.log("  FAIL  the trait sentence was ALSO duplicated into Notes"); }

// Background questions: the Mountebank prompts, matched to the player's answers.
console.log("");
check("questions", out.questions.length, 2);
check("q0", out.questions[0]?.question ?? "", "How was your fraud exposed?");
check("q1", out.questions[1]?.question ?? "", "What keepsake could always identify you?");
const a0 = out.questions[0]?.answer ?? "";
const a1 = out.questions[1]?.answer ?? "";
check("a0 starts", a0.slice(0, 34), "You were cursed by a hedgewitch fo");
check("a1 starts", a1.slice(0, 34), "Surgeon's Soap: A lye and ash bloc");
// An answer must not swallow the question that follows it.
if (/keepsake/i.test(a0)) { bad++; console.log("  FAIL  answer 0 ran on into question 1"); }
// And the question text must not be left behind in Notes as well.
if (/fraud exposed/i.test(out.notes)) { bad++; console.log("  FAIL  questions were ALSO left in Notes"); }

// Summary wording (2026-09-03): the fully-matched run says so and stops — the
// Notes mention belongs to the shortfall branch alone.
console.log("");
if (!out.summary.includes("Background questions: 2 matched to their answers.")) {
  bad++; console.log(`  FAIL  matched summary line wrong or missing (summary: …${out.summary.slice(0, 180)})`);
} else if (out.summary.includes("Notes tab")) {
  bad++; console.log("  FAIL  the matched summary still points at the Notes tab");
} else {
  console.log('  ok    matched run: "2 matched to their answers." and no Notes mention');
}

// Shortfall run: 1 of 2 matched -> the warn line points at Notes, the ok line
// stays away, and the matched half still landed structured while the drifted
// question claimed no answer.
if (short.error) {
  bad++; console.log(`  FAIL  ${short.error}`);
} else {
  const warn = short.warnTexts.find((t) => t.includes("Background questions"));
  if (warn && warn.includes("1 of 2 matched to their answers") && warn.includes("kept as text in Notes")) {
    console.log(`  ok    shortfall run warns: ${warn}`);
  } else {
    bad++; console.log(`  FAIL  shortfall warn line: ${JSON.stringify(short.warnTexts)}`);
  }
  if (short.okTexts.some((t) => t.includes("Background questions"))) {
    bad++; console.log("  FAIL  the shortfall run ALSO renders an ok questions line");
  }
  check("sf found", `${short.report.questions}/${short.report.questionsTotal}`, "1/2");
  if (!(short.qCount === 2 && short.a0 && !short.a1)) {
    bad++; console.log(`  FAIL  shortfall structure: qCount=${short.qCount} a0=${Boolean(short.a0)} a1=${JSON.stringify(short.a1)}`);
  }
}

// Virtue and vice by the tables, vice first, with the undecided control
// (refactor survey 2026-12-14, GEN-11). The precondition first: without both
// words where the leg expects them, its two lines say nothing about the code.
console.log("");
const T = vv?.tables ?? {};
if (T.honorableIsVirtue && T.cravenIsVice && T.probeWordInNeither) {
  console.log("  ok    precondition: the shipped tables hold Honorable as a virtue, Craven as a vice, Zzprobe in neither");
} else {
  bad++; console.log(`  FAIL  precondition: the shipped Virtue and Vice tables aren't as the leg expects ${JSON.stringify(T)}`);
}
check("vice-first", `${vv?.viceFirst?.virtue}/${vv?.viceFirst?.vice}`, "Honorable/Craven");
check("undecided", `${vv?.undecided?.virtue}/${vv?.undecided?.vice}`, "Craven/Zzprobe");

// A portrait must have been assigned: this export has no absolute image URL, so the
// importer draws one at random exactly as generation does.
console.log("");
const base = (p) => String(p).split("/").pop();
if (!out.img || /mystery-man|\/svg\//i.test(out.img)) {
  bad++;
  console.log(`  FAIL  portrait   no random portrait assigned (img ${JSON.stringify(out.img)})`);
} else if (base(out.img) !== base(out.tokenImg)) {
  bad++;
  console.log(`  FAIL  portrait   token does not pair with the portrait (${base(out.img)} vs ${base(out.tokenImg)})`);
} else {
  console.log(`  ok    portrait   ${out.img} with paired token`);
}

// The summary must open in FRONT of the character sheet, not behind it.
console.log("");
if (!out.zSheet) {
  bad++;
  console.log("  FAIL  z-order    no character sheet on screen — the check would pass vacuously");
} else if (out.zDialog > out.zSheet) {
  console.log(`  ok    z-order    summary ${out.zDialog} > sheet ${out.zSheet}`);
} else {
  bad++;
  console.log(`  FAIL  z-order    summary ${out.zDialog} is behind sheet ${out.zSheet}`);
}

// The Warden's own Solene, planted before the run, is still there.
console.log("");
if (lostNamesakes === null) {
  bad++;
  console.log("  FAIL  namesake   could not check the planted Solene (the page was gone)");
} else if (lostNamesakes.length) {
  bad++;
  console.log(`  FAIL  namesake   a Warden's own Solene was deleted by the probe (${lostNamesakes.length} of ${planted.length})`);
} else {
  console.log("  ok    namesake   a Warden's own Solene survived the run");
}

if (errors.length) { bad++; console.log("Console errors:\n" + errors.join("\n")); }

console.log(`\nsummary dialog: ${out.summary.slice(0, 200)}`);
console.log(bad === 0 ? "\ne2e passed — all 8 traits + age imported" : `\ne2e FAILED — ${bad} problem(s)`);
process.exit(bad === 0 ? 0 : 1);
