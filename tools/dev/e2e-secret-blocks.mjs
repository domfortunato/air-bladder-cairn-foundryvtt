#!/usr/bin/env node
/**
 * A Warden's Secret blocks stay the Warden's on every surface that puts a
 * description on screen without enrichHTML (review #34 finding 126).
 *
 *   npm run dev:secret-blocks
 *
 * Core hides a ProseMirror Secret block (`<section class="secret">`) from a
 * viewer who does not own the document only by enriching with
 * `secrets: document.isOwner` (its sheets) or `speakerActor?.isOwner` (chat);
 * enrichHTML's one removal step is `section.secret:not(.revealed)`. Four
 * surfaces here built descriptions without it, and `cleanDescription` keeps
 * `section` and `class`, so a Warden's note was printed to players:
 *
 *   1. the Marketplace row (textContent flattened the secret into the row);
 *   2. an inventory row's description panel, on a sheet the player only
 *      OBSERVES (a loot container here; the Dropped Item Pile is the same).
 *      All three fields it reads: the description, and since review #38 the
 *      Critical Damage and the Recharge under it, which were cleaned but not
 *      concealed (each in words of its own, so a red names the field);
 *   3. the GLOG public cast card, rebuilt from its flag after core had already
 *      removed the secret;
 *   4. the background picker's description panel, for a Warden's world-pack
 *      background.
 *
 * And the other way round (review #36 S2): the actor and item sheets DID
 * enrich, but without `secrets`, so core removed the block for the owner too:
 *
 *   5. a monster sheet's Description and Notes and an item sheet's Description,
 *      editor closed: the Warden reads their own note, an observer does not.
 *      The same on a character (refactor survey 2026-12-14, SHEETCTX-7): its
 *      Notes, Growth and Description (prose, so the holdsProse gate shows it)
 *      and its background's line in the sheet header. That line's Secret block
 *      follows the BACKGROUND item's owner, not the character's, so a second
 *      character the player OWNS, on a background they only observe, shows them
 *      the note in its Notes and not in its header.
 *   6. the printed page, which carries no Secret block, the Warden's own
 *      included. Core hands enrichHTML's options on to an @Embed, and an
 *      embedded journal page reads a missing `secrets` as its own owner test,
 *      so the print page (which passed no `secrets`) printed the block inside a
 *      page the printer owned. Read on the Warden's client, against the same
 *      Description on the sheet as its control.
 *
 * Every surface but the paper is read on a PLAYER's client, where the viewer owns none of
 * the documents under test (the shopper and leg 5's second character are
 * theirs on purpose). The controls run on the Warden's client, who owns them
 * all: the note must be THERE, or the player legs pass for the wrong reason.
 * Concealment, not protection — the raw text is on every client that holds the
 * document, as it is under core.
 *
 * Fixtures stamped `probeFixture` and swept by flag from a finally; the two
 * settings it needs ride withSettings.
 */
import { chromium } from "playwright";
import { VIEWPORT, joinAs, joinAsGM, watchErrors, watchdog, withSettings } from "./lib.mjs";

const browser = await chromium.launch();
// A bound on a hang, not a timing claim. Leg 5 reads six more surfaces on each
// client since SHEETCTX-7, and four of them wait up to 10s on a red.
watchdog(420000, "secret blocks probe", () => browser.close());
const gm = await browser.newPage({ viewport: VIEWPORT });
const gmErrors = watchErrors(gm);
let player = null;
let playerErrors = [];
let failed = false;
const ok = (m) => console.log(`  ok    ${m}`);
const fail = (m) => { console.error(`  FAIL  ${m}`); failed = true; };

const FIXTURE = "secret-blocks";
const PUBLIC = "ZZ SECRET PUBLIC";
const NOTE = "ZZ WARDEN NOTE";
const SECRET = `<p>${PUBLIC}</p><section class="secret" id="secret-zzprobe"><p>${NOTE}</p></section>`;
// Leg 2's other two fields (review #38): the row panel reads the Critical
// Damage and the Recharge as well as the description.
const ROW_FIELDS = [
  { label: "Critical Damage", words: "ZZ CRIT PUBLIC", note: "ZZ CRIT NOTE", id: "secret-zzcrit" },
  { label: "Recharge", words: "ZZ CHARGE PUBLIC", note: "ZZ CHARGE NOTE", id: "secret-zzcharge" },
];
const [CRIT, CHARGE] = ROW_FIELDS.map((f) =>
  `<p>${f.words}</p><section class="secret" id="${f.id}"><p>${f.note}</p></section>`);
