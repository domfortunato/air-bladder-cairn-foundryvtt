#!/usr/bin/env node
/**
 * Lighting a light spends a use (2026-11-21, user ask: "lighting a torch or
 * lantern marks off one use (a lantern can't be used without candle or oil
 * and one use of them is marked off). The warden should be able to put
 * someone's lamp out and the notice in chat should notify everyone.") The
 * user's pick: a public notice both when a light is lit and when it goes out.
 *
 * Lit = equipped (the Equip light badge, a row's hand, any write). The rule
 * lives on the item hooks (registerHeldLightSync, in-hand.js), so these legs
 * drive it through plain item writes and once through the real badge.
 *
 * Asserts:
 *   1. lighting a 3/3 Torch leaves 2/3 and posts a public card "{actor} lights
 *      the Torch (2 uses left)."; putting it out posts "{actor}'s Torch goes
 *      out." (the Warden, on an actor no player owns: the plain line);
 *   2. a Torch at 0/3 is REFUSED: it stays unequipped, the warning says it is
 *      used up, and no card is posted;
 *   3. the Lantern spends its FUEL: with an Oil Can (2/2) and a Candle (3/3)
 *      the Oil Can goes to 1 and the card names it ("1 use left", singular);
 *      with the Oil Can gone the Candle goes from 3 to 2; with neither use
 *      left the Lantern is refused and the warning asks for oil or a candle;
 *   4. a lantern that is not THE Lantern (the Wisp Lantern) lights free: no
 *      fuel needed, the plain "lights the Wisp Lantern." line;
 *   5. the Warden putting out the light of a character a PLAYER owns posts
 *      "The Warden puts out {actor}'s Torch." (needs Alice);
 *   6. through the real Equip light badge, on a character with one Torch,
 *      a press lights it and spends the use;
 *   7. a STACK rolls over, as the row's minus does (review #36,
 *      CairnItem#spendUse): Torch x2 at 1/3 lit reads x1 at 3/3, and a Lantern
 *      lights off an Oil Can x2 standing at 0/6, which then reads x1 at 5/6;
 *   8. the row's real hand on a SPENT Torch while a fuelled Lantern burns
 *      writes nothing (review #36): the Lantern stays lit, no card, the Oil
 *      Can keeps its count, one warning;
 *   9. a light lit on a HIDDEN token's creature is whispered to the Wardens,
 *      and the same on a token everyone sees is public (review #36; needs a
 *      player user, as leg 5);
 *  10. the card is rebuilt PER VIEWER (review #36): with a sentence and a
 *      light name planted in-page (the language table and the content
 *      overlay, both put back), the rendered card reads the viewer's sentence
 *      and the overlay's name, and the stored body is left as it was;
 *  11. a refusal toast prints the light's name AS TYPED (review #36): a spent
 *      light named with an angle-bracketed part is refused, and the toast
 *      core queued reads the whole sentence, name included. A toast handed
 *      to core already formatted is cleaned whole and loses everything from
 *      the bracket on;
 *  12. a SECOND light ticked on its own item sheet puts the first out (user
 *      ruling 2026-12-15, "Yes."): a character with a lit Torch, the real
 *      Equipped box on the Candle's sheet pressed. The Candle alone is held,
 *      the Torch's card says it goes out, and only the Candle spends a use;
 *  13. nothing in a container or a transport is lit (user ruling 2026-12-15,
 *      "No."): a Torch's Equipped box is greyed there, and an update that
 *      asks to equip it stores false while the rest of the edit lands, spends
 *      nothing and posts nothing; a spent light's says nothing either (no
 *      refusal toast). Leg 12's box is the control: live on a character;
 *  14. two lights equipped in ONE write leave one, the last in the write:
 *      Torch then Candle leaves the Candle, Candle then Torch the Torch, so
 *      it's the write's order and not the inventory's;
 *  15. a Role that makes a creature a container or a transport puts out the
 *      light it held (review #38): its gear reads unequipped from then on, so
 *      nothing in hand was left to say the light was still burning, and Torch
 *      went on shining. The card says it goes out, Torch (stood in for, as in
 *      dev:shield) is asked to extinguish, and the light isn't in hand again
 *      when the Role goes back, though armor worn all along is. Controls: a
 *      hireling made an NPC keeps its light lit, with no card. The same on an
 *      unlinked token's own actor, whose update core sends to the token;
 *  16. a refusal names the light as its row does (review #38): through the
 *      content overlay, planted in-page and put back.
 * Cards are selected by their own class (`cairn-light-card`) and by message
 * id difference, never as "the newest message", and every light card posted
 * during the run is deleted, whichever leg threw. Fixtures stamped
 * `probeFixture`, swept from the catch.
 *
 *   npm run dev:light-uses      (leg 5 needs Alice — npm run dev:players)
 */
