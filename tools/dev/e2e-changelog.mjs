/**
 * dev:changelog — the manual-change chat audit log (Plan A item 6).
 *
 * TWO clients (GM + Alice), because the feature is per-user three ways at once:
 * the one-poster gate is invisible with a single client (every client posts,
 * one browser shows one copy), the whisper audience needs a NON-observer to
 * prove absence, and a player edit must post from the PLAYER's client.
 *
 * Legs:
 *   field seam  — gold / STR value+max batch / trait / panicked / scar /
 *                 rest-shaped HP write, each ONE card (the feature add+remove
 *                 leg went with the Features UI, 2026-08-09)
 *   item seam   — plain item add + remove, Fatigue add + remove (distinct wording)
 *   item update seam — a uses tick via the REAL − button posts the whole-line
 *                 uses line; the rollover click (uses cross zero on a stack)
 *                 posts ONE card carrying quantity AND uses lines (the
 *                 handler's one-write merge, review #13 #20+#21); a flagged
 *                 quantity write posts nothing (machinery stays silent)
 *   every inventory action (user ask 2026-11-21, reversing review #13's
 *                 equipped/rename exclusion) — Mark broken / repaired through
 *                 the row's yes/no (No posts nothing; breaking an equipped
 *                 item posts the broken line alone), the hand, Hold shield,
 *                 Hold light, a rename, the Bulky / Weightless / Shield boxes,
 *                 a book bound into the Grimoire each post their line; a
 *                 second light's hand posts ONE card, the first put away on
 *                 it too (its one-write batch, 2026-12-15); a
 *                 reorder and a description save post nothing (the user's two
 *                 exclusions); an npc, a monster and a container log alike
 *   suppression — a flagged update posts nothing; regenerateNpc (the real
 *                 machinery path: deleteAll + create + update) posts nothing.
 *                 The DAMAGE path is not driven here: its writes carry
 *                 abNoStatusCard at source, the same flag this probe proves
 *                 suppresses (`Damage.applyToTarget`'s ability-pool and HP/STR
 *                 writes, and `_rollScarsTable`'s scar checklist write;
 *                 `_showDetails` and `_showAbilityDetails` post the status
 *                 card after the damage card), and clicking the real Apply
 *                 button is dev:enc-damage / dev:hazard territory.
 *   action header — Rest and Restore, driven through the REAL button and
 *                 confirm dialog, name themselves on the card; a hand edit
 *                 stays anonymous; a non-whitelisted key renders no header
 *   whisper look — the rendered tile wears the system's warm tint + teal
 *                 stripe (cairn.css .chat-message.whisper), not core lavender
 *   audience    — Alice sees the card for HER actor, not the hidden actor's;
 *                 whisper ids are exactly the observers + Warden
 *   one-poster  — with both clients connected, exactly ONE card per change
 *   order       — one write that kills and edits (STR 4 → 0) posts the public
 *                 Dead card and the ledger card, and the Dead card comes first
 *                 (refactor survey 2026-12-14, DOCS-1); its control holds the
 *                 status card back in-page and the same order check goes red
 *   setting off — the change-log setting silences everything, live
 *
 * World state: creates three actors (witness character owned by Alice, a
 * hidden character, a throwaway npc) and deletes them plus every change-log
 * card, and every other card those three spoke, in a Node-level finally;
 * settings ride withSettings. The order legs
 * plant a character of their own, stamped `probeFixture`, and delete it and
 * every card it spoke in their own finally; the Node-level sweep catches it
 * too.
 */
import { chromium } from "playwright";
import {
  FOUNDRY_URL, VIEWPORT, joinAsGM, joinAs, watchdog, watchErrors, withSettings,
} from "./lib.mjs";

const dog = watchdog(420000, "dev:changelog");

const results = [];
/** The `probeFixture` stamp on the order legs' planted character. */
const ORDER_FIXTURE = "changelog-order";
/**
 * Every main-frame navigation the Warden's page made, in order.
 *
 * A leg that dies with "Execution context was destroyed, most likely because
 * of a navigation" says nothing about WHAT navigated, and Playwright's guess
 * is the least useful half of the sentence. A Foundry client navigates for
 * exactly one interesting reason — it stopped being logged in — and the
 * destination says which: a bounce to `/join` is an eviction (another session
 * claimed this user) or a server restart, and neither is a defect in the
 * feature the leg was testing. Recorded on 2026-09-12 after this probe went
 * red once at the end of an 83-minute sweep and green alone straight after,
 * with nothing but Playwright's guess to go on.
 */
const navigations = [];

const leg = async (name, fn) => {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ok    ${name}`);
  } catch (e) {
    const destroyed = /Execution context was destroyed|Target (page|closed)|Navigation to/i.test(e.message);
    const where = destroyed && navigations.length
      ? ` — the Warden's page NAVIGATED during this leg (${navigations.join(" -> ")}). `
        + "That is a lost session, not a change-log defect: another client claiming this same user, "
        + "or the server restarting under the run. Re-run this probe alone before believing the leg."
      : "";
    results.push({ name, ok: false, err: e.message + where });
    console.log(`  FAIL  ${name}: ${e.message}${where}`);
  }
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

/** Poll (on whichever page) for change-log cards newer than `since` ids. */
const logsSince = (page, since, { expectNone = false } = {}) =>
  page.evaluate(async ({ since, expectNone }) => {
    const isLog = (m) => (m.content ?? "").includes('class="change-log"');
    const fresh = () => game.messages.contents
      .filter((m) => !since.includes(m.id) && isLog(m))
      .map((m) => ({
        id: m.id,
        content: m.content,
        whisper: [...(m.whisper ?? [])],
        items: (m.content.match(/<li>/g) ?? []).length,
      }));
    const t0 = Date.now();
    // An expect-none wait is a fixed window — there is no event that says
    // "nothing is coming"; an expect-some poll returns on the first arrival.
    for (;;) {
      const got = fresh();
      if (!expectNone && got.length) { await new Promise((r) => setTimeout(r, 300)); return fresh(); }
      if (Date.now() - t0 > (expectNone ? 1500 : 10000)) return got;
      await new Promise((r) => setTimeout(r, 200));
    }
  }, { since, expectNone });

const messageIds = (page) => page.evaluate(() => game.messages.contents.map((m) => m.id));

