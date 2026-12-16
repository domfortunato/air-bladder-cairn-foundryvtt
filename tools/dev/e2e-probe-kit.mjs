#!/usr/bin/env node
/**
 * The probe kit's self-test (refactor survey 2026-12-15, PROBE-6).
 *
 *   npm run dev:probe-kit        (needs Foundry running)
 *
 * joinAsGM and joinAs put `abProbeKit` (tools/dev/lib.mjs) on every page they
 * open, so a bug in it is in every probe that uses it, and the worst one is
 * silent. A settings shadow that answers ClientSettings#set's {document: true}
 * request with a value makes each world-setting write under it create a
 * duplicate Setting instead of updating the real one; the dev world held 131
 * of those once. So the kit is proved here, on the Warden's page, before
 * anything leans on it:
 *
 *   0. it's on the page after the join and again after a reload, and loading
 *      it shadowed nothing;
 *   a. a forced key reads its forced value and the getter under the shadow is
 *      never called for it (a counting getter sits under the shadow); a
 *      retired key nobody registered can be forced; other keys and
 *      {document: true} requests go through; shadows nest, an out-of-order
 *      restore is refused, and restoreAll reports what it couldn't take off;
 *   b. a world-setting write made under the kit's shadow, with the very key
 *      being written forced, updates that setting's own Setting document: the
 *      same id comes back, the key has the same documents before and after,
 *      updateSetting fires for that id, and the real value moves. The whole
 *      time, every Setting creation is refused in the page and recorded (the
 *      class's create and createDocuments, and a preCreateSetting hook), so a
 *      broken kit shows up as a refused attempt, never as a duplicate;
 *   c. the negative control, in the page: the same write under a shadow broken
 *      on purpose (it answers its forced key with the forced value, document
 *      request included) does try to create a Setting, and the guard refuses
 *      it. That's what shows (b) can fail. The world never gets a duplicate,
 *      and the broken shadow only goes on once the guard is shown to sit in
 *      the path core takes;
 *   d. recordToasts records exactly what core shows, compared with core's own
 *      result for the same call on every branch of its formatting, and the
 *      one-line recorders older probes carry are shown to get some of those
 *      wrong, so the comparison can fail. Swallow works both ways: a counter
 *      under the recorder sees the call or doesn't, and a swallowed toast
 *      shows nothing and, for an error, logs nothing. Recorders nest;
 *   e. after every restore, game.settings.get, the toast methods and the
 *      Setting class's create and createDocuments are the very functions that
 *      were there before.
 *
 * THE SETTING IT WRITES is show-generation-rolls: a world Boolean with no
 * onChange, which nothing reads until a character is generated, and this probe
 * generates nothing. It's set to the opposite value and back. If the world has
 * never stored it, the run first stores the value it already reads, with no
 * shadow and no guard (the one document any first change makes), and deletes
 * that document at the end. A Setting has no flags, so that document can't
 * carry probeFixture: it's known by its id, the only one the key had. All of it
 * is put back from the catch and the finally, after everything the run put on
 * the page has come off, so a put-back never goes through a broken shadow.
 */
import process from "node:process";
import { chromium } from "playwright";
import { VIEWPORT, createReport, dismissChrome, joinAsGM, watchErrors, watchdog } from "./lib.mjs";

const NS = "air-bladder";
const KEY = "show-generation-rolls";
// A registered world setting that's read through the shadow without being forced.
const OTHER = "use-bonds";
const LEVELS = ["info", "warn", "error", "success"];
const KIT = ["recordToasts", "restoreAll", "shadowSettings", "toastMessage"];

const report = createReport();
const { check } = report;
const browser = await chromium.launch();
// The fleet's hang guard: a bound on a hang, not a timing claim.
watchdog(300000, "dev:probe-kit");
const page = await browser.newContext({ viewport: VIEWPORT }).then((c) => c.newPage());
const errors = watchErrors(page);

// What the run did to the world: the value it found, and the id of the
// Setting document it made if the key had none.
let world = null;