import { chromium } from "playwright";
import { VIEWPORT, joinAsGM, dismissChrome, watchErrors, watchdog } from "./lib.mjs";

const FIXTURE = "light-uses";
const browser = await chromium.launch();
watchdog(240000, "light-uses probe", () => browser.close());
const gm = await browser.newPage({ viewport: VIEWPORT });
const errors = watchErrors(gm);
let failures = 0;
const ok = (l, d = "") => console.log(`  ok    ${l.padEnd(60)} ${d}`);
const fail = (l, d = "") => { console.log(`  FAIL  ${l.padEnd(60)} ${d}`); failures++; };
const check = (cond, l, d = "") => (cond ? ok(l, d) : fail(l, d));

const cleanup = async () => {
  try {
    await gm.evaluate(async (fixture) => {
      for (const sc of game.scenes.filter((x) => x.getFlag("air-bladder", "probeFixture") === fixture)) await sc.delete();
      for (const a of game.actors.filter((x) => x.getFlag("air-bladder", "probeFixture") === fixture)) {
        await a.sheet?.close();
        await a.delete();
      }
    }, FIXTURE);
  } catch (e) {
    console.error(`  note  cleanup: ${e.message}`);
  }
};

let r = {};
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
    const F = (k, d) => game.i18n.format(k, d);
    const flags = { "air-bladder": { probeFixture: fixture } };
    const out = {};
    // Warnings, recorded (and still shown): the sentence asked for, and the
    // text of the toast core queued for it.
    const warned = [];
    const toasts = [];
    const realWarn = ui.notifications.warn;
    ui.notifications.warn = function (msg, ...rest) {
      warned.push(rest[0]?.format ? game.i18n.format(String(msg), rest[0].format) : String(msg));
      const note = realWarn.call(this, msg, ...rest);
      const p = document.createElement("p");
      p.innerHTML = note?.message ?? "";
      toasts.push(p.textContent);
      return note;
    };
    // Cards a leg made: by class and by id difference.
    const seen = new Set(game.messages.contents.map((m) => m.id));
    const atStart = new Set(seen);
    const isLightCard = (m) => (m.content ?? "").includes("cairn-light-card");
    const made = [];
    const cards = async (wait = true) => {
      if (wait) await sleep(700);
      const fresh = game.messages.contents.filter((m) => !seen.has(m.id) && isLightCard(m));
      for (const m of game.messages.contents) seen.add(m.id);
      made.push(...fresh.map((m) => m.id));
      return fresh.map((m) => ({
        id: m.id,
        text: new DOMParser().parseFromString(m.content, "text/html").body.textContent.trim(),
        public: !(m.whisper?.length) && !m.blind,
        whisper: [...(m.whisper ?? [])].map((u) => u?.id ?? u),
      }));
    };
    try {
      const pc = await getDocumentClass("Actor").create({
        name: "ZZ Lights", type: "character", flags,
        items: [
          { name: "Torch", type: "item", sort: 100, system: { uses: { value: 3, max: 3 } } },
          { name: "Lantern", type: "item", sort: 200 },
          { name: "Oil Can", type: "item", sort: 300, system: { uses: { value: 2, max: 2 } } },
          { name: "Candle", type: "item", sort: 400, system: { uses: { value: 3, max: 3 } } },
          { name: "Wisp Lantern", type: "item", sort: 500 },
        ],
      }, { abNoStatusCard: true });
      const it = (n) => pc.items.find((i) => i.name === n);
      const light = async (n, on) => {
        await it(n).update({ "system.equipped": on });
        await until(() => it(n)?.system.equipped === on, 1500);
        return cards();
      };
      await cards(false);

      // 1.
      out.lit = { cards: await light("Torch", true), uses: it("Torch").system.uses.value,
        want: F("CAIRN.LightCard.LitUses", { actor: "ZZ Lights", light: "Torch", n: 2 }) };
      out.out = { cards: await light("Torch", false), want: F("CAIRN.LightCard.Out", { actor: "ZZ Lights", light: "Torch" }) };

      // 2.
      await it("Torch").update({ "system.uses.value": 0 }, { abNoStatusCard: true });
      await cards();
      warned.length = 0;
      out.spent = { cards: await light("Torch", true), equipped: it("Torch").system.equipped,
        warned: warned.slice(), want: F("CAIRN.LightUsedUp", { name: "Torch" }) };

      // 3.
      out.oil = { cards: await light("Lantern", true), oil: it("Oil Can").system.uses.value, candle: it("Candle").system.uses.value,
        want: F("CAIRN.LightCard.LitFuelOne", { actor: "ZZ Lights", light: "Lantern", fuel: "Oil Can", n: 1 }) };
      await light("Lantern", false);
      await pc.deleteEmbeddedDocuments("Item", [it("Oil Can").id], { abNoStatusCard: true });
      await cards();
      out.candle = { cards: await light("Lantern", true), candle: it("Candle").system.uses.value,
        want: F("CAIRN.LightCard.LitFuel", { actor: "ZZ Lights", light: "Lantern", fuel: "Candle", n: 2 }) };
      await light("Lantern", false);
      await it("Candle").update({ "system.uses.value": 0 }, { abNoStatusCard: true });
      await cards();
      warned.length = 0;
      out.nofuel = { cards: await light("Lantern", true), equipped: it("Lantern").system.equipped,
        warned: warned.slice(), want: F("CAIRN.LanternNoFuel", { name: "Lantern" }) };

      // 4.
      out.wisp = { cards: await light("Wisp Lantern", true), equipped: it("Wisp Lantern").system.equipped,
        want: F("CAIRN.LightCard.Lit", { actor: "ZZ Lights", light: "Wisp Lantern" }) };
      await light("Wisp Lantern", false);

      // 5.
      const alice = game.users.getName("Alice");
      out.alice = !!alice;
      if (alice) {
        const owned = await getDocumentClass("Actor").create({
          name: "ZZ Lights Owned", type: "character", flags,
          ownership: { default: 0, [alice.id]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER },
          items: [{ name: "Torch", type: "item", system: { equipped: true, uses: { value: 3, max: 3 } } }],
        }, { abNoStatusCard: true });
        await cards();
        const t = owned.items.find((i) => i.name === "Torch");
        await t.update({ "system.equipped": false });
        out.warden = { cards: await cards(), want: F("CAIRN.LightCard.WardenOut", { actor: "ZZ Lights Owned", light: "Torch" }) };
      }

      // 6. The real badge.
      const one = await getDocumentClass("Actor").create({
        name: "ZZ Lights Badge", type: "character", flags,
        items: [{ name: "Torch", type: "item", system: { uses: { value: 3, max: 3 } } }],
      }, { abNoStatusCard: true });
      const sheet = one.sheet;
      await sheet.render(true);
      await until(() => sheet.element?.querySelector?.(".light-hold"));
      await sleep(400);
      await cards();
      sheet.element.querySelector('.tab[data-tab="character"] .light-hold')?.click();
      const torch = () => one.items.find((i) => i.name === "Torch");
      await until(() => torch()?.system.equipped === true, 3000);
      out.badge = { cards: await cards(), equipped: torch()?.system.equipped ?? null, uses: torch()?.system.uses.value ?? null,
        want: F("CAIRN.LightCard.LitUses", { actor: "ZZ Lights Badge", light: "Torch", n: 2 }) };
      await sheet.close();

      // 7. A stack rolls over (CairnItem#spendUse, the row's minus arithmetic).
      const stack = await getDocumentClass("Actor").create({
        name: "ZZ Lights Stack", type: "character", flags,
        items: [
          { name: "Torch", type: "item", sort: 100, system: { quantity: 2, uses: { value: 1, max: 3 } } },
          { name: "Lantern", type: "item", sort: 200 },
          { name: "Oil Can", type: "item", sort: 300, system: { quantity: 2, uses: { value: 0, max: 6 } } },
        ],
      }, { abNoStatusCard: true });
      const of = (actor, n) => actor.items.find((i) => i.name === n);
      const lightOn = async (actor, n, on) => {
        await of(actor, n).update({ "system.equipped": on });
        await until(() => of(actor, n)?.system.equipped === on, 1500);
        return cards();
      };
      await cards();
      out.stackTorch = { cards: await lightOn(stack, "Torch", true), quantity: of(stack, "Torch").system.quantity,
        uses: of(stack, "Torch").system.uses.value,
        want: F("CAIRN.LightCard.LitUses", { actor: "ZZ Lights Stack", light: "Torch", n: 3 }) };
      await lightOn(stack, "Torch", false);
      warned.length = 0;
      out.stackOil = { cards: await lightOn(stack, "Lantern", true), equipped: of(stack, "Lantern").system.equipped,
        quantity: of(stack, "Oil Can").system.quantity, uses: of(stack, "Oil Can").system.uses.value, warned: warned.slice(),
        want: F("CAIRN.LightCard.LitFuel", { actor: "ZZ Lights Stack", light: "Lantern", fuel: "Oil Can", n: 5 }) };

      // 8. The row's real hand on a spent Torch, a fuelled Lantern burning.
      const hand = await getDocumentClass("Actor").create({
        name: "ZZ Lights Hand", type: "character", flags,
        items: [
          { name: "Torch", type: "item", sort: 100, system: { uses: { value: 0, max: 3 } } },
          { name: "Lantern", type: "item", sort: 200 },
          { name: "Oil Can", type: "item", sort: 300, system: { uses: { value: 2, max: 2 } } },
        ],
      }, { abNoStatusCard: true });
      await lightOn(hand, "Lantern", true);
      const handSheet = hand.sheet;
      await handSheet.render(true);
      const handOf = (n) => handSheet.element?.querySelector?.(
        `.cairn-items-list-row[data-item-id="${of(hand, n)?.id}"] [data-action="itemToggleEquipped"]`);
      await until(() => handOf("Torch"));
      await sleep(400);
      await cards();
      warned.length = 0;
      const oilBefore = of(hand, "Oil Can").system.uses.value;
      const pressed = !!handOf("Torch");
      handOf("Torch")?.click();
      await sleep(1200);
      const usedUp = F("CAIRN.LightUsedUp", { name: "Torch" });
      out.hand = { pressed, cards: await cards(), lantern: of(hand, "Lantern").system.equipped, torch: of(hand, "Torch").system.equipped,
        oilBefore, oil: of(hand, "Oil Can").system.uses.value, warnings: warned.filter((w) => w === usedUp).length, warned: warned.slice() };
      await handSheet.close();

      // 9. A hidden token's light is not table news. The scene is planted and
      //    never viewed: a synthetic actor carries its own token.
      const gmIds = game.users.filter((u) => u.isGM).map((u) => u.id);
      out.players = game.users.some((u) => !u.isGM);
      const scene = await getDocumentClass("Scene").create({ name: "ZZ Lights Scene", width: 1000, height: 1000, flags });
      const lurker = await getDocumentClass("Actor").create({
        name: "ZZ Lights Lurker", type: "npc", system: { role: "monster" }, flags,
        prototypeToken: { actorLink: false, disposition: CONST.TOKEN_DISPOSITIONS.HOSTILE },
        items: [{ name: "Torch", type: "item", system: { uses: { value: 3, max: 3 } } }],
      }, { abNoStatusCard: true });
      const tokenIdsBefore = new Set(scene.tokens.map((t) => t.id));
      await scene.createEmbeddedDocuments("Token", [
        await lurker.getTokenDocument({ x: 100, y: 100, hidden: true }),
        await lurker.getTokenDocument({ x: 300, y: 100, hidden: false }),
      ]);
      const planted = scene.tokens.filter((t) => !tokenIdsBefore.has(t.id));
      const hiddenTok = planted.find((t) => t.hidden);
      const shownTok = planted.find((t) => !t.hidden);
      await cards();
      const lightToken = async (tok) => {
        const torch = () => tok.actor.items.find((i) => i.name === "Torch");
        await torch().update({ "system.equipped": true });
        await until(() => torch()?.system.equipped === true, 1500);
        return cards();
      };
      out.hidden = { cards: await lightToken(hiddenTok), gmIds };
      out.shown = { cards: await lightToken(shownTok) };

      // 10. The card is rebuilt per viewer: a sentence and a light's name
      //     planted in-page, both put back; nothing is written.
      const viewer = await getDocumentClass("Actor").create({
        name: "ZZ Lights Viewer", type: "character", flags,
        items: [{ name: "Torch", type: "item", system: { uses: { value: 3, max: 3 } } }],
      }, { abNoStatusCard: true });
      await cards();
      const [vCard] = await lightOn(viewer, "Torch", true);
      const vMsg = vCard ? game.messages.get(vCard.id) : null;
      const i18n = await import("/systems/air-bladder/module/i18n-content.js");
      const KEY = "CAIRN.LightCard.LitUses";
      const priorLine = foundry.utils.getProperty(game.i18n.translations, KEY);
      try {
        i18n._setOverlay({ "item.name": { Torch: "ZZ Antorcha" } });
        foundry.utils.setProperty(game.i18n.translations, KEY, "ZZ-VIEWER {actor} | {light} | {n}");
        const el = vMsg ? await vMsg.renderHTML() : null;
        out.viewer = { rendered: el?.querySelector(".cairn-light-card p")?.textContent.trim() ?? null,
          want: "ZZ-VIEWER ZZ Lights Viewer | ZZ Antorcha | 2", stored: vCard?.text ?? null,
          storedWant: priorLine.replace("{actor}", "ZZ Lights Viewer").replace("{light}", "Torch").replace("{n}", "2") };
      } finally {
        foundry.utils.setProperty(game.i18n.translations, KEY, priorLine);
        i18n._setOverlay(null);
      }

      // 11. The toast prints a name as typed. The light is found by id
      //     difference: its name is the thing under test.
      const BRACKETED = "Torch <the Old>";
      const namer = await getDocumentClass("Actor").create({ name: "ZZ Lights Namer", type: "character", flags }, { abNoStatusCard: true });
      const namerIds = new Set(namer.items.map((i) => i.id));
      await namer.createEmbeddedDocuments("Item", [{ name: BRACKETED, type: "item", system: { uses: { value: 0, max: 3 } } }],
        { abNoStatusCard: true });
      const old = namer.items.find((i) => !namerIds.has(i.id));
      await cards();
      warned.length = 0;
      toasts.length = 0;
      await old.update({ "system.equipped": true });
      await sleep(600);
      out.named = { cards: await cards(), equipped: old.system.equipped, toasts: toasts.slice(), want: F("CAIRN.LightUsedUp", { name: BRACKETED }) };

      // 12-14 (user rulings 2026-12-15). An item's own sheet, open, and its
      // Equipped box; the sheet is left for the caller to close.
      const openBox = async (item) => {
        const sh = item.sheet;
        await sh.render(true);
        const box = () => sh.element?.querySelector?.('input[name="system.equipped"]') ?? null;
        await until(box);
        await sleep(300);
        return { sh, box };
      };
      const pair = () => [
        { name: "Torch", type: "item", sort: 100, system: { uses: { value: 3, max: 3 } } },
        { name: "Candle", type: "item", sort: 200, system: { uses: { value: 3, max: 3 } } },
      ];

      // 12. A second light, ticked on its own sheet.
      {
        const two = await getDocumentClass("Actor").create({ name: "ZZ Lights Two", type: "character", flags, items: pair() },
          { abNoStatusCard: true });
        await lightOn(two, "Torch", true);
        const { sh, box } = await openBox(of(two, "Candle"));
        const before = { torch: of(two, "Torch").system.equipped, torchUses: of(two, "Torch").system.uses.value,
          candle: of(two, "Candle").system.equipped, box: !!box(), disabled: box()?.disabled ?? null };
        box()?.click();
        // Both cards, or the wait out: the lit one, then the first's.
        await until(() => game.messages.contents.filter((m) => !seen.has(m.id) && isLightCard(m)).length >= 2, 4000);
        out.second = { before, cards: await cards(), torch: of(two, "Torch").system.equipped, candle: of(two, "Candle").system.equipped,
          torchUses: of(two, "Torch").system.uses.value, candleUses: of(two, "Candle").system.uses.value,
          wantLit: F("CAIRN.LightCard.LitUses", { actor: "ZZ Lights Two", light: "Candle", n: 2 }),
          wantOut: F("CAIRN.LightCard.Out", { actor: "ZZ Lights Two", light: "Torch" }) };
        await sh.close();
      }

      // 13. A container's Torch and a transport's. The Candle beside it is
      //     spent: an equip that reached the light hook would refuse it aloud.
      out.things = {};
      for (const role of ["container", "transport"]) {
        const thing = await getDocumentClass("Actor").create({ name: `ZZ Lights ${role}`, type: "npc", system: { role }, flags,
          items: [pair()[0], { name: "Candle", type: "item", sort: 200, system: { uses: { value: 0, max: 3 } } }] }, { abNoStatusCard: true });
        // Anything said by it: a light card, or the change log's "Equipped".
        const said = () => game.messages.contents.filter((m) => !atStart.has(m.id) && m.speaker?.actor === thing.id).map((m) => m.id);
        const { sh, box } = await openBox(of(thing, "Torch"));
        const res = { isThing: thing.isThing, box: !!box(), disabled: box()?.disabled ?? null };
        await sh.close();
        await cards();
        warned.length = 0;
        await of(thing, "Torch").update({ "system.equipped": true, "system.cost": 7 });
        await of(thing, "Candle").update({ "system.equipped": true });
        await sleep(1500);
        made.push(...said());
        out.things[role] = { ...res, stored: of(thing, "Torch")._source.system.equipped, spent: of(thing, "Candle")._source.system.equipped,
          cost: of(thing, "Torch").system.cost, uses: of(thing, "Torch").system.uses.value, said: said().length, warned: warned.slice() };
        await cards();
      }

      // 14. Two in one write, each way round.
      {
        const both = await getDocumentClass("Actor").create({ name: "ZZ Lights Both", type: "character", flags, items: pair() },
          { abNoStatusCard: true });
        const oneWrite = async (first, last) => {
          const stowed = both.items.every((i) => !i.system.equipped);
          await both.updateEmbeddedDocuments("Item", [first, last].map((n) => ({ _id: of(both, n).id, "system.equipped": true })));
          await until(() => of(both, last).system.equipped && !of(both, first).system.equipped, 3000);
          await cards();
          const held = both.items.filter((i) => i.system.equipped).map((i) => i.name);
          await both.updateEmbeddedDocuments("Item", both.items.map((i) => ({ _id: i.id, "system.equipped": false })));
          await cards();
          return { stowed, held };
        };
        out.batch = [await oneWrite("Torch", "Candle"), await oneWrite("Candle", "Torch")];
      }

      // 15. Made a thing with a light in hand. Torch is a stand-in and so is
      //     the hireling's token on the viewed scene, all put back below.
      {
        const realTorch = game.Torch;
        const hadOwnGet = Object.hasOwn(game.modules, "get");
        const realGet = game.modules.get;
        let calls = [];
        let state = "off";
        const rec = (name, answer = () => undefined) => async () => { calls.push(name); return answer(); };
        const spoke = new Set();
        try {
          game.Torch = { selectSource: rec("selectSource"), currentState: rec("currentState", () => state),
            toggle: rec("toggle", () => (state = state === "on" ? "off" : "on")), extinguish: rec("extinguish", () => (state = "off")) };
          game.modules.get = function (id, ...rest) { return id === "torch" ? { id, active: true } : realGet.call(this, id, ...rest); };
          const man = await getDocumentClass("Actor").create({
            name: "ZZ Lights Hireling", type: "npc", system: { role: "hireling" }, flags,
            items: [pair()[0], { name: "ZZ Lights Mail", type: "armor", sort: 200, system: { armor: 1, equipped: true } }],
          }, { abNoStatusCard: true });
          spoke.add(man.id);
          const stand = [{ id: "zzTokenProbe0001", parent: { id: "zzSceneProbe0001" } }];
          // TokenDocuments when asked for them (holdLight), placeables otherwise
          // (core's ChatMessage.getSpeaker), as dev:shield's stand-in answers.
          man.getActiveTokens = (_linked, document) => (document ? stand
            : stand.map((d) => ({ id: d.id, document: d, controlled: false })));
          const look = (actor) => ({ role: actor.system.role, isThing: actor.isThing, read: of(actor, "Torch").system.equipped,
            stored: of(actor, "Torch")._source.system.equipped, uses: of(actor, "Torch").system.uses.value });
          const turn = async (actor, role) => {
            calls = [];
            await actor.update({ "system.role": role });
            await until(() => actor.system.role === role, 2000);
            await sleep(800);
            return { ...look(actor), cards: await cards(), calls: calls.slice(), state, mail: !!of(actor, "ZZ Lights Mail")?.system.equipped };
          };
          await lightOn(man, "Torch", true);
          await sleep(400);
          out.role = { lit: { ...look(man), state }, npc: await turn(man, "npc"), hireling: await turn(man, "hireling"),
            thing: {}, want: F("CAIRN.LightCard.Out", { actor: "ZZ Lights Hireling", light: "Torch" }) };
          for (const role of ["container", "transport"]) {
            if (!of(man, "Torch").system.equipped) { await lightOn(man, "Torch", true); await sleep(400); }
            const before = { ...look(man), state };
            out.role.thing[role] = { before, after: await turn(man, role), back: await turn(man, "hireling") };
          }
          // Leg 9's token everyone sees, its Torch still lit: an unlinked
          // token's own actor, with no token on the viewed scene.
          const tokBefore = look(shownTok.actor);
          const tokAfter = await turn(shownTok.actor, "container");
          out.role.token = { linked: shownTok.actorLink, before: tokBefore, after: tokAfter, back: await turn(shownTok.actor, "monster"),
            want: F("CAIRN.LightCard.Out", { actor: shownTok.actor.name, light: "Torch" }) };
        } finally {
          game.Torch = realTorch;
          if (hadOwnGet) game.modules.get = realGet; else delete game.modules.get;
          made.push(...game.messages.contents.filter((m) => !atStart.has(m.id) && spoke.has(m.speaker?.actor)).map((m) => m.id));
        }
      }

      // 16. The refusal's own name for the light.
      {
        const namedLight = await getDocumentClass("Actor").create({ name: "ZZ Lights Spent", type: "character", flags,
          items: [{ name: "Torch", type: "item", system: { uses: { value: 0, max: 3 } } }] }, { abNoStatusCard: true });
        await cards();
        warned.length = 0;
        try {
          i18n._setOverlay({ "item.name": { Torch: "ZZ Antorcha" } });
          await of(namedLight, "Torch").update({ "system.equipped": true });
          await sleep(600);
          out.overlaid = { equipped: of(namedLight, "Torch").system.equipped, cards: await cards(), warned: warned.slice(),
            want: F("CAIRN.LightUsedUp", { name: "ZZ Antorcha" }) };
        } finally {
          i18n._setOverlay(null);
        }
      }
    } finally {
      ui.notifications.warn = realWarn;
      const mine = new Set(made);
      for (const m of game.messages.contents.filter((x) => mine.has(x.id) || (!atStart.has(x.id) && isLightCard(x)))) await m.delete();
    }
    return out;
  }, FIXTURE);
} catch (e) {
  fail("probe ran to the end", e.stack ?? e.message);
} finally {
  await cleanup();
}

