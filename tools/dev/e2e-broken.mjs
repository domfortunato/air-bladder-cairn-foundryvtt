#!/usr/bin/env node
/**
 * Broken items (user ask 2026-11-20): "I need a way to mark an inventory item
 * as BROKEN. When an item is Broken it still takes up a slot but doesn't
 * provide any benefit".
 *
 * The user's picks: broken takes away EVERYTHING MECHANICAL (it cannot be
 * equipped — so no Armor, no damage roll, no Hold shield switch — and its
 * uses / charges controls go; the pips stay so the state still shows), its
 * slot stays, it is marked on the ITEM SHEET only (a "Broken" box, here in
 * the name row), and the row wears a "Broken" tag.
 *
 * Asserts:
 *   1. the item, weapon, armor, object and spellbook sheets carry the Broken
 *      box in the name row, clear of the name, and ticking it stores true; a
 *      Fatigue's sheet has none;
 *   2. on a character, marking the equipped armor broken unequips it, the
 *      Armor box drops, its row wears the tag and loses the hand icon, and the
 *      slots used do not move;
 *   3. a broken weapon loses its damage roll, a broken relic its use / charge
 *      controls (its pips stay);
 *   4. a forced `equipped: true` on a broken item is stripped (the document
 *      holds the invariant, so every path agrees);
 *   5. a broken shield gives no Hold shield switch;
 *   6. a broken weapon is not offered in the Attack window;
 *   7. unticking makes it equippable again, without re-equipping it;
 *   8. a character CREATED with a broken item stored as equipped (inline
 *      `items` on the actor create: core runs no item _preCreate there, so
 *      the stored flag stays true — found walking CT 123, 2026-11-20) still
 *      reads it unequipped: the row is not bold, a weapon has no damage roll,
 *      its Armor does not count, and a shield gives no switch.
 *   9. (review #35) a broken item and an intact one of the same name and
 *      type are not one stack, either way round (findMatchingStack); two
 *      intact ones are;
 *  10. (review #35, GLoG and Grimoires read on IN-PAGE, never written) the
 *      Grimoire's cast picker leaves out a broken bound page;
 *  11. (review #35) a broken Grimoire offers no Transmute on a loose book, a
 *      forced Transmute asks nothing and binds nothing, and castFromGrimoire
 *      itself opens nothing, says nothing and returns null. So does a Cast
 *      forced into the broken Grimoire's row (refactor survey 2026-12-14,
 *      SHEETCTX-8); the same forced Cast on the intact Grimoire opens the
 *      picker, the control that shows it reaches the handler.
 *
 * Added 2026-11-20 (user ask: an icon on each inventory row that marks an
 * item Broken, "to the left of the delete icon (trash can)"; the item sheet's
 * box stays):
 *  12. on a character, an npc and a container, every row that can be broken
 *      carries the control DIRECTLY left of the trash, reading "Mark broken",
 *      its icon game-icons' broken shield (the mask's url fetched); a Fatigue
 *      row has none;
 *  13. a press marks the item broken: the tag shows, the hand goes, an
 *      equipped item is stripped, the control reads "Mark repaired" in the
 *      peril colour (the Broken tag's), not the colour it had intact; a second
 *      press repairs it, and it is not re-equipped;
 *  14. a player OBSERVING the character, pressing the control (forced in if
 *      it is not drawn), writes nothing.
 *
 * Added 2026-11-21 (user ask: "Breaking and unbreaking an item should be
 * Gated by a yes/no dialogue box"):
 *  15. on a character, an npc and a container every row press asks first:
 *      "Mark broken" with the rule line and "Mark {name} broken?"; No writes
 *      nothing; Yes marks it; the repair asks "Mark {name} repaired?";
 *  16. the item sheet's Broken box asks the same: No leaves it unticked and
 *      stores nothing, Yes stores it.
 *  17. (2026-11-21, user: the broken shield "riding the top of the line") the
 *      row's broken-shield icon is centred on the same line as the trash can
 *      beside it: their vertical centres within 1px.
 *
 * Added by review #36:
 *  18. (S12) an item CREATED broken and equipped (createEmbeddedDocuments) is
 *      stored unequipped: `_preCreate` reads the source, not the derived
 *      `system.equipped` prepareData has already forced false;
 *  19. (S12) leg 8's inline items, stored broken AND equipped, do not spring
 *      back equipped when repaired; a repair that asks to equip in the same
 *      write still equips;
 *  20. (S7) the item sheet's Broken box writes the state it ASKED about: with
 *      "Mark broken?" standing, the item is broken from elsewhere, and Yes
 *      leaves it broken (it used to repair it), on a world item and an owned
 *      one; an item deleted while the question stood is not written at all;
 *  21. (S6) the portrait of an item that cannot be edited opens no art
 *      picker and says why: a locked compendium's item names the pack (read
 *      only, nothing written), and an observing player's names the item.
 *
 * Added by the refactor survey 2026-12-14 (SHEETCTX-8):
 *  22. (GLoG and Grimoires read on IN-PAGE, as in 10-11) a broken, unspent
 *      scroll's row draws no Cast; castScroll on it, and a Cast forced into
 *      its row (the row's own handler), each open no dice window, raise no
 *      toast and spend nothing. The same scroll intact draws Cast, and
 *      castScroll on it and the forced Cast each warn that it isn't equipped,
 *      so a toast there would have been heard and the forced press does
 *      reach the handler.
 *
 * Added 2026-12-15 (user ruling, asked whether a crate or cart can have a
 * Torch equipped and lit: "No."), the same invariant for what's in a thing:
 *  23. a container and a transport CREATED with armor stored equipped (the
 *      stored flag stays true, as in leg 8) read it unequipped: Armor 0. Any
 *      write clears the flag, an equip is stripped while the rest of the edit
 *      lands, and armor created in one lands unequipped. An npc's worn armor
 *      stops counting while its Role is container, and counts again when the
 *      Role goes back (the control: the same armor, on a person). A Torch in
 *      one is dev:light-uses leg 13.
 *
 * Added 2026-12-16 (seen walking CT 123 in the light theme):
 *  24. the Broken box is drawn as every other box on its sheet, unticked and
 *      ticked, in both colour schemes. Core's light scheme leaves the box's
 *      font weight to its surroundings, the label around this one is bold,
 *      and a bold empty square is a solid one: it read as ticked. The control,
 *      on each sheet in light, puts the bold back in page and has to read
 *      differently.
 *
 * Added by review #38:
 *  25. a Broken item can't be equipped, so its own sheet's Equipped box is
 *      greyed while it's Broken, on every sheet that has one, and live before
 *      and after (the control). The plain item's stayed live: a tick there
 *      was dropped without a word and the box went on looking ticked.
 *
 * Usage: npm run dev:broken
 */
import { chromium } from "playwright";
import { VIEWPORT, joinAs, joinAsGM, watchErrors, dismissChrome, watchdog } from "./lib.mjs";

const FIXTURE = "e2e-broken";
let failed = false;
const ok = (m) => console.log(`  ok    ${m}`);
const fail = (m) => { console.error(`  FAIL  ${m}`); failed = true; };

const browser = await chromium.launch();
watchdog(360000, "broken probe", async () => { try { await browser.close(); } catch { /* gone */ } });
const gm = await browser.newContext({ viewport: VIEWPORT }).then((c) => c.newPage());
const errors = watchErrors(gm);

const cleanup = async () => {
  try {
    await gm.evaluate(async (fixture) => {
      for (const d of foundry.applications.instances.values()) {
        if (d.element?.classList?.contains("cairn-attack-dialog")) await d.close();
      }
      for (const a of game.actors.filter((x) => x.getFlag("air-bladder", "probeFixture") === fixture)) {
        await a.sheet?.close();
        await a.delete();
      }
      for (const i of game.items.filter((x) => x.getFlag("air-bladder", "probeFixture") === fixture)) {
        await i.sheet?.close();
        await i.delete();
      }
    }, FIXTURE);
  } catch (e) {
    console.error(`  note  cleanup: ${e.message}`);
  }
};