// Leg 6's embedded journal page, in words of its own so the paper can tell its
// Secret block from the description's.
const EMBED_PUBLIC = "ZZ EMBED PUBLIC";
const EMBED_NOTE = "ZZ EMBED NOTE";
const PRINT_LEAD = "ZZ PRINT LEAD";

const sweep = () => gm.evaluate(async (fixture) => {
  const stamped = (d) => d.getFlag("air-bladder", "probeFixture") === fixture;
  for (const m of game.messages.filter(stamped)) await m.delete();
  for (const j of game.journal.filter(stamped)) await j.delete();
  for (const t of game.tables.filter(stamped)) await t.delete();
  for (const a of game.actors.filter(stamped)) await a.delete();
  for (const i of game.items.filter(stamped)) await i.delete();
  const pack = game.packs.get("world.zz-probe-secret-bgs");
  if (pack) await pack.deleteCompendium();
}, FIXTURE);

try {
  await joinAsGM(gm);
  await withSettings(gm, async () => {
    await sweep();
    const fx = await gm.evaluate(async ({ fixture, SECRET, CRIT, CHARGE, EMBED_PUBLIC, EMBED_NOTE, PRINT_LEAD }) => {
      const flags = { "air-bladder": { probeFixture: fixture } };
      const NS = "air-bladder";
      await game.settings.set(NS, "allow-player-marketplace", true);
      await game.settings.set(NS, "content-source-custom", true);
      const pc = game.users.find((u) => !u.isGM);
      if (!pc) return { error: "no player in this world" };

      // The shop item: the player has LIMITED, never OWNER.
      const item = await Item.create({ name: "ZZ Secret Lantern", type: "item", flags,
        ownership: { default: 1 }, system: { description: SECRET } });
      await RollTable.create({ name: "Market: ZZ Secrets", flags, ownership: { default: 2 },
        results: [{ type: "document", documentUuid: item.uuid, name: item.name, range: [1, 1], weight: 1 }] });
      const mine = await Actor.create({ name: "ZZ Secret Shopper", type: "character", flags,
        ownership: { default: 0, [pc.id]: 3 } });
      // A loot container the player only OBSERVES.
      const chest = await Actor.create({ name: "ZZ Secret Chest", type: "npc", flags,
        system: { role: "container", slots: 10 }, ownership: { default: 2 },
        items: [{ name: "ZZ Secret Lantern", type: "item",
          system: { description: SECRET, criticalDamage: CRIT, recharge: CHARGE } }] });
      // A public GLOG cast card in its producer's exact shape, spoken by nobody
      // the player owns (core: no speaker actor, so secrets for a GM only).
      const cast = await ChatMessage.create({
        content: `<div class="grimoire-cast-card">placeholder</div>`,
        speaker: { alias: "ZZ Secret Caster" }, flags: { "air-bladder": {
          probeFixture: fixture,
          glogCast: { name: "ZZ Secret Spell", desc: SECRET, dice: [3], sum: 3, alias: "ZZ Secret Caster" },
        } },
      });
      // A Warden's world-pack background, cloned from a shipped one so it is
      // structurally valid without this probe knowing the background schema.
      const pack = await foundry.documents.collections.CompendiumCollection.createCompendium({
        label: "ZZ Probe Secret Backgrounds", name: "zz-probe-secret-bgs", type: "Item", packageType: "world",
      });
      const src = (await game.packs.get("air-bladder.backgrounds-2e").getDocuments())[0].toObject();
      delete src._id;
      src.name = "ZZ Secret Background";
      src.system.description = SECRET;
      const [bg] = await Item.createDocuments([src], { pack: pack.collection });
      // Leg 5: a monster and a world item the player only OBSERVES, each with
      // the note in a field its own sheet shows through enrichHTML.
      const keeper = await Actor.create({ name: "ZZ Secret Keeper", type: "npc", flags,
        ownership: { default: 2 }, system: { description: SECRET, notes: SECRET } });
      const relic = await Item.create({ name: "ZZ Secret Relic", type: "item", flags,
        ownership: { default: 2 }, system: { description: SECRET } });
      // And on a character (SHEETCTX-7): a world background the player only
      // OBSERVES, the note in its description; a character they observe with
      // the note in Notes, Growth and Description, on that background; and one
      // they OWN on the same background, the note in its Notes. The owned one
      // is what tells the background's owner test from the character's.
      const origin = await Item.create({ name: "ZZ Secret Origin", type: "background", flags,
        ownership: { default: 2 }, system: { source: "2e", description: SECRET } });
      const hero = await Actor.create({ name: "ZZ Secret Hero", type: "character", flags,
        ownership: { default: 2 }, system: { background: origin.name, backgroundUuid: origin.uuid,
          notes: SECRET, growth: SECRET, description: SECRET } });
      const ownHero = await Actor.create({ name: "ZZ Secret Own Hero", type: "character", flags,
        ownership: { default: 0, [pc.id]: 3 }, system: { background: origin.name, backgroundUuid: origin.uuid,
          notes: SECRET } });
      // Leg 6: a journal page only the Warden owns, with a Secret block of its
      // own, embedded in a character's Description; the Notes hold the plain
      // SECRET.
      const lore = await JournalEntry.create({ name: "ZZ Secret Lore", flags, ownership: { default: 0 },
        pages: [{ name: "ZZ Secret Page", type: "text", text: { format: 1,
          content: `<p>${EMBED_PUBLIC}</p><section class="secret" id="secret-zzembed"><p>${EMBED_NOTE}</p></section>` } }] });
      const page = lore.pages.contents[0];
      const printed = await Actor.create({ name: "ZZ Secret Printed", type: "character", flags,
        ownership: { default: 0 }, system: {
          description: `<p>${PRINT_LEAD}</p><p>@Embed[${page.uuid} inline]</p>`, notes: SECRET } });
      return { playerName: pc.name, mineId: mine.id, chestId: chest.id, castId: cast.id, bgUuid: bg.uuid,
        keeperId: keeper.id, relicId: relic.id, heroId: hero.id, ownHeroId: ownHero.id, printedId: printed.id };
    }, { fixture: FIXTURE, SECRET, CRIT, CHARGE, EMBED_PUBLIC, EMBED_NOTE, PRINT_LEAD });
    if (fx.error) { fail(`precondition: ${fx.error}`); return; }
    ok(`fixtures planted; the player is ${fx.playerName}`);

    /** Read every surface on one client. */
    const readSurfaces = (pg, ids) => pg.evaluate(async ({ ids }) => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (fn, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(100); } return fn(); };
      const out = {};
      // 1. The shop, opened for the player's own character.
      const mkt = await import("/systems/air-bladder/module/marketplace.js");
      const shopper = game.actors.get(ids.mineId);
      await mkt.openMarketplace(shopper);
      const shopRow = await until(() => [...document.querySelectorAll(".marketplace .mkt-row")]
        .find((r) => /ZZ Secret Lantern/.test(r.textContent)));
      out.shop = shopRow?.textContent.replace(/\s+/g, " ").trim() ?? null;
      for (const w of [...foundry.applications.instances.values()]) {
        if (w.element?.querySelector?.(".marketplace")) await w.close();
      }
      // 2. The chest's row panel.
      const chest = game.actors.get(ids.chestId);
      await chest.sheet.render(true);
      await until(() => chest.sheet.element);
      await sleep(500);
      chest.sheet.element.querySelector('[data-action="tab"][data-tab="items"]')?.click();
      await sleep(300);
      const row = [...chest.sheet.element.querySelectorAll("[data-item-id]")]
        .find((r) => /ZZ Secret Lantern/.test(r.textContent));
      row?.querySelector('[data-action="itemDescription"]')?.click();
      const panel = await until(() => chest.sheet.element.querySelector(".item-description"));
      out.row = panel?.textContent.replace(/\s+/g, " ").trim() ?? null;
      await chest.sheet.close();
      // 3. The cast card as this client rendered it.
      const card = await until(() => document.querySelector(`[data-message-id="${ids.castId}"] .grimoire-cast-card`));
      out.cast = card?.textContent.replace(/\s+/g, " ").trim() ?? null;
      // 4. The background picker's panel for the world-pack background.
      const gen = await import("/systems/air-bladder/module/character-generator.js");
      const pick = gen.promptBackground("2e", null);
      const dlg = await until(() => document.querySelector(".bg-picker"));
      const radio = dlg?.querySelector(`input[value="${ids.bgUuid}"]`);
      radio?.click();
      radio?.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(300);
      out.bg = dlg?.querySelector(".bg-pick-desc")?.textContent.replace(/\s+/g, " ").trim() ?? null;
      out.bgRow = !!radio;
      dlg?.closest(".application")?.querySelector('button[data-action="cancel"]')?.click();
      await pick;
      // 5. The sheets' own display halves (review #36 S2): the closed, toggled
      // editors for a monster's Description and Notes and an item's Description.
      const shown = async (doc, name) => {
        await doc.sheet.render(true);
        const el = await until(() => doc.sheet.element?.querySelector(`prose-mirror[name="${name}"] .editor-content`));
        return el?.textContent.replace(/\s+/g, " ").trim() ?? null;
      };
      const keeper = game.actors.get(ids.keeperId);
      out.sheetDesc = await shown(keeper, "system.description");
      out.sheetNotes = await shown(keeper, "system.notes");
      await keeper.sheet.close();
      const relic = game.items.get(ids.relicId);
      out.itemDesc = await shown(relic, "system.description");
      await relic.sheet.close();
      // The character's three closed editors, then its header's background
      // line, which is plain markup and not an editor. Every page is in the
      // DOM whichever one stands, so no tab is turned.
      const headerLine = (doc) =>
        doc.sheet.element?.querySelector(".background-description")?.textContent.replace(/\s+/g, " ").trim() ?? null;
      const hero = game.actors.get(ids.heroId);
      out.heroNotes = await shown(hero, "system.notes");
      out.heroGrowth = await shown(hero, "system.growth");
      out.heroDesc = await shown(hero, "system.description");
      out.heroBg = headerLine(hero);
      await hero.sheet.close();
      const ownHero = game.actors.get(ids.ownHeroId);
      out.ownNotes = await shown(ownHero, "system.notes");
      out.ownBg = headerLine(ownHero);
      await ownHero.sheet.close();
      return out;
    }, { ids: fx });

    // The Warden first: the CONTROLS, on a client that owns every document.
    const warden = await readSurfaces(gm, fx);
    warden.shop?.includes(NOTE) && warden.row?.includes(NOTE)
      ? ok("CONTROL: the Warden, who owns them, reads the note in the shop row and the row panel")
      : fail(`CONTROL FAILED — the note is not on the Warden's surfaces, so the player legs prove nothing: ${JSON.stringify(warden)}`);
    for (const f of ROW_FIELDS) {
      warden.row?.includes(f.words) && warden.row.includes(f.note)
        ? ok(`CONTROL: the Warden reads the note in the row panel's ${f.label}`)
        : fail(`CONTROL FAILED — the row panel's ${f.label} doesn't carry its note on the Warden's client: ${JSON.stringify(warden.row)}`);
    }
    // Leg 5, the owner's half (review #36 S2): the sheets enriched without
    // `secrets`, so an owner's own Secret block was gone from the closed editor.
    for (const [label, text] of [["a monster sheet's Description", warden.sheetDesc],
      ["a monster sheet's Notes", warden.sheetNotes], ["an item sheet's Description", warden.itemDesc],
      ["a character sheet's Notes", warden.heroNotes], ["a character sheet's Growth", warden.heroGrowth],
      ["a character sheet's Description", warden.heroDesc],
      ["a player's own character sheet's Notes", warden.ownNotes]]) {
      text?.includes(PUBLIC) && text.includes(NOTE)
        ? ok(`${label}: the Warden, who owns it, reads their own Secret block with the editor closed`)
        : fail(`${label} on the Warden's client lost the Secret block: ${JSON.stringify(text)}`);
    }
    // The header line isn't an editor, and the Warden owns the background.
    for (const [label, text] of [["a character sheet's background line", warden.heroBg],
      ["a player's own character sheet's background line", warden.ownBg]]) {
      text?.includes(PUBLIC) && text.includes(NOTE)
        ? ok(`${label}: the Warden, who owns the background, reads its Secret block`)
        : fail(`${label} on the Warden's client lost the Secret block: ${JSON.stringify(text)}`);
    }

    // Leg 6, the printed page (refactor survey 2026-12-14, SHEETCTX-7): paper
    // doesn't carry a Secret block, the Warden's own included. The print page
    // enriched with no `secrets` at all, which drops the description's own
    // block, but core hands the same options on to an @Embed, and an embedded
    // journal page reads a missing `secrets` as its own owner test
    // (`JournalEntryPage#_embedTextPage`). So a Warden printing a sheet whose
    // Description embeds a page they own put that page's Secret block on
    // paper. The control is the same Description on the sheet, editor closed,
    // where the Warden owns the character and so reads the embedded note:
    // the embed renders and the note is in it. Print is stubbed and the popup
    // closed, the way dev:print drives it.
    const paper = await gm.evaluate(async ({ id }) => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const flat = (el) => el?.textContent.replace(/\s+/g, " ").trim() ?? null;
      const actor = game.actors.get(id);
      await actor.sheet.render(true);
      for (let i = 0; i < 60 && !actor.sheet.element?.querySelector('prose-mirror[name="system.description"] .editor-content'); i++) await sleep(150);
      const root = actor.sheet.element;
      const out = { sheet: flat(root?.querySelector('prose-mirror[name="system.description"] .editor-content')) };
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
        for (let i = 0; i < 60 && !printed; i++) await sleep(150);
      } finally {
        window.open = origOpen;
        out.printed = printed;
        out.paper = flat(popup?.document.body);
        popup?.close();
        await actor.sheet.close();
      }
      return out;
    }, { id: fx.printedId });
    paper.sheet?.includes(EMBED_PUBLIC) && paper.sheet.includes(EMBED_NOTE)
      ? ok("CONTROL: on the sheet, the Warden reads the embedded page and its Secret block")
      : fail(`CONTROL FAILED — the sheet's Description doesn't show the embedded page with its note, so the paper leg proves nothing: ${JSON.stringify(paper.sheet)}`);
    paper.printed && paper.paper?.includes(PRINT_LEAD) && paper.paper.includes(EMBED_PUBLIC) && paper.paper.includes(PUBLIC)
      ? ok("the printed page carries the Description, the embedded page and the Notes")
      : fail(`the printed page is missing the Description, the embedded page or the Notes (printed: ${paper.printed}): ${JSON.stringify(paper.paper)}`);
    paper.paper && !paper.paper.includes(EMBED_NOTE) && !paper.paper.includes(NOTE)
      ? ok("the printed page carries no Secret block, not even one inside a page the Warden owns")
      : fail(`the printed page carries a Secret block: ${JSON.stringify(paper.paper)}`);

    player = await browser.newPage({ viewport: VIEWPORT });
    playerErrors = watchErrors(player);
    await joinAs(player, fx.playerName);
    const seen = await readSurfaces(player, fx);
    const check = (label, text) => (text?.includes(PUBLIC) && !text.includes(NOTE)
      ? ok(`${label}: the player reads the description without the Warden's note`)
      : fail(`${label} on the player's client: ${JSON.stringify(text)}`));
    check("the Marketplace row", seen.shop);
    check("an observed container's row panel", seen.row);
    for (const f of ROW_FIELDS) {
      seen.row?.includes(f.words) && !seen.row.includes(f.note)
        ? ok(`an observed container's row panel, ${f.label}: the player reads it without the Warden's note`)
        : fail(`an observed container's row panel, ${f.label}, on the player's client: ${JSON.stringify(seen.row)}`);
    }
    check("the GLOG public cast card", seen.cast);
    seen.bgRow
      ? check("the background picker's panel", seen.bg)
      : fail("the background picker offered no row for the world-pack background — the leg cannot read its panel");
    // Leg 5, the observer's half: the same editors and the character's background
    // line, on sheets they don't own.
    check("an observed monster sheet's Description", seen.sheetDesc);
    check("an observed monster sheet's Notes", seen.sheetNotes);
    check("an observed item sheet's Description", seen.itemDesc);
    check("an observed character sheet's Notes", seen.heroNotes);
    check("an observed character sheet's Growth", seen.heroGrowth);
    check("an observed character sheet's Description", seen.heroDesc);
    check("an observed character sheet's background line", seen.heroBg);
    // The player's own character: the Notes are theirs, so the note shows; the
    // background isn't, so its line hides it. A background line that asked the
    // character's owner test would show the note here, and Notes that asked
    // whether the viewer is the Warden would hide it.
    seen.ownNotes?.includes(PUBLIC) && seen.ownNotes.includes(NOTE)
      ? ok("a player's own character sheet's Notes: the player, who owns it, reads its Secret block with the editor closed")
      : fail(`a player's own character sheet's Notes on the player's client lost the Secret block: ${JSON.stringify(seen.ownNotes)}`);
    check("a player's own character sheet's background line, on a background they only observe", seen.ownBg);
  });
} catch (e) {
  fail(`${e.name}: ${e.message}`);
} finally {
  try { await sweep(); } catch { /* page gone */ }
  const errors = [...gmErrors, ...playerErrors];
  if (errors.length) {
    console.error("\nconsole errors:");
    errors.slice(0, 15).forEach((e) => console.error("  " + e));
    failed = true;
  }
  await browser.close();
}

console.log(failed ? "\nSECRET-BLOCKS PROBE FAILED\n" : "\nsecret-blocks probe passed\n");
process.exit(failed ? 1 : 0);