const one = (x, want) => !!x && x.cards?.length === 1 && x.cards[0].text === want && x.cards[0].public && !/^CAIRN\./.test(want);
check(one(r.lit, r.lit?.want) && r.lit.uses === 2, "1. lighting a 3/3 Torch leaves 2 and tells everyone", JSON.stringify(r.lit));
check(one(r.out, r.out?.want), "1. putting it out tells everyone", JSON.stringify(r.out));
check(r.spent && r.spent.equipped === false && r.spent.cards.length === 0 && r.spent.warned.includes(r.spent.want) && !/^CAIRN\./.test(r.spent.want),
  "2. a spent Torch is refused with a warning, no card", JSON.stringify(r.spent));
check(one(r.oil, r.oil?.want) && r.oil.oil === 1 && r.oil.candle === 3, "3. the Lantern spends the Oil Can first", JSON.stringify(r.oil));
check(one(r.candle, r.candle?.want) && r.candle.candle === 2, "3. with no Oil Can, it spends a Candle", JSON.stringify(r.candle));
check(r.nofuel && r.nofuel.equipped === false && r.nofuel.cards.length === 0 && r.nofuel.warned.includes(r.nofuel.want) && !/^CAIRN\./.test(r.nofuel.want),
  "3. with no fuel left, the Lantern is refused", JSON.stringify(r.nofuel));