let r = null;
try {
  await joinAsGM(gm);
  await dismissChrome(gm);
  await cleanup();

  r = await gm.evaluate(async (fixture) => {
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    const until = async (fn, ms = 5000) => {
      const t = Date.now();
      while (!fn() && Date.now() - t < ms) await sleep(100);
      return fn();
    };
    const L = (k) => game.i18n.localize(k);
    const flags = { "air-bladder": { probeFixture: fixture } };
    const out = { want: L("CAIRN.Broken") };

    /* ---- 1. the box on five sheets, none on a Fatigue ------------------ */
    out.sheets = {};
    for (const type of ["item", "weapon", "armor", "object", "spellbook"]) {
      const it = await getDocumentClass("Item").create({ name: `ZZ Broken ${type}`, type, flags });
      const sh = it.sheet;
      await sh.render(true);
      await until(() => sh.element?.querySelector?.(".item-sheet-section-name"));
      await sleep(300);
      const row = sh.element.querySelector(".item-sheet-section-name");
      const box = row?.querySelector('input[name="system.broken"]');
      const name = row?.querySelector(".name-input");
      const a = box?.getBoundingClientRect(), b = name?.getBoundingClientRect();
      const res = {
        box: !!box,
        label: box?.closest("label")?.textContent.trim() ?? row?.querySelector(`label[for="${box?.id}"]`)?.textContent.trim() ?? null,
        clear: !!a && !!b && (a.left >= b.right - 0.5 || a.right <= b.left + 0.5),
        shown: !!a && a.width > 0 && a.height > 0,
      };
      // Since 2026-11-21 the box asks first (leg 16): answer Yes.
      const stale = new Set(document.querySelectorAll(".application.dialog"));
      box?.click();
      let dlg = null;
      await until(() => (dlg = [...document.querySelectorAll(".application.dialog")].find((x) => !stale.has(x))), 2000);
      dlg?.querySelector("button[data-action='yes']")?.click();
      await until(() => it._source.system.broken === true, 3000);
      res.stored = it._source.system.broken ?? null;
      out.sheets[type] = res;
      await sh.close();
    }
    {
      const fat = await getDocumentClass("Item").create({ name: "Fatigue", type: "item", flags });
      const sh = fat.sheet;
      await sh.render(true);
      await until(() => sh.element?.querySelector?.(".item-sheet-section-name"));
      await sleep(300);
      out.fatigueBox = !!sh.element.querySelector('input[name="system.broken"]');
      await sh.close();
    }

    /* ---- 2-7. on a character ------------------------------------------ */
    const pc = await getDocumentClass("Actor").create({
      name: "ZZ Broken PC", type: "character", system: { hp: { value: 4, max: 6 } }, flags,
      items: [
        { name: "ZZ Mail", type: "armor", system: { armor: 1, equipped: true } },
        { name: "ZZ Sword", type: "weapon", system: { damageFormula: "1d6", equipped: true } },
        { name: "ZZ Wand", type: "item", system: { relic: true, uses: { value: 2, max: 3 } } },
        { name: "ZZ Kite", type: "armor", system: { armor: 1, equipped: false, shield: true } },
      ],
    }, { abNoStatusCard: true });
    const item = (n) => pc.items.find((i) => i.name === n);
    const sheet = pc.sheet;
    await sheet.render(true);
    await until(() => sheet.element?.querySelector?.(".cairn-shield"));
    await sleep(400);
    const rowOf = (n) => sheet.element.querySelector(`.cairn-items-list-row[data-item-id="${item(n)?.id}"]`);
    const armorShown = () => sheet.element.querySelector('.tab[data-tab="character"] .armor-input')?.value ?? null;
    const rowState = (n) => {
      const row = rowOf(n);
      return {
        tag: [...(row?.querySelectorAll(".cairn-item-tag.tag-broken") ?? [])].map((t) => t.textContent.trim()),
        hand: !!row?.querySelector('[data-action="itemToggleEquipped"]'),
        roll: !!row?.querySelector('[data-action="rollDamage"]'),
        uses: !!row?.querySelector('[data-action="itemAddUse"], [data-action="itemRemoveUse"]'),
        pips: row?.querySelectorAll(".cairn-item-uses i").length ?? 0,
      };
    };
    const breakIt = async (n, v = true) => {
      await item(n).update({ "system.broken": v });
      await until(() => item(n)?._source.system.broken === v, 3000);
      await sleep(500);
    };

    out.before = {
      armor: armorShown(), slots: pc.system.slotsUsed,
      mail: rowState("ZZ Mail"), sword: rowState("ZZ Sword"), wand: rowState("ZZ Wand"),
      // A LIVE switch: since 2026-11-20 it is always drawn, greyed with none to hold.
      shieldSwitch: sheet.element.querySelector(".shield-hold")?.disabled === false,
    };
    // 2
    await breakIt("ZZ Mail");
    out.mail = { equipped: item("ZZ Mail").system.equipped, armor: armorShown(), slots: pc.system.slotsUsed, row: rowState("ZZ Mail") };
    // 3
    await breakIt("ZZ Sword");
    await breakIt("ZZ Wand");
    out.sword = { equipped: item("ZZ Sword").system.equipped, row: rowState("ZZ Sword") };
    out.wand = rowState("ZZ Wand");
    // 4
    await item("ZZ Sword").update({ "system.equipped": true });
    await sleep(400);
    out.forced = item("ZZ Sword")._source.system.equipped;
    // 5
    await breakIt("ZZ Kite");
    out.kiteSwitch = sheet.element.querySelector(".shield-hold")?.disabled === false;
    // 6
    await sheet.changeTab("character", "primary");
    await sleep(200);
    const stale = new Set(document.querySelectorAll(".cairn-attack-dialog"));
    sheet.element.querySelector('.cairn-vital-buttons [data-action="attack"]')?.click();
    let dlg = null;
    await until(() => (dlg = [...document.querySelectorAll(".cairn-attack-dialog")].find((d) => !stale.has(d))));
    out.attackWeapons = dlg ? [...dlg.querySelectorAll('input[name="weapon"]')].map((i) => i.value) : null;
    out.swordId = item("ZZ Sword").id;
    dlg?.querySelector('header [data-action="close"]')?.click();
    await sleep(300);
    // 7
    await breakIt("ZZ Sword", false);
    out.unbroken = { equipped: item("ZZ Sword").system.equipped, row: rowState("ZZ Sword") };
    await sheet.close();

    // 8. Inline creation: the stored flag stays equipped; the derived read must not.
    const pc2 = await getDocumentClass("Actor").create({
      name: "ZZ Broken Inline", type: "character", system: { hp: { value: 4, max: 6 } }, flags,
      items: [
        { name: "ZZ Old Mail", type: "armor", system: { armor: 1, equipped: true, broken: true } },
        { name: "ZZ Old Axe", type: "weapon", system: { damageFormula: "1d6", equipped: true, broken: true } },
      ],
    }, { abNoStatusCard: true });
    const s2 = pc2.sheet;
    await s2.render(true);
    await until(() => s2.element?.querySelector?.(".cairn-shield"));
    await sleep(400);
    const row2 = (n) => s2.element.querySelector(`.cairn-items-list-row[data-item-id="${pc2.items.find((i) => i.name === n)?.id}"]`);
    out.inline = {
      stored: pc2.items.find((i) => i.name === "ZZ Old Mail")?._source.system.equipped ?? null,
      read: pc2.items.find((i) => i.name === "ZZ Old Mail")?.system.equipped ?? null,
      armor: s2.element.querySelector('.tab[data-tab="character"] .armor-input')?.value ?? null,
      mailBold: !!row2("ZZ Old Mail")?.querySelector(".cairn-item-title :is(b, strong)"),
      axeBold: !!row2("ZZ Old Axe")?.querySelector(".cairn-item-title :is(b, strong)"),
      axeRoll: !!row2("ZZ Old Axe")?.querySelector('[data-action="rollDamage"]'),
    };
    await s2.close();

    // 18 (review #36 S12). Created broken AND equipped through the item's own
    // create: _preCreate must strip the STORED flag. Read by the id returned.
    {
      const [made] = await pc2.createEmbeddedDocuments("Item", [
        { name: "ZZ New Helm", type: "armor", system: { armor: 1, equipped: true, broken: true } },
      ]);
      out.createdBroken = { broken: made?._source.system.broken ?? null, stored: made?._source.system.equipped ?? null };
    }
    // 19 (review #36 S12). Leg 8's inline items are STORED broken + equipped
    // (asserted there). Repairing one must not equip it; a repair that itself
    // asks to equip still does.
    {
      const mail = pc2.items.find((i) => i.name === "ZZ Old Mail");
      const axe = pc2.items.find((i) => i.name === "ZZ Old Axe");
      const pre = { mail: mail?._source.system.equipped ?? null, axe: axe?._source.system.equipped ?? null };
      await mail.update({ "system.broken": false });
      await until(() => mail._source.system.broken === false, 3000);
      await axe.update({ "system.broken": false, "system.equipped": true });
      await until(() => axe._source.system.broken === false, 3000);
      out.repairedInline = {
        pre,
        mail: { stored: mail._source.system.equipped, read: mail.system.equipped },
        axe: { stored: axe._source.system.equipped, read: axe.system.equipped },
      };
    }

    // 23 (user ruling 2026-12-15). Nothing in a container or transport is
    // equipped: stored inline, asked for outright, created in it, or worn by
    // an npc whose Role becomes one. Every actor here is this leg's own.
    {
      // A new object for every call: core's Document#update writes `parent`
      // into the one it's given, and the next create would go in there.
      const quiet = () => ({ abNoStatusCard: true });
      const mk = (name, role) => getDocumentClass("Actor").create({ name, type: "npc", system: { role }, flags,
        items: [{ name: "ZZ Cargo Mail", type: "armor", system: { armor: 2, equipped: true } }] }, quiet());
      const mailOf = (a) => a.items.find((i) => i.name === "ZZ Cargo Mail");
      const read = (a) => ({ isThing: a.isThing, stored: mailOf(a)?._source.system.equipped ?? null,
        read: mailOf(a)?.system.equipped ?? null, armor: a.system.armor });
      out.cargo = {};
      for (const role of ["container", "transport"]) {
        const thing = await mk(`ZZ Cargo ${role}`, role);
        const res = out.cargo[role] = { inline: read(thing) };
        await mailOf(thing).update({ "system.cost": 3 }, quiet());
        res.written = { ...read(thing), cost: mailOf(thing)._source.system.cost };
        await mailOf(thing).update({ "system.equipped": true, "system.cost": 4 }, quiet());
        res.asked = { ...read(thing), cost: mailOf(thing)._source.system.cost };
        const [helm] = await thing.createEmbeddedDocuments("Item", [
          { name: "ZZ Cargo Helm", type: "armor", system: { armor: 1, equipped: true } },
        ], quiet());
        res.created = helm?._source.system.equipped ?? null;
      }
      const person = await mk("ZZ Cargo Person", "npc");
      const roles = out.cargo.roles = { person: read(person) };
      await person.update({ "system.role": "container" }, quiet());
      roles.thing = read(person);
      await person.update({ "system.role": "npc" }, quiet());
      roles.back = read(person);
    }

    // 9. Stacking (review #35): a broken item and an intact one of the same
    // name and type are not one stack, either way round; two intact are.
    {
      const { findMatchingStack } = await import("/systems/air-bladder/module/gear.js");
      const pc3 = await getDocumentClass("Actor").create({
        name: "ZZ Broken Stack", type: "character", flags,
        items: [
          { name: "ZZ Rope", type: "item", system: { broken: true } },
          { name: "ZZ Chain", type: "item", system: {} },
        ],
      }, { abNoStatusCard: true });
      out.stack = {
        intactOnBroken: !!findMatchingStack(pc3, { name: "ZZ Rope", type: "item", system: {} }),
        brokenOnIntact: !!findMatchingStack(pc3, { name: "ZZ Chain", type: "item", system: { broken: true } }),
        intactOnIntact: !!findMatchingStack(pc3, { name: "ZZ Chain", type: "item", system: {} }),
      };
    }

    // grimoire.js, for 10-11 and 22. Taken before either installs its
    // settings shadow, so an import that fails can't leave one standing.
    const grim = await import("/systems/air-bladder/module/grimoire.js");

    // 10-11. The Grimoire (review #35), GLoG and Grimoires read ON in-page
    // (never written; put back in the finally): a broken page is not in the
    // cast picker; a broken Grimoire offers no Transmute, a forced Transmute
    // binds nothing, and castFromGrimoire itself opens nothing and says
    // nothing. Nor does the Grimoire's own Cast handler, reached through a
    // Cast forced into its row (refactor survey 2026-12-14, SHEETCTX-8: the
    // handler keeps no broken check of its own, so castFromGrimoire's is the
    // one that keeps it quiet). Pressed while the Grimoire is intact, the
    // same forced Cast opens the picker, which shows it reaches the handler.
    {
      const ns = game.system.id;
      const origGet = game.settings.get;
      game.settings.get = function (scope, key, ...rest) {
        if (rest[0]?.document) return foundry.helpers.ClientSettings.prototype.get.call(this, scope, key, ...rest);
        if (scope === ns && (key === "enable-glog-magic" || key === "glog-grimoires")) return true;
        return origGet.call(this, scope, key, ...rest);
      };
      // Core's warn, info and error all go through notify, so a toast is
      // heard there, and it's still shown. Put back in the finally.
      const notes = ui.notifications;
      const hadOwn = Object.hasOwn(notes, "notify");
      const origNotify = notes.notify;
      const heard = [];
      notes.notify = function (m, ...rest) { heard.push(String(m)); return origNotify.call(this, m, ...rest); };
      const shownNow = () => document.querySelectorAll("#notifications > li").length;
      const dialogs = () => [...foundry.applications.instances.values()].filter((d) => d instanceof foundry.applications.api.DialogV2);
      const closeNew = async (before) => {
        for (const d of dialogs()) if (!before.has(d)) await d.close();
      };
      let s4 = null;
      try {
        const pc4 = await getDocumentClass("Actor").create({
          name: "ZZ Broken Grimoire", type: "character", flags,
          items: [
            { name: "ZZ Grim", type: "item", system: { grimoire: true, grimoirePages: 3, grimoireKey: "zzbroken", equipped: true } },
            { name: "ZZ Page A", type: "spellbook", system: { bound: true, boundTo: "zzbroken" } },
            { name: "ZZ Page B", type: "spellbook", system: { bound: true, boundTo: "zzbroken", broken: true } },
            { name: "ZZ Loose", type: "spellbook", system: {} },
          ],
        }, { abNoStatusCard: true });
        const it4 = (n) => pc4.items.find((i) => i.name === n);
        // 10: the picker.
        let before = new Set(dialogs());
        const pending = grim.castFromGrimoire(pc4);
        let dlg = null;
        await until(() => (dlg = dialogs().find((d) => !before.has(d))));
        await sleep(200);
        out.picker = dlg ? [...dlg.element.querySelectorAll('select[name="page"] option')].map((o) => o.value) : null;
        out.pageIds = { a: it4("ZZ Page A").id, b: it4("ZZ Page B").id };
        await closeNew(before);
        await pending;
        // The Grimoire's own Cast handler, through a Cast forced into its row,
        // the way a stale sheet's click would reach it. Toasts cleared first,
        // then what it said and what it opened (by DialogV2 difference, closed
        // again, which lets the cast's promise settle).
        s4 = pc4.sheet;
        const pressGrim = async () => {
          await s4.render(true);
          const rowOf = () => s4.element?.querySelector?.(`.cairn-items-list-row[data-item-id="${it4("ZZ Grim").id}"]`);
          await until(() => rowOf());
          await sleep(400);
          const row = rowOf();
          ui.notifications.clear();
          heard.length = 0;
          const b = new Set(dialogs());
          if (row) {
            const forced = document.createElement("a");
            forced.dataset.action = "grimoireCast";
            row.append(forced);
            forced.click();
          }
          await until(() => dialogs().some((d) => !b.has(d)), 1500);
          await sleep(300);
          const res = { row: !!row, opened: dialogs().some((d) => !b.has(d)), heard: [...heard], shown: shownNow() };
          await closeNew(b);
          await sleep(300);
          return res;
        };
        out.grimPress = { intact: await pressGrim() };
        // 11: break the Grimoire.
        await it4("ZZ Grim").update({ "system.broken": true });
        await until(() => it4("ZZ Grim")._source.system.broken === true, 3000);
        await s4.render(true);
        await until(() => s4.element?.querySelector?.(".cairn-items-list-row"));
        await sleep(400);
        const looseRow = s4.element.querySelector(`.cairn-items-list-row[data-item-id="${it4("ZZ Loose").id}"]`);
        out.transmute = { offered: !!looseRow?.querySelector('[data-action="pageTransmute"]') };
        before = new Set(dialogs());
        if (looseRow) {
          const forced = document.createElement("a");
          forced.dataset.action = "pageTransmute";
          looseRow.append(forced);
          forced.click();
        }
        await sleep(700);
        out.transmute.asked = dialogs().some((d) => !before.has(d));
        await closeNew(before);
        await sleep(300);
        out.transmute.bound = it4("ZZ Loose")?.system.bound === true;
        out.grimPress.broken = await pressGrim();
        await s4.close();
        ui.notifications.clear();
        heard.length = 0;
        before = new Set(dialogs());
        const cast = await Promise.race([grim.castFromGrimoire(pc4), sleep(1500).then(() => "open")]);
        await sleep(300);
        out.brokenCast = { result: cast === null ? null : String(cast), opened: dialogs().some((d) => !before.has(d)),
          heard: [...heard], shown: shownNow() };
        await closeNew(before);
      } finally {
        game.settings.get = origGet;
        if (hadOwn) notes.notify = origNotify; else delete notes.notify;
        notes.clear();
        await s4?.close();
      }
    }

    // 22 (refactor survey 2026-12-14, SHEETCTX-8). A broken scroll, with GLoG
    // and Grimoires read ON in-page as in 10-11 (never written; put back in
    // the finally). Its row draws no Cast, and castScroll refuses it in
    // silence: no dice window, no toast, nothing spent. So does the row's own
    // handler, reached through a Cast forced into the row, the way a stale
    // sheet's click would. The control is the same scroll intact: its row
    // draws Cast, and castScroll on it and the forced Cast both warn, because
    // it isn't equipped (a broken scroll can't be), which shows a toast would
    // have been heard.
    {
      const ns = game.system.id;
      const notes = ui.notifications;
      const hadOwn = Object.hasOwn(notes, "notify");
      const origNotify = notes.notify;
      const heard = [];
      const castCard = (m) => m.getFlag("air-bladder", "glogCast") || m.content?.includes("grimoire-cast-whisper");
      const msgsBefore = new Set(game.messages.map((m) => m.id));
      const appsBefore = new Set(foundry.applications.instances.keys());
      const newDialogs = (before) => [...foundry.applications.instances.values()]
        .filter((d) => !before.has(d.id) && d instanceof foundry.applications.api.DialogV2);
      // One try, read whole: the toasts cleared first, then what it said, what
      // it opened (DialogV2s by id difference, closed again) and what it gave
      // back. A window left open would hold the cast's promise, hence the race.
      const attempt = async (fn) => {
        notes.clear();
        heard.length = 0;
        const before = new Set(foundry.applications.instances.keys());
        const result = await Promise.race([fn(), sleep(1500).then(() => "DIALOG OPENED")]);
        await sleep(300);
        const opened = newDialogs(before);
        const shown = document.querySelectorAll("#notifications > li").length;
        for (const d of opened) await d.close();
        return { result: result === null ? null : String(result), dialog: opened.length > 0, heard: [...heard], shown };
      };
      const origGet = game.settings.get;
      game.settings.get = function (scope, key, ...rest) {
        if (rest[0]?.document) return foundry.helpers.ClientSettings.prototype.get.call(this, scope, key, ...rest);
        if (scope === ns && (key === "enable-glog-magic" || key === "glog-grimoires")) return true;
        return origGet.call(this, scope, key, ...rest);
      };
      // Core's warn, info and error all go through notify, so a toast is
      // heard there, and it's still shown.
      notes.notify = function (m, ...rest) { heard.push(String(m)); return origNotify.call(this, m, ...rest); };
      let s5 = null;
      try {
        const pc5 = await getDocumentClass("Actor").create({
          name: "ZZ Broken Scroll", type: "character", system: { hp: { value: 4, max: 6 } }, flags,
        }, { abNoStatusCard: true });
        // abNoStatusCard on this leg's writes: they're fixtures, and a
        // change-log card is no part of what it reads.
        const had = new Set(pc5.items.map((i) => i.id));
        await pc5.createEmbeddedDocuments("Item", [
          { name: "ZZ Scroll", type: "spellbook", system: { scroll: true, description: "<p>Light.</p>" } },
        ], { abNoStatusCard: true });
        const scroll = pc5.items.find((i) => !had.has(i.id));
        s5 = pc5.sheet;
        const row5 = () => s5.element?.querySelector?.(`.cairn-items-list-row[data-item-id="${scroll?.id}"]`);
        const look5 = async () => {
          await s5.render(true);
          await until(() => row5());
          await sleep(400);
          return {
            row: !!row5(), cast: !!row5()?.querySelector('[data-action="scrollCast"]'),
            tag: !!row5()?.querySelector(".cairn-item-tag.tag-broken"),
            broken: scroll?._source.system.broken ?? null, equipped: !!scroll?.system.equipped,
            uses: scroll?.system.uses?.value ?? null,
          };
        };
        // The row's own handler, through a Cast forced into the row. On the
        // intact scroll it reaches castScroll and warns, which is what shows
        // the forced press is dispatched at all.
        const press = async () => {
          const row = row5();
          const res = await attempt(async () => {
            const forced = document.createElement("a");
            forced.dataset.action = "scrollCast";
            row?.append(forced);
            forced.click();
            await sleep(700);
            return null;
          });
          return { ...res, row: !!row };
        };
        const intact = await look5();
        intact.call = await attempt(() => grim.castScroll(pc5, scroll));
        intact.pressed = await press();
        // Broken by a write to the planted scroll, as breakIt does above.
        await scroll.update({ "system.broken": true }, { abNoStatusCard: true });
        await until(() => scroll._source.system.broken === true, 3000);
        const broken = await look5();
        broken.call = await attempt(() => grim.castScroll(pc5, scroll));
        broken.pressed = await press();
        broken.after = { uses: scroll?.system.uses?.value ?? null,
          cards: game.messages.filter((m) => !msgsBefore.has(m.id) && castCard(m)).length };
        out.scroll22 = { intact, broken };
      } finally {
        game.settings.get = origGet;
        if (hadOwn) notes.notify = origNotify; else delete notes.notify;
        notes.clear();
        for (const d of newDialogs(appsBefore)) await d.close();
        await s5?.close();
        for (const m of game.messages.filter((x) => !msgsBefore.has(x.id) && castCard(x))) await m.delete();
      }
    }

    // 12-13. The row control, on a character, an npc and a container.
    {
      const want = { mark: L("CAIRN.ItemMarkBroken"), repair: L("CAIRN.ItemMarkRepaired") };
      // The key itself back means the string is missing: never a pass.
      out.rowWant = { ...want, missing: want.mark === "CAIRN.ItemMarkBroken" || want.repair === "CAIRN.ItemMarkRepaired" };
      const loads = new Map();
      const loadsOk = async (url) => {
        if (!url) return false;
        if (!loads.has(url)) loads.set(url, await fetch(url).then((res) => res.ok).catch(() => false));
        return loads.get(url);
      };
      const ITEMS = [
        { name: "ZZ Row Blade", type: "weapon", system: { damageFormula: "1d6", equipped: true } },
        { name: "ZZ Row Rope", type: "item", system: {} },
        { name: "Fatigue", type: "item", system: {} },
      ];
      const actors = {
        character: await getDocumentClass("Actor").create({ name: "ZZ Row PC", type: "character", flags, items: ITEMS }, { abNoStatusCard: true }),
        npc: await getDocumentClass("Actor").create({ name: "ZZ Row NPC", type: "npc", system: { role: "npc" }, flags, items: ITEMS }, { abNoStatusCard: true }),
        container: await getDocumentClass("Actor").create({ name: "ZZ Row Chest", type: "npc", system: { role: "container" }, flags,
          items: ITEMS.filter((i) => i.name !== "Fatigue") }, { abNoStatusCard: true }),
      };
      out.rows = {};
      for (const [kind, a] of Object.entries(actors)) {
        const s = a.sheet;
        await s.render(true);
        await until(() => s.element?.querySelector?.(".cairn-items-list-row"));
        await s.changeTab("items", "primary");
        await sleep(400);
        const it = (n) => a.items.find((i) => i.name === n);
        const rowOf = (n) => s.element.querySelector(`.cairn-items-list-row[data-item-id="${it(n)?.id}"]`);
        const ctl = (n) => rowOf(n)?.querySelector('[data-action="itemToggleBroken"]');
        const read = async (n) => {
          const c = ctl(n);
          const icon = c?.querySelector(".broken-icon");
          const cs = icon ? getComputedStyle(icon) : null;
          const mask = cs?.maskImage || cs?.webkitMaskImage || "";
          const url = /url\("?([^")]+)"?\)/.exec(mask)?.[1] ?? null;
          const tag = rowOf(n)?.querySelector(".cairn-item-tag.tag-broken");
          return {
            present: !!c,
            leftOfTrash: !!c && c.nextElementSibling?.dataset.action === "itemDelete",
            // 17: level with the trash glyph beside it (centres, in px).
            centreOff: (() => {
              const t = c?.nextElementSibling?.querySelector("i")?.getBoundingClientRect();
              const b = icon?.getBoundingClientRect();
              return t && b && t.height && b.height ? Math.abs((t.top + t.height / 2) - (b.top + b.height / 2)) : null;
            })(),
            title: c?.getAttribute("title") ?? null,
            pressed: c?.getAttribute("aria-pressed") ?? null,
            icon: /game-icons\/shields\/([a-z-]+)\.svg/.exec(url ?? "")?.[1] ?? null,
            loads: await loadsOk(url),
            color: cs?.backgroundColor ?? null,
            tag: !!tag,
            tagColor: tag ? getComputedStyle(tag).color : null,
            hand: !!rowOf(n)?.querySelector('[data-action="itemToggleEquipped"]'),
          };
        };
        const res = { blade: await read("ZZ Row Blade"), rope: await read("ZZ Row Rope"),
          fatigue: it("Fatigue") ? (await read("Fatigue")).present : null };
        // 15 (2026-11-21, user ask: "Breaking and unbreaking an item should be
        // Gated by a yes/no dialogue box"): every press asks first. `ask`
        // presses, reads the NEW dialog's title and question, answers it.
        const ask = async (n, answer) => {
          const stale = new Set(document.querySelectorAll(".application.dialog"));
          ctl(n)?.click();
          let d = null;
          await until(() => (d = [...document.querySelectorAll(".application.dialog")].find((x) => !stale.has(x))), 3000);
          await sleep(200);
          const seen = d ? { title: d.querySelector(".window-title")?.textContent.trim() ?? null,
            question: d.querySelector(".cairn-confirm-q")?.textContent.trim() ?? null,
            tip: d.querySelector(".cairn-confirm")?.firstChild?.textContent?.trim() ?? null } : null;
          d?.querySelector(`button[data-action='${answer}']`)?.click();
          await until(() => !d?.isConnected, 3000);
          await sleep(300);
          return seen;
        };
        // The blade on every kind, answered No first (nothing written), then
        // 13: Yes, then the repair (Yes).
        {
          const wasEquipped = it("ZZ Row Blade")?.system.equipped ?? null;
          res.askNo = await ask("ZZ Row Blade", "no");
          res.afterNo = { broken: it("ZZ Row Blade")?._source.system.broken ?? null,
            equipped: it("ZZ Row Blade")?._source.system.equipped ?? null };
          res.askYes = await ask("ZZ Row Blade", "yes");
          await until(() => it("ZZ Row Blade")?._source.system.broken === true, 3000);
          await until(() => ctl("ZZ Row Blade")?.getAttribute("aria-pressed") === "true", 3000);
          await sleep(300);
          res.pressed = { broken: it("ZZ Row Blade")?._source.system.broken ?? null,
            equipped: it("ZZ Row Blade")?._source.system.equipped ?? null, wasEquipped, ...(await read("ZZ Row Blade")) };
          res.askRepair = await ask("ZZ Row Blade", "yes");
          await until(() => it("ZZ Row Blade")?._source.system.broken === false, 3000);
          await until(() => ctl("ZZ Row Blade")?.getAttribute("aria-pressed") === "false", 3000);
          await sleep(300);
          res.repaired = { broken: it("ZZ Row Blade")?._source.system.broken ?? null,
            equipped: it("ZZ Row Blade")?._source.system.equipped ?? null, ...(await read("ZZ Row Blade")) };
        }
        out.rows[kind] = res;
        await s.close();
      }
      // 16. The item sheet's Broken box asks too (the same helper): No puts
      // the box back unticked and stores nothing; Yes stores true.
      {
        const rope = actors.character.items.find((i) => i.name === "ZZ Row Rope");
        const sh = rope.sheet;
        await sh.render(true);
        await until(() => sh.element?.querySelector?.('input[name="system.broken"]'));
        await sleep(300);
        const box = () => sh.element.querySelector('input[name="system.broken"]');
        const tick = async (answer) => {
          const stale = new Set(document.querySelectorAll(".application.dialog"));
          box()?.click();
          let d = null;
          await until(() => (d = [...document.querySelectorAll(".application.dialog")].find((x) => !stale.has(x))), 3000);
          await sleep(200);
          const q = d?.querySelector(".cairn-confirm-q")?.textContent.trim() ?? null;
          d?.querySelector(`button[data-action='${answer}']`)?.click();
          await sleep(900);
          return { asked: !!d, question: q, checked: box()?.checked ?? null, stored: rope._source.system.broken ?? null };
        };
        out.sheetNo = await tick("no");
        out.sheetYes = await tick("yes");
        await sh.close();
      }
      // 20 (review #36 S7). The box writes the state it ASKED about. With
      // "Mark broken?" standing, the item is broken from elsewhere (what a
      // second client's write does to this page's document); Yes must leave
      // it broken. On a world item (no parent) and an owned one. Then: an
      // item deleted while the question stood is not written at all.
      {
        const openAsk = async (it) => {
          const sh = it.sheet;
          await sh.render(true);
          await until(() => sh.element?.querySelector?.('input[name="system.broken"]'));
          await sleep(300);
          const stale = new Set(document.querySelectorAll(".application.dialog"));
          sh.element.querySelector('input[name="system.broken"]')?.click();
          let d = null;
          await until(() => (d = [...document.querySelectorAll(".application.dialog")].find((x) => !stale.has(x))), 3000);
          await sleep(200);
          return { sh, d, question: d?.querySelector(".cairn-confirm-q")?.textContent.trim() ?? null };
        };
        const flipped = async (it) => {
          const was = it._source.system.broken;
          const { sh, d, question } = await openAsk(it);
          await it.update({ "system.broken": true });
          await until(() => it._source.system.broken === true, 3000);
          d?.querySelector("button[data-action='yes']")?.click();
          await until(() => !d?.isConnected, 3000);
          await sleep(900);
          const res = { was, asked: !!d, question, want: game.i18n.format("CAIRN.ItemBrokenConfirm", { name: it.name }),
            stored: it._source.system.broken ?? null };
          await sh.close();
          return res;
        };
        const world = await getDocumentClass("Item").create({ name: "ZZ Asked World", type: "item", flags });
        const [owned] = await actors.npc.createEmbeddedDocuments("Item", [{ name: "ZZ Asked Owned", type: "item" }]);
        out.asked = { world: await flipped(world), owned: await flipped(owned) };
        // Deleted while the question stood: Yes must not write (a write to a
        // document that is gone rejects, unhandled, inside the listener).
        const [gone] = await actors.npc.createEmbeddedDocuments("Item", [{ name: "ZZ Asked Gone", type: "item" }]);
        const rejections = [];
        const onReject = (ev) => { rejections.push(String(ev.reason?.message ?? ev.reason)); ev.preventDefault(); };
        const origUpdate = gone.update;
        let writes = 0;
        // Counted on this ONE planted item, in-page; the call still goes through.
        gone.update = function (...a) { writes++; return origUpdate.apply(this, a); };
        window.addEventListener("unhandledrejection", onReject);
        try {
          const { d } = await openAsk(gone);
          await gone.delete();
          await until(() => !actors.npc.items.get(gone.id), 3000);
          d?.querySelector("button[data-action='yes']")?.click();
          await until(() => !d?.isConnected, 3000);
          await sleep(900);
          out.askedGone = { asked: !!d, deleted: !actors.npc.items.get(gone.id), writes, rejections };
        } finally {
          window.removeEventListener("unhandledrejection", onReject);
          delete gone.update;
        }
      }
      // 21 (review #36 S6), the locked-compendium half: READ ONLY. A shipped
      // item's sheet is not editable; its portrait must open no picker and
      // name the locked pack. Nothing is written and the pack is not touched.
      {
        const pack = game.packs.find((p) => p.documentName === "Item" && p.locked
          && p.metadata.packageName === "air-bladder" && p.index.size);
        const doc = pack ? await pack.getDocument(pack.index.contents[0]._id) : null;
        out.lockedArt = { pack: pack?.collection ?? null };
        if (doc) {
          const sh = doc.sheet;
          await sh.render(true);
          await until(() => sh.element?.querySelector?.('[data-action="editImage"]'));
          await sleep(300);
          const warns = [];
          const notes = ui.notifications;
          const hadOwn = Object.hasOwn(notes, "warn");
          const origWarn = notes.warn;
          notes.warn = function (m, ...rest) { warns.push(rest[0]?.format ? game.i18n.format(String(m), rest[0].format) : String(m)); return origWarn.call(this, m, ...rest); };
          const stale = new Set(document.querySelectorAll(".application.dialog"));
          let dlg = null;
          try {
            const img = sh.element.querySelector('[data-action="editImage"]');
            img?.click();
            await until(() => warns.length || (dlg = [...document.querySelectorAll(".application.dialog")].find((x) => !stale.has(x))), 5000);
            await sleep(500);
            dlg = [...document.querySelectorAll(".application.dialog")].find((x) => !stale.has(x)) ?? null;
            Object.assign(out.lockedArt, {
              control: !!img, editable: sh.isEditable, picker: !!dlg, warns,
              want: game.i18n.format("CAIRN.Notify.PackLocked", { pack: pack.title ?? pack.collection }),
            });
          } finally {
            if (hadOwn) notes.warn = origWarn; else delete notes.warn;
            dlg?.querySelector('header [data-action="close"]')?.click();
            await sleep(200);
            await sh.close();
          }
        }
      }
      out.confirmWant = {
        markTitle: L("CAIRN.ItemMarkBroken"), repairTitle: L("CAIRN.ItemMarkRepaired"), tip: L("CAIRN.ItemBrokenTip"),
        bladeQ: game.i18n.format("CAIRN.ItemBrokenConfirm", { name: "ZZ Row Blade" }),
        bladeRepairQ: game.i18n.format("CAIRN.ItemRepairedConfirm", { name: "ZZ Row Blade" }),
        ropeQ: game.i18n.format("CAIRN.ItemBrokenConfirm", { name: "ZZ Row Rope" }),
      };
      // 14 runs in Alice's own page: hand her the character as an OBSERVER.
      const alice = game.users.getName("Alice");
      out.aliceId = alice?.id ?? null;
      if (alice) {
        await actors.character.update({ ownership: { default: 0, [alice.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER } });
        out.observedId = actors.character.id;
        out.observedItem = actors.character.items.find((i) => i.name === "ZZ Row Rope")?.id ?? null;
        // Its state BEFORE the press (leg 16 left it broken): the leg asks
        // that the press CHANGED nothing, not that it is intact.
        out.observedBefore = actors.character.items.get(out.observedItem)?._source.system.broken ?? null;
      }
    }
    return out;
  }, FIXTURE);

  // 24. The box's own drawing, beside another box on the same sheet. Schemes
  // switch through core's configureUI, nothing written (the dev:theme recipe),
  // and `checked` is set on the element alone, so no question is asked and no
  // item changes. Each sheet is opened afresh under its scheme.
  if (r) r.drawn = await gm.evaluate(async (fixture) => {
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    const draw = (box) => {
      const of = (half) => { const s = getComputedStyle(box, half); return ["none", "normal"].includes(s.content) ? "nothing" : [s.content, s.fontFamily, s.fontWeight, s.color].join(" "); };
      return `${of("::before")} | ${of("::after")}`;
    };
    const out = {};
    try {
      for (const scheme of ["light", "dark"]) {
        const cfg = foundry.utils.deepClone(game.settings.get("core", "uiConfig"));
        cfg.colorScheme = { applications: scheme, interface: scheme };
        game.configureUI(cfg);
        out[scheme] = {};
        for (const type of ["item", "weapon", "armor", "object", "spellbook"]) {
          const it = await getDocumentClass("Item").create({ name: `ZZ Drawn ${type}`, type, flags: { "air-bladder": { probeFixture: fixture } } });
          const sh = it.sheet;
          await sh.render(true);
          for (let i = 0; i < 50 && !sh.element?.querySelector?.('input[name="system.broken"]'); i++) await sleep(100);
          await sleep(300);
          const box = sh.element?.querySelector('input[name="system.broken"]');
          const other = [...(sh.element?.querySelectorAll('input[type="checkbox"]') ?? [])].find((x) => x !== box && !x.disabled && !x.checked);
          const res = { other: other?.name ?? null };
          if (box && other) {
            res.empty = { broken: draw(box), other: draw(other) };
            box.style.fontWeight = "bold";
            res.bold = draw(box);
            box.style.fontWeight = "";
            box.checked = other.checked = true;
            res.ticked = { broken: draw(box), other: draw(other) };
            box.checked = other.checked = false;
          }
          out[scheme][type] = res;
          await sh.close();
        }
      }
    } finally {
      game.configureUI(game.settings.get("core", "uiConfig"));
    }
    return out;
  }, FIXTURE).catch((e) => ({ error: e.message }));

  // 25. The Equipped box on a Broken item's own sheet.
  if (r) r.equipBox = await gm.evaluate(async (fixture) => {
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    const types = ["item", "weapon", "armor", "spellbook"];
    const pc = await getDocumentClass("Actor").create({
      name: "ZZ Broken Boxes", type: "character", flags: { "air-bladder": { probeFixture: fixture } },
      items: types.map((type) => ({ name: `ZZ Box ${type}`, type })),
    }, { abNoStatusCard: true });
    const out = {};
    for (const type of types) {
      const it = pc.items.find((i) => i.type === type);
      const sh = it.sheet;
      const box = (n) => sh.element?.querySelector?.(`input[name="system.${n}"]`) ?? null;
      const read = async (broken) => {
        for (let i = 0; i < 50 && box("broken")?.checked !== broken; i++) await sleep(100);
        await sleep(300);
        return { broken: box("broken")?.checked ?? null, box: !!box("equipped"), disabled: box("equipped")?.disabled ?? null,
          checked: box("equipped")?.checked ?? null };
      };
      await sh.render(true);
      const before = await read(false);
      await it.update({ "system.broken": true }, { abNoStatusCard: true });
      const broken = await read(true);
      await it.update({ "system.broken": false }, { abNoStatusCard: true });
      out[type] = { before, broken, mended: await read(false) };
      await sh.close();
    }
    return out;
  }, FIXTURE).catch((e) => ({ error: e.message }));

  // 14. An observer's press (forced in if the control is not drawn) writes nothing.
  if (r?.aliceId && r.observedId) {
    const alice = await browser.newContext({ viewport: VIEWPORT }).then((c) => c.newPage());
    try {
      await joinAs(alice, "Alice");
      r.observer = await alice.evaluate(async ({ actorId, itemId }) => {
        const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
        const a = game.actors.get(actorId);
        if (!a) return { error: "Alice cannot see the character" };
        const s = a.sheet;
        await s.render(true);
        for (let i = 0; i < 40 && !s.element?.querySelector?.(".cairn-items-list-row"); i++) await sleep(150);
        await s.changeTab("items", "primary");
        await sleep(400);
        const row = s.element.querySelector(`.cairn-items-list-row[data-item-id="${itemId}"]`);
        let c = row?.querySelector('[data-action="itemToggleBroken"]');
        const drawn = !!c;
        if (!c && row) {
          c = document.createElement("a");
          c.dataset.action = "itemToggleBroken";
          (row.querySelector(".cairn-item-controls") ?? row).append(c);
        }
        c?.click();
        await sleep(1500);
        const res = { editable: s.isEditable, drawn, row: !!row };
        await s.close();
        // 21 (review #36 S6), the observer half: the item's own sheet. Its
        // portrait must open no art picker and say she may not edit it.
        const item = a.items.get(itemId);
        if (item) {
          const sh = item.sheet;
          await sh.render(true);
          for (let i = 0; i < 40 && !sh.element?.querySelector?.('[data-action="editImage"]'); i++) await sleep(150);
          await sleep(300);
          const warns = [];
          const notes = ui.notifications;
          const hadOwn = Object.hasOwn(notes, "warn");
          const origWarn = notes.warn;
          notes.warn = function (m, ...rest) { warns.push(rest[0]?.format ? game.i18n.format(String(m), rest[0].format) : String(m)); return origWarn.call(this, m, ...rest); };
          const stale = new Set(document.querySelectorAll(".application.dialog"));
          const fresh = () => [...document.querySelectorAll(".application.dialog")].find((x) => !stale.has(x)) ?? null;
          try {
            const img = sh.element.querySelector('[data-action="editImage"]');
            img?.click();
            for (let i = 0; i < 50 && !warns.length && !fresh(); i++) await sleep(100);
            await sleep(500);
            res.art = { control: !!img, editable: sh.isEditable, picker: !!fresh(), warns,
              want: game.i18n.format("CAIRN.Notify.NotEditable", { name: item.name }) };
          } finally {
            if (hadOwn) notes.warn = origWarn; else delete notes.warn;
            fresh()?.querySelector('header [data-action="close"]')?.click();
            await sleep(200);
            await sh.close();
          }
        }
        return res;
      }, { actorId: r.observedId, itemId: r.observedItem });
      r.observer.broken = await gm.evaluate(({ actorId, itemId }) =>
        game.actors.get(actorId)?.items.get(itemId)?._source.system.broken ?? null, { actorId: r.observedId, itemId: r.observedItem });
    } catch (e) {
      r.observer = { error: e.message };
    } finally {
      await alice.context().close();
    }
  }
} catch (e) {
  fail(`probe threw: ${e.stack ?? e.message}`);
} finally {
  await cleanup();
}