/** Whether the kit is on the page, and whether anything it could shadow is shadowed. */
const kitState = () => page.evaluate((levels) => {
  const kit = globalThis.abProbeKit;
  const notes = ui.notifications;
  const proto = Object.getPrototypeOf(notes);
  return {
    names: kit ? Object.keys(kit).sort() : null,
    frozen: Boolean(kit) && Object.isFrozen(kit),
    settings: !Object.hasOwn(game.settings, "get") && game.settings.get === foundry.helpers.ClientSettings.prototype.get,
    toasts: levels.filter((l) => Object.hasOwn(notes, l) || notes[l] !== proto[l]),
  };
}, LEVELS);

/**
 * Take off everything the run left on the page, then put the setting back.
 * It runs from the catch and the finally, so it never throws, and a second run
 * finds nothing to do. The kit's installs come off first, then the run's own
 * shadows and guard, newest first, then anything still different from the
 * snapshot taken at the start, so the put-back goes through plain core.
 */
const putBack = async () => {
  try {
    const r = await page.evaluate(async ({ ns, key, world }) => {
      const out = { kit: null, undone: 0, reset: [], wrote: null, deleted: null };
      try {
        out.kit = globalThis.abProbeKit?.restoreAll() ?? null;
      } catch (e) {
        out.kit = { error: e.message };
      }
      const undo = globalThis.__abKitUndo ?? [];
      while (undo.length) {
        try {
          undo.pop()();
          out.undone += 1;
        } catch { /* the reset below catches it */ }
      }
      for (const [target, name, hadOwn, value, label] of globalThis.__abKitStart ?? []) {
        if (target[name] === value && Object.hasOwn(target, name) === hadOwn) continue;
        if (hadOwn) target[name] = value;
        else delete target[name];
        out.reset.push(label);
      }
      if (world) {
        const made = world.createdId ? game.settings.storage.get("world").get(world.createdId) : null;
        if (made) {
          await made.delete();
          out.deleted = made.id;
        } else if (!world.createdId
          && foundry.helpers.ClientSettings.prototype.get.call(game.settings, ns, key) !== world.was) {
          await game.settings.set(ns, key, world.was);
          out.wrote = world.was;
        }
      }
      return out;
    }, { ns: NS, key: KEY, world });
    const k = r.kit;
    if (k?.restored || k?.refused?.length || k?.error) {
      console.log(`  note  restoreAll took off ${k.restored ?? 0} kit install(s) a leg left`
        + `${k.refused?.length ? `, and couldn't take off: ${k.refused.join(" | ")}` : ""}${k.error ? `; it threw: ${k.error}` : ""}`);
    }
    if (r.undone) console.log(`  note  took off ${r.undone} of the run's own shadows or guards that a leg left`);
    if (r.reset.length) console.log(`  note  put back what was still shadowed: ${r.reset.join(", ")}`);
    if (r.deleted) console.log(`  note  deleted the ${KEY} Setting document the run made (${r.deleted})`);
    if (r.wrote !== null) console.log(`  note  put ${KEY} back to ${r.wrote}`);
  } catch (e) {
    console.log(`  note  could not put the page or the setting back: ${String(e.message).split("\n")[0]}`);
  }
};

try {
  await joinAsGM(page);

  /* 0. On the page, and inert -------------------------------------------- */
  console.log("\nthe kit is on the page, and being there shadows nothing");
  const joined = await kitState();
  check(JSON.stringify(joined.names) === JSON.stringify(KIT) && joined.frozen,
    "after the join, abProbeKit is on the page, frozen, with its four functions", JSON.stringify(joined.names));
  check(joined.settings && joined.toasts.length === 0,
    "and loading it shadowed nothing: game.settings.get and every toast method are core's own", JSON.stringify(joined));
  await page.reload({ waitUntil: "networkidle", timeout: 60000 });
  await page.waitForFunction(() => globalThis.game?.ready === true, null, { timeout: 90000 });
  await dismissChrome(page);
  const reloaded = await kitState();
  check(JSON.stringify(reloaded.names) === JSON.stringify(KIT) && reloaded.settings && reloaded.toasts.length === 0,
    "after a reload it's back, from the init script, and still shadows nothing", JSON.stringify(reloaded));

  // What every slot the run touches holds now (for putBack and leg e), and the
  // setting's Setting document.
  world = await page.evaluate(async ({ ns, key, levels }) => {
    const cls = CONFIG.Setting.documentClass;
    const slots = [[game.settings, "get", "game.settings.get"],
      ...levels.map((l) => [ui.notifications, l, `ui.notifications.${l}`]),
      [cls, "create", "Setting.create"], [cls, "createDocuments", "Setting.createDocuments"]];
    globalThis.__abKitStart = slots.map(([target, name, label]) => [target, name, Object.hasOwn(target, name), target[name], label]);
    globalThis.__abKitUndo = [];
    globalThis.__abKitHooks = ["preCreateSetting", "updateSetting"].map((h) => (Hooks.events[h] ?? []).length);

    const id = `${ns}.${key}`;
    const docs = () => game.settings.storage.get("world").filter((s) => s.key === id && !s.user).map((s) => s.id);
    const was = foundry.helpers.ClientSettings.prototype.get.call(game.settings, ns, key);
    let createdId = null;
    if (!docs().length) {
      // Never stored: store the value it already reads, the one document any
      // first change makes. putBack deletes it again.
      await game.settings.set(ns, key, was);
      createdId = docs()[0] ?? null;
    }
    return { was, createdId, docs: docs() };
  }, { ns: NS, key: KEY, levels: LEVELS });
  check(typeof world.was === "boolean" && world.docs.length >= 1,
    `precondition: ${KEY} is a world Boolean with a Setting document to update`,
    `${JSON.stringify(world)}${world.createdId ? " (the run stored it, and deletes it at the end)" : ""}`);
  if (world.docs.length > 1) {
    console.log(`  note  the world already holds ${world.docs.length} Setting documents for ${NS}.${KEY}, an old duplicate; the legs below check that the count doesn't move`);
  }

  /* a. Forced keys, everything else passed through, nesting --------------- */
  console.log("\nshadowSettings: forced keys, everything else passed through, nesting");
  const a = await page.evaluate(({ ns, key, other }) => {
    const kit = globalThis.abProbeKit;
    const proto = foundry.helpers.ClientSettings.prototype;
    const id = `${ns}.${key}`;
    const undo = globalThis.__abKitUndo;
    const notes = ui.notifications;
    const original = game.settings.get;
    const originalOwn = Object.hasOwn(game.settings, "get");
    const infoBefore = notes.info;
    const infoOwn = Object.hasOwn(notes, "info");
    const same = () => game.settings.get === original && Object.hasOwn(game.settings, "get") === originalOwn;
    const sameInfo = () => notes.info === infoBefore && Object.hasOwn(notes, "info") === infoOwn;
    const out = {};

    // A counting getter UNDER the kit's shadow: every read that gets past the
    // shadow to the getter beneath it lands here.
    const reached = [];
    game.settings.get = function (scope, name, ...rest) {
      if (rest[0]?.document) return foundry.helpers.ClientSettings.prototype.get.call(this, scope, name, ...rest);
      reached.push(`${scope}.${name}`);
      return original.call(this, scope, name, ...rest);
    };
    const uncount = () => {
      if (originalOwn) game.settings.get = original;
      else delete game.settings.get;
    };
    undo.push(uncount);
    const unshadow = kit.shadowSettings({ [id]: "ZZ forced", [`${ns}.zz-probe-kit-retired`]: 41 });
    try {
      out.forced = game.settings.get(ns, key);
      try {
        out.retired = game.settings.get(ns, "zz-probe-kit-retired");
      } catch (e) {
        out.retired = `threw: ${e.message}`;
      }
      out.other = game.settings.get(ns, other);
      out.otherReal = proto.get.call(game.settings, ns, other);
      const doc = game.settings.get(ns, key, { document: true });
      out.doc = {
        name: doc?.documentName ?? null, key: doc?.key ?? null,
        real: doc?.value === proto.get.call(game.settings, ns, key),
      };
      out.reached = [...reached];
    } finally {
      out.restored = unshadow();
      out.restoredAgain = unshadow();
      uncount();
      undo.splice(undo.indexOf(uncount), 1);
    }
    out.sameAfter = same();

    // Nesting: the newer shadow wins, restoring the older one first is refused
    // and changes nothing, and restores newest first unwind to the original.
    const nest = {};
    const outer = kit.shadowSettings({ [id]: "ZZ outer" });
    const inner = kit.shadowSettings(new Map([[id, "ZZ inner"]]));
    try {
      nest.inner = game.settings.get(ns, key);
      try {
        outer();
        nest.refused = null;
      } catch (e) {
        nest.refused = e.message;
      }
      nest.afterRefusal = game.settings.get(ns, key);
      nest.innerOff = inner();
      nest.outer = game.settings.get(ns, key);
      nest.outerOff = outer();
    } finally {
      kit.restoreAll();
    }
    nest.real = game.settings.get(ns, key) === proto.get.call(game.settings, ns, key);
    nest.sameAfter = same();
    out.nest = nest;

    // restoreAll takes off everything the kit put on, settings and toasts both,
    // newest first. Over a hand-written shadow it doesn't throw: it reports the
    // kit shadow it couldn't take off, and takes it off once that's gone.
    const all = {};
    kit.shadowSettings({ [id]: 1 });
    kit.recordToasts("info");
    kit.shadowSettings({ [id]: 2 });
    all.first = kit.restoreAll();
    all.again = kit.restoreAll();
    all.sameAfter = same() && sameInfo();
    kit.shadowSettings({ [id]: 3 });
    const kitShadow = game.settings.get;
    game.settings.get = function (scope, name, ...rest) {
      if (rest[0]?.document) return foundry.helpers.ClientSettings.prototype.get.call(this, scope, name, ...rest);
      return kitShadow.call(this, scope, name, ...rest);
    };
    const unhand = () => {
      game.settings.get = kitShadow;
    };
    undo.push(unhand);
    all.blocked = kit.restoreAll();
    unhand();
    undo.splice(undo.indexOf(unhand), 1);
    all.unblocked = kit.restoreAll();
    all.sameAtEnd = same();
    out.all = all;

    // Bad input is refused before anything goes on.
    const bad = {};
    try {
      kit.shadowSettings({ "no-namespace": 1 });
      bad.id = "installed";
    } catch (e) {
      bad.id = e.constructor.name;
    }
    try {
      kit.recordToasts("notify");
      bad.level = "installed";
    } catch (e) {
      bad.level = e.constructor.name;
    }
    bad.sameAfter = same() && sameInfo() && !Object.hasOwn(notes, "notify");
    out.bad = bad;
    return out;
  }, { ns: NS, key: KEY, other: OTHER });

  check(a.forced === "ZZ forced", "a forced key reads its forced value", JSON.stringify(a.forced));
  check(Array.isArray(a.reached) && !a.reached.includes(`${NS}.${KEY}`) && !a.reached.includes(`${NS}.zz-probe-kit-retired`),
    "and the getter under the shadow is never called for a forced key", `reached ${JSON.stringify(a.reached)}`);
  check(a.retired === 41, "a retired key nobody registered can be forced (core's getter would throw for it)",
    JSON.stringify(a.retired));
  check(a.reached?.includes(`${NS}.${OTHER}`) && a.other === a.otherReal,
    "a key that isn't forced goes to the getter under the shadow and reads the real value",
    `${JSON.stringify(a.other)} against ${JSON.stringify(a.otherReal)}`);
  check(a.doc?.name === "Setting" && a.doc.key === `${NS}.${KEY}` && a.doc.real,
    "a {document: true} request for the forced key gets the real Setting document, never the forced value",
    JSON.stringify(a.doc));
  check(a.restored === true && a.restoredAgain === false && a.sameAfter,
    "its restore puts back the very getter that was there, and a second call does nothing",
    JSON.stringify({ restored: a.restored, again: a.restoredAgain, same: a.sameAfter }));
  check(a.nest.inner === "ZZ inner" && a.nest.outer === "ZZ outer",
    "shadows nest: the newer one wins, and the older one answers again once the newer is restored",
    JSON.stringify(a.nest));
  check(typeof a.nest.refused === "string" && a.nest.afterRefusal === "ZZ inner",
    "restoring the older one first is refused, and changes nothing", JSON.stringify(a.nest.refused));
  check(a.nest.innerOff === true && a.nest.outerOff === true && a.nest.real && a.nest.sameAfter,
    "restored newest first, the getter is the original again", JSON.stringify(a.nest));
  check(a.all.first.restored === 3 && a.all.first.refused.length === 0 && a.all.again.restored === 0 && a.all.sameAfter,
    "restoreAll takes off every kit install, settings and toasts both, then finds nothing left",
    JSON.stringify({ first: a.all.first, again: a.all.again, same: a.all.sameAfter }));
  check(a.all.blocked.restored === 0 && a.all.blocked.refused.length === 1 && a.all.unblocked.restored === 1 && a.all.sameAtEnd,
    "over a hand-written shadow restoreAll doesn't throw: it reports the kit shadow it couldn't take off, and takes it off once that's gone",
    JSON.stringify({ blocked: a.all.blocked, unblocked: a.all.unblocked, same: a.all.sameAtEnd }));
  check(a.bad.id === "TypeError" && a.bad.level === "TypeError" && a.bad.sameAfter,
    "an id with no namespace, and a level that isn't a toast method, are refused before anything goes on",
    JSON.stringify(a.bad));

  /* b and c. A world-setting write under the kit, and under a broken shadow  */
  console.log("\na world-setting write under the kit's shadow updates the real document (every Setting creation refused in the page)");
  const bc = await page.evaluate(async ({ ns, key }) => {
    const kit = globalThis.abProbeKit;
    const proto = foundry.helpers.ClientSettings.prototype;
    const id = `${ns}.${key}`;
    const undo = globalThis.__abKitUndo;
    const docs = () => game.settings.storage.get("world").filter((s) => s.key === id && !s.user).map((s) => s.id);
    const read = () => proto.get.call(game.settings, ns, key);
    const docId = () => proto.get.call(game.settings, ns, key, { document: true })?.id ?? null;
    const original = game.settings.get;
    const originalOwn = Object.hasOwn(game.settings, "get");

    // THE GUARD. Every way a Setting gets created is refused and recorded: the
    // class's create (what ClientSettings#setWorld calls), its
    // createDocuments, and a preCreateSetting hook for anything that reaches
    // the database another way. None of them calls through.
    const cls = CONFIG.Setting.documentClass;
    const attempts = [];
    const statics = ["create", "createDocuments"].map((name) => ({ name, own: Object.hasOwn(cls, name), prev: cls[name] }));
    cls.create = async function (data) {
      attempts.push({ via: "create", key: data?.key ?? null });
      return undefined;
    };
    cls.createDocuments = async function (data = []) {
      attempts.push({ via: "createDocuments", key: data[0]?.key ?? null });
      return [];
    };
    const hookId = Hooks.on("preCreateSetting", (doc) => {
      attempts.push({ via: "preCreateSetting", key: doc.key });
      return false;
    });
    const unguard = () => {
      for (const s of statics) {
        if (s.own) cls[s.name] = s.prev;
        else delete cls[s.name];
      }
      Hooks.off("preCreateSetting", hookId);
    };
    undo.push(unguard);
    const out = { b: {}, c: {} };
    try {
      // Armed only if the call core makes reaches it: #setWorld calls
      // Setting.implementation.create (client/helpers/client-settings.mjs),
      // and implementation is CONFIG.Setting.documentClass. Nothing below is
      // written unless it does.
      out.armed = foundry.documents.Setting.implementation.create === cls.create
        && foundry.documents.Setting.implementation.createDocuments === cls.createDocuments
        && (Hooks.events.preCreateSetting ?? []).some((h) => h.id === hookId);
      if (!out.armed) return out;
      const was = read();
      const before = { id: docId(), docs: docs() };

      // b. The kit's shadow, with the very key being written forced.
      const updated = [];
      const updateId = Hooks.on("updateSetting", (doc) => {
        if (doc.key === id) updated.push(doc.id);
      });
      const unshadow = kit.shadowSettings({ [id]: "ZZ forced" });
      try {
        const wrote = await game.settings.set(ns, key, !was, { document: true });
        out.b.wroteId = wrote?.id ?? null;
        out.b.readUnder = game.settings.get(ns, key);
      } catch (e) {
        out.b.threw = e.message;
      } finally {
        unshadow();
        Hooks.off("updateSetting", updateId);
      }
      Object.assign(out.b, {
        was, before, after: { id: docId(), docs: docs() }, value: read(), updated, attempts: attempts.splice(0),
        same: game.settings.get === original && Object.hasOwn(game.settings, "get") === originalOwn,
      });
      // Back to what it was, still guarded: an update of that same document.
      if (read() !== was) await game.settings.set(ns, key, was);
      out.b.putBack = read() === was;

      // c. NEGATIVE CONTROL: the same write under a shadow that's broken on
      // purpose, the way sixteen arrow shadows were before review #34's
      // finding 29: it answers its own forced key with the forced value even
      // when the call is #setWorld's {document: true} request. The value has
      // no _id, so core goes on to create a Setting, and the guard refuses it.
      // Every other key is forwarded whole, so a system write to another
      // setting in the meantime isn't touched. It goes on by name, not as a
      // function assigned in place, so check:probes' shadow rule (which reads
      // that shape) doesn't stop it: it lives inside the guard.
      const brokenGet = function (scope, name, ...rest) {
        return `${scope}.${name}` === id ? "ZZ forced" : original.call(this, scope, name, ...rest);
      };
      const unbreak = () => {
        if (originalOwn) game.settings.get = original;
        else delete game.settings.get;
      };
      undo.push(unbreak);
      game.settings.get = brokenGet;
      try {
        await game.settings.set(ns, key, !was);
        out.c.threw = null;
      } catch (e) {
        out.c.threw = e.message;
      } finally {
        unbreak();
        undo.splice(undo.indexOf(unbreak), 1);
      }
      Object.assign(out.c, {
        was, before, after: { id: docId(), docs: docs() }, value: read(), attempts: attempts.splice(0),
        same: game.settings.get === original && Object.hasOwn(game.settings, "get") === originalOwn,
      });
    } finally {
      unguard();
      undo.splice(undo.indexOf(unguard), 1);
    }
    out.unguarded = statics.every((s) => cls[s.name] === s.prev && Object.hasOwn(cls, s.name) === s.own)
      && !(Hooks.events.preCreateSetting ?? []).some((h) => h.id === hookId);
    return out;
  }, { ns: NS, key: KEY });

  check(bc.armed === true,
    "the guard sits where core creates a Setting (Setting.implementation.create and createDocuments, and a preCreateSetting hook)",
    JSON.stringify({ armed: bc.armed }));
  if (bc.armed) {
    const { b, c } = bc;
    const sameDocs = (x) => JSON.stringify(x.after.docs) === JSON.stringify(x.before.docs);
    check(!b.threw && b.attempts.length === 0,
      "the write under the kit's shadow didn't even try to create a Setting",
      `${b.threw ? `threw: ${b.threw} ` : ""}attempts ${JSON.stringify(b.attempts)}`);
    check(b.wroteId === b.before.id && b.after.id === b.before.id && sameDocs(b),
      "it updated the key's own Setting document: the same id came back, and the key has the same documents as before",
      JSON.stringify({ before: b.before, wrote: b.wroteId, after: b.after }));
    check(b.updated.includes(b.before.id) && b.value === !b.was,
      "updateSetting fired for that document, and the real value moved",
      JSON.stringify({ updated: b.updated, was: b.was, now: b.value }));
    check(b.readUnder === "ZZ forced" && b.same,
      "and the shadow was live through the write (it still read the forced value), then came off",
      JSON.stringify({ readUnder: b.readUnder, same: b.same }));
    check(b.putBack === true, `${KEY} is back to its own value`, JSON.stringify(b.was));
    console.log("\nnegative control: the same write under a shadow broken on purpose");
    check(c.attempts.some((x) => x.key === `${NS}.${KEY}`),
      "under the broken shadow the write tried to create a second Setting, and the guard refused it",
      `attempts ${JSON.stringify(c.attempts)}; set ${c.threw ? `threw: ${c.threw}` : "didn't throw"}`);
    check(sameDocs(c) && c.after.id === c.before.id && c.value === c.was && c.same,
      "and nothing was written: the same documents, the same value, and the getter is back",
      JSON.stringify({ before: c.before, after: c.after, was: c.was, now: c.value, same: c.same }));
  }
  check(bc.unguarded === true, "the guard came off: Setting's create and createDocuments are core's again, and the hook is gone",
    JSON.stringify({ unguarded: bc.unguarded }));

  /* d. Toasts --------------------------------------------------------------- */
  console.log("\nrecordToasts: what core shows, swallowed or not, nested");
  const d = await page.evaluate(() => {
    const kit = globalThis.abProbeKit;
    const notes = ui.notifications;
    const undo = globalThis.__abKitUndo;
    const shown = () => document.querySelectorAll("#notifications > li").length;
    const before = Object.fromEntries(["info", "warn", "error"].map((l) => [l, { fn: notes[l], own: Object.hasOwn(notes, l) }]));
    const same = (l) => notes[l] === before[l].fn && Object.hasOwn(notes, l) === before[l].own;
    const out = {};

    // A counter UNDER the recorder: each call that gets past it to the method
    // beneath.
    let reached = 0;
    const original = notes.info;
    notes.info = function (message, ...rest) {
      reached += 1;
      return original.call(this, message, ...rest);
    };
    const uncount = () => {
      if (before.info.own) notes.info = before.info.fn;
      else delete notes.info;
    };
    undo.push(uncount);
    try {
      // Every branch of the formatting in Notifications#notify. Each toast is
      // taken down as soon as it's read.
      const name = `ZZ <b>Kit</b> & "co" 'x'`;
      const quiet = { console: false };
      const cases = [
        ["a key, {format}", "CAIRN.Pile.DropFailed", { format: { name }, ...quiet }],
        ["a key, {localize}", "CAIRN.Macro.WeaponsOnly", { localize: true, ...quiet }],
        ["a key, neither", "CAIRN.Macro.WeaponsOnly", { ...quiet }],
        ["not a key, with markup", "ZZ raw <script>void 0</script><em>kept</em> & more", { ...quiet }],
        ["not a key, {format}", "ZZ {name} isn't a key", { format: { name }, ...quiet }],
        ["a key, {format}, escape off", "CAIRN.Pile.DropFailed", { format: { name }, escape: false, ...quiet }],
        ["a key, {format} and {localize}", "CAIRN.Pile.DropFailed", { format: { name }, localize: true, ...quiet }],
        ["an Error", new Error("ZZ kit <i>error</i>"), { ...quiet }],
      ];
      out.keys = game.i18n.has("CAIRN.Pile.DropFailed") && game.i18n.has("CAIRN.Macro.WeaponsOnly");
      const rec = kit.recordToasts("info");
      const rows = [];
      try {
        for (const [label, message, options] of cases) {
          const n = notes.info(message, options);
          rows.push({ label, record: rec.records.at(-1) ?? null, core: n?.message ?? null, real: (n?.id ?? 0) > 0 });
          n?.remove?.();
        }
      } finally {
        out.restored = rec.restore();
      }
      out.rows = rows;
      out.recorded = rec.records.length;
      out.reached = reached;
      out.cases = cases.length;
      // The one-line recorder older probes carry, on the same calls.
      const oneLiner = (m, o) => (o?.format ? game.i18n.format(String(m), o.format) : String(m));
      out.oneLinerMisses = cases.filter(([, m, o], i) => oneLiner(m, o) !== rows[i].core).map(([label]) => label);

      // Swallowed: the method under it never runs and nothing shows.
      reached = 0;
      const shownBefore = shown();
      const sw = kit.recordToasts("info", { swallow: true });
      let back = null;
      try {
        back = notes.info("CAIRN.Macro.WeaponsOnly", { localize: true });
      } finally {
        out.swRestored = sw.restore();
      }
      out.swallowed = {
        reached, shownBefore, shownAfter: shown(), records: [...sw.records],
        want: game.i18n.localize("CAIRN.Macro.WeaponsOnly"),
        back: back ? {
          id: back.id, type: back.type, message: back.message, frozen: Object.isFrozen(back),
          // Through core's own remove and has, now the recorder's off: both
          // throw on an id that isn't above 0.
          quiet: (() => {
            try {
              notes.remove(back);
              return notes.has(back) === false;
            } catch {
              return false;
            }
          })(),
        } : null,
      };
    } finally {
      uncount();
      undo.splice(undo.indexOf(uncount), 1);
    }
    out.infoSame = same("info");

    // A swallowed error: if it got through, core would log it and the
    // console-error check at the end would go red.
    const er = kit.recordToasts("error", { swallow: true });
    try {
      notes.error("ZZ kit swallowed error");
    } finally {
      er.restore();
    }
    // With no options, core shows the message cleaned and nothing else.
    out.error = { records: [...er.records], want: foundry.utils.cleanHTML("ZZ kit swallowed error"), same: same("error") };

    // Nested: the newer recorder passes the toast down to the older one,
    // which swallows it, so both record it and nothing shows.
    const shownBefore = shown();
    const outer = kit.recordToasts("warn", { swallow: true });
    const inner = kit.recordToasts("warn");
    try {
      notes.warn("ZZ kit nested");
      try {
        outer.restore();
        out.nestRefused = null;
      } catch (e) {
        out.nestRefused = e.message;
      }
    } finally {
      out.nestAll = kit.restoreAll();
    }
    out.nest = { inner: [...inner.records], outer: [...outer.records], shownBefore, shownAfter: shown(), same: same("warn") };
    return out;
  });

  check(d.keys === true, "precondition: the two translation keys the cases use exist", JSON.stringify({ keys: d.keys }));
  const misses = (d.rows ?? []).filter((r) => r.record !== r.core || !r.real);
  check(d.rows?.length === d.cases && misses.length === 0,
    `on every branch of core's formatting (${d.cases} calls), the record is exactly the message core shows`,
    misses.length ? JSON.stringify(misses) : d.rows.map((r) => r.label).join("; "));
  check(d.oneLinerMisses.includes("a key, {localize}") && d.oneLinerMisses.includes("a key, {format}"),
    "and the comparison can fail: the one-line recorder older probes carry gets some of the same calls wrong",
    JSON.stringify(d.oneLinerMisses));
  check(d.recorded === d.cases && d.reached === d.cases && d.restored === true,
    "not swallowed, every call reached the method under the recorder, and each was recorded once",
    JSON.stringify({ recorded: d.recorded, reached: d.reached, restored: d.restored }));
  const s = d.swallowed;
  check(s.reached === 0 && s.shownAfter === s.shownBefore && s.records.length === 1 && s.records[0] === s.want,
    "swallowed, the method under it never ran and nothing showed, and the localized text was still recorded",
    JSON.stringify(s));
  check(s.back?.id > 0 && s.back.quiet === true && s.back.type === "info" && s.back.message === s.want && s.back.frozen && d.swRestored === true,
    "and the caller got a stand-in notification carrying that message, which core's remove and has take without throwing", JSON.stringify(s.back));
  check(d.error.records.length === 1 && d.error.records[0] === d.error.want && d.error.same,
    "a swallowed error is recorded (and, logged by nobody, can't red the console check below)", JSON.stringify(d.error));
  check(d.nest.inner.length === 1 && d.nest.outer.length === 1 && d.nest.shownAfter === d.nest.shownBefore,
    "recorders nest: the newer passes the toast down, the older swallows it, both record it, nothing shows",
    JSON.stringify(d.nest));
  check(typeof d.nestRefused === "string" && d.nestAll.restored === 2 && d.nestAll.refused.length === 0,
    "restoring the older recorder first is refused, and restoreAll takes both off", JSON.stringify({ refused: d.nestRefused, all: d.nestAll }));
  check(d.infoSame && d.nest.same && d.error.same,
    "after every restore, info, warn and error are the very methods that were there before",
    JSON.stringify({ info: d.infoSame, warn: d.nest.same, error: d.error.same }));

  /* e. Nothing left behind ----------------------------------------------------- */
  console.log("\nnothing left on the page");
  const e = await page.evaluate(() => ({
    changed: (globalThis.__abKitStart ?? [])
      .filter(([target, name, hadOwn, value]) => target[name] !== value || Object.hasOwn(target, name) !== hadOwn)
      .map((slot) => slot[4]),
    slots: (globalThis.__abKitStart ?? []).length,
    left: globalThis.abProbeKit.restoreAll(),
    undo: (globalThis.__abKitUndo ?? []).length,
    hooks: ["preCreateSetting", "updateSetting"].map((h) => (Hooks.events[h] ?? []).length),
    hooksAtStart: globalThis.__abKitHooks,
  }));
  check(e.slots > 0 && e.changed.length === 0 && e.left.restored === 0 && e.undo === 0
    && JSON.stringify(e.hooks) === JSON.stringify(e.hooksAtStart),
    `every slot the run touched (${e.slots}) holds the function it held at the start, no kit install or hook is left`,
    JSON.stringify(e));
} catch (err) {
  report.fail(`the run stopped: ${err.name}: ${String(err.message).split("\n")[0]}`);
  await putBack();
} finally {
  await putBack();
  report.consoleErrors(errors);
  await browser.close();
}
process.exit(report.done());