check(one(r.wisp, r.wisp?.want) && r.wisp.equipped === true, "4. the Wisp Lantern lights free", JSON.stringify(r.wisp));
if (!r.alice) fail("5. the Warden's line", "no Alice in this world — npm run dev:players");
else check(one(r.warden, r.warden?.want), "5. the Warden putting out a player's light says so", JSON.stringify(r.warden));
check(one(r.badge, r.badge?.want) && r.badge.equipped === true && r.badge.uses === 2,
  "6. the Equip light badge lights it and spends the use", JSON.stringify(r.badge));
check(one(r.stackTorch, r.stackTorch?.want) && r.stackTorch.quantity === 1 && r.stackTorch.uses === 3,
  "7. Torch x2 at 1/3, lit, rolls over to x1 at 3/3", JSON.stringify(r.stackTorch));
check(one(r.stackOil, r.stackOil?.want) && r.stackOil.equipped === true && r.stackOil.quantity === 1 && r.stackOil.uses === 5,
  "7. the Lantern opens the next Oil Can of a stack at 0", JSON.stringify(r.stackOil));
check(r.hand && r.hand.pressed && r.hand.lantern === true && r.hand.torch === false && r.hand.cards.length === 0
  && r.hand.oil === r.hand.oilBefore && r.hand.warnings === 1,
  "8. a spent Torch's hand leaves the lit Lantern alone", JSON.stringify(r.hand));