/* ---- verdicts ------------------------------------------------------------ */
if (!r) fail("the in-page run returned nothing");
else {
  const bad = Object.entries(r.sheets ?? {}).filter(([, v]) => !(v.box && v.label === r.want && v.clear && v.shown && v.stored === true));
  !bad.length && Object.keys(r.sheets ?? {}).length === 5
    ? ok(`the item, weapon, armor, object and spellbook sheets carry "${r.want}" in the name row, clear of the name, and it stores true`)
    : fail(`Broken box: ${JSON.stringify(Object.fromEntries(bad.length ? bad : Object.entries(r.sheets ?? {})))} (want ${JSON.stringify(r.want)})`);
  r.fatigueBox === false
    ? ok("a Fatigue's sheet has no Broken box")
    : fail(`Fatigue box: ${r.fatigueBox}`);
  const b = r.before ?? {}, m = r.mail ?? {};
  b.armor === "1" && b.mail?.hand && m.equipped === false && m.armor === "0" && m.slots === b.slots
    && m.row?.tag?.[0] === r.want && !m.row?.hand
    ? ok(`a broken armor is unequipped: Armor ${b.armor} → ${m.armor}, the row says "${m.row.tag[0]}" with no hand, slots still ${m.slots}`)
    : fail(`broken armor: ${JSON.stringify({ before: b, mail: m })}`);
  const s = r.sword ?? {}, w = r.wand ?? {};
  b.sword?.roll && s.equipped === false && !s.row?.roll && b.wand?.uses && !w.uses && w.pips === 3
    ? ok("a broken weapon loses its damage roll; a broken relic its use controls, its pips staying")
    : fail(`broken weapon / relic: ${JSON.stringify({ before: { sword: b.sword, wand: b.wand }, sword: s, wand: w })}`);
  r.forced === false
    ? ok("a forced equip of a broken item is stripped")
    : fail(`forced equip stored ${JSON.stringify(r.forced)}`);
  b.shieldSwitch && r.kiteSwitch === false
    ? ok("a broken shield leaves the Hold shield switch greyed (nothing to hold)")
    : fail(`shield switch: before ${b.shieldSwitch}, broken ${r.kiteSwitch}`);
  Array.isArray(r.attackWeapons) && !r.attackWeapons.includes(r.swordId) && r.attackWeapons.includes("improvised")
    ? ok("the Attack window does not offer the broken weapon")
    : fail(`attack weapons: ${JSON.stringify(r.attackWeapons)} (sword ${r.swordId})`);
  const n = r.inline ?? {};
  n.stored === true && n.read === false && n.armor === "0" && !n.mailBold && !n.axeBold && !n.axeRoll
    ? ok("created with a broken item stored as equipped, it still reads unequipped: not bold, no damage roll, no Armor")
    : fail(`inline-created broken items: ${JSON.stringify(n)}`);
  const u = r.unbroken ?? {};
  u.equipped === false && u.row?.hand && !u.row?.tag?.length
    ? ok("unticked, it can be equipped again and is not re-equipped")
    : fail(`unbroken: ${JSON.stringify(u)}`);
  // 9
  const st = r.stack ?? {};
  st.intactOnBroken === false && st.brokenOnIntact === false && st.intactOnIntact === true
    ? ok("a broken item and an intact one of the same name are not one stack; two intact are")
    : fail(`stacking: ${JSON.stringify(st)}`);
  // 10
  Array.isArray(r.picker) && r.picker.includes(r.pageIds?.a) && !r.picker.includes(r.pageIds?.b)
    ? ok("the Grimoire's cast picker leaves out a broken page")
    : fail(`cast picker: ${JSON.stringify(r.picker)} (pages ${JSON.stringify(r.pageIds)})`);
  // 11
  const tm = r.transmute ?? {};
  tm.offered === false && tm.asked === false && tm.bound === false
    ? ok("a broken Grimoire offers no Transmute, and a forced one asks nothing and binds nothing")
    : fail(`broken Grimoire transmute: ${JSON.stringify(tm)}`);
  const bc = r.brokenCast ?? {};
  bc.result === null && bc.opened === false && bc.heard?.length === 0 && bc.shown === 0
    ? ok("castFromGrimoire on a broken Grimoire opens nothing, says nothing and returns null")
    : fail(`broken Grimoire cast: ${JSON.stringify(bc)}`);
  // 11, the Grimoire's own Cast handler (refactor survey 2026-12-14, SHEETCTX-8)
  {
    const { intact: gi = {}, broken: gb = {} } = r.grimPress ?? {};
    gi.row && gi.opened === true
      ? ok("a Cast forced into the intact Grimoire's row reaches its handler: the picker opens")
      : fail(`intact Grimoire forced Cast (control): ${JSON.stringify(gi)}`);
    gb.row && gb.opened === false && gb.heard?.length === 0 && gb.shown === 0
      ? ok("a Cast forced into the broken Grimoire's row opens nothing and says nothing")
      : fail(`broken Grimoire forced Cast: ${JSON.stringify(gb)}`);
  }
  // 22 (refactor survey 2026-12-14, SHEETCTX-8)
  {
    const { intact: si = {}, broken: sb = {} } = r.scroll22 ?? {};
    const silent = (c) => !!c && c.result === null && !c.dialog && c.heard?.length === 0 && c.shown === 0;
    const warned = (c) => !!c && c.result === null && !c.dialog && c.heard?.includes("CAIRN.Notify.CastNotEquipped") && c.shown > 0;
    si.row && si.cast && !si.tag && si.broken === false && !si.equipped && (si.uses ?? 0) > 0
      && warned(si.call) && si.pressed?.row && warned(si.pressed)
      ? ok("an intact, unspent scroll's row draws Cast, and castScroll on it (unequipped), or a Cast forced into its row, warns, so a toast is heard")
      : fail(`intact scroll: ${JSON.stringify(si)}`);
    sb.row && !sb.cast && sb.tag && sb.broken === true && sb.uses === si.uses && silent(sb.call)
      ? ok("the same scroll broken draws no Cast, and castScroll returns null with no dice window and no toast")
      : fail(`broken scroll: ${JSON.stringify(sb)}`);
    sb.pressed?.row && silent(sb.pressed) && sb.after?.uses === si.uses && sb.after?.cards === 0
      ? ok("a Cast forced into the broken scroll's row opens nothing, says nothing and spends nothing")
      : fail(`forced Cast on a broken scroll: ${JSON.stringify({ pressed: sb.pressed, after: sb.after })}`);
  }
  // 12
  const rw = r.rowWant ?? {};
  if (rw.missing) fail(`the row control's strings are missing: ${JSON.stringify(rw)}`);
  const intact = (x) => !!x && x.present && x.leftOfTrash && x.title === rw.mark && x.pressed === "false"
    && x.icon === "broken-shield" && x.loads && !x.tag;
  for (const kind of ["character", "npc", "container"]) {
    const k = r.rows?.[kind] ?? {};
    intact(k.blade) && intact(k.rope)
      ? ok(`${kind}: every row carries "${rw.mark}" directly left of the trash, game-icons' broken shield`)
      : fail(`${kind} row control: ${JSON.stringify({ blade: k.blade, rope: k.rope, want: rw.mark })}`);
    // 17
    k.blade?.centreOff !== null && k.blade?.centreOff <= 1 && k.rope?.centreOff !== null && k.rope?.centreOff <= 1
      ? ok(`${kind}: the broken-shield icon sits level with the trash can (off by ${k.blade.centreOff.toFixed(1)}px)`)
      : fail(`${kind}: the broken-shield icon is off the trash can's line: ${JSON.stringify({ blade: k.blade?.centreOff, rope: k.rope?.centreOff })}`);
    if (kind !== "container") {
      k.fatigue === false
        ? ok(`${kind}: a Fatigue row has no Broken control`)
        : fail(`${kind} Fatigue row control: ${JSON.stringify(k.fatigue)}`);
      // 13
      const pr = k.pressed ?? {}, rp = k.repaired ?? {};
      pr.wasEquipped === true && pr.broken === true && pr.equipped === false && pr.tag && !pr.hand
        && pr.title === rw.repair && pr.pressed === "true" && pr.color === pr.tagColor && pr.color !== k.blade?.color
        ? ok(`${kind}: a press marks it broken (tag shown, hand gone, unequipped); the control reads "${rw.repair}" in the peril colour ${pr.color}`)
        : fail(`${kind} pressed: ${JSON.stringify({ pressed: pr, intactColor: k.blade?.color, want: rw.repair })}`);
      rp.broken === false && rp.equipped === false && !rp.tag && rp.hand && rp.title === rw.mark && rp.pressed === "false"
        && rp.color === k.blade?.color
        ? ok(`${kind}: a second press repairs it, back to "${rw.mark}", not re-equipped`)
        : fail(`${kind} repaired: ${JSON.stringify(rp)}`);
    }
    // 15: every press asks first, on every kind; No writes nothing.
    const cw = r.confirmWant ?? {};
    const missing = [cw.tip, cw.bladeQ, cw.bladeRepairQ].some((v) => typeof v !== "string" || v.startsWith("CAIRN."));
    const no = k.askNo, yes = k.askYes, rep = k.askRepair;
    !missing && no?.title === cw.markTitle && no.question === cw.bladeQ && no.tip === cw.tip
      && k.afterNo?.broken === false && (kind === "container" || k.afterNo?.equipped === true)
      ? ok(`${kind}: a press asks "${cw.markTitle}" / "${cw.bladeQ}"; No writes nothing`)
      : fail(`${kind} confirm, No: ${JSON.stringify({ asked: no, after: k.afterNo, want: cw })}`);
    yes?.question === cw.bladeQ && k.pressed?.broken === true && k.pressed?.tag
      && rep?.title === cw.repairTitle && rep.question === cw.bladeRepairQ && k.repaired?.broken === false
      ? ok(`${kind}: Yes marks it broken; the repair asks "${cw.bladeRepairQ}" and Yes repairs it`)
      : fail(`${kind} confirm, Yes / repair: ${JSON.stringify({ yes, pressed: k.pressed?.broken, repair: rep, repaired: k.repaired?.broken })}`);
  }
  // 16: the item sheet's box asks too.
  {
    const sn = r.sheetNo ?? {}, sy = r.sheetYes ?? {};
    sn.asked && sn.question === r.confirmWant?.ropeQ && sn.checked === false && sn.stored === false
      && sy.asked && sy.stored === true && sy.checked === true
      ? ok("the item sheet's Broken box asks first: No leaves it unticked and stores nothing, Yes stores it")
      : fail(`item sheet box confirm: ${JSON.stringify({ no: sn, yes: sy, want: r.confirmWant?.ropeQ })}`);
  }
  // 14
  if (!r.aliceId) fail('no user named "Alice" — run `npm run dev:players` first; the observer leg did not run');
  else {
    const o = r.observer ?? {};
    !o.error && o.row && o.editable === false && typeof r.observedBefore === "boolean" && o.broken === r.observedBefore
      ? ok(`an observing player's press writes nothing (control ${o.drawn ? "drawn" : "forced in"})`)
      : fail(`observer press: ${JSON.stringify(o)}`);
    // 21, the observer half
    const oa = o.art ?? {};
    oa.control && oa.editable === false && oa.picker === false && oa.warns?.length === 1 && oa.warns[0] === oa.want
      ? ok(`an observing player's click on an item's picture opens no art picker and says "${oa.want}"`)
      : fail(`observer's item picture: ${JSON.stringify(oa)}`);
  }
  // 18
  {
    const c = r.createdBroken ?? {};
    c.broken === true && c.stored === false
      ? ok("an item created broken and equipped is stored unequipped")
      : fail(`created broken + equipped: ${JSON.stringify(c)} (want stored equipped false)`);
  }
  // 19
  {
    const ri = r.repairedInline ?? {};
    ri.pre?.mail === true && ri.pre?.axe === true
      && ri.mail?.stored === false && ri.mail?.read === false && ri.axe?.stored === true && ri.axe?.read === true
      ? ok("an item stored broken and equipped is repaired unequipped; a repair that asks to equip still equips")
      : fail(`repairing a stored broken + equipped item: ${JSON.stringify(ri)}`);
  }
  // 23
  {
    const c = r.cargo ?? {};
    for (const role of ["container", "transport"]) {
      const { inline: i = {}, written: w = {}, asked: a = {}, created } = c[role] ?? {};
      i.isThing && i.stored === true && i.read === false && i.armor === 0
        ? ok(`${role}: armor stored equipped in it reads unequipped, Armor 0`)
        : fail(`${role}, armor stored equipped inline: ${JSON.stringify(i)}`);
      w.stored === false && w.cost === 3 && a.stored === false && a.cost === 4 && a.armor === 0 && created === false
        ? ok(`${role}: any write clears the stored flag, an equip is stripped (the rest of the edit lands), and armor created in it lands unequipped`)
        : fail(`${role}, the stored flag: ${JSON.stringify({ written: w, asked: a, created })}`);
    }
    const { person: p = {}, thing: t = {}, back: k = {} } = c.roles ?? {};
    p.isThing === false && p.read === true && p.armor === 2 && t.isThing === true && t.read === false && t.armor === 0
      && k.isThing === false && k.read === true && k.armor === 2
      ? ok("an npc's worn armor stops counting while its Role is container (Armor 2 -> 0), and counts again when the Role goes back")
      : fail(`an npc whose Role becomes container: ${JSON.stringify(c.roles)}`);
  }
  // 20
  {
    for (const where of ["world", "owned"]) {
      const a = r.asked?.[where] ?? {};
      a.was === false && a.asked && a.question === a.want && a.stored === true
        ? ok(`${where} item: broken from elsewhere while "${a.want}" stood, Yes leaves it broken`)
        : fail(`${where} item, the Broken box's answer after an outside write: ${JSON.stringify(a)}`);
    }
    const g = r.askedGone ?? {};
    g.asked && g.deleted && g.writes === 0 && g.rejections?.length === 0
      ? ok("an item deleted while the Broken question stood is not written")
      : fail(`Broken box on a deleted item: ${JSON.stringify(g)}`);
  }
  // 24
  {
    const d = r.drawn ?? {};
    if (d.error) fail(`the Broken box's drawing: ${d.error}`);
    for (const scheme of ["light", "dark"]) {
      const all = Object.entries(d[scheme] ?? {});
      const off = all.filter(([, v]) => !(v.other && v.empty?.broken === v.empty?.other && v.ticked?.broken === v.ticked?.other
        && v.empty?.broken !== v.ticked?.broken
        // In light, a box made bold has to read unlike the one beside it on THIS
        // sheet, or two solid boxes would pass as two alike.
        && (scheme === "dark" || v.bold !== v.empty?.other)));
      all.length === 5 && !off.length
        ? ok(`${scheme}: on all five sheets the Broken box is drawn as the box beside it, empty and ticked`)
        : fail(`${scheme}: the Broken box is drawn unlike the sheet's other boxes: ${JSON.stringify(Object.fromEntries(off.length ? off : all))}`);
    }
    // The two schemes have to have been two.
    const [li, da] = [d.light?.item ?? {}, d.dark?.item ?? {}];
    li.empty && da.empty && li.empty.other !== da.empty.other
      ? ok("control: light and dark draw a box differently")
      : fail(`the box drawing's control: ${JSON.stringify({ light: li, dark: da })}`);
  }
  // 25
  {
    const e = r.equipBox ?? {};
    if (e.error) fail(`the Equipped box on a Broken item's sheet: ${e.error}`);
    for (const type of ["item", "weapon", "armor", "spellbook"]) {
      const { before: a = {}, broken: b = {}, mended: c = {} } = e[type] ?? {};
      a.box && a.broken === false && a.disabled === false && c.broken === false && c.disabled === false
        && b.broken === true && b.box && b.disabled === true && b.checked === false
        ? ok(`${type}: its Equipped box is greyed while it's Broken, and live before and after`)
        : fail(`${type}: the Equipped box on its own sheet, Broken: ${JSON.stringify(e[type])}`);
    }
  }
  // 21, the locked-compendium half
  {
    const la = r.lockedArt ?? {};
    if (!la.pack) fail("no locked Air Bladder item compendium to open an item from — the locked-picture leg did not run");
    else la.control && la.editable === false && la.picker === false && la.warns?.length === 1 && la.warns[0] === la.want
      ? ok(`a locked compendium item's picture opens no art picker and says "${la.want}"`)
      : fail(`locked compendium item's picture (${la.pack}): ${JSON.stringify(la)}`);
  }
}
errors.length === 0 ? ok("no console errors") : fail(`console errors: ${errors.join(" | ")}`);

await browser.close();
if (failed) {
  console.error("\nbroken e2e FAILED");
  process.exit(1);
}
console.log("\nbroken e2e passed");