const run = async () => {
  const browser = await chromium.launch();
  const gmCtx = await browser.newContext({ viewport: VIEWPORT });
  const aliceCtx = await browser.newContext({ viewport: VIEWPORT });
  const gm = await gmCtx.newPage();
  const alice = await aliceCtx.newPage();
  const gmErrors = watchErrors(gm);
  const aliceErrors = watchErrors(alice);
  // Main frame only: Foundry's own iframes (the editor, a popped-out sheet)
  // navigate all the time and none of that costs us an execution context.
  gm.on("framenavigated", (f) => {
    if (f === gm.mainFrame()) navigations.push(f.url().replace(FOUNDRY_URL, ""));
  });

  let created = { witness: null, hidden: null, npc: null };
  const preRunMessages = [];

  try {
    await joinAsGM(gm);
    preRunMessages.push(...await messageIds(gm));

    await withSettings(gm, async () => {
      // The feature must be ON regardless of what the dev world was left at.
      await gm.evaluate(() => game.settings.set("air-bladder", "change-log", true));

      created = await gm.evaluate(async () => {
        const Cls = getDocumentClass("Actor");
        const aliceId = game.users.getName("Alice")?.id;
        if (!aliceId) throw new Error("no Alice user — run `npm run dev:players` first");
        const witness = await Cls.create({
          name: "ChangeLog Witness", type: "character",
          ownership: { default: 0, [aliceId]: 3 },
          system: { gold: 50, hp: { value: 2, max: 4 } },
        });
        const hidden = await Cls.create({
          name: "ChangeLog Hidden", type: "character",
          ownership: { default: 0 },
          system: { gold: 10 },
        });
        const npc = await Cls.create({
          name: "ChangeLog Regen NPC", type: "npc",
          ownership: { default: 0 },
        });
        return { witness: witness.id, hidden: hidden.id, npc: npc.id, aliceId, gmId: game.user.id };
      });

      await joinAs(alice, "Alice");

      // PRECONDITION — the one-poster gate is per acting USER, and every
      // connected client of that user posts: a second session of this same
      // Gamemaster (another tab, another browser) doubles every GM-driven
      // card, which reds half the legs below with a misleading "got 2".
      // Detect it with a canary write and refuse the run with the real
      // diagnosis instead (seen live 2026-08-08: the user's own Chrome and
      // Brave sessions on :30000 while a probe ran).
      {
        const canarySince = await messageIds(gm);
        await gm.evaluate((id) => game.actors.get(id).update({ "system.gold": 51 }), created.witness);
        const canary = await logsSince(gm, canarySince);
        if (canary.length > 1) throw new Error(
          `PRECONDITION: ${canary.length} cards for one GM edit — another client of this `
          + "Gamemaster user is connected (another tab or browser on :30000). Close it and re-run.");
      }
      // The SAME canary for the acting player: the GM check above stayed
      // green on 2026-08-08 while every Alice-driven leg redded "got 3" —
      // the user's two browser tabs were joined as ALICE, and the gate is
      // per acting user, whoever that is. One Alice edit, same refusal.
      {
        const canarySince = await messageIds(gm);
        await alice.evaluate((id) => game.actors.get(id).update({ "system.gold": 52 }), created.witness);
        const canary = await logsSince(gm, canarySince);
        if (canary.length > 1) throw new Error(
          `PRECONDITION: ${canary.length} cards for one Alice edit — another client of the `
          + "Alice user is connected (another tab or browser on :30000). Close it and re-run.");
      }

      // ---- field seam + one-poster + audience (positive) -------------------
      let since = await messageIds(gm);
      await leg("gold edit by Alice → one whispered card naming her", async () => {
        await alice.evaluate((id) => game.actors.get(id).update({ "system.gold": 55 }), created.witness);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected exactly 1 card, got ${logs.length} (one-poster gate)`);
        assert(logs[0].content.includes("55"), "card does not show the new gold value");
        assert(logs[0].content.includes("Alice"), "card does not name the acting user");
        assert(logs[0].whisper.length > 0, "card is public — the ledger must whisper");
        const w = new Set(logs[0].whisper);
        assert(w.has(created.gmId) && w.has(created.aliceId),
          "whisper list is missing the Warden or the owner");
        const aliceView = await alice.evaluate((mid) => {
          const m = game.messages.get(mid);
          return m ? m.visible : "absent";
        }, logs[0].id);
        assert(aliceView === true, `owner cannot see her own actor's card (${aliceView})`);
      });

      since = await messageIds(gm);
      await leg("STR value+max in one update → one card, two lines", async () => {
        await gm.evaluate((id) => game.actors.get(id).update({
          "system.abilities.STR.value": 8, "system.abilities.STR.max": 12,
        }), created.witness);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected 1 card, got ${logs.length}`);
        assert(logs[0].items === 2, `expected 2 lines, got ${logs[0].items}`);
      });

      since = await messageIds(gm);
      await leg("trait edit → line shows the change", async () => {
        await gm.evaluate((id) => game.actors.get(id).update({ "system.traits.hair": "Braided" }), created.witness);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1 && logs[0].content.includes("Braided"), "no trait line");
      });

      since = await messageIds(gm);
      await leg("panicked marked / cleared wording", async () => {
        await gm.evaluate((id) => game.actors.get(id).update({ "system.panicked": true }), created.witness);
        let logs = await logsSince(gm, since);
        assert(logs.length === 1 && /marked/i.test(logs[0].content), "no 'marked' line");
        since = await messageIds(gm);
        await gm.evaluate((id) => game.actors.get(id).update({ "system.panicked": false }), created.witness);
        logs = await logsSince(gm, since);
        assert(logs.length === 1 && /cleared/i.test(logs[0].content), "no 'cleared' line");
      });

      since = await messageIds(gm);
      await leg("scar add → named scar line", async () => {
        await gm.evaluate((id) => {
          const a = game.actors.get(id);
          return a.update({ "system.scars": [...(a.system.scars ?? []), "Nasty burn"] });
        }, created.witness);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1 && logs[0].content.includes("Nasty burn"), "no scar line");
      });

      // The feature add/remove leg sat here until the Features UI went
      // (2026-08-09): nothing writes system.features any more, so its ledger
      // lines were removed as dead code — a write via console would post
      // nothing, and that is the intended behavior, not a regression.

      since = await messageIds(gm);
      await leg("rest-shaped HP write → one card, one line", async () => {
        await gm.evaluate((id) => {
          const a = game.actors.get(id);
          return a.update({ "system.hp.value": a.system.hp.max });
        }, created.witness);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1 && logs[0].items === 1, `expected 1 card / 1 line, got ${logs.length} / ${logs[0]?.items}`);
      });

      since = await messageIds(gm);
      await leg("encumbered actor's HP write logs STORED values", async () => {
        // Review #13 #1: _prepareCharacterData pins DERIVED hp.value to 0
        // while encumbered (actor.js livesByPlayerRules), and the ledger's
        // first shipping read the PREPARED document on both sides of the
        // diff — so a real write under encumbrance compared 0 → 0 and posted
        // NOTHING (observed live: a Rest took source HP 1 → 6, zero cards).
        // Both halves must read SOURCE. The in-page precondition checks are
        // what stop this leg passing vacuously on an un-encumbered witness.
        await gm.evaluate(async (id) => {
          const a = game.actors.get(id);
          await a.update({ "system.hp.value": 1 }, { abNoStatusCard: true });
          await a.createEmbeddedDocuments("Item",
            [{ name: "Probe Ballast", type: "item", system: { quantity: 20 } }],
            { abNoStatusCard: true });
          if (!a.system.encumbered) throw new Error("witness never became encumbered");
          if (a.system.hp.value !== 0) throw new Error(`derived HP is ${a.system.hp.value}, expected pinned 0`);
        }, created.witness);
        try {
          await gm.evaluate((id) => game.actors.get(id).update({ "system.hp.value": 3 }), created.witness);
          const logs = await logsSince(gm, since);
          assert(logs.length === 1,
            `expected 1 card, got ${logs.length} — a derived read diffs 0 → 0 and posts nothing`);
          const wantLine = await gm.evaluate(() => game.i18n.format("CAIRN.ChangeLog.Field", {
            label: game.i18n.localize("CAIRN.HitProtection"), from: "1", to: "3",
          }));
          assert(logs[0].content.includes(wantLine),
            `card lacks the stored-value line "${wantLine}"`);
        } finally {
          await gm.evaluate(async (id) => {
            const a = game.actors.get(id);
            const it = a.items.find((i) => i.name === "Probe Ballast");
            if (it) await a.deleteEmbeddedDocuments("Item", [it.id], { abNoStatusCard: true });
            await a.update({ "system.hp.value": a.system.hp.max }, { abNoStatusCard: true });
          }, created.witness);
        }
      });

      // ---- action headers (Rest / Restore name themselves) -----------------
      // Both legs drive the REAL button + confirm dialog on Alice's client:
      // the abChangeLogAction option lives in the sheet handler, so a leg
      // that called actor.update itself would stay green with the handler's
      // option removed — the two-layer Fatigue lesson.
      const clickThroughConfirm = (page, actorId, buttonSel) =>
        page.evaluate(async ({ id, sel }) => {
          const sheet = game.actors.get(id).sheet;
          await sheet.render(true);
          const t0 = Date.now();
          let btn;
          while (!(btn = sheet.element?.querySelector(sel))) {
            if (Date.now() - t0 > 5000) throw new Error(`${sel} never rendered`);
            await new Promise((r) => setTimeout(r, 100));
          }
          // A CLOSING DialogV2 lingers in the DOM with DEAD listeners, and a
          // click on a dead dialog's submit button is a NATIVE form submit —
          // a full page navigation that destroys the execution context (seen
          // live: the Restore leg's click found the closing Rest dialog).
          // Snapshot the dialogs already present and click only one that
          // appears AFTER this button press.
          const stale = new Set(document.querySelectorAll(".application.dialog"));
          btn.click();
          let dlg;
          while (!(dlg = [...document.querySelectorAll(".application.dialog")].find((d) => !stale.has(d)))) {
            if (Date.now() - t0 > 5000) throw new Error("confirm dialog never appeared");
            await new Promise((r) => setTimeout(r, 100));
          }
          dlg.querySelector("button[data-action='yes']").click();
        }, { id: actorId, sel: buttonSel });

      // A Rest costs nothing (Cairn as written; the ration house rule of 0.1.24
      // was removed 2026-11-06), so the witness rests with NO rations on the
      // sheet — the confirm's `yes` is there either way.
      since = await messageIds(gm);
      await leg("Rest names itself on the card (real button flow): one card, the HP line alone", async () => {
        await gm.evaluate((id) => game.actors.get(id).update(
          { "system.hp.value": 1 }, { abNoStatusCard: true }), created.witness);
        await clickThroughConfirm(alice, created.witness, "#rest-button");
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected 1 card, got ${logs.length}`);
        assert(logs[0].content.includes('class="change-log-action"'), "no action header on the Rest card");
        const restLabel = await gm.evaluate(() => game.i18n.localize("CAIRN.Rest"));
        assert(logs[0].content.includes(`>${restLabel}<`), `header does not read "${restLabel}"`);
        assert(logs[0].items === 1, `expected the HP line alone, got ${logs[0].items}`);
      });

      since = await messageIds(gm);
      await leg("Restore Abilities names itself on the card", async () => {
        await gm.evaluate((id) => game.actors.get(id).update(
          { "system.abilities.DEX.value": 4 }, { abNoStatusCard: true }), created.witness);
        await clickThroughConfirm(alice, created.witness, "#restore-abilities-button");
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected 1 card, got ${logs.length}`);
        const label = await gm.evaluate(() => game.i18n.localize("CAIRN.RestoreAbilities"));
        assert(logs[0].content.includes('class="change-log-action"') && logs[0].content.includes(`>${label}<`),
          `no "${label}" header on the Restore card`);
        assert(logs[0].items >= 1, "no ability lines on the Restore card");
        await alice.evaluate((id) => game.actors.get(id).sheet.close(), created.witness);
      });

      since = await messageIds(gm);
      await leg("a hand edit stays anonymous (no action header)", async () => {
        await alice.evaluate((id) => game.actors.get(id).update({ "system.gold": 62 }), created.witness);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected 1 card, got ${logs.length}`);
        assert(!logs[0].content.includes("change-log-action"),
          "a plain update grew an action header — the header must be earned");
      });

      since = await messageIds(gm);
      await leg("a non-whitelisted action key renders nothing", async () => {
        // CAIRN.Gold is a REAL i18n key that is not in AUDIT_ACTIONS. The Set
        // is ADVISORY — the acting client is trusted (review #13 ruling) —
        // but the header vocabulary must stay closed: an unlisted key renders
        // no header, which is what keeps free-typed prose off the card.
        await alice.evaluate((id) => game.actors.get(id).update(
          { "system.gold": 64 }, { abChangeLogAction: "CAIRN.Gold" }), created.witness);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected 1 card, got ${logs.length}`);
        assert(logs[0].content.includes("64"), "the gold line itself is missing");
        assert(!logs[0].content.includes("change-log-action"),
          "an unlisted key produced a header — the header vocabulary must stay closed");
      });

      // ---- whisper look ----------------------------------------------------
      since = await messageIds(gm);
      await leg("whisper tile wears the system tint + accent stripe", async () => {
        // Alice drives the edit: a single-session user posts exactly once even
        // if a stray second GM client is connected — the leg tests the CSS,
        // not the one-poster gate.
        await alice.evaluate((id) => game.actors.get(id).update({ "system.gold": 57 }), created.witness);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected 1 card, got ${logs.length}`);
        const style = await gm.evaluate(async (mid) => {
          const t0 = Date.now();
          let el;
          while (!(el = document.querySelector(`.chat-message[data-message-id="${mid}"]`))) {
            if (Date.now() - t0 > 5000) return { missing: true };
            await new Promise((r) => setTimeout(r, 100));
          }
          const cs = getComputedStyle(el);
          // Computed box-shadow/background colours come back as rgb(); the
          // tokens are authored as hex — compare in rgb space.
          const hexToRgb = (h) => {
            const n = parseInt(h.trim().slice(1), 16);
            return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
          };
          return {
            bg: cs.backgroundColor,
            shadow: cs.boxShadow,
            wantBg: hexToRgb(cs.getPropertyValue("--ab-whisper-bg")),
            // The stripe token, not --ab-accent: the whisper tokens carry NO
            // dark override (the tile is parchment in both client themes —
            // the theme-keyed dark values shipped for one evening and were
            // illegible), so all three resolve identically in either scheme.
            wantStripe: hexToRgb(cs.getPropertyValue("--ab-whisper-stripe")),
          };
        }, logs[0].id);
        assert(!style.missing, "card never rendered in the chat log");
        assert(style.bg !== "rgb(232, 232, 239)", "tile still wears core's lavender");
        assert(style.bg === style.wantBg,
          `tile bg ${style.bg} != resolved --ab-whisper-bg ${style.wantBg}`);
        assert(style.shadow.includes("inset") && style.shadow.includes(style.wantStripe),
          `no accent stripe (box-shadow: ${style.shadow})`);
      });

      // ---- item seam -------------------------------------------------------
      since = await messageIds(gm);
      await leg("item add by Alice → 'Item added' card", async () => {
        await alice.evaluate((id) => game.actors.get(id).createEmbeddedDocuments("Item", [{ name: "Probe Rope", type: "item" }]), created.witness);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1 && logs[0].content.includes("Probe Rope"), "no item-added card");
      });

      since = await messageIds(gm);
      await leg("item remove → 'Item removed' card", async () => {
        await gm.evaluate((id) => {
          const a = game.actors.get(id);
          const it = a.items.find((i) => i.name === "Probe Rope");
          return a.deleteEmbeddedDocuments("Item", [it.id]);
        }, created.witness);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1 && /removed/i.test(logs[0].content) && logs[0].content.includes("Probe Rope"), "no item-removed card");
      });

      since = await messageIds(gm);
      await leg("Fatigue add/remove → distinct wording, not 'Item added'", async () => {
        await alice.evaluate((id) => game.actors.get(id).createOwnedItem({ name: "Fatigue", type: "item" }, { ignoreCapacity: true }), created.witness);
        let logs = await logsSince(gm, since);
        assert(logs.length === 1 && /Fatigue added/.test(logs[0].content), "no Fatigue-added card");
        assert(!/Item added/.test(logs[0].content), "Fatigue reads like plain gear");
        since = await messageIds(gm);
        await gm.evaluate((id) => {
          const a = game.actors.get(id);
          const it = a.items.find((i) => i.name === "Fatigue");
          return it.delete();
        }, created.witness);
        logs = await logsSince(gm, since);
        assert(logs.length === 1 && /Fatigue removed/.test(logs[0].content), "no Fatigue-removed card");
      });

      // ---- item UPDATE seam (review #13 #20+#21) ---------------------------
      // The REAL − button, not item.update: the one-write rollover merge lives
      // in the sheet handler, so a leg driving the update itself would stay
      // green with the handler reverted — the two-layer Fatigue lesson.
      const clickUsesMinus = (page, actorId, itemName) =>
        page.evaluate(async ({ id, name }) => {
          const actor = game.actors.get(id);
          const sheet = actor.sheet;
          await sheet.render(true);
          const item = actor.items.find((i) => i.name === name);
          if (!item) throw new Error(`no "${name}" on the witness`);
          const sel = `.cairn-items-list-row[data-item-id="${item.id}"] [data-action="itemRemoveUse"]`;
          const t0 = Date.now();
          let btn;
          while (!(btn = sheet.element?.querySelector(sel))) {
            if (Date.now() - t0 > 5000) throw new Error(`${sel} never rendered`);
            await new Promise((r) => setTimeout(r, 100));
          }
          btn.click();
        }, { id: actorId, name: itemName });

      await leg("uses tick via the real − button → whole-line uses line", async () => {
        await gm.evaluate((id) => game.actors.get(id).createEmbeddedDocuments("Item",
          [{ name: "Probe Torch", type: "item", system: { quantity: 1, uses: { value: 3, max: 3 } } }],
          { abNoStatusCard: true }), created.witness);
        since = await messageIds(gm);
        await clickUsesMinus(gm, created.witness, "Probe Torch");
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected 1 card, got ${logs.length}`);
        const want = await gm.evaluate(() => game.i18n.format("CAIRN.ChangeLog.Uses",
          { name: "Probe Torch", from: "3", to: "2" }));
        assert(logs[0].content.includes(want), `card lacks the uses line "${want}"`);
        assert(logs[0].items === 1, `expected the uses line alone, got ${logs[0].items} lines`);
      });

      since = await messageIds(gm);
      await leg("rollover click → ONE card carrying quantity AND uses lines", async () => {
        // uses 1 on a stack of 2: the − click crosses zero, consumes a unit
        // and refills the counter. That is ONE write in the handler now, so
        // ONE card with both lines — the pre-#20 double update posted two
        // operations, which this seam would have turned into two whispered
        // cards for a single press of one button.
        await gm.evaluate(async (id) => {
          const it = game.actors.get(id).items.find((i) => i.name === "Probe Torch");
          await it.update({ "system.quantity": 2, "system.uses.value": 1 }, { abNoStatusCard: true });
        }, created.witness);
        since = await messageIds(gm);
        await clickUsesMinus(gm, created.witness, "Probe Torch");
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected ONE card for one click, got ${logs.length}`);
        assert(logs[0].items === 2, `expected quantity + uses lines together, got ${logs[0].items}`);
        const qty = await gm.evaluate(() => game.i18n.format("CAIRN.ChangeLog.Field",
          { label: "Probe Torch", from: "2", to: "1" }));
        const uses = await gm.evaluate(() => game.i18n.format("CAIRN.ChangeLog.Uses",
          { name: "Probe Torch", from: "1", to: "3" }));
        assert(logs[0].content.includes(qty), `no quantity line "${qty}"`);
        assert(logs[0].content.includes(uses), `no uses line "${uses}"`);
      });

      since = await messageIds(gm);
      await leg("a flagged quantity write posts nothing", async () => {
        await gm.evaluate(async (id) => {
          const a = game.actors.get(id);
          const it = a.items.find((i) => i.name === "Probe Torch");
          // Machinery-shaped write: every generation/grant path flags like this.
          await it.update({ "system.quantity": 5 }, { abNoStatusCard: true });
        }, created.witness);
        const logs = await logsSince(gm, since, { expectNone: true });
        assert(logs.length === 0, `expected no cards, got ${logs.length}`);
        await gm.evaluate(async (id) => {
          const a = game.actors.get(id);
          const it = a.items.find((i) => i.name === "Probe Torch");
          if (it) await a.deleteEmbeddedDocuments("Item", [it.id], { abNoStatusCard: true });
          await a.sheet.close();
        }, created.witness);
      });

      // ---- every inventory action (user ask 2026-11-21) --------------------
      // "All actions on inventory items, including breaking and unbreaking
      // them, should show in the chat log" — the user's pick: everything but a
      // drag-reorder and a description save. This REVERSES review #13's
      // ruling that kept equipped and renames off the ledger. The row
      // controls are pressed for real on the acting client (the Broken
      // toggle's yes/no answered), because the confirm lives in the handler.
      const want = (page, key, data) => page.evaluate(({ key, data }) => game.i18n.format(key, data), { key, data });
      const pressRow = (page, actorId, itemName, action, answer = "yes") =>
        page.evaluate(async ({ id, name, action, answer }) => {
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const actor = game.actors.get(id);
          const sheet = actor.sheet;
          if (!sheet.rendered) await sheet.render(true);
          const t0 = Date.now();
          while (!sheet.element?.querySelector(".cairn-items-list-row") && Date.now() - t0 < 5000) await sleep(100);
          await sheet.changeTab("items", "primary");
          await sleep(200);
          const find = () => {
            const item = actor.items.find((i) => i.name === name);
            return item ? sheet.element.querySelector(`.cairn-items-list-row[data-item-id="${item.id}"] [data-action="${action}"]`) : null;
          };
          // A row another client has just made arrives on a redraw of its own.
          let btn = find();
          while (!btn && Date.now() - t0 < 5000) { await sleep(100); btn = find(); }
          if (!btn) throw new Error(`no ${action} on the "${name}" row`);
          const stale = new Set(document.querySelectorAll(".application.dialog"));
          btn.click();
          if (action !== "itemToggleBroken") return { dialog: false };
          let dlg = null;
          while (!(dlg = [...document.querySelectorAll(".application.dialog")].find((d) => !stale.has(d))) && Date.now() - t0 < 4000) await sleep(100);
          dlg?.querySelector(`button[data-action='${answer}']`)?.click();
          return { dialog: !!dlg };
        }, { id: actorId, name: itemName, action, answer });
      const pressBadge = (page, actorId, sel) => page.evaluate(async ({ id, sel }) => {
        const sheet = game.actors.get(id).sheet;
        if (!sheet.rendered) await sheet.render(true);
        await sheet.changeTab("character", "primary");
        await new Promise((r) => setTimeout(r, 300));
        const b = sheet.element.querySelector(`.tab[data-tab="character"] ${sel}`);
        if (!b) throw new Error(`no ${sel} on page 1`);
        b.click();
      }, { id: actorId, sel });
      const lineOf = (logs) => (logs[0]?.content ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

      await gm.evaluate((id) => game.actors.get(id).createEmbeddedDocuments("Item", [
        { name: "Probe Blade", type: "weapon", system: { damageFormula: "1d6", equipped: true } },
        { name: "Probe Buckler", type: "armor", system: { armor: 1, shield: true, equipped: false } },
        { name: "Torch", type: "item", system: { equipped: false } },
        { name: "Probe Tome", type: "spellbook", system: {} },
        { name: "Probe Sack", type: "item", system: {} },
      ], { abNoStatusCard: true }), created.witness);

      since = await messageIds(gm);
      await leg("Mark broken on an EQUIPPED item (row + Yes, Alice) → one line, no 'Unequipped'", async () => {
        await pressRow(alice, created.witness, "Probe Blade", "itemToggleBroken", "yes");
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected 1 card, got ${logs.length}`);
        const w = await want(gm, "CAIRN.ChangeLog.Broken", { name: "Probe Blade" });
        assert(logs[0].content.includes(w), `card lacks "${w}": "${lineOf(logs)}"`);
        assert(logs[0].items === 1, `expected the broken line alone (the forced unequip folded in), got ${logs[0].items}: "${lineOf(logs)}"`);
        assert(logs[0].content.includes("Alice"), "card does not name Alice");
      });

      since = await messageIds(gm);
      await leg("Mark repaired (row + Yes) → 'Marked repaired'", async () => {
        await pressRow(alice, created.witness, "Probe Blade", "itemToggleBroken", "yes");
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected 1 card, got ${logs.length}`);
        const w = await want(gm, "CAIRN.ChangeLog.Repaired", { name: "Probe Blade" });
        assert(logs[0].content.includes(w) && logs[0].items === 1, `card lacks "${w}" alone: "${lineOf(logs)}"`);
      });

      since = await messageIds(gm);
      await leg("Mark broken answered No → no card, not broken", async () => {
        const r = await pressRow(alice, created.witness, "Probe Sack", "itemToggleBroken", "no");
        const logs = await logsSince(gm, since, { expectNone: true });
        const broken = await gm.evaluate((id) => game.actors.get(id).items.find((i) => i.name === "Probe Sack")?._source.system.broken, created.witness);
        assert(r.dialog, "no yes/no appeared");
        assert(logs.length === 0 && broken === false, `No still wrote: ${logs.length} card(s), broken ${broken}`);
      });

      since = await messageIds(gm);
      await leg("the hand equips and unequips → 'Equipped' / 'Unequipped'", async () => {
        await pressRow(alice, created.witness, "Probe Blade", "itemToggleEquipped");
        let logs = await logsSince(gm, since);
        let w = await want(gm, "CAIRN.ChangeLog.Equipped", { name: "Probe Blade" });
        assert(logs.length === 1 && logs[0].content.includes(w), `equip: ${logs.length} card(s), want "${w}": "${lineOf(logs)}"`);
        since = await messageIds(gm);
        await pressRow(alice, created.witness, "Probe Blade", "itemToggleEquipped");
        logs = await logsSince(gm, since);
        w = await want(gm, "CAIRN.ChangeLog.Unequipped", { name: "Probe Blade" });
        assert(logs.length === 1 && logs[0].content.includes(w), `unequip: ${logs.length} card(s), want "${w}": "${lineOf(logs)}"`);
      });

      since = await messageIds(gm);
      await leg("Equip shield and Equip light → 'Equipped' lines", async () => {
        await pressBadge(alice, created.witness, ".shield-hold");
        let logs = await logsSince(gm, since);
        let w = await want(gm, "CAIRN.ChangeLog.Equipped", { name: "Probe Buckler" });
        assert(logs.length === 1 && logs[0].content.includes(w), `Equip shield: ${logs.length} card(s), want "${w}": "${lineOf(logs)}"`);
        since = await messageIds(gm);
        await pressBadge(alice, created.witness, ".light-hold");
        logs = await logsSince(gm, since);
        w = await want(gm, "CAIRN.ChangeLog.Equipped", { name: "Torch" });
        assert(logs.length === 1 && logs[0].content.includes(w), `Equip light: ${logs.length} card(s), want "${w}": "${lineOf(logs)}"`);
      });

      // (2026-12-15) A row's hand equips the second light and puts the first
      // away in ONE write, so it's one card. `registerBothHands` now does the
      // same for every other route, in a write of its own, so a row hand that
      // stopped doing it would still look right and post two.
      await leg("a second light's row hand → one card, 'Equipped' and 'Unequipped' together", async () => {
        // Made here, not with the rest: with two lights to hand, Equip light
        // above would've asked which. Petty, so no later leg has a slot less.
        const torchHeld = await gm.evaluate(async (id) => {
          const a = game.actors.get(id);
          await a.createEmbeddedDocuments("Item", [{ name: "Candle", type: "item", system: { weightless: true, equipped: false } }], { abNoStatusCard: true });
          return a.items.find((i) => i.name === "Torch")?.system.equipped;
        }, created.witness);
        assert(torchHeld === true, "the Torch wasn't held first");
        since = await messageIds(gm);
        await pressRow(alice, created.witness, "Candle", "itemToggleEquipped");
        // A second card would come from a second write: give it time.
        await logsSince(gm, since);
        await new Promise((res) => setTimeout(res, 1000));
        const logs = await logsSince(gm, since);
        const on = await want(gm, "CAIRN.ChangeLog.Equipped", { name: "Candle" });
        const off = await want(gm, "CAIRN.ChangeLog.Unequipped", { name: "Torch" });
        assert(logs.length === 1 && logs[0].content.includes(on) && logs[0].content.includes(off),
          `${logs.length} card(s), want "${on}" and "${off}" on one: "${lineOf(logs)}"`);
      });

      since = await messageIds(gm);
      await leg("a rename → 'Renamed: old → new'", async () => {
        await alice.evaluate((id) => game.actors.get(id).items.find((i) => i.name === "Probe Sack").update({ name: "Probe Bag" }), created.witness);
        const logs = await logsSince(gm, since);
        const w = await want(gm, "CAIRN.ChangeLog.Renamed", { from: "Probe Sack", to: "Probe Bag" });
        assert(logs.length === 1 && logs[0].content.includes(w), `${logs.length} card(s), want "${w}": "${lineOf(logs)}"`);
      });

      await leg("the Bulky, Weightless and Shield boxes → marked / cleared lines", async () => {
        for (const [path, label] of [["system.bulky", "CAIRN.Bulky"], ["system.weightless", "CAIRN.Weightless"]]) {
          for (const on of [true, false]) {
            since = await messageIds(gm);
            await alice.evaluate(({ id, path, on }) => game.actors.get(id).items.find((i) => i.name === "Probe Bag").update({ [path]: on }),
              { id: created.witness, path, on });
            const logs = await logsSince(gm, since);
            const w = await gm.evaluate(({ label, on }) => game.i18n.format(on ? "CAIRN.ChangeLog.ItemMarked" : "CAIRN.ChangeLog.ItemCleared",
              { label: game.i18n.localize(label), name: "Probe Bag" }), { label, on });
            assert(logs.length === 1 && logs[0].content.includes(w), `${path} ${on}: ${logs.length} card(s), want "${w}": "${lineOf(logs)}"`);
          }
        }
        since = await messageIds(gm);
        await alice.evaluate((id) => game.actors.get(id).items.find((i) => i.name === "Probe Buckler").update({ "system.shield": false }), created.witness);
        const logs = await logsSince(gm, since);
        const w = await gm.evaluate(() => game.i18n.format("CAIRN.ChangeLog.ItemCleared",
          { label: game.i18n.localize("CAIRN.Shield"), name: "Probe Buckler" }));
        assert(logs.length === 1 && logs[0].content.includes(w), `shield off: ${logs.length} card(s), want "${w}": "${lineOf(logs)}"`);
      });

      since = await messageIds(gm);
      await leg("a book bound into the Grimoire → 'Bound into the Grimoire'", async () => {
        // Transmute's single-book write (grimoire.js transmuteToPage, through
        // splitOneOff) is this update; the ledger is hook-driven, so the write
        // itself is the action under test.
        await alice.evaluate((id) => game.actors.get(id).items.find((i) => i.name === "Probe Tome")
          .update({ "system.bound": true, "system.boundTo": "zzledger" }), created.witness);
        const logs = await logsSince(gm, since);
        const w = await want(gm, "CAIRN.ChangeLog.Transmuted", { name: "Probe Tome" });
        assert(logs.length === 1 && logs[0].content.includes(w), `${logs.length} card(s), want "${w}": "${lineOf(logs)}"`);
      });

      since = await messageIds(gm);
      await leg("a reorder and a description save post nothing (the user's two exclusions)", async () => {
        await alice.evaluate(async (id) => {
          const a = game.actors.get(id);
          const bag = a.items.find((i) => i.name === "Probe Bag");
          await bag.update({ sort: (bag.sort ?? 0) + 100000 });
          await bag.update({ "system.description": "<p>ZZ ledger prose</p>" });
        }, created.witness);
        const logs = await logsSince(gm, since, { expectNone: true });
        assert(logs.length === 0, `expected no cards, got ${logs.length}: "${lineOf(logs)}"`);
      });

      // ALL sheets: an npc, a monster and a container log the same way
      // (the change log lives on CairnActor; the rows are one partial).
      await leg("on an npc, a monster and a container: Mark broken (row + Yes) and the hand post", async () => {
        const made = await gm.evaluate(async () => {
          const Cls = getDocumentClass("Actor");
          const items = [{ name: "Probe Club", type: "weapon", system: { damageFormula: "1d6", equipped: false } }];
          const out = {};
          for (const role of ["npc", "monster", "container"]) {
            out[role] = (await Cls.create({ name: `ChangeLog ${role}`, type: "npc", system: { role }, items },
              { abNoStatusCard: true })).id;
          }
          return out;
        });
        created.extra = Object.values(made);
        try {
          for (const [role, id] of Object.entries(made)) {
            since = await messageIds(gm);
            await pressRow(gm, id, "Probe Club", "itemToggleBroken", "yes");
            let logs = await logsSince(gm, since);
            let w = await want(gm, "CAIRN.ChangeLog.Broken", { name: "Probe Club" });
            assert(logs.length === 1 && logs[0].content.includes(w), `${role} broken: ${logs.length} card(s), want "${w}": "${lineOf(logs)}"`);
            // The repair, and ITS card awaited before the next leg counts
            // (a late repair card was counted as the equip's second).
            since = await messageIds(gm);
            await pressRow(gm, id, "Probe Club", "itemToggleBroken", "yes");
            logs = await logsSince(gm, since);
            w = await want(gm, "CAIRN.ChangeLog.Repaired", { name: "Probe Club" });
            assert(logs.length === 1 && logs[0].content.includes(w), `${role} repaired: ${logs.length} card(s), want "${w}": "${lineOf(logs)}"`);
            if (role === "container") continue;   // a thing's rows offer no hand
            since = await messageIds(gm);
            await pressRow(gm, id, "Probe Club", "itemToggleEquipped");
            logs = await logsSince(gm, since);
            w = await want(gm, "CAIRN.ChangeLog.Equipped", { name: "Probe Club" });
            assert(logs.length === 1 && logs[0].content.includes(w), `${role} equip: ${logs.length} card(s), want "${w}": "${lineOf(logs)}"`);
          }
        } finally {
          await gm.evaluate(async (ids) => {
            for (const id of ids) { const a = game.actors.get(id); await a?.sheet?.close(); await a?.delete(); }
          }, Object.values(made));
        }
      });
      await gm.evaluate((id) => game.actors.get(id).sheet.close(), created.witness);
      await alice.evaluate((id) => game.actors.get(id).sheet.close(), created.witness);

      // ---- suppression -----------------------------------------------------
      since = await messageIds(gm);
      await leg("abNoStatusCard update posts nothing", async () => {
        await gm.evaluate((id) => game.actors.get(id).update({ "system.gold": 60 }, { abNoStatusCard: true }), created.witness);
        const logs = await logsSince(gm, since, { expectNone: true });
        assert(logs.length === 0, `flagged update posted ${logs.length} card(s)`);
      });

      since = await messageIds(gm);
      await leg("regenerateNpc (real machinery path) posts nothing", async () => {
        await gm.evaluate(async (id) => {
          const mod = await import("/systems/air-bladder/module/character-generator.js");
          await mod.regenerateNpc(game.actors.get(id));
        }, created.npc);
        const logs = await logsSince(gm, since, { expectNone: true });
        assert(logs.length === 0, `regeneration posted ${logs.length} ledger card(s)`);
      });

      // ---- per-viewer rebuild (review #30) ---------------------------------
      // The ledger is whispered to the OWNERS and every Warden, so it has
      // readers in every language at the table; it stored the acting client's
      // rendering. The flag carries kinds and values; each client renders.
      // The sentinel goes on the WARDEN'S client AFTER Alice composed the
      // card, so the stored content cannot carry it: the rendered card must,
      // the stored content must not.
      since = await messageIds(gm);
      await leg("the ledger is rebuilt in the READER's language, off a flag", async () => {
        await alice.evaluate((id) => game.actors.get(id).update({ "system.gold": 61 }), created.witness);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected exactly 1 card, got ${logs.length}`);
        const r = await gm.evaluate(async (mid) => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          const real = game.i18n.localize.bind(game.i18n);
          try {
            game.i18n.localize = (k, ...a) => (k === "CAIRN.Gold" ? "ZZ-GOLD" : real(k, ...a));
            await ui.chat.updateMessage(game.messages.get(mid));
            await sleep(500);
            const el = document.querySelector(`[data-message-id="${mid}"] .change-log`);
            const m = game.messages.get(mid);
            return {
              rendered: el?.textContent ?? "",
              stored: String(m?.content ?? ""),
              flagged: Array.isArray(m?.getFlag("air-bladder", "changeLog")?.entries),
            };
          } finally { game.i18n.localize = real; }
        }, logs[0].id);
        assert(r.flagged, "the card carries no changeLog flag");
        assert(r.rendered.includes("ZZ-GOLD"), `the Warden reads "${r.rendered.trim()}" — the stored language, not his own`);
        assert(!r.stored.includes("ZZ-GOLD"), "the rebuild wrote its sentinel back into the stored message");
        assert(r.rendered.includes("61"), `the rebuilt line lost its value: "${r.rendered.trim()}"`);
      });

      // ---- a departed user's card (review #34 finding 243) -----------------
      // The rebuild names the user LIVE (`game.users.get(id)?.name ?? id`), so
      // once that user is deleted every one of their cards read "Changed by"
      // and a 16-character id. A card's stored body was composed while they
      // existed, and names them. Planted the poster's way: the flag, and the
      // body the hook renders from it while the user still exists, stored.
      await leg("a card whose user was deleted keeps the name it was posted with", async () => {
        const r = await gm.evaluate(async () => {
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          const ghost = await User.create({ name: "ZZ Ledger Ghost", role: CONST.USER_ROLES.PLAYER });
          try {
            const msg = await ChatMessage.create({
              content: '<div class="change-log"></div>', whisper: [game.user.id],
              flags: { "air-bladder": { changeLog: { user: ghost.id, action: null, entries: [] } } },
            });
            await sleep(500);
            const body = document.querySelector(`[data-message-id="${msg.id}"] .message-content`)?.innerHTML ?? "";
            await msg.update({ content: body });
            await ghost.delete();
            await ui.chat.updateMessage(msg);
            await sleep(500);
            return {
              storedNamed: String(msg.content).includes("ZZ Ledger Ghost"),
              rendered: document.querySelector(`[data-message-id="${msg.id}"] .change-log`)?.textContent ?? "",
              ghostId: ghost.id,
            };
          } finally {
            if (game.users.get(ghost.id)) await ghost.delete();
          }
        });
        assert(r.storedNamed, "the planted card's stored body does not name its user — the plant is wrong");
        assert(r.rendered.includes("ZZ Ledger Ghost") && !r.rendered.includes(r.ghostId),
          `a departed user's card reads "${r.rendered.trim()}"`);
      });

      // ---- audience (negative) --------------------------------------------
      since = await messageIds(gm);
      await leg("hidden actor's card is invisible to Alice", async () => {
        await gm.evaluate((id) => game.actors.get(id).update({ "system.gold": 11 }), created.hidden);
        const logs = await logsSince(gm, since);
        assert(logs.length === 1, `expected 1 card, got ${logs.length}`);
        const aliceView = await alice.evaluate((mid) => {
          const m = game.messages.get(mid);
          return m ? m.visible : "absent";
        }, logs[0].id);
        assert(aliceView === "absent" || aliceView === false,
          `a non-observer can see the ledger (visible=${aliceView})`);
      });

      // ---- one write, two cards: the status card leads (DOCS-1) -----------
      // Refactor survey 2026-12-14. A hand edit that drops STR to 0 fires both
      // posters in one _onUpdate: #announceStatusChange's public Dead card
      // (postStatusCard, no setting, gated only by the acting user, a
      // compendium entry and abNoStatusCard) and then the ledger's whispered
      // STR line (STR's value is an audited field; the change-log setting,
      // which this probe turned on). The status card is meant to lead and
      // the ledger card to follow it. These legs were written to hold that
      // order across the change log's move out of actor.js, so they read only
      // what doesn't depend on which file posts the ledger: the update, the
      // two cards' flags (`statusCard`, a kind; `changeLog`, its entries) and
      // the global ChatMessage.
      //
      // THE ORDER IS EACH CARD'S POSITION IN THE ACTING CLIENT'S
      // game.messages. Nothing between the two posters and that collection
      // can swap them:
      //  - _onUpdate calls the status poster first and awaits neither.
      //    postStatusCard is async, but it reaches ChatMessage.create before
      //    its first await, so the status card's create starts first. The two
      //    creates then await exactly the same steps on the way to the socket
      //    (Document.create, DatabaseBackend#configureOperation,
      //    ClientDatabaseBackend#preCreateDocumentArray, and
      //    ChatMessage#_preCreate, with no inline roll in either body), so the
      //    status card's request goes out first.
      //  - The server hands each request to the messages database's
      //    Semaphore(1) as it arrives (ServerDatabaseBackend#modifyDocument
      //    has no await before `semaphore.add`) and runs them one at a time,
      //    first in first out (common/utils/semaphore.mjs). The first card's
      //    answer goes out a few microtasks after its write, while the second
      //    is still waiting on a disk round trip of its own.
      //  - ClientDatabaseBackend#handleCreateDocuments sets each message into
      //    game.messages when its answer arrives, and a Collection keeps
      //    insertion order.
      // Two positions can't tie. The timestamp is checked as well, but never
      // as the order: the server stamps it from the operation's modifiedTime
      // (its ChatMessage#_preCreate), a Date.now() taken inside that same
      // queue, so it doesn't run backwards between the two cards. It's in
      // milliseconds, though, and two quick creates often share one, so that
      // check is `<=`. It's what the chat log uses to place a late message
      // (ChatLog#postOne), which is why it's worth holding at all.
      //
      // THE CONTROL holds the status card back IN-PAGE. Neither poster can be
      // reached from outside: #announceStatusChange is private, and
      // postStatusCard is a module export, a binding no page script can
      // reassign. What postStatusCard calls is the global ChatMessage's static
      // `create`, inherited from Document, so the shadow goes there as an own
      // property. It holds a create carrying the `statusCard` flag with the
      // planted character as speaker for 250 ms and passes everything else
      // straight through, so the ledger card's create leaves first and the
      // same order check has to go red. The finally deletes the own property,
      // which brings the inherited method back (or puts back an own `create`
      // something else had installed first).
      /**
       * Plant a living character, drop its STR 4 → 0 from the Warden's client
       * in one plain update, and report the cards that write posted: by id
       * difference from a snapshot taken after the plant, told apart by flag.
       * `hold` is the control's shadow. The character and every card it spoke
       * are deleted in the page's own finally, and so is the shadow.
       */
      const killAndEdit = (page, hold) => page.evaluate(async ({ fixture, hold }) => {
        const NS = "air-bladder";
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const isStatus = (m) => typeof m.getFlag(NS, "statusCard") === "string";
        const isLedger = (m) => Array.isArray(m.getFlag(NS, "changeLog")?.entries);
        // A character an aborted run left behind goes first, with its cards.
        for (const stale of game.actors.filter((a) => a.getFlag(NS, "probeFixture") === fixture)) {
          const spoke = game.messages.filter((m) => m.speaker?.actor === stale.id).map((m) => m.id);
          if (spoke.length) await ChatMessage.deleteDocuments(spoke);
          await stale.delete();
        }
        const ownCreate = Object.hasOwn(ChatMessage, "create");
        const realCreate = ChatMessage.create;
        const holding = [];
        let actor = null;
        let before = new Set();
        try {
          actor = await getDocumentClass("Actor").create({
            name: "ChangeLog Order", type: "character", ownership: { default: 0 },
            system: { abilities: { STR: { value: 4, max: 10 } } },
            flags: { [NS]: { probeFixture: fixture } },
          }, { abNoStatusCard: true });
          const id = actor.id;
          before = new Set(game.messages.keys());
          if (game.settings.get(NS, "change-log") !== true) {
            throw new Error("PRECONDITION: the change-log setting is off, so the ledger half would post nothing");
          }
          if (!(Number(actor.system.abilities?.STR?.value) > 0)) {
            throw new Error(`PRECONDITION: the planted character's STR is ${actor.system.abilities?.STR?.value}, so the write can't kill it`);
          }
          if (hold) {
            ChatMessage.create = function (data, ...rest) {
              if (data?.flags?.[NS]?.statusCard && data?.speaker?.actor === id) {
                const late = sleep(250).then(() => realCreate.call(this, data, ...rest));
                holding.push(late);
                return late;
              }
              return realCreate.call(this, data, ...rest);
            };
          }
          await actor.update({ "system.abilities.STR.value": 0 });
          const mine = () => game.messages.contents.filter((m) => !before.has(m.id) && m.speaker?.actor === id);
          const t0 = Date.now();
          while (!(mine().some(isStatus) && mine().some(isLedger)) && Date.now() - t0 < 10000) await sleep(100);
          // A doubled card (a second client of this user) lands inside this.
          await sleep(500);
          const list = game.messages.contents;
          return {
            held: holding.length,
            status: mine().filter(isStatus).map((m) => ({
              kind: m.getFlag(NS, "statusCard"), at: list.indexOf(m), ts: m.timestamp,
            })),
            ledger: mine().filter(isLedger).map((m) => ({
              at: list.indexOf(m), ts: m.timestamp,
              str: m.getFlag(NS, "changeLog").entries.some((e) => e?.k === "field"
                && e.p === "system.abilities.STR.value" && e.from === 4 && e.to === 0),
            })),
          };
        } finally {
          if (hold) {
            if (ownCreate) ChatMessage.create = realCreate;
            else delete ChatMessage.create;
          }
          // A held create still on its timer would post after the sweep.
          await Promise.allSettled(holding);
          if (actor) {
            const posted = game.messages.filter((m) => !before.has(m.id) && m.speaker?.actor === actor.id).map((m) => m.id);
            if (posted.length) await ChatMessage.deleteDocuments(posted);
            await actor.delete();
          }
        }
      }, { fixture: ORDER_FIXTURE, hold });
      const assertBothCards = (obs) => {
        assert(obs.status.length === 1, `expected 1 status card from the write, got ${obs.status.length}`);
        assert(obs.status[0].kind === "dead", `the status card is "${obs.status[0].kind}", expected "dead" (STR 4 → 0)`);
        assert(obs.ledger.length === 1, `expected 1 ledger card from the write, got ${obs.ledger.length}`);
        assert(obs.ledger[0].str, "the ledger card carries no STR 4 → 0 line");
      };
      const assertStatusLeads = (obs) => {
        const [s] = obs.status;
        const [l] = obs.ledger;
        assert(s.at < l.at, `the ledger card came first: it sits at ${l.at} in game.messages, the status card at ${s.at}`);
        assert(s.ts <= l.ts, `the status card's timestamp ${s.ts} is later than the ledger card's ${l.ts}`);
      };

      await leg("one write that kills and edits → the status card precedes the ledger card", async () => {
        const obs = await killAndEdit(gm, false);
        assertBothCards(obs);
        assertStatusLeads(obs);
      });

      await leg("control: the status card's create held back in-page → the same order check reds", async () => {
        const obs = await killAndEdit(gm, true);
        assert(obs.held === 1, `the shadow held ${obs.held} status card create(s), expected 1: it never reached the seam`);
        assertBothCards(obs);
        let red = null;
        try { assertStatusLeads(obs); } catch (e) { red = e.message; }
        assert(red, "the order check stayed green with the status card held back 250 ms, so it isn't reading the order");
      });

      // ---- setting off (last: it flips world state; withSettings restores) -
      since = await messageIds(gm);
      await leg("setting off silences the log, live", async () => {
        await gm.evaluate(() => game.settings.set("air-bladder", "change-log", false));
        await gm.evaluate((id) => game.actors.get(id).update({ "system.gold": 70 }), created.witness);
        const logs = await logsSince(gm, since, { expectNone: true });
        assert(logs.length === 0, `posted ${logs.length} card(s) with the setting off`);
        await gm.evaluate(() => game.settings.set("air-bladder", "change-log", true));
      });
    });

    await leg("zero console errors on either client", async () => {
      assert(gmErrors.length === 0, `GM console: ${gmErrors[0]}`);
      assert(aliceErrors.length === 0, `Alice console: ${aliceErrors[0]}`);
    });
  } finally {
    // Sweep from Node so a throw above cannot skip it: the three actors, every
    // change-log card the run created (snapshot diff — print what went), and
    // anything else those three spoke (the light legs' "lights" cards).
    // The order legs clean up after themselves; if their finally never ran,
    // their stamped character goes here too, with the public status cards it
    // spoke, which carry no change-log markup.
    try {
      const swept = await gm.evaluate(async ({ ids, preRun, fixture }) => {
        const out = [];
        const planted = game.actors.filter((a) => a.getFlag("air-bladder", "probeFixture") === fixture).map((a) => a.id);
        // No empty id: a card nobody spoke has a null actor, and would match.
        const ours = [...ids.filter(Boolean), ...planted];
        for (const id of ours) {
          const a = game.actors.get(id);
          if (a) { out.push(`actor ${a.name} (${id})`); await a.delete(); }
        }
        const cards = game.messages.contents
          .filter((m) => !preRun.includes(m.id)
            && ((m.content ?? "").includes('class="change-log"') || ours.includes(m.speaker?.actor)))
          .map((m) => m.id);
        if (cards.length) {
          await ChatMessage.deleteDocuments(cards);
          out.push(`${cards.length} chat card(s)`);
        }
        return out;
      }, { ids: [created.witness, created.hidden, created.npc], preRun: preRunMessages, fixture: ORDER_FIXTURE });
      for (const s of swept) console.log(`  swept ${s}`);
    } catch (e) {
      console.error(`  note  cleanup failed: ${e.message}`);
    }
    await browser.close();
  }
};

run().then(() => {
  clearTimeout(dog);
  const failed = results.filter((r) => !r.ok);
  console.log(failed.length
    ? `\ndev:changelog: ${failed.length} of ${results.length} legs FAILED`
    : `\ndev:changelog: all ${results.length} legs green`);
  process.exit(failed.length ? 1 : 0);
}).catch((e) => {
  console.error(`dev:changelog crashed: ${e.stack ?? e.message}`);
  process.exit(1);
});