if (!r.players) fail("9. a hidden token's light", "no player user in this world — npm run dev:players");
else {
  const h = r.hidden?.cards ?? [];
  check(h.length === 1 && h[0].whisper.length > 0 && h[0].whisper.every((id) => r.hidden.gmIds.includes(id)),
    "9. a hidden token's light is whispered to the Wardens", JSON.stringify(r.hidden));
  check(r.shown?.cards?.length === 1 && r.shown.cards[0].public, "9. a token everyone sees still tells everyone", JSON.stringify(r.shown));
}
check(r.viewer && r.viewer.rendered === r.viewer.want && r.viewer.stored === r.viewer.storedWant,
  "10. the card is rebuilt in the viewer's words and names", JSON.stringify(r.viewer));
check(r.named && r.named.equipped === false && r.named.cards.length === 0 && r.named.toasts.length === 1
  && r.named.toasts[0] === r.named.want && r.named.want.includes("<the Old>"),
  "11. a refusal toast prints the light's name as typed", JSON.stringify(r.named));
{
  const s = r.second ?? {}, b = s.before ?? {};
  check(b.torch === true && b.candle === false && b.box && b.disabled === false && s.candle === true && s.torch === false,
    "12. a second light ticked on its item sheet puts the first out", JSON.stringify(s));
  const says = (want) => !/^CAIRN\./.test(want ?? "CAIRN.") && s.cards?.filter((c) => c.text === want && c.public).length === 1;
  check(s.cards?.length === 2 && says(s.wantLit) && says(s.wantOut) && s.torchUses === b.torchUses && s.candleUses === 2,
    "12. ...the first's card says so, and only the second spends", JSON.stringify(s));
}
for (const role of ["container", "transport"]) {
  const t = r.things?.[role] ?? {};
  check(t.isThing === true && t.box && t.disabled === true, `13. a Torch in a ${role}: its Equipped box is greyed`, JSON.stringify(t));
  check(t.isThing === true && t.stored === false && t.spent === false && t.cost === 7 && t.uses === 3 && t.said === 0 && t.warned?.length === 0,
    `13. ...and an update can't light it, or say anything`, JSON.stringify(t));
}
check(r.batch?.length === 2 && r.batch.every((x) => x.stowed)
  && JSON.stringify(r.batch.map((x) => x.held)) === JSON.stringify([["Candle"], ["Torch"]]),
  "14. two lights in one write leave the last one held", JSON.stringify(r.batch));
{
  const x = r.role ?? {}, lit = (a) => !!a && a.isThing === false && a.read === true && a.stored === true;
  check(lit(x.lit) && x.lit.state === "on" && [x.npc, x.hireling].every((a) => lit(a) && a.state === "on" && a.cards.length === 0 && !a.calls.length),
    "15. control: a hireling made an NPC and back keeps its light lit", JSON.stringify({ lit: x.lit, npc: x.npc, hireling: x.hireling }));
  for (const role of ["container", "transport"]) {
    const { before, after: a, back } = x.thing?.[role] ?? {};
    check(lit(before) && before.state === "on" && a?.isThing === true && a.read === false && one(a, x.want)
      && a.calls.includes("extinguish") && a.state === "off" && a.uses === before.uses,
      `15. made a ${role}, it puts its light out and says so`, JSON.stringify({ before, after: a, want: x.want }));
    check(a?.stored === false && back?.isThing === false && back.read === false && back.mail === true && back.cards.length === 0 && back.state === "off",
      `15. ...and back from a ${role} the light stays out, the mail still worn`, JSON.stringify({ after: a, back }));
  }
  const k = x.token ?? {};
  check(k.linked === false && lit(k.before) && k.after?.isThing === true && k.after.stored === false && one(k.after, k.want)
    && k.back?.read === false && k.back.cards.length === 0,
    "15. the same on an unlinked token's own actor", JSON.stringify(k));
}
check(r.overlaid && r.overlaid.equipped === false && r.overlaid.cards.length === 0 && r.overlaid.warned.length === 1
  && r.overlaid.warned[0] === r.overlaid.want && r.overlaid.want.includes("ZZ Antorcha"),
  "16. a refusal names the light as its row does", JSON.stringify(r.overlaid));
check(errors.length === 0, "no console errors", errors.slice(0, 3).join(" | "));

await browser.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall ok");
process.exit(failures ? 1 : 0);
