#!/usr/bin/env node
/**
 * Cairn Barebones acceptance probe. Barebones is a second CONTENT SOURCE, not a
 * second system: it differs from 2e only in how a character is made, and every
 * rule after that is shared. This proves both halves — that generation follows
 * the SRD procedure, and that it does so through the SAME editable pool 2e uses.
 *
 *   node tools/dev/e2e-barebones.mjs   (needs Foundry running, world launched)
 *
 * Steps, driven headless as GM:
 *   1. The packs are installed: 100 background documents (each of the `background`
 *      Item type, source barebones) and the 6 creation RollTables. Every gear
 *      reference on every background resolves against the pool — 0 misses.
 *   2. A generated character follows the SRD: 3d6 abilities, 1d6 HP, its
 *      background's gear tagged `background`, the base Rations + Torch, and an
 *      EQUIPPED weapon (and armor, unless the d6 came up None).
 *   3. The tables are references, not copies: edit a pool weapon, and the next
 *      grant of it (resolveGearItem, the lookup generation deals through)
 *      carries the edit.
 *   4. Roll Character with Starting gear and the statline ticked, Background
 *      not, driven through the checklist's own apply (`_applyRerollParts`,
 *      the button's second step): the background's gear AND the Barebones kit
 *      re-deal under the same background (ruled 2026-11-06), the statline
 *      re-rolls, and an untagged weapon stays. Controls: no box ticked, the
 *      statline alone, and Background ticked too.
 *   5. The Merchant's wagon and the Peddler's cart are CONTAINER ACTORS, not
 *      items — the fork could not grant these at all.
 *   6. The armor "None" row buys a second Additional Gear roll instead.
 *   7. Barebones generation NEVER mints a bond — the show-bonds-barebones
 *      lending setting is retired (2026-08-09): no bond record, no
 *      bond-tagged item, no Add-a-bond link (entitlement 0) — while a legacy
 *      lent bond PLANTED on the document still displays. Data survives the
 *      retirement; only the minting is gone.
 *   10. A failed career's keepsake drawn on one of the SRD's INSTRUCTION rows
 *      ("Spellbook", "Random Additional Gear", "Scroll of Random Spellbook")
 *      is dealt as starting gear deals it, never dropped (review #34
 *      finding 130).
 *   12. A weapon or armor the BACKGROUND grants arrives equipped when the
 *      character is first made, as a Starting gear re-deal hands it over (user
 *      ruling 2026-12-15). The failed career's keepsake doesn't.
 *   13. A background die with no Barebones backgrounds to draw from says so,
 *      and doesn't talk about 2e backgrounds.
 * Exits non-zero on any failed assertion or console error.
 */

import { chromium } from "playwright";
import { VIEWPORT, joinAsGM, watchErrors, watchdog, trackCreatedActors, sweepCreatedActors } from "./lib.mjs";

const browser = await chromium.launch();
// The fleet's hang guard (review #34): without it a hang runs to the runner's
// 65-minute cap and skips every restore. A bound on a hang, not a timing claim.
watchdog(900000, "dev:barebones");
const page = await browser.newContext({ viewport: VIEWPORT }).then((c) => c.newPage());
const errors = watchErrors(page);
let failed = false;
const fail = (m) => { console.error(`  FAIL  ${m}`); failed = true; };
const ok = (m) => console.log(`  ok    ${m}`);

