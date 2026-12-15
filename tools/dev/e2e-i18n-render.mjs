#!/usr/bin/env node
/**
 * The localized surfaces actually RENDER localized.
 *
 * `i18n:check` compares language files to each other and `i18n:source` compares
 * the code to en.json. Neither can see the third failure: a string that IS routed
 * through game.i18n and still comes out English, because the value fed into it is
 * a raw stored token, or because a guard compares stored English against a
 * translated string. Every finding below was that shape, and all of them were
 * invisible in an English world — which is the only world any probe ran in.
 *
 * Method: swap `game.i18n.translations` for a copy carrying UNIQUE SENTINELS for
 * the keys under test, render, and assert the sentinel is what reaches the DOM.
 * A sentinel makes each assertion a real negative control — the pre-fix code
 * emitted the English literal, which no sentinel matches. Restored in a finally.
 */
import { chromium } from "playwright";
import { VIEWPORT, joinAsGM, watchErrors, watchdog, trackCreatedActors, sweepCreatedActors } from "./lib.mjs";

const browser = await chromium.launch();

// The fleet's hang guard (review #34 finding 25): without it a hang runs to
// the runner's 65-minute cap, skips every restore, and the box is never
// marked suspect. A bound on a hang, not a timing claim.
watchdog(600000, "i18n-render probe", () => browser.close());
const page = await browser.newContext({ viewport: VIEWPORT }).then((c) => c.newPage());
const errors = watchErrors(page);
let failed = false;
const fail = (m) => { console.error(`  FAIL  ${m}`); failed = true; };
const ok = (m) => console.log(`  ok    ${m}`);
const is = (got, want, what) =>
  got === want ? ok(`${what} (${JSON.stringify(got)})`) : fail(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// The sentinels are deliberately un-English so a fallback cannot pass by accident.
const S = {
  str: "ZZ-FUE",
  save: "ZZ-salvación de {key}",
  crit: "ZZ-daño crítico — {key}",
  spellbook: "ZZ-hechizo — ",
  // EN dash U+2013, deliberately, and not interchangeable with the line above.
  // The prefix guard derives the parenthesised form by stripping the trailing
  // separator, and it used to do that with a hand-written list of punctuation
  // ([\s—:(-]) that included the EM dash and not the EN dash — which is visually
  // near-identical and is the conventional dash in several of the languages this
  // system ships files for. With both sentinels on an em dash the probe could not
  // see that: it tested the one separator the list happened to contain. One of
  // each is what makes this assertion about separators at all.
  spellscroll: "ZZ-pergamino – ",
  del: "ZZ-¿eliminar {name}?",
  limit: "ZZ-doble clic para cambiar el límite",
  wizard: "ZZ-mago",
  uses: "ZZ-{n} usos",
  // The SINGULAR form, which only Intl.PluralRules can reach. Distinct from
  // the plural sentinel on purpose: "1 uses" passed every check there was.
  usesOne: "ZZ-{n} uso",
  slotOne: "ZZ-{n} espacio",
  edition: "ZZ-Cairn 2ª ed.",
};

// Fatigue's label (refactor survey 2026-12-14, SHEETCTX-16). Its own leg, with
// its own shadow, below the rest: it reads every surface twice, once with
// CAIRN.Fatigue shadowed and once without.
const FATIGUE_SENTINEL = "ZZ-Fatiga";
// Ties with the Fatigue on `sort`, so the display name orders the two: after
// every shipped language's own label (Danish and Polish sort theirs after an
// "M") and before the sentinel.
const MIDPOINT = "ZY Probe Midpoint";
const FATIGUE_FIXTURE = "i18n-render-fatigue";

// An item name that is markup if it isn't escaped (refactor survey 2026-12-14,
// SHEETACT-11): a tag, an ampersand, double quotes and an apostrophe.
const ESC_NAME = `ZZ <i>Esc</i> & "Co" O'Brien`;
const ESC_FIXTURE = "i18n-render-escape";

let out = {};
try {
  await joinAsGM(page);
  await trackCreatedActors(page);

  out = await page.evaluate(async (S) => {
    const r = { cleanup: {} };
    const original = game.i18n.translations;
    game.i18n.translations = foundry.utils.mergeObject(
      foundry.utils.deepClone(original),
      {
        STR: S.str,
        "CAIRN.Save": S.save,
        "CAIRN.CriticalDamageStatusFor": S.crit,
        "CAIRN.SpellbookPrefix": S.spellbook,
        "CAIRN.SpellscrollPrefix": S.spellscroll,
        "CAIRN.EquipmentLimitTip": S.limit,
        "CAIRN.Archetype.Wizard": S.wizard,
        "CAIRN.ContentSource2e": S.edition,
        "CAIRN.NUses": S.uses,
        "CAIRN.NUses_one": S.usesOne,
        "CAIRN.NSlot_one": S.slotOne,
        "CAIRN.Notify": { ConfirmDeleteNamed: S.del },
      },
      { inplace: false }
    );

    const settle = (ms = 400) => new Promise((res) => setTimeout(res, ms));
    const rendered = async (app) => {
      await app.render(true);
      for (let i = 0; i < 30 && !app.element; i++) await settle(150);
      await settle(400);
      return app.element;
    };

    const NS = "air-bladder";
    const limitWas = game.settings.get(NS, "character-inventory-limit");
    try {
      // The equipment-limit tooltip only exists while the limit feature is on.
      // Set it BEFORE the sheet renders: prepareData reads the setting live, but
      // an already-open sheet would never pick it up.
      await game.settings.set(NS, "character-inventory-limit", true);

      // ---- character sheet: ability saves, crit banner, spellbook rows -------
      const gen = await import("/systems/air-bladder/module/character-generator.js");
      const bg = (await game.packs.get("air-bladder.backgrounds-2e").getDocuments())[0];
      const actor = await gen.createActorWithCharacter(await gen.generate2eCharacter(bg));
      r.cleanup.actorId = actor.id;

      // Critical Damage shows only while STR is damaged and the character alive.
      //
      // abNoStatusCard: since 2026-08-07 crossing into Critical Damage posts a
      // chat card, and this probe only wants the SHEET banner. Without the flag
      // every run of it drops a bar into the dev world's log, which nothing here
      // would clean up.
      await actor.update({
        "system.abilities.STR.value": Math.max(1, actor.system.abilities.STR.max - 2),
        "system.critical": true,
      }, { abNoStatusCard: true });
      // enable-glog-magic is the WORLD's to set (the user runs the dev world in
      // GLOG mode), and its create seam converts a plain spellbook to a
      // weightless SCROLL — which then correctly reads the pergamino (scroll)
      // prefix, not the hechizo (spell) one this DISPLAY-localization leg is
      // checking. Shadow the setting OFF for the plant so the authored types
      // stand; never write the world's value (probe-preconditions,
      // negative-controls — the grimoire probe's fixture does the same).
      const origGlogGet = game.settings.get;
      game.settings.get = function (scope, key, ...rest) {
        // A DOCUMENT request is never shadowed (review #27): core's #setWorld asks
        // get(ns, key, {document: true}) for the Setting document it updates by id,
        // and any value handed back makes it CREATE a duplicate. check:probes gates this.
        if (rest[0]?.document) return foundry.helpers.ClientSettings.prototype.get.call(this, scope, key, ...rest);
        if (scope === game.system.id && key === "enable-glog-magic") return false;
        return origGlogGet.call(this, scope, key, ...rest);
      };
      try {
      await actor.createEmbeddedDocuments("Item", [
        { name: "Magic Missile", type: "spellbook" },
        { name: "Spellbook — Hempen Hoop", type: "spellbook" },
        // The doubling guard has to cope with a name that is ALREADY in the
        // display language, which is what the content overlay hands the row for
        // every shipped grant spelled "Spellbook (X)" (Bonekeeper, Half-Witch,
        // Hexenbane, Mountebank, Foundling). Stored translated here rather than
        // driven through an overlay because the helper only ever sees the display
        // string — this is byte-for-byte the input the overlay would give it.
        // Written out, NOT derived from S.spellbook by re-running the strip the
        // helper performs. Re-deriving would make the probe agree with the
        // implementation by construction — the expected string has to come from
        // somewhere the code under test cannot influence, and the assertions
        // further down already compare against these same literals.
        { name: "ZZ-hechizo (Aro de Cáñamo)", type: "spellbook" },
        { name: "ZZ-pergamino (Adherir)", type: "spellbook", system: { scroll: true } },
        { name: "ZZ Probe Torch", type: "item", system: { uses: { value: 3, max: 3 } } },
      ]);
      } finally { game.settings.get = origGlogGet; }

      const root = await rendered(actor.sheet);
      if (!root) throw new Error("character sheet did not render");

      r.saveLabel = root.querySelector('[data-action="rollAbility"][data-ability="STR"]')?.dataset.label ?? null;
      r.abilityText = root.querySelector('[data-action="rollAbility"][data-ability="STR"]')?.textContent.trim() ?? null;
      // Matched out of the sheet text rather than by selector: the banner markup
      // has moved before, and a container selector picks up the neighbouring
      // Overburdened banner too.
      // The template joins label and text with "<strong>{label}:</strong>", so
      // stop at the colon.
      r.critBanner = root.textContent.replace(/\s+/g, " ").match(/ZZ-daño crítico — [^\s:]+/)?.[0] ?? null;
      const titles = [...root.querySelectorAll(".cairn-item-title")].map((t) => t.textContent.trim());
      r.spellbookBare = titles.find((t) => /Magic Missile/.test(t)) ?? null;
      r.spellbookPrefixed = titles.find((t) => /Hempen Hoop/.test(t)) ?? null;
      r.spellbookParen = titles.find((t) => /Aro de Cáñamo/.test(t)) ?? null;
      r.spellscrollParen = titles.find((t) => /Adherir/.test(t)) ?? null;
      r.limitTitle = root.querySelector("#set-equipment-limit")?.getAttribute("title") ?? null;
      r.sheetEdition = root.querySelector(".content-source-label")?.textContent.trim() ?? null;
      // The prefix is a DISPLAY affordance: generation must never bake it into a
      // stored name, or a second one gets bolted on at render time forever after.
      // (Folded in from the old spellbook-prefix-probe, which had no npm script
      // and had rotted against AppV1's `sheet.element[0]`.)
      r.storedSpellbookNames = actor.items.filter((i) => i.type === "spellbook").map((i) => i.name);

      // ---- delete confirmation ---------------------------------------------
      const torch = actor.items.find((i) => i.name === "ZZ Probe Torch");
      const pending = actor.deleteOwnedItem(torch.id);
      for (let i = 0; i < 30; i++) {
        const dlg = [...foundry.applications.instances.values()].find((a) => a.constructor.name === "DialogV2");
        // .dialog-content only — the window text also carries the Yes/No labels.
        const body = dlg?.element?.querySelector(".dialog-content") ?? dlg?.element;
        if (body) { r.deleteContent = body.textContent.replace(/\s+/g, " ").trim(); dlg.close(); break; }
        await settle(100);
      }
      await pending;

      // ---- background authoring sheet: the archetype dropdown ---------------
      const [bgItem] = await Item.implementation.create([
        { name: "ZZ Probe Background", type: "background", system: { source: "2e" } },
      ]);
      r.cleanup.bgItemId = bgItem.id;
      const bgRoot = await rendered(bgItem.sheet);
      r.archetypeOptions = bgRoot
        ? [...bgRoot.querySelectorAll("select option")].map((o) => o.textContent.trim()).filter(Boolean)
        : [];
      // The SAME edition label as the character sheet above. It was a second
      // hardcoded map that had already drifted — one sheet said "Cairn Barebones",
      // the other "Barebones" — so both surfaces are read here and compared.
      r.bgEdition = bgRoot?.querySelector(".bg-source-fixed")?.textContent.trim() ?? null;

      // ---- shop chips: a unit noun, not the sheet's field label -------------
      // CAIRN.Uses is "Available uses", the LABEL above the uses input. Borrowed
      // as a unit it read "3 Available uses" — wrong in English, and unfixable in
      // any language where the count does not lead.
      const market = await import("/systems/air-bladder/module/marketplace.js");
      await market.openMarketplace(actor);
      for (let i = 0; i < 30 && !document.querySelector(".marketplace"); i++) await settle(150);
      await settle(500);
      const shop = document.querySelector(".marketplace");
      r.chips = shop
        ? [...shop.querySelectorAll("*")]
            .map((e) => e.textContent.trim())
            .filter((t) => t.startsWith("ZZ-") && t.length < 40)
        : [];
      shop?.closest(".application")?.querySelector('[data-action="close"]')?.click();

      // ---- and the singular, which no chip in the shop happens to exercise ---
      // "{n} uses" rendered "1 uses" on 55 shipped items. The count is chosen by
      // Intl.PluralRules at runtime, so the SINGULAR key is reachable only
      // through formatCount -- read it here, under the same sentinel swap, so a
      // regression cannot hide behind whatever the catalogue happens to stock.
      const utils = await import("/systems/air-bladder/module/utils.js");
      r.usesOne = utils.formatCount("CAIRN.NUses", 1);
      r.usesMany = utils.formatCount("CAIRN.NUses", 3);
      r.slotOne = utils.formatCount("CAIRN.NSlot", 1);

      // ---- the gold row's TAG rides formatCount too (review #13 #12) ---------
      // items-list.html hardcoded `localize 'CAIRN.NSlot_one' n=1`, which only
      // works in a language shipping the "_one" form: a base-key-only
      // translation rendered the literal key text in the tag, and a language
      // whose plural rules map 1 to "other" (ja, zh) was asked for a key its
      // translator was never told exists. Simulated by deleting the _one form
      // and sentinelling the base key (the shadow is this probe's own clone,
      // so mutating it is safe and the finally restores the original), then
      // giving the actor exactly one filled coin row — the first N coins stay
      // petty, so 2N gold is one row — and reading the RENDERED tag. The
      // derived coinRowSlotTag re-prepares under the mutated shadow on update.
      delete game.i18n.translations.CAIRN.NSlot_one;
      game.i18n.translations.CAIRN.NSlot = "ZZ-{n} base-slot";
      const perSlot = actor.system.coinsPerSlot;
      await actor.update({ "system.gold": perSlot * 2 }, { abNoStatusCard: true });
      const goldRoot = await rendered(actor.sheet);
      r.goldRowTag = goldRoot?.querySelector(".gold-slot-row .cairn-item-tag")?.textContent.trim() ?? null;
    } finally {
      game.i18n.translations = original;
      await game.settings.set(NS, "character-inventory-limit", limitWas);
    }
    return r;
  }, S);

  is(out.saveLabel, S.save.replace("{key}", S.str), "the STR save label localizes the ability name");
  out.abilityText?.includes(S.str)
    ? ok(`the sheet's own STR label matches it (${JSON.stringify(out.abilityText)})`)
    : fail(`sheet STR label is ${JSON.stringify(out.abilityText)}, expected to contain ${JSON.stringify(S.str)}`);
  is(out.critBanner, S.crit.replace("{key}", S.str), "the Critical Damage banner localizes STR");
  is(out.spellbookBare, `${S.spellbook}Magic Missile`, "a bare spellbook name gets the localized prefix");
  is(out.spellbookPrefixed, "Spellbook — Hempen Hoop", "a name already carrying the STORED English prefix is left alone");
  // The guard knew four STORED English forms but only the em-dash LOCALIZED one,
  // so a translated name in the parenthesised shape — the shape every shipped
  // spellbook grant uses — was not recognised and got a second prefix bolted on.
  is(out.spellbookParen, "ZZ-hechizo (Aro de Cáñamo)",
    "a name carrying the LOCALIZED prefix in its parenthesised form is left alone too");
  is(out.spellscrollParen, "ZZ-pergamino (Adherir)", "and the same for a scroll");
  is(out.limitTitle, S.limit, "the equipment-limit tooltip comes from i18n");
  // Edition names were literals on the argument that they are proper names — but
  // CAIRN.ContentSource2e already existed for the source picker and is already in
  // es.json, so a language that adapted it got a picker and a sheet naming the same
  // edition two different ways. Whether to adapt it is the translator's one call.
  out.sheetEdition?.includes(S.edition)
    ? ok(`the character sheet's source line localizes the edition (${JSON.stringify(out.sheetEdition)})`)
    : fail(`character sheet source line is ${JSON.stringify(out.sheetEdition)}, expected to contain ${JSON.stringify(S.edition)}`);
  is(out.bgEdition, S.edition, "and the background sheet names it the SAME way, from the same key");
  const doubled = (out.storedSpellbookNames ?? []).filter((n) => (n.match(/Spellbook —/g) ?? []).length > 1);
  doubled.length === 0
    ? ok(`no STORED spellbook name carries a doubled prefix (${JSON.stringify(out.storedSpellbookNames)})`)
    : fail(`stored spellbook name(s) doubled: ${JSON.stringify(doubled)}`);
  is(out.deleteContent, S.del.replace("{name}", "ZZ Probe Torch"), "the delete confirmation is one translatable sentence");
  out.archetypeOptions?.includes(S.wizard)
    ? ok(`the archetype dropdown localizes its labels (${JSON.stringify(out.archetypeOptions)})`)
    : fail(`archetype options were ${JSON.stringify(out.archetypeOptions)}, expected one to be ${JSON.stringify(S.wizard)}`);
  const usesChip = out.chips?.find((c) => /ZZ-\d+ usos/.test(c));
  usesChip
    ? ok(`shop uses-chips read as a unit, not as a field label (${JSON.stringify(usesChip)})`)
    : fail(`no shop chip matched the CAIRN.NUses sentinel; saw ${JSON.stringify(out.chips)}`);
  is(out.usesOne, "ZZ-1 uso", "a single-use item takes the SINGULAR form (55 shipped items read \"1 uses\")");
  is(out.usesMany, "ZZ-3 usos", "and more than one still takes the plural");
  is(out.slotOne, "ZZ-1 espacio", "the same for slots, whose plural key the gold rows share");
  is(out.goldRowTag, "ZZ-1 base-slot",
    "the gold row's TAG rides formatCount — a base-key-only language gets the base form, never the literal key text");

  // ---- Fatigue's label on every surface that names it (SHEETCTX-16) ------
  // Fatigue is stored in English (FATIGUE_NAME) and relabelled from
  // CAIRN.Fatigue in four places: the inventory row, the sort that places
  // it, the printed row and deleteOwnedItem's confirm. On an English client
  // the label and the stored name are the same word, so a site that reads the
  // stored name looks right. This reads all four, then shadows the key in
  // page with a sentinel and reads them again: each half is the other's
  // control. A sort keyed on the stored name leaves the Fatigue above the
  // midpoint row under the shadow too, and a row, print or confirm that names
  // the stored document reads "Fatigue" there.
  const fat = await page.evaluate(async ({ SENTINEL, MID, FIXTURE }) => {
    const settle = (ms = 400) => new Promise((res) => setTimeout(res, ms));
    const text = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? null;
    const stamped = (a) => a.getFlag("air-bladder", "probeFixture") === FIXTURE;
    // Whatever a killed run left, by stamp.
    for (const a of game.actors.filter(stamped)) await a.delete();
    const hero = await Actor.implementation.create({ name: "ZZ Probe Fatigue Hero", type: "character",
      flags: { "air-bladder": { probeFixture: FIXTURE } } });
    // The module's own way in: the sheet's + and the Party page both call it.
    const fatigue = await hero.addFatigue();
    if (!fatigue) return { error: "addFatigue made no Fatigue on a fresh character" };
    // An explicit non-zero sort, which CairnItem leaves where it is: a tie.
    const [mid] = await hero.createEmbeddedDocuments("Item", [{ name: MID, type: "item", sort: fatigue.sort }]);
    const r = { plain: game.i18n.localize("CAIRN.Fatigue"), tied: !!fatigue.sort && mid.sort === fatigue.sort };
    // The confirm's whole sentence for a name, as the dialog shows it as text.
    const sentence = (name) => {
      const d = document.createElement("div");
      d.innerHTML = game.i18n.format("CAIRN.Notify.ConfirmDeleteNamed", { name });
      return text(d);
    };

    /** The sheet's row and order, the printed row names, and the confirm. */
    const readPass = async () => {
      const p = {};
      await hero.sheet.render(true);
      for (let i = 0; i < 30 && !hero.sheet.element; i++) await settle(150);
      await settle(400);
      const root = hero.sheet.element;
      const rows = [...(root?.querySelectorAll(".cairn-page-items .cairn-items-list-row[data-item-id]") ?? [])];
      const ids = rows.map((row) => row.dataset.itemId);
      p.row = text(rows.find((row) => row.dataset.itemId === fatigue.id)?.querySelector(".cairn-item-title"));
      p.rowFirst = ids.includes(fatigue.id) && ids.includes(mid.id)
        ? ids.indexOf(fatigue.id) < ids.indexOf(mid.id) : null;

      // The printed page, driven the way dev:print drives it: window.open
      // wrapped before the click, print stubbed before the page can call it.
      const origOpen = window.open;
      let popup = null;
      let printed = false;
      try {
        window.open = (...a) => {
          popup = origOpen.apply(window, a);
          Object.defineProperty(popup, "print", { configurable: true, value: () => { printed = true; } });
          return popup;
        };
        root?.querySelector('[data-action="printSheet"]')?.click();
        for (let i = 0; i < 60 && !printed; i++) await settle(150);
      } finally {
        window.open = origOpen;
      }
      p.printed = printed;
      // Each row's name, without its notes.
      p.printNames = [...(popup?.document.querySelectorAll("ul.inv li") ?? [])].map((li) => {
        const copy = li.cloneNode(true);
        copy.querySelector(".notes")?.remove();
        return text(copy);
      });
      popup?.close();

      // deleteOwnedItem's confirm, opened and CANCELLED, never answered:
      // confirmDelete passes rejectClose: false, so closing resolves null and
      // nothing is deleted. The dialog is the DialogV2 that wasn't open before.
      const before = new Set(foundry.applications.instances.keys());
      const pending = hero.deleteOwnedItem(fatigue.id);
      for (let i = 0; i < 30 && p.confirm === undefined; i++) {
        const dlg = [...foundry.applications.instances.values()]
          .find((a) => !before.has(a.id) && a instanceof foundry.applications.api.DialogV2);
        const body = dlg?.element?.querySelector(".dialog-content");
        if (body) {
          p.confirm = text(body);
          await dlg.close();
        } else await settle(100);
      }
      // Bounded: with no dialog found, the promise has nothing to settle it.
      await Promise.race([pending, settle(3000)]);
      p.stillThere = hero.items.has(fatigue.id);
      return p;
    };

    r.control = await readPass();
    r.confirmPlain = sentence(r.plain);
    const original = game.i18n.translations;
    try {
      game.i18n.translations = foundry.utils.mergeObject(
        foundry.utils.deepClone(original), { "CAIRN.Fatigue": SENTINEL }, { inplace: false });
      r.shadow = await readPass();
      r.confirmShadow = sentence(SENTINEL);
    } finally {
      game.i18n.translations = original;
    }
    r.restored = game.i18n.localize("CAIRN.Fatigue") === r.plain;
    await hero.sheet.close();
    return r;
  }, { SENTINEL: FATIGUE_SENTINEL, MID: MIDPOINT, FIXTURE: FATIGUE_FIXTURE });

  if (fat.error) {
    fail(`Fatigue leg precondition: ${fat.error}`);
  } else {
    fat.tied
      ? ok("the Fatigue and the midpoint row share one sort, so the display name orders them")
      : fail("Fatigue leg precondition: the midpoint row's sort doesn't tie with the Fatigue's, so the order checks prove nothing");
    for (const [half, p, label, other, first, want] of [
      ["without the shadow", fat.control, fat.plain, FATIGUE_SENTINEL, true, fat.confirmPlain],
      ["with CAIRN.Fatigue shadowed", fat.shadow, FATIGUE_SENTINEL, fat.plain, false, fat.confirmShadow],
    ]) {
      is(p.row, label, `${half}, the Fatigue's inventory row reads the label`);
      p.rowFirst === first
        ? ok(`${half}, the inventory sorts it ${first ? "before" : "after"} ${JSON.stringify(MIDPOINT)}`)
        : fail(`${half}, the inventory should sort the Fatigue ${first ? "before" : "after"} ${JSON.stringify(MIDPOINT)}; fatigue-first was ${JSON.stringify(p.rowFirst)}`);
      const at = p.printNames.indexOf(label);
      const midAt = p.printNames.indexOf(MIDPOINT);
      p.printed && at >= 0 && midAt >= 0 && !p.printNames.includes(other) && (at < midAt) === first
        ? ok(`${half}, the printed row reads ${JSON.stringify(label)}, ${first ? "before" : "after"} the midpoint row`)
        : fail(`${half}, the printed rows (print ${p.printed ? "called" : "never called"}): ${JSON.stringify(p.printNames)}`);
      is(p.confirm, want, `${half}, deleteOwnedItem's confirm names the label`);
      p.stillThere
        ? ok(`${half}, cancelling the confirm deleted nothing`)
        : fail(`${half}, the Fatigue is gone after the confirm was cancelled`);
    }
    fat.restored
      ? ok("the shadow is off again: CAIRN.Fatigue reads the client's own label")
      : fail("CAIRN.Fatigue still reads the sentinel after the leg's finally");
  }

  // ---- a name with markup in deleteOwnedItem's confirm (SHEETACT-11) ------
  // Refactor survey 2026-12-14. The confirm writes the item's name into dialog
  // HTML through actor.js's own escaper. A name holding a tag, an ampersand,
  // double quotes and an apostrophe has to come out as the same text and never
  // as markup: the dialog shows it literally and holds no <i> made from it.
  // Opened and CANCELLED, never answered, as the Fatigue leg does it (closing
  // settles to null, so nothing is deleted). The control builds the same
  // sentence with the name left raw, in a detached element, and both checks
  // have to refuse it.
  const escLeg = await page.evaluate(async ({ NAME, FIXTURE }) => {
    const settle = (ms = 400) => new Promise((res) => setTimeout(res, ms));
    const text = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? null;
    const madeOfName = (root) => [...(root?.querySelectorAll("i") ?? [])].some((el) => el.textContent.trim() === "Esc");
    const stamped = (a) => a.getFlag("air-bladder", "probeFixture") === FIXTURE;
    // Whatever a killed run left, by stamp.
    for (const a of game.actors.filter(stamped)) await a.delete();
    const hero = await Actor.implementation.create({ name: "ZZ Probe Escape Hero", type: "character",
      flags: { "air-bladder": { probeFixture: FIXTURE } } });
    const r = {};
    try {
      const [item] = await hero.createEmbeddedDocuments("Item", [{ name: NAME, type: "item" }], { abNoStatusCard: true });
      r.stored = item.name;
      const KEY = "CAIRN.Notify.ConfirmDeleteNamed";
      // The sentence as text, with the name in it as text.
      const HOLE = "ZZHOLEZZ";
      const asText = document.createElement("div");
      asText.innerHTML = game.i18n.format(KEY, { name: HOLE });
      r.want = text(asText).replace(HOLE, NAME);
      // The control: the same sentence with the name raw.
      const raw = document.createElement("div");
      raw.innerHTML = game.i18n.format(KEY, { name: NAME });
      r.rawText = text(raw);
      r.rawItalic = madeOfName(raw);

      const before = new Set(foundry.applications.instances.keys());
      const pending = hero.deleteOwnedItem(item.id);
      for (let i = 0; i < 30 && r.text === undefined; i++) {
        const dlg = [...foundry.applications.instances.values()]
          .find((a) => !before.has(a.id) && a instanceof foundry.applications.api.DialogV2);
        const body = dlg?.element?.querySelector(".dialog-content");
        if (body) {
          r.text = text(body);
          r.italic = madeOfName(dlg.element);
          await dlg.close();
        } else await settle(100);
      }
      // Bounded: with no dialog found, the promise has nothing to settle it.
      await Promise.race([pending, settle(3000)]);
      r.stillThere = hero.items.has(item.id);
    } finally {
      await hero.delete();
    }
    return r;
  }, { NAME: ESC_NAME, FIXTURE: ESC_FIXTURE });

  if (escLeg.stored !== ESC_NAME) {
    fail(`escape leg precondition: the item was stored as ${JSON.stringify(escLeg.stored)}, not ${JSON.stringify(ESC_NAME)}`);
  } else {
    is(escLeg.text, escLeg.want, "deleteOwnedItem's confirm shows a name with markup as literal text");
    escLeg.text !== undefined && !escLeg.italic
      ? ok("...and holds no <i> made from the name")
      : fail(`the confirm made markup of the name (dialog ${escLeg.text === undefined ? "never found" : "found"})`);
    escLeg.rawText !== escLeg.want && escLeg.rawItalic
      ? ok("control: the same sentence with the name raw fails both checks", JSON.stringify(escLeg.rawText))
      : fail(`control: the raw sentence should fail both checks; text ${JSON.stringify(escLeg.rawText)}, italic ${escLeg.rawItalic}`);
    escLeg.stillThere
      ? ok("cancelling the confirm deleted nothing")
      : fail("the item with markup in its name is gone after the confirm was cancelled");
  }
} catch (e) {
  fail(`${e.name}: ${e.message}`);
} finally {
  // Every actor this run created, generated children included (review #34
  // findings 150, 256, 259) — whatever a leg threw.
  await sweepCreatedActors(page);
  await page.evaluate(async ({ c, fixtures }) => {
    try { await game.actors.get(c?.actorId)?.delete(); } catch { /* gone */ }
    try { await game.items.get(c?.bgItemId)?.delete(); } catch { /* gone */ }
    // The Fatigue and escape legs' characters, by stamp, should the recorder
    // have missed them.
    for (const a of game.actors.filter((x) => fixtures.includes(x.getFlag("air-bladder", "probeFixture")))) {
      try { await a.delete(); } catch { /* gone */ }
    }
  }, { c: out.cleanup ?? {}, fixtures: [FATIGUE_FIXTURE, ESC_FIXTURE] });
  if (errors.length) { console.error("\nconsole errors:"); errors.slice(0, 10).forEach((e) => console.error("  " + e)); failed = true; }
  await browser.close();
}
console.log(failed ? "\nI18N RENDER PROBE FAILED\n" : "\ni18n render probe passed\n");
process.exit(failed ? 1 : 0);