try {
  await joinAsGM(page);
  await trackCreatedActors(page);

  const r = await page.evaluate(async () => {
    const gen = await import("/systems/air-bladder/module/character-generator.js");
    const made = [];
    const track = (a) => { if (a) made.push(a); return a; };
    const containersOf = (actor) =>
      game.actors.filter((a) =>
        // Granted beasts are npc documents connected by `connectedTo` now, not
        // `container` actors keeper-linked through the owner's array.
        (a.system?.connectedTo === actor.uuid || a.system?.keeper === actor.uuid));
    const named = (actor, re) => actor.items.filter((i) => re.test(i.name));

    // 1. Packs + every reference resolves.
    const bgPack = game.packs.get("air-bladder.backgrounds-barebones");
    const tPack = game.packs.get("air-bladder.tables-barebones");
    if (!bgPack || !tPack) return { error: "backgrounds-barebones or tables-barebones pack is not registered" };
    const bgs = await bgPack.getDocuments();
    const tables = await tPack.getDocuments();

    const { resolveGearItem } = await import("/systems/air-bladder/module/gear.js");
    const refNames = new Set();
    for (const bg of bgs) for (const g of bg.system.startingGear ?? []) refNames.add(g.name);
    const META = new Set(["Spellbook", "Random Spellbook", "Scroll of Random Spellbook", "Random Additional Gear"]);
    const misses = [];
    for (const n of refNames) {
      if (META.has(n)) continue;
      if (!(await resolveGearItem(n))) misses.push(n);
    }

    const setup = {
      backgrounds: bgs.length,
      allBackgroundType: bgs.every((b) => b.type === "background"),
      allBarebonesSource: bgs.every((b) => b.system.source === "barebones"),
      // No background inlines gear: every grant is a bare {name, uses?} reference.
      allByReference: bgs.every((b) => (b.system.startingGear ?? []).every(
        (g) => Object.keys(g).every((k) => k === "name" || k === "uses" || k === "quantity"))),
      tables: tables.map((t) => t.name).sort(),
      distinctRefs: refNames.size,
      misses,
    };

    // 2. Generate. Force the source rather than relying on the world's settings.
    const data = await gen.generateBarebonesCharacter();
    if (!data) return { error: "generateBarebonesCharacter returned nothing" };
    const actor = track(await gen.createActorWithCharacter(data));
    for (const c of containersOf(actor)) made.push(c);

    const bg = bgs.find((b) => b.name === data.background);
    const weapons = actor.items.filter((i) => i.type === "weapon");
    const armors = actor.items.filter((i) => i.type === "armor");
    const character = {
      source: actor.system.contentSource,
      background: actor.system.background,
      linked: actor.system.backgroundUuid === bg?.uuid,
      hp: actor.system.hp.max,
      hpInRange: actor.system.hp.max >= 1 && actor.system.hp.max <= 6,
      abilitiesInRange: ["STR", "DEX", "WIL"].every((k) => {
        const v = actor.system.abilities[k].max;
        return v >= 3 && v <= 18;
      }),
      // The SRD's base kit, granted to every Barebones character.
      hasRations: named(actor, /^Rations$/).length === 1,
      hasTorch: named(actor, /^Torch$/).length === 1,
      // Step 5: a weapon always; armor unless the d6 came up None.
      weapon: weapons[0]?.name,
      weaponEquipped: weapons.some((w) => w.system.equipped),
      armor: armors[0]?.name ?? "(None)",
      armorEquipped: armors.length === 0 || armors.some((a) => a.system.equipped),
      // The background's own gear is source-tagged so the sheet can chip it.
      taggedBackgroundGear: actor.items.filter(
        (i) => i.getFlag("air-bladder", "grantSource") === "background").length,
      // 2e-only structures must be absent.
      noQuestions: (actor.system.questions ?? []).length === 0,
      traits: Object.values(actor.system.traits ?? {}).filter(Boolean).length,
      age: actor.system.age,
    };

    // 3. Edit a pool weapon -> the next grant of it carries the edit.
    //    Uses the character's OWN weapon so the assertion cannot miss.
    const wPack = game.packs.get("air-bladder.weapons");
    const poolWeapon = (await wPack.getDocuments()).find((d) => d.name === weapons[0]?.name);
    let edit = { skipped: true };
    if (poolWeapon) {
      const wasLocked = wPack.locked;
      const origDesc = poolWeapon.system.description ?? "";
      const marker = "PROBE-BB-MARKER-5";
      // Restored in a finally (review #34): a throw mid-edit would leave the
      // shipped weapon marked for the next probe on the same fleet box.
      try {
        if (wasLocked) await wPack.configure({ locked: false });
        await poolWeapon.update({ "system.description": marker });

        // Re-resolve directly: regeneration re-rolls the weapon, so asking for this
        // exact one is the precise test of the reference guarantee.
        const fresh = await resolveGearItem(poolWeapon.name);
        edit = { skipped: false, name: poolWeapon.name, flowed: fresh?.system.description === marker };
      } finally {
        await poolWeapon.update({ "system.description": origDesc });
        if (wasLocked) await wPack.configure({ locked: true });
      }
    }

    // 4. Roll Character with Starting gear and the statline ticked, Background
    //    not. Called the way the button calls it once its dialog closes:
    //    `sheet._applyRerollParts(parts)`, with `parts` holding one entry per
    //    checkbox the checklist's builder (_promptRerollParts) renders for this
    //    character. Until the refactor survey (2026-12-14, CRIT-1) this leg
    //    called regenerateActor, the old wipe-and-rebuild, which no button has
    //    reached since the checklist replaced it on 2026-09-02. So the leg was
    //    certifying a path no player takes, and with Background unticked "keeps
    //    the background" doesn't say anything: the checklist only touches what
    //    it lists. The claim now is the 2026-11-06 ruling's: Starting gear
    //    re-deals the background's gear AND the Barebones kit
    //    (redealBarebonesKit) under the same background, the statline re-rolls,
    //    and an untagged weapon (a player's purchase) stays where it is.
    //    A re-deal deletes and creates, so "re-dealt" is read by id difference
    //    and nothing hangs on the dice. The statline is read off the five-roll
    //    card, which _applyRerollParts posts only when all five rolled; its
    //    numbers have to be the ones stored. show-generation-rolls is SET for
    //    the leg and put back, and the leg's cards are deleted.
    //    Three controls, each read against the character just before its own
    //    run: every box unticked (the no-op), the statline alone (the wrong box
    //    for the kit), and Background ticked as well (the wrong box for "same
    //    background"). That last one changes the background, so it runs last.
    const regen = {};
    {
      const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
      const tagOf = (i) => String(i.getFlag("air-bladder", "grantSource") ?? "");
      const BG_TAGS = ["background", "background-mundane"];
      const STATLINE = ["STR", "DEX", "WIL", "hp", "gold"];
      const sheet = actor.sheet;

      // The boxes the checklist offers this character, read off the real
      // dialog and then cancelled. Its Re-roll button hands _applyRerollParts
      // {name: checked} for every checkbox the dialog rendered, so this is that
      // object's key set, and partsFor fills in which are ticked.
      for (let i = 0; i < 20 && document.querySelector("dialog.dialog .reroll-dialog"); i++) await sleep(100);
      const pending = sheet._promptRerollParts();
      let dlg = null;
      for (let i = 0; i < 40 && !dlg; i++) {
        dlg = document.querySelector("dialog.dialog .reroll-dialog");
        if (!dlg) await sleep(150);
      }
      const offered = dlg ? [...dlg.querySelectorAll('.reroll-row input[type="checkbox"]')].map((x) => x.name) : [];
      dlg?.closest("dialog")?.querySelector('button[data-action="cancel"]')?.click();
      // A dialog that never rendered never answers, so don't wait on it for ever.
      await Promise.race([pending.catch(() => null), sleep(3000)]);
      await sleep(250);
      const partsFor = (ticked) => Object.fromEntries(offered.map((k) => [k, ticked.includes(k)]));
      regen.offered = offered;
      regen.missing = ["gear", ...STATLINE].filter((k) => !offered.includes(k));

      // A player's own purchase: untagged, so no box reaches it. A weapon,
      // because an untagged kit can't be told from a weapon the player bought
      // (the 2026-11-06 ruling), so it's what a careless kit sweep would take.
      const [bought] = await actor.createEmbeddedDocuments("Item", [{
        name: "PROBE-BB-BOUGHT", type: "weapon",
        flags: { "air-bladder": { probeFixture: "barebones-reroll" } },
      }], { abNoStatusCard: true });
      regen.planted = !!bought;

      // The background's named gear, resolved the way generation resolves it:
      // what "the same background's gear" has to hold after a re-deal. The
      // SRD's instruction rows roll something new each time, so they're left out.
      regen.literal = [];
      for (const g of bg?.system.startingGear ?? []) {
        if (META.has(g.name)) continue;
        const it = await resolveGearItem(g.name);
        if (it) regen.literal.push(it.name);
      }

      const read = () => ({
        ids: actor.items.map((i) => i.id),
        bg: actor.items.filter((i) => BG_TAGS.includes(tagOf(i))).map((i) => i.id),
        kit: actor.items.filter((i) => tagOf(i) === "barebones-kit").map((i) => i.id),
        background: actor.system.background,
        backgroundUuid: actor.system.backgroundUuid,
      });
      // One run of the checklist with `ticked` checked, and what it moved.
      const reroll = async (ticked) => {
        const before = read();
        const msgsBefore = new Set(game.messages.map((m) => m.id));
        await sheet._applyRerollParts(partsFor(ticked));
        for (const c of containersOf(actor)) made.push(c);
        const now = read();
        const fresh = (ids) => actor.items.filter((i) => ids.includes(i.id) && !before.ids.includes(i.id));
        // Every grant that was there is gone, and new ones carry the tag.
        const replaced = (was, is) => was.length > 0 && was.every((id) => !now.ids.includes(id)) && fresh(is).length > 0;
        const kept = (was) => was.length > 0 && was.every((id) => now.ids.includes(id));
        const cards = game.messages.filter((m) => !msgsBefore.has(m.id)
          && m.speaker?.actor === actor.id && m.getFlag("air-bladder", "generationRolls"));
        const n = cards[0]?.getFlag("air-bladder", "generationRolls");
        const s = actor._source.system;
        return {
          bgRedealt: replaced(before.bg, now.bg),
          kitRedealt: replaced(before.kit, now.kit),
          bgKept: kept(before.bg),
          kitKept: kept(before.kit),
          freshBgNames: fresh(now.bg).map((i) => i.name),
          freshKitNames: fresh(now.kit).map((i) => i.name),
          sameBackground: now.background === before.background && now.backgroundUuid === before.backgroundUuid,
          background: [before.background, now.background],
          cards: cards.length,
          // Barebones deals no bonds and no questions, so the stored gold is
          // the bare roll the card shows.
          statlineIsCard: !!n && n.str === s.abilities.STR.value && n.dex === s.abilities.DEX.value
            && n.wil === s.abilities.WIL.value && n.hp === s.hp.value && n.gold === s.gold,
          boughtKept: !!bought && actor.items.has(bought.id),
        };
      };

      const showWas = game.settings.get("air-bladder", "show-generation-rolls");
      const msgsAtStart = new Set(game.messages.map((m) => m.id));
      try {
        await game.settings.set("air-bladder", "show-generation-rolls", true);
        regen.noop = await reroll([]);
        regen.main = await reroll(["gear", ...STATLINE]);
        regen.statOnly = await reroll(STATLINE);
        // Background's one child on a Barebones sheet is Starting gear, and the
        // dialog ticks a child whenever its parent is ticked.
        regen.withBackground = await reroll(["background", "gear"]);
      } finally {
        await game.settings.set("air-bladder", "show-generation-rolls", showWas);
        const cards = game.messages.filter((m) => !msgsAtStart.has(m.id)
          && m.speaker?.actor === actor.id && m.getFlag("air-bladder", "generationRolls"));
        if (cards.length) await ChatMessage.deleteDocuments(cards.map((m) => m.id));
      }
    }

    // 5. The two transport backgrounds mint container Actors.
    const merchant = bgs.find((b) => b.name === "Merchant");
    const mActor = track(await gen.createActorWithCharacter(await gen.generateBarebonesCharacter(merchant)));
    const mContainers = containersOf(mActor);
    for (const c of mContainers) made.push(c);
    const transport = {
      background: mActor.system.background,
      containerCount: mContainers.length,
      name: mContainers[0]?.name,
      capacity: mContainers[0]?.system.slotsMax,
      kind: mContainers[0]?.system.containerClass,
      // ...and NOT as an item, which is what the fork was forced to do.
      notAnItem: !mActor.items.some((i) => /^wagon$/i.test(i.name)),
    };

    // 6. Armor "None" buys a second Additional Gear roll. Counted off the
    //    GENERATED DATA rather than by creating actors: this needs both d6
    //    branches to come up, and building ~dozens of Actors (each minting
    //    containers and resolving every reference) took minutes for a fact the
    //    payload already states.
    //    Asserted through an INVARIANT rather than by counting categories: for
    //    ONE fixed background, the total item count is the same whichever way the
    //    armor d6 falls, because "None" trades the armor for an extra gear roll.
    //      with armor: gear + base + weapon + armor + 1 extra
    //      without:    gear + base + weapon +   0   + 2 extras
    //    Earlier versions of this tried to derive the extras count from item
    //    types and grant tags and got it wrong twice: mundane background gear is
    //    deliberately untagged, and a background-granted weapon was subtracted
    //    both as a startingGear reference and as a weapon. Counting nothing is
    //    the fix.
    //    (This leg once had to force the bond-lending setting OFF first — with
    //    bonds on, step 6 was skipped and it measured nothing, and a leaked
    //    setting from an interrupted run looked exactly like a generation bug.
    //    That setting is retired (2026-08-09) — and the SAME failure came back
    //    on 2026-09-02 through barebones-failed-career: a leaked `true` adds a
    //    keepsake to the count, and the keepsake is null whenever the drawn
    //    career's gear resolves to nothing, so the totals differed by exactly
    //    that coin flip. ESTABLISH the precondition, never assume it.)
    const step6Bg = bgs.find((b) => b.name === "Beadle");   // fixed: gear is 3 plain items
    const fcStep6Was = game.settings.get("air-bladder", "barebones-failed-career");
    let armored = null, unarmored = null, tries = 0;
    try {
      await game.settings.set("air-bladder", "barebones-failed-career", false);
      for (; tries < 60 && (armored === null || unarmored === null); tries++) {
        const d = await gen.generateBarebonesCharacter(step6Bg);
        const hasArmor = d.items.some((i) => i.type === "armor");
        if (hasArmor && armored === null) armored = d.items.length;
        if (!hasArmor && unarmored === null) unarmored = d.items.length;
      }
    } finally {
      await game.settings.set("air-bladder", "barebones-failed-career", fcStep6Was);
    }
    const step6 = { armored, unarmored, tries, balanced: armored !== null && armored === unarmored };

    // 7. Barebones generation NEVER mints a bond — the lending setting that
    //    once let one REPLACE Step 6 is retired (2026-08-09). Data first: no
    //    bond record, no bond-tagged item (Step 6 always running is the
    //    invariant leg above). Then the sheet, on a real created actor: no
    //    bonds section, no Add-a-bond link (entitlement 0) — while a legacy
    //    lent bond PLANTED on the same document still displays and is not
    //    deleted by any clamp. Data survives the retirement.
    const bonded = await gen.generateBarebonesCharacter(step6Bg);
    const bonds = {
      count: (bonded.bonds ?? []).length,
      taggedItems: bonded.items.filter((i) =>
        String(i.flags?.["air-bladder"]?.grantSource ?? "").startsWith("bond:")).length,
    };
    const bondActor = track(await gen.createActorWithCharacter(bonded));
    const freshCtx = await bondActor.sheet._prepareContext({});
    bonds.freshShows = freshCtx.showBonds;
    bonds.freshCanAdd = freshCtx.canAddBond;
    await bondActor.update({
      "system.bonds": [{ id: "zzlegacy", description: "ZZ legacy lent bond", gold: 5 }],
    });
    const legacyCtx = await bondActor.sheet._prepareContext({});
    bonds.legacyShown = legacyCtx.showBonds === true && legacyCtx.bonds.length === 1;
    bonds.legacyNoAdd = legacyCtx.canAddBond;
    bonds.legacySurvives = (bondActor.system.bonds ?? []).length === 1;

    // A background whose gear list mixes a "Random Additional Gear" row with
    // literal items must never hand out two of the same thing.
    //
    // Asserting on the guard set's CONTENTS afterwards proves nothing: every
    // resolved item is added to it as the list is walked, so the literal ends up
    // in there either way. What the fix changes is WHEN — the literals must all be
    // present BEFORE the random roll consults it. So record the insertion order
    // and require the literals to land first. (Generating until a collision
    // appears is not an option: the Merchant's clash is Stylus, one row in a
    // hundred.)
    const dupGuard = {};
    for (const name of ["Merchant", "Fence", "Peddler"]) {
      const bg = (await gen.getBarebonesBackgrounds()).find((b) => b.name === name);
      if (!bg) { dupGuard[name] = "MISSING"; continue; }
      const order = [];
      const guard = new Set(["rations", "torch"]);
      const realAdd = guard.add.bind(guard);
      guard.add = (v) => { order.push(v); return realAdd(v); };

      const gear = await gen.resolveStartingGear(bg, guard);
      const literals = (bg.system.startingGear ?? [])
        .map((g) => String(g.name).toLowerCase())
        .filter((n) => !["random additional gear", "spellbook", "random spellbook", "scroll of random spellbook"].includes(n));
      // index of the first thing the walk itself resolved (aliases mean a literal
      // may be recorded under a different name, so compare against the seeded run)
      const seeded = order.slice(0, order.length - gear.length);
      const names = gear.map((g) => g.name.toLowerCase());
      dupGuard[name] = {
        seededFirst: literals.every((n) => seeded.includes(n)),
        noDuplicates: new Set(names).size === names.length,
        literals,
        seeded,
      };
    }

    // 8. A background change may not land ON the failed career (ruled
    //    2026-08-08). Every ROLL path already excludes, so the one arrival is
    //    the background side, and the hook lives at the END of changeBackground
    //    where roll, pick and drop all pass. Control FIRST (a non-colliding
    //    change must leave the failed career alone — the hook fires on
    //    collision only), then the collision on the same actor. The keepsake is
    //    a planted SENTINEL, so "replaced" is observable no matter which career
    //    the re-roll lands on; probe writes carry abNoStatusCard so none of
    //    this reaches the dev world's ledger.
    const plainBgs = bgs.filter((b) => !(b.system.containers ?? []).length);
    const [colBgA, colBgB, colBgC] = plainBgs;
    const colActor = track(await gen.createActorWithCharacter(await gen.generateBarebonesCharacter(colBgA)));
    for (const c of containersOf(colActor)) made.push(c);
    const staleKeep = colActor.items
      .filter((i) => i.getFlag("air-bladder", "grantSource") === "failed-career").map((i) => i.id);
    if (staleKeep.length) await colActor.deleteEmbeddedDocuments("Item", staleKeep, { abNoStatusCard: true });
    await colActor.update({ "system.failedCareer": colBgB.name }, { abNoStatusCard: true });
    await colActor.createEmbeddedDocuments("Item", [{
      name: "PROBE-COLLIDE-KEEPSAKE", type: "item",
      flags: { "air-bladder": { grantSource: "failed-career" } },
    }], { abNoStatusCard: true });
    const keepsakes = () => colActor.items
      .filter((i) => i.getFlag("air-bladder", "grantSource") === "failed-career");

    await gen.changeBackground(colActor, colBgC);
    const control = {
      career: colActor.system.failedCareer,
      expected: colBgB.name,
      sentinelKept: keepsakes().some((i) => i.name === "PROBE-COLLIDE-KEEPSAKE"),
    };

    await gen.changeBackground(colActor, colBgB);
    const afterKeep = keepsakes();
    const collision = {
      newBackground: colActor.system.background,
      career: colActor.system.failedCareer,
      cleared: !!colActor.system.failedCareer && colActor.system.failedCareer !== colBgB.name,
      sentinelGone: !afterKeep.some((i) => i.name === "PROBE-COLLIDE-KEEPSAKE"),
      keepsakeCount: afterKeep.length,
    };

    // 9. The Barebones toggles re-render an OPEN sheet (review #13 #19). All
    //    three are read in _prepareContext, and the failed-career comment had
    //    promised "switching it off hides the line on an already-generated
    //    character" since the toggle shipped — true only on reopen until the
    //    onChange fan. Driven on the real open sheet of the collision actor:
    //    flip the setting, POLL for the header block's transition (the
    //    onChange render is async), never close the sheet. One toggle carries
    //    the leg; the other two share the same onChange body, so three
    //    repeats would witness one line three times.
    const fcWas = game.settings.get("air-bladder", "barebones-failed-career");
    const sheet = colActor.sheet;
    await sheet.render(true);
    for (let i = 0; i < 30 && !sheet.element; i++) await new Promise((res) => setTimeout(res, 150));
    const pollFor = async (test) => {
      const deadline = Date.now() + 8000;
      while (!test() && Date.now() < deadline) await new Promise((res) => setTimeout(res, 150));
      return test();
    };
    // The Warden's value comes back from a finally: a throw between the flips
    // would otherwise leave the world's failed-career switch where the leg put it.
    let liveOn, liveOff;
    try {
      await game.settings.set("air-bladder", "barebones-failed-career", true);
      liveOn = await pollFor(() => !!sheet.element?.querySelector(".failed-career-block"));
      await game.settings.set("air-bladder", "barebones-failed-career", false);
      liveOff = await pollFor(() => !sheet.element?.querySelector(".failed-career-block"));
    } finally {
      await game.settings.set("air-bladder", "barebones-failed-career", fcWas);
    }
    await sheet.close();
    const liveFlip = { on: liveOn, off: liveOff };

    // 11. An EMPTY failed-career line hides outside Character Creation Mode
    //     (user ruling 2026-11-20, after seeing "Failed career:" and "Failed
    //     career item:" printed with nothing after them on CT 123). In the
    //     mode each line stays, so its dice can fill it; a line with a value
    //     always shows. Planted actor, the setting SET on and restored.
    const emptyLines = {};
    {
      const careerWas = game.settings.get("air-bladder", "barebones-failed-career");
      const fcActor = track(await Actor.create({
        name: "PROBE-FC-EMPTY", type: "character",
        system: { contentSource: "barebones", failedCareer: "", generationEnabled: false },
      }));
      try {
        await game.settings.set("air-bladder", "barebones-failed-career", true);
        const fs = fcActor.sheet;
        await fs.render(true);
        await pollFor(() => !!fs.element?.querySelector(".cairn-identity"));
        const lines = () => ({
          block: !!fs.element?.querySelector(".failed-career-block"),
          career: !!fs.element?.querySelector(".failed-career-line"),
          item: !!fs.element?.querySelector(".failed-career-item-line"),
        });
        const settle = async (want) => { await pollFor(() => JSON.stringify(lines()) === JSON.stringify(want)); return lines(); };
        emptyLines.offEmpty = await settle({ block: false, career: false, item: false });
        await fcActor.update({ "system.generationEnabled": true }, { abNoStatusCard: true });
        emptyLines.onEmpty = await settle({ block: true, career: true, item: true });
        await fcActor.update({ "system.generationEnabled": false, "system.failedCareer": colBgC.name }, { abNoStatusCard: true });
        emptyLines.offCareer = await settle({ block: true, career: true, item: false });
        await fs.close();
      } finally {
        await game.settings.set("air-bladder", "barebones-failed-career", careerWas);
      }
    }

    // 10. The keepsake on an INSTRUCTION row (review #34 finding 130). The
    //     keepsake resolved its drawn row with the bare by-name lookup, so the
    //     Acolyte's "Spellbook", the Fence's "Random Additional Gear" and the
    //     Cultist's "Scroll of Random Spellbook" — no item has those names —
    //     dealt nothing, and the keepsake die then deleted the one the
    //     character had. Math.random is pinned to the instruction row's index
    //     for the one build (it picks the row; the dice beneath run on core's
    //     own generator), and restored before anything is created.
    const keepsakeRows = {};
    const origRandom = Math.random;
    for (const [career, row] of [["Acolyte", "Spellbook"], ["Fence", "Random Additional Gear"],
      ["Cultist", "Scroll of Random Spellbook"]]) {
      const gear = bgs.find((b) => b.name === career)?.system.startingGear ?? [];
      const idx = gear.findIndex((g) => g.name === row);
      if (idx < 0) { keepsakeRows[career] = `no "${row}" row`; continue; }
      Math.random = () => (idx + 0.5) / gear.length;
      let item = null;
      try {
        item = await gen.buildFailedCareerItem(career);
      } finally {
        Math.random = origRandom;
      }
      keepsakeRows[career] = {
        row, item: item?.name ?? null,
        tagged: item?.flags?.["air-bladder"]?.grantSource === "failed-career",
        weightless: item?.system?.weightless === true,
      };
    }

    for (const a of made) { try { await a.delete(); } catch { /* already gone */ } }
    return { setup, character, edit, regen, transport, step6, bonds, dupGuard, control, collision, liveFlip, emptyLines, keepsakeRows };
  });

  if (r.error) {
    fail(r.error);
  } else {
    const S = r.setup;
    S.backgrounds === 100 ? ok("100 Barebones background documents installed") : fail(`expected 100 backgrounds, got ${S.backgrounds}`);
    S.allBackgroundType && S.allBarebonesSource ? ok("all are the shared `background` Item type, source barebones") : fail("some backgrounds are the wrong type/source");
    S.allByReference ? ok("no background inlines gear — every grant is a by-name reference") : fail("a background carries inlined gear data");
    S.misses.length === 0 ? ok(`all ${S.distinctRefs} distinct gear references resolve against the pool (0 misses)`) : fail(`${S.misses.length} unresolved: ${S.misses.slice(0, 8).join(", ")}`);
    S.tables.length === 6 ? ok(`6 creation tables: ${S.tables.join(", ")}`) : fail(`expected 6 tables, got ${S.tables.length}`);

    const C = r.character;
    C.source === "barebones" && C.linked ? ok(`generated "${C.background}" (linked by uuid)`) : fail(`source/link wrong: ${C.source}, linked=${C.linked}`);
    C.hpInRange && C.abilitiesInRange ? ok(`1d6 HP (${C.hp}) and 3d6 abilities are in range`) : fail(`HP ${C.hp} or abilities out of range`);
    C.hasRations && C.hasTorch ? ok("base kit granted: Rations + Torch") : fail(`base kit missing (rations=${C.hasRations}, torch=${C.hasTorch})`);
    C.weapon && C.weaponEquipped ? ok(`step 5 weapon equipped: ${C.weapon}`) : fail(`no equipped weapon (got ${C.weapon})`);
    C.armorEquipped ? ok(`step 5 armor: ${C.armor}${C.armor === "(None)" ? " — buys an extra gear roll" : " (equipped)"}`) : fail("armor was granted but not equipped");
    C.taggedBackgroundGear > 0 ? ok(`${C.taggedBackgroundGear} background-granted items carry the source tag`) : fail("no background gear was source-tagged");
    C.noQuestions && C.traits === 8 ? ok(`8 traits, age ${C.age}, and no 2e questions`) : fail(`traits=${C.traits}, questions present=${!C.noQuestions}`);

    r.edit.skipped ? fail("could not find the character's weapon in the pool — edit test skipped")
      : r.edit.flowed ? ok(`EDIT FLOWS THROUGH: a pool edit to ${r.edit.name} reaches the next grant`)
      : fail(`the pool edit did NOT flow through for ${r.edit.name}`);

    // Step 4: the Roll Character checklist, Starting gear and the statline.
    const g4 = r.regen;
    g4.missing.length === 0
      ? ok(`the Roll Character checklist offers this character Starting gear and the five statline boxes (${g4.offered.length} boxes in all)`)
      : fail(`the checklist doesn't offer ${g4.missing.join(", ")} (offered: ${g4.offered.join(", ") || "nothing, the dialog never rendered"})`);
    const g4m = g4.main ?? {};
    g4m.bgRedealt && g4m.kitRedealt && g4m.sameBackground
      && g4.literal.every((n) => g4m.freshBgNames.includes(n))
      && ["Rations", "Torch"].every((n) => g4m.freshKitNames.includes(n))
      ? ok(`Starting gear and the statline ticked (Background not) re-deal the background's gear and the Barebones kit under the same background ("${g4m.background[1]}", ${g4.literal.length} named items)`)
      : fail(`gear and kit re-deal: ${JSON.stringify({ ...g4m, literal: g4.literal })}`);
    g4m.cards === 1 && g4m.statlineIsCard
      ? ok("...and re-roll the statline: one five-roll card, its numbers the stored STR, DEX, WIL, HP and gold")
      : fail(`statline re-roll: ${g4m.cards} five-roll card(s), numbers match the stored ones=${g4m.statlineIsCard}`);
    g4.planted && g4m.boughtKept
      ? ok("an untagged weapon (a player's purchase) survives the re-deal")
      : fail(`the planted untagged weapon: planted=${g4.planted}, kept=${g4m.boughtKept}`);
    const g4n = g4.noop ?? {};
    g4n.bgKept && g4n.kitKept && !g4n.bgRedealt && !g4n.kitRedealt && g4n.cards === 0
      ? ok("control: with every box unticked nothing is re-dealt and no card posts")
      : fail(`control, every box unticked: ${JSON.stringify(g4n)}`);
    const g4s = g4.statOnly ?? {};
    g4s.cards === 1 && g4s.statlineIsCard && g4s.bgKept && g4s.kitKept
      ? ok("control: the statline alone re-rolls (its card posts) but re-deals neither the kit nor the background's gear; Starting gear is the box that does")
      : fail(`control, the statline alone: ${JSON.stringify(g4s)}`);
    const g4b = g4.withBackground ?? {};
    g4b.sameBackground === false
      ? ok(`control: with Background ticked as well the background does change ("${g4b.background[0]}" -> "${g4b.background[1]}"), so "same background" can fail`)
      : fail(`control, Background ticked: the background stayed "${g4b.background?.[0]}"`);

    r.transport.containerCount === 1 && r.transport.notAnItem
      ? ok(`the Merchant's ${r.transport.name} is a container Actor (+${r.transport.capacity}, ${r.transport.kind}), not an item`)
      : fail(`Merchant transport wrong: ${r.transport.containerCount} containers, notAnItem=${r.transport.notAnItem}`);

    r.step6.armored === null || r.step6.unarmored === null
      ? fail(`only one armor branch came up in ${r.step6.tries} rolls — inconclusive`)
      : r.step6.balanced
      ? ok(`armor "None" buys a second Additional Gear roll (same ${r.step6.armored} items either way, over ${r.step6.tries} rolls)`)
      : fail(`step 6 unbalanced: ${r.step6.armored} items with armor vs ${r.step6.unarmored} without (should match)`);

    r.bonds.count === 0 && r.bonds.taggedItems === 0 && r.bonds.freshShows === false && r.bonds.freshCanAdd === false
      ? ok("Barebones generation mints no bond: no record, no tagged item, no section, no Add-a-bond link")
      : fail(`the retired bond lending is back: ${r.bonds.count} bonds, ${r.bonds.taggedItems} tagged items, shows=${r.bonds.freshShows}, canAdd=${r.bonds.freshCanAdd}`);
    r.bonds.legacyShown && r.bonds.legacyNoAdd === false && r.bonds.legacySurvives
      ? ok("a planted legacy lent bond still displays and survives (entitlement 0 only gates adding)")
      : fail(`legacy lent bond mishandled: shown=${r.bonds.legacyShown}, canAdd=${r.bonds.legacyNoAdd}, survives=${r.bonds.legacySurvives}`);


  // Duplicate guard: a "Random Additional Gear" roll must not re-grant something
  // the same background already hands over outright, wherever it sits in the list.
  for (const [name, g] of Object.entries(r.dupGuard ?? {})) {
    if (g === "MISSING") { fail(`${name}: background not found`); continue; }
    g.seededFirst && g.noDuplicates
      ? ok(`${name}: guarded before the roll -> [${(g.seeded ?? []).join(", ")}] (needs: ${g.literals.join(", ")})`)
      : fail(`${name}: seededFirst=${g.seededFirst}, noDuplicates=${g.noDuplicates}, seeded=[${(g.seeded ?? []).join(", ")}]`);
  }

  // Step 8: the failed-career collision hook — silent on a non-colliding
  // change, fires when the background lands ON the failed career.
  const ctl = r.control, col = r.collision;
  ctl.career === ctl.expected && ctl.sentinelKept
    ? ok(`a NON-colliding background change leaves the failed career alone ("${ctl.career}")`)
    : fail(`control disturbed: career="${ctl.career}" (expected "${ctl.expected}"), sentinelKept=${ctl.sentinelKept}`);
  col.cleared && col.sentinelGone && col.keepsakeCount <= 1
    ? ok(`a background change ONTO the failed career re-rolls it ("${col.newBackground}" -> "${col.career}") and swaps the keepsake`)
    : fail(`collision unresolved: background="${col.newBackground}", career="${col.career}", sentinelGone=${col.sentinelGone}, keepsakes=${col.keepsakeCount}`);

  // Step 9: flipping a Barebones toggle reaches an OPEN sheet.
  const lf = r.liveFlip ?? {};
  lf.on && lf.off
    ? ok("flipping barebones-failed-career re-renders the open sheet, both directions")
    : fail(`stale open sheet: appeared=${lf.on} left=${lf.off} — the toggle is read at render and needs the onChange fan`);

  // Step 11: an empty failed-career line hides outside Creation Mode.
  const el = r.emptyLines ?? {};
  const is = (o, b, c, i) => !!o && o.block === b && o.career === c && o.item === i;
  is(el.offEmpty, false, false, false)
    ? ok("with no failed career and Creation Mode off, neither failed-career line shows")
    : fail(`empty failed career, mode off: ${JSON.stringify(el.offEmpty ?? null)}`);
  is(el.onEmpty, true, true, true)
    ? ok("in Creation Mode both empty lines show, so their dice can fill them")
    : fail(`empty failed career, mode on: ${JSON.stringify(el.onEmpty ?? null)}`);
  is(el.offCareer, true, true, false)
    ? ok("a career with no keepsake shows its line and hides the empty item line")
    : fail(`career without keepsake, mode off: ${JSON.stringify(el.offCareer ?? null)}`);

  // Step 10: a keepsake drawn on an instruction row is dealt, not dropped.
  if (Object.keys(r.keepsakeRows ?? {}).length !== 3) fail(`step 10 ran ${Object.keys(r.keepsakeRows ?? {}).length} of 3 careers`);
  for (const [career, k] of Object.entries(r.keepsakeRows ?? {})) {
    k?.item && k.tagged && k.weightless
      ? ok(`a ${career} keepsake drawn on "${k.row}" deals ${k.item}, tagged and weightless`)
      : fail(`${career} keepsake on an instruction row: ${JSON.stringify(k)}`);
  }
  }

  // 12 and 13 have a page.evaluate of their own, so a throw in either doesn't
  // take the legs above with it. Their actors are sweepCreatedActors' to
  // delete; everything else they change goes back in their own finallys.
  const g = await page.evaluate(async () => {
    const NS = "air-bladder";
    const kit = globalThis.abProbeKit;   // the kit joinAsGM put on the page (lib.mjs)
    const gen = await import("/systems/air-bladder/module/character-generator.js");
    const bgPack = game.packs.get("air-bladder.backgrounds-barebones");
    const soldier = (await bgPack?.getDocuments() ?? []).find((b) => b.name === "Soldier");
    if (!soldier) return { error: "there's no Soldier in the Barebones backgrounds" };

    // The Barebones pack answers a whole-pool read with `docs` while `fn` runs:
    // an own property over the class's method, gone again in the finally. Core's
    // getDocument reads through getDocuments with a query (compendium-collection.mjs),
    // so a read by id still reaches the pack.
    const withPool = async (docs, fn) => {
      const real = bgPack.getDocuments;
      bgPack.getDocuments = function (query, ...rest) {
        return Object.keys(query ?? {}).length ? real.call(this, query, ...rest) : Promise.resolve(docs);
      };
      try { return await fn(); } finally { delete bgPack.getDocuments; }
    };

    // 12. WHAT THE BACKGROUND GRANTS ARRIVES EQUIPPED (user ruling 2026-12-15,
    //     refactor survey GEN-7). A re-deal, a swap and an NPC's gear equipped a
    //     Soldier's Spiked Boots; making the character left them unequipped, and
    //     leg 2 couldn't see it, because the kit's weapon is always equipped.
    //     Two backgrounds: the shipped Soldier, the only one of the 100 that
    //     names a weapon or armor, and a planted one that adds a Shield to its
    //     list, since none of the 100 names an armor and Armor needs one.
    //     The keepsake is the control: it has to stay unequipped, so a fix that
    //     equips everything in sight goes red. While the character is made, the
    //     failed-career pool is one career twice (one alone deals none) whose
    //     only gear is a weapon, so the keepsake is a weapon on every run.
    const STAMP = "barebones-arms";
    const sweepPlanted = async () => {
      const ids = game.items.filter((i) => i.getFlag(NS, "probeFixture") === STAMP).map((i) => i.id);
      if (ids.length) await getDocumentClass("Item").deleteDocuments(ids);
    };
    await sweepPlanted();   // a killed run's, if there is one
    const arrivals = [];
    const unshadow = kit.shadowSettings({ [`${NS}.barebones-failed-career`]: true });
    try {
      const planted = await getDocumentClass("Item").create({
        name: "PROBE-BB-ARMS", type: "background", flags: { [NS]: { probeFixture: STAMP } },
        system: { source: "barebones", startingGear: [...soldier.toObject().system.startingGear, { name: "Shield" }] },
      });
      const career = { name: "PROBE-BB-CAREER", system: { startingGear: [{ name: "Spiked Boots" }] } };
      const isArms = (i) => i.type === "weapon" || i.type === "armor";
      const tagOf = (i) => String(i.getFlag(NS, "grantSource") ?? "");
      const row = (i) => ({ id: i.id, name: i.name, type: i.type, equipped: i._source.system.equipped });
      for (const bg of [soldier, planted]) {
        const want = (await gen.resolveStartingGear(bg)).filter(isArms);
        // Chosen, so nothing about the background hangs on a roll. The two
        // calls createCharacter makes, in its order.
        const data = await withPool([career, career], () => gen.generateCharacter(bg));
        const actor = await gen.createActorWithCharacter(data);
        const bgArms = () => actor.items
          .filter((i) => isArms(i) && ["background", "background-mundane"].includes(tagOf(i))).map(row);
        const made = bgArms();
        const keepsakes = actor.items.filter((i) => tagOf(i) === "failed-career").map(row);
        // The kit's rolled armor comes off before Armor is read: a Plate Mail is
        // the cap of 3 by itself, and would hide what the background's piece adds.
        const kitArmor = actor.items.filter((i) => i.type === "armor" && tagOf(i) === "barebones-kit").map((i) => i.id);
        if (kitArmor.length) await actor.deleteEmbeddedDocuments("Item", kitArmor, { abNoStatusCard: true });
        const armorMade = actor.system.armor;
        const returned = await gen.redealBackgroundGear(actor);
        arrivals.push({
          bg: bg.name,
          want: want.map((i) => i.name).sort(),
          storedUnequipped: want.every((i) => i.system.equipped === false),
          wantArmor: Math.min(3, want.reduce((n, i) => n + (i.type === "armor" ? Number(i.system.armor) : 0), 0)),
          made, keepsakes, armorMade, returned, redealt: bgArms(), armorRedealt: actor.system.armor,
        });
      }
    } finally {
      unshadow();
      await sweepPlanted();
    }

    // 13. AN EMPTY POOL NAMES THE RIGHT EDITION (refactor survey GEN-18). The
    //     background die warned "No 2e backgrounds are installed." whatever
    //     edition the character was. The Barebones pool is emptied in this page
    //     only. Asked twice, the second time with the 2e toggles on a
    //     homebrew-only game, which is about the 2e pool and must not reach a
    //     Barebones character. The controls are a 2e character's two sentences,
    //     its pool emptied by answering that every background is switched off.
    const refusals = {};
    {
      const toggles = (shipped, custom, off) => ({
        [`${NS}.content-source-2e`]: shipped, [`${NS}.content-source-custom`]: custom, [`${NS}.disabled-backgrounds`]: off,
      });
      const roll = async (actor, forced) => {
        const unforce = kit.shadowSettings(forced);
        const { records, restore } = kit.recordToasts("warn", { swallow: true });
        try {
          const returned = await gen.changeBackground(actor, null);
          return { said: [...records], returned, background: actor.system.background };
        } finally {
          restore();
          unforce();
        }
      };
      // Every 2e background there is, canon and custom: what "all of them off" lists.
      const unforceAll = kit.shadowSettings(toggles(true, true, []));
      let all;
      try { all = (await gen.getBackgroundsFor("2e")).map((b) => b.uuid); } finally { unforceAll(); }

      const make = (contentSource) => getDocumentClass("Actor").create({
        name: `PROBE-BB-NOPOOL ${contentSource}`, type: "character", system: { contentSource, background: "PROBE-BB-KEPT" },
      });
      const bare = await make("barebones");
      const twoE = await make("2e");
      refusals.bare = await withPool([], () => roll(bare, toggles(true, false, [])));
      refusals.bareHomebrew = await withPool([], () => roll(bare, toggles(false, true, [])));
      refusals.twoE = await roll(twoE, toggles(true, false, all));
      refusals.twoEHomebrew = await roll(twoE, toggles(false, true, all));
      const text = (key) => kit.toastMessage(game.i18n.localize(key));
      refusals.text = {
        bare: text("CAIRN.NoBackgroundsBarebones"),
        twoE: text("CAIRN.NoBackgrounds2e"),
        homebrew: text("CAIRN.NoCustomBackgrounds"),
      };
    }
    return { arrivals, refusals };
  });

  if (g.error) {
    fail(`steps 12 and 13: ${g.error}`);
  } else {
    // Step 12: the background's own weapon and armor, as made and as re-dealt.
    const names = (list) => list.map((i) => i.name).sort();
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    for (const a of g.arrivals) {
      a.want.length && a.storedUnequipped
        ? ok(`precondition: ${a.bg} grants ${a.want.join(" and ")}, unequipped as the packs store it`)
        : fail(`precondition: ${a.bg} should grant a weapon or armor the packs store unequipped: ${JSON.stringify(a.want)}`);
      same(names(a.made), a.want) && a.made.every((i) => i.equipped === true)
        ? ok(`a character made on ${a.bg} arrives with ${a.want.join(" and ")} equipped`)
        : fail(`a character made on ${a.bg} should arrive with ${a.want.join(" and ")} equipped: ${JSON.stringify(a.made)}`);
      a.returned === true && same(names(a.redealt), a.want) && a.redealt.every((i) => i.equipped === true)
        && !a.redealt.some((i) => a.made.some((m) => m.id === i.id))
        ? ok("...and a Starting gear re-deal hands over a fresh set, equipped the same")
        : fail(`${a.bg} re-dealt (returned ${a.returned}): ${JSON.stringify(a.redealt)}`);
      a.keepsakes.length === 1 && a.keepsakes[0].type === "weapon" && a.keepsakes[0].equipped === false
        ? ok(`control: the failed career's keepsake (${a.keepsakes[0].name}, a weapon too) isn't equipped`)
        : fail(`${a.bg}'s failed-career keepsake should be one unequipped weapon: ${JSON.stringify(a.keepsakes)}`);
    }
    const armed = g.arrivals.filter((a) => a.wantArmor > 0);
    armed.length === 1 && armed[0].armorMade === armed[0].wantArmor && armed[0].armorRedealt === armed[0].wantArmor
      ? ok(`the background's armor counts from the start: Armor ${armed[0].armorMade} as made, ${armed[0].armorRedealt} after the re-deal`)
      : fail(`the background's armor should count the same as made and re-dealt: ${JSON.stringify(
        armed.map((a) => ({ want: a.wantArmor, made: a.armorMade, redealt: a.armorRedealt })))}`);

    // Step 13: the sentence an empty pool gets.
    const R = g.refusals;
    new Set(Object.values(R.text)).size === 3
      ? ok("precondition: the three empty-pool sentences are three different sentences")
      : fail(`precondition: the empty-pool sentences can't be told apart: ${JSON.stringify(R.text)}`);
    for (const [label, got, want] of [
      ["a Barebones character with no Barebones backgrounds", R.bare, R.text.bare],
      ["...and in a homebrew-only 2e game too", R.bareHomebrew, R.text.bare],
      ["control: a 2e character with no 2e backgrounds", R.twoE, R.text.twoE],
      ["control: a 2e character in a homebrew-only game with none", R.twoEHomebrew, R.text.homebrew],
    ]) {
      same(got.said, [want]) && got.returned === false && got.background === "PROBE-BB-KEPT"
        ? ok(`${label} is told "${want}", and keeps its background`)
        : fail(`${label} should be told "${want}" once and be left alone: ${JSON.stringify(got)}`);
    }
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

console.log(failed ? "\nBAREBONES PROBE FAILED\n" : "\nbarebones probe passed\n");
process.exit(failed ? 1 : 0);
