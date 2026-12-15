/**
 * The world migrations, and the GM ready phase chain that runs them
 * (`runWorldMigrations`). They sat in cairn.js until 2026-12-15 and moved here
 * as they were, apart from three things: cairn.js's ready hook body became
 * runWorldMigrations, the custom portrait phase calls portraits.js directly
 * (where its two functions live now; character-generator.js only re-exports
 * them), and migrateGnarledStaff's docblock names this file where it named
 * cairn.js. Every phase, its label, its place in the order and its marker are
 * as they were.
 *
 * THIS FILE REGISTERS NO HOOK, and mustn't. cairn.js's GM `ready` hook keeps
 * the two gates (a GM, and the active one), awaits `settingsNamespaceReady`,
 * and only then calls runWorldMigrations(). That promise is a `let` which the
 * first `ready` callback in cairn.js reassigns (review #9). A hook registered
 * here would be registered when this file is imported, ahead of every hook in
 * cairn.js's body, so it would run before that callback had even started the
 * settings-namespace migration, and nothing it awaited could wait for it.
 *
 * Every migration here rewrites documents in somebody's world, with no undo.
 */
import { SETTINGS_NS, FLAG_SCOPE } from "./settings.js";
import { movedArt, movedFields } from "./art-paths.js";
import { withUnlockedPack } from "./compendium.js";
import { connectedOwnershipShape, syncPendingOwnership, OWNERSHIP_SYNC_FLAG, worldActorByUuid } from "./connections.js";
import * as portraits from "./portraits.js";
import { resumeGlogConversion, seedGlogGrimoires } from "./glog.js";

/* The "container art migration" phase lived here (a LEGACY_CONTAINER_ART set of
   Foundry core paths, remapped to our class icons on every container-TYPED
   actor). It went with the type on 2026-07-31: it selected on
   `a.type === "container"`, so with the type retired it could only ever match
   nothing. An npc that came through the built type migration already carries a
   systems/air-bladder/icons/ path, which was never in the set anyway. */

/**
 * The GM ready phase chain: every world migration below, in this order, then
 * the three phases that aren't migrations (the pending ownership sync sweep,
 * the custom portrait folder and the GLoG conversion's resume). cairn.js's GM
 * `ready` hook calls it once a load, on the active GM's client alone, after
 * the settings-namespace migration has settled. It doesn't throw: each phase
 * catches and logs its own failure.
 */
export const runWorldMigrations = async () => {
  // Each phase is isolated, because Foundry cannot catch a failure here for us:
  // Hooks.#call wraps a hook callback in a SYNCHRONOUS try/catch, so a rejected
  // promise from an async callback escapes it entirely. Unguarded, one bad document
  // in a migration became a bare unhandled rejection AND silently skipped every phase
  // after it — custom portraits would simply stop working with no visible cause and
  // nothing in the log tying it to the migration. Failing one phase must not cost the
  // others; every phase is independent of every other.
  const phase = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      console.error(`Air Bladder | ${label} failed (continuing):`, err);
    }
  };

  await phase("icon .png -> .svg migration", migrateIconsToSvg);

  await phase("gallery art -> art/ path migration", migrateArtPaths);

  await phase("spellscroll -> flagged spellbook migration", migrateScrollsToSpellbooks);

  await phase("npc role migration", migrateNpcRoles);

  await phase("mount -> companion restamp", migrateMountToCompanion);

  // AFTER the two restamps above, and the order is not arbitrary: both write
  // back the value they READ, and a document this phase has already turned into
  // a hireling would simply be rewritten as one. Running it first would be
  // harmless too — but this way the two blind passes never see a value that
  // only exists because of this one.
  await phase("npc -> hireling split", migrateHirelingSplit);

  await phase("grimoire page keys", migrateGrimoirePages);

  await phase("shield flags", migrateShieldFlags);

  await phase("gnarled staff unbulked", migrateGnarledStaff);

  await phase("grant notes removal", removeGrantNotes);

  await phase("connections flatten + ownership migration", flattenConnections);

  // Stray sync flags: a player can connect or break while NO GM client is
  // open, and the flag then waits for one. Every GM load processes whatever
  // accumulated — NOT marker-gated, because it is not a migration; it is the
  // relay's catch-up half, and it must run every time. Idempotent and cheap:
  // a flagless world is one pass over game.actors reading a flag.
  await phase("pending ownership sync sweep", async () => {
    for (const a of game.actors) {
      if (a.getFlag(FLAG_SCOPE, OWNERSHIP_SYNC_FLAG) === undefined) continue;
      // The both-ends re-check must survive the OFFLINE route too. This used
      // to pass no requester at all, which skipped the check entirely — so a
      // crafted client could dodge it by simply not emitting and waiting for
      // the next GM load, the exact walk-around the old connections.js
      // comment claimed this sweep closed (review #9). `_stats.lastModifiedBy`
      // is server-stamped (a client cannot write it as another user), and for
      // a flag waiting on this sweep the last writer IS the requesting player.
      // A GM's own later edit can still launder the id — accepted, the harm
      // is nuisance-grade either way (see syncPendingOwnership's docblock).
      const requester = game.users.get(a._stats?.lastModifiedBy ?? "") ?? null;
      await syncPendingOwnership(a, { requester });
    }
  });

  // Custom character portraits: make sure the GM's folder exists, then refresh the
  // cached image list so players (who cannot scan folders) see the current set.
  // Both are non-fatal — a host that forbids folder ops just leaves the pool empty
  // and generation falls back to the shipped art.
  await phase("custom portrait folder", async () => {
    await portraits.ensureCustomPortraitFolder();
    await portraits.refreshCustomPortraits();
  });

  // An UNFINISHED GLOG conversion (review #34 finding 219): the sweep runs from
  // the setting's onChange, and the hacks menu's reload prompt from the same
  // Save can cut it off. While GLOG is on and `glog-converted` is unset, the
  // active Warden resumes it here; the sweep is idempotent, so a world that
  // was in fact finished writes nothing and gains the marker. LAST, on
  // purpose: while GLOG is on and the marker unset, the sweep reads every
  // world actor and every world pack, and as a middle phase it would hold every
  // later phase (the portrait scan) behind it. (a1cb97a9's message blamed this
  // phase for a dev:review-batch2 red; that was the probe's own election race,
  // fixed in the probe — GLOG is off on the fleet and this returns at once.)
  // glog.js comes in with the static imports at the top: the Actor class
  // already loads it, so the `import()` that stood here fetched nothing.
  await phase("GLOG conversion resume", async () => {
    // Grimoires for a world that already had GLOG on when the option arrived
    // (2026-11-20), FIRST, so a resumed sweep converts with them in force.
    await seedGlogGrimoires();
    await resumeGlogConversion();
  });
};

/** Our own class icon's old .png path, and its .svg successor (null if not ours). */
const ICON_PNG = /^systems\/air-bladder\/icons\/([a-z-]+)\.png$/;
const toSvg = (src) => (ICON_PNG.test(src ?? "") ? src.replace(/\.png$/, ".svg") : null);

/**
 * The class icons shipped as 512x512 PNGs up to 0.1.6 and are SVGs from 0.1.7 on
 * (492 KB -> 25 KB, and crisp at token size). An image path is COPIED onto a
 * document when it is created, so every item, container and monster already in a
 * world still points at a .png that the update deleted — a broken image on every
 * sheet, every token and every marketplace row.
 *
 * Rewrite only our own icons/*.png paths, so an uploaded or hand-picked image is
 * never touched. Idempotent by construction: a rewritten path no longer matches.
 * Batched per collection so a failure cannot leave half a world remapped.
 */
const migrateIconsToSvg = async () => {
  let count = 0;

  const itemUpdates = game.items.filter((i) => toSvg(i.img)).map((i) => ({ _id: i.id, img: toSvg(i.img) }));
  if (itemUpdates.length) { await Item.updateDocuments(itemUpdates); count += itemUpdates.length; }

  const actorUpdates = [];
  for (const a of game.actors) {
    const img = toSvg(a.img);
    const tok = toSvg(a.prototypeToken?.texture?.src);
    if (img || tok) {
      const u = { _id: a.id };
      if (img) u.img = img;
      if (tok) u["prototypeToken.texture.src"] = tok;
      actorUpdates.push(u);
    }
    // Owned items carry their own copy of the path.
    const owned = a.items.filter((i) => toSvg(i.img)).map((i) => ({ _id: i.id, img: toSvg(i.img) }));
    if (owned.length) { await a.updateEmbeddedDocuments("Item", owned); count += owned.length; }
  }
  if (actorUpdates.length) { await Actor.updateDocuments(actorUpdates); count += actorUpdates.length; }

  // Unlinked tokens hold their own texture rather than the actor's.
  for (const scene of game.scenes) {
    const tokens = scene.tokens
      .filter((t) => toSvg(t.texture?.src))
      .map((t) => ({ _id: t.id, "texture.src": toSvg(t.texture.src) }));
    if (tokens.length) { await scene.updateEmbeddedDocuments("Token", tokens); count += tokens.length; }
  }

  if (count) console.log(`Air Bladder | moved ${count} document(s) from .png to .svg class icons`);
};

/**
 * Bump this when ART_MOVES or ART_REENCODED (module/art-paths.js) gains a rule. The stored
 * `art-migration-generation` marker is what stops migrateArtPaths re-reading
 * every world pack on every GM load (review #17), so a NEW rule must
 * invalidate every stamp made before it existed — a marker stamped before a
 * rule is the inverse of the "predicate stayed true while its set grew"
 * family, and just as silent. The 2026-08-04 art/ move plus the WebP
 * re-encode are generation 1; the 2026-09-05 move of Lydia Comer's 17
 * monsters into the -monsters folders is generation 2. Generation 3 adds no
 * rule but new SURFACES (review #34 finding 158): world Scene and Adventure
 * compendiums and a world table's own icon, which every earlier sweep skipped.
 * A new surface re-opens the sweep for the same reason a new rule does.
 */
const ART_MIGRATION_GENERATION = 3;

/**
 * Compendium types whose art sits DEEP in each document's source rather than on
 * a field of its own (review #34 finding 158): a Scene's placed tokens (each
 * one's texture, an unlinked one's ActorDelta portrait and items), tiles and
 * notes, and an Adventure's whole bundle of actors, items, scenes and tables,
 * held as plain data. Both are swept by walking the source.
 */
const WHOLE_SOURCE_PACKS = ["Scene", "Adventure"];

/**
 * Sweep one world Scene or Adventure compendium: walk each document's source
 * and write back the fields that moved. A locked pack is unlocked for the
 * write and relocked, whatever happens (compendium.js `withUnlockedPack`).
 *
 * A Scene's placed things (tokens, tiles, notes, its levels and every other
 * EMBEDDED collection) go back as embedded updates, one per scene and type,
 * never inside the scene's own update. Core answers a Scene update naming
 * `tokens` with a DEFERRED region write (client scene.mjs `#onUpdateRegions`
 * → `updateRegionShapeConstraints`: throttled 250 ms onto a ticker frame,
 * never awaited, sent even with no region to write), so it reached the pack
 * after the relock and every connected client logged "You may not update
 * documents in the locked compendium" (fleet 20261031T190758Z). An embedded
 * Token update schedules nothing. An Adventure has no embedded collections
 * (its bundle is plain data), so its fields stay in ONE batched write.
 * @param {CompendiumCollection} pack
 * @returns {Promise<number>} documents and rows rewritten
 */
const repointPackSources = async (pack) => {
  const embedded = Object.entries(pack.documentClass.metadata.embedded ?? {});
  const updates = [];
  const rows = [];   // [document, embedded type, row updates]
  for (const d of await pack.getDocuments()) {
    const src = d.toObject();
    for (const [type, key] of embedded) {
      const moved = (src[key] ?? []).map((row) => ({ _id: row._id, ...movedFields(row) }))
        .filter((row) => Object.keys(row).length > 1);
      if (moved.length) rows.push([d, type, moved]);
      delete src[key];
    }
    const u = movedFields(src);
    if (Object.keys(u).length) updates.push({ _id: d.id, ...u });
  }
  if (!updates.length && !rows.length) return 0;
  await withUnlockedPack(pack, async () => {
    if (updates.length) await pack.documentClass.updateDocuments(updates, { pack: pack.collection });
    for (const [d, type, moved] of rows) await d.updateEmbeddedDocuments(type, moved);
  });
  return updates.length + rows.reduce((n, [, , moved]) => n + moved.length, 0);
};

/**
 * The four picker galleries moved under `art/` (2026-08-04): Aspeheim's split
 * `character_portraits/` + `character_tokens/` became `art/jon-aspeheim/
 * portraits|tokens/`, and tlomdev's, game-icons' and Lydia Comer's folders each
 * gained the `art/` prefix. `icons/` did NOT move — it is stamped class art, not
 * a browsable gallery, and it is deliberately absent from the move tables
 * (module/art-paths.js, `ART_MOVES` and `ART_REENCODED`).
 *
 * SAME PROBLEM AS THE .png -> .svg MIGRATION ABOVE, and it is the reason a
 * cosmetic-looking folder move is not cosmetic: an image path is COPIED onto a
 * document when it is created, never read live off the system. So every actor
 * in every existing world still points at where its portrait used to be, and
 * without this a 0.1.9 world upgrades to a broken image on every sheet, every
 * canvas token and every re-arted monster — including art the Warden picked by
 * hand, which is exactly the art they would mind losing.
 *
 * Prefix rewrite rather than a lookup, so it carries hand-picked images too:
 * anything under a moved folder moves with it, and nothing else is touched. A
 * pasted URL, a custom upload and anything under icons/ all fail the prefix and
 * are left alone. Idempotent by construction — a rewritten path begins
 * `systems/air-bladder/art/…` and matches no `from` — so a re-opened sweep
 * (a new `ART_MIGRATION_GENERATION`, above) rewrites nothing twice.
 *
 * IT RUNS ONCE PER GENERATION, NOT ON EVERY LOAD (review #34 finding 158; this
 * said "every GM load" until then, true only before review #17's marker). So a
 * document that reaches the world AFTER the sweep, from a source it never read,
 * keeps its old path for good, which is why this sweeps the world's items,
 * actors and their owned items, scene tokens (an unlinked one's delta too),
 * tables and macros, and every world Actor, Item, RollTable, Macro, Scene and
 * Adventure compendium a Warden can import from (a placed token COPIES its
 * texture at creation, so a scene filed into a compendium carries the old
 * path inside). What it never reads, a MODULE's compendium or a JSON file
 * exported from an older world, is caught on ARRIVAL instead
 * (module/art-paths.js `registerArtArrival` and `repointWholeWrite`), with one
 * stated gap there.
 *
 * Covers ROLLTABLE RESULTS as well, which the .svg migration above does not
 * need to: a result stores its own `img` as a SNAPSHOT rather than reading the
 * referenced document, so a Warden's own gear or monster table keeps pointing
 * at the old path after every actor in the world has been fixed.
 */
const migrateArtPaths = async () => {
  // Generation-gated (review #17): this sweep ran on EVERY GM load, forever —
  // including a `pack.getDocuments()` round trip per world pack, the recorded
  // per-call cost — while its rationale only ever argued why it must sweep,
  // never why it must sweep again. Stamped only after the writes land (the
  // migrateMountToCompanion shape), so a failed run retries; a new rule in
  // art-paths.js's tables must bump ART_MIGRATION_GENERATION to re-open it.
  if (game.settings.get(SETTINGS_NS, "art-migration-generation") >= ART_MIGRATION_GENERATION) return;
  let count = 0;

  const itemUpdates = game.items.filter((i) => movedArt(i.img)).map((i) => ({ _id: i.id, img: movedArt(i.img) }));
  if (itemUpdates.length) { await Item.updateDocuments(itemUpdates); count += itemUpdates.length; }

  const actorUpdates = [];
  for (const a of game.actors) {
    const img = movedArt(a.img);
    const tok = movedArt(a.prototypeToken?.texture?.src);
    if (img || tok) {
      const u = { _id: a.id };
      if (img) u.img = img;
      if (tok) u["prototypeToken.texture.src"] = tok;
      actorUpdates.push(u);
    }
    const owned = a.items.filter((i) => movedArt(i.img)).map((i) => ({ _id: i.id, img: movedArt(i.img) }));
    if (owned.length) { await a.updateEmbeddedDocuments("Item", owned); count += owned.length; }
  }
  if (actorUpdates.length) { await Actor.updateDocuments(actorUpdates); count += actorUpdates.length; }

  // Unlinked tokens hold their own texture rather than the actor's — and their
  // own ActorDELTA, which is a second, separate copy of the art (review
  // 2026-08-04). The scene-token loop below fixes what the CANVAS draws;
  // without the delta pass the token's SHEET portrait — and any item created
  // directly on the token, which lives only in the delta — kept the old path,
  // rendering blank with no error. The base-actor sweep above cannot reach
  // these: a synthetic actor's update routes to the delta, not the world actor.
  //
  // Reading through `token.actor` is deliberately self-limiting: a delta that
  // does NOT override a field shows the base actor's value, which the loops
  // above already migrated — movedArt() returns null on it and nothing is
  // written, so no needless override is minted. Only a genuinely stale
  // delta-held path matches. Same pattern as migrateIconsToSvg's token pass.
  for (const scene of game.scenes) {
    const tokens = scene.tokens
      .filter((t) => movedArt(t.texture?.src))
      .map((t) => ({ _id: t.id, "texture.src": movedArt(t.texture.src) }));
    if (tokens.length) { await scene.updateEmbeddedDocuments("Token", tokens); count += tokens.length; }

    for (const token of scene.tokens) {
      if (token.actorLink || !token.actor) continue;
      const img = movedArt(token.actor.img);
      if (img) { await token.actor.update({ img }); count++; }
      const owned = token.actor.items
        .filter((i) => movedArt(i.img))
        .map((i) => ({ _id: i.id, img: movedArt(i.img) }));
      if (owned.length) { await token.actor.updateEmbeddedDocuments("Item", owned); count += owned.length; }
    }
  }

  for (const table of game.tables) {
    const results = table.results
      .filter((r) => movedArt(r.img))
      .map((r) => ({ _id: r.id, img: movedArt(r.img) }));
    if (results.length) { await table.updateEmbeddedDocuments("TableResult", results); count += results.length; }
  }
  // A table's OWN icon too, which the pack pass below already read and this
  // one did not (review #34 finding 158): a Warden can pick it off a gallery.
  const tableUpdates = game.tables.filter((t) => movedArt(t.img)).map((t) => ({ _id: t.id, img: movedArt(t.img) }));
  if (tableUpdates.length) { await RollTable.updateDocuments(tableUpdates); count += tableUpdates.length; }

  // Macros snapshot an item's img on drag-to-hotbar (module/macros.js), the
  // same copy-at-creation rule as everything above.
  const macroUpdates = game.macros.filter((m) => movedArt(m.img)).map((m) => ({ _id: m.id, img: movedArt(m.img) }));
  if (macroUpdates.length) { await Macro.updateDocuments(macroUpdates); count += macroUpdates.length; }

  // WORLD compendium packs — a Warden's own curated compendia. Documents there
  // are exactly the copy-at-creation case, and unlike world documents nothing
  // ever re-migrates them; skipping them turns a curated monster pack into
  // blank art with no recovery, since the old files are gone from disk and a
  // second run has nothing left to match. System packs need no pass — they are
  // rebuilt from src/packs, whose paths were rewritten at the move.
  // A locked pack is unlocked for the write and restored, whatever happens
  // (`withUnlockedPack`). Nothing here catches: a pack that fails fails the
  // whole phase, the generation marker stays unset, and the sweep runs again
  // on the next GM load.
  for (const pack of game.packs) {
    if (pack.metadata.packageType !== "world") continue;
    if (WHOLE_SOURCE_PACKS.includes(pack.documentName)) { count += await repointPackSources(pack); continue; }
    if (!["Actor", "Item", "RollTable", "Macro"].includes(pack.documentName)) continue;
    const docs = await pack.getDocuments();
    const stale = docs.some((d) =>
      movedArt(d.img) || movedArt(d.prototypeToken?.texture?.src)
      || d.items?.some((i) => movedArt(i.img)) || d.results?.some((r) => movedArt(r.img)));
    if (!stale) continue;
    await withUnlockedPack(pack, async () => {
      // Top-level art in ONE batched write per pack — `updateDocuments` with
      // `{pack}` is how a compendium's documents are updated together, and
      // the world passes above batch the same way. This wrote one round trip
      // per document until review #18; latency only, the result is identical.
      const topLevel = [];
      for (const d of docs) {
        const u = {};
        if (movedArt(d.img)) u.img = movedArt(d.img);
        if (movedArt(d.prototypeToken?.texture?.src)) u["prototypeToken.texture.src"] = movedArt(d.prototypeToken.texture.src);
        if (Object.keys(u).length) topLevel.push({ _id: d.id, ...u });
      }
      if (topLevel.length) {
        await pack.documentClass.updateDocuments(topLevel, { pack: pack.collection });
        count += topLevel.length;
      }
      for (const d of docs) {
        const owned = (d.items ?? []).filter((i) => movedArt(i.img)).map((i) => ({ _id: i.id, img: movedArt(i.img) }));
        if (owned.length) { await d.updateEmbeddedDocuments("Item", owned); count += owned.length; }
        const results = (d.results ?? []).filter((r) => movedArt(r.img)).map((r) => ({ _id: r.id, img: movedArt(r.img) }));
        if (results.length) { await d.updateEmbeddedDocuments("TableResult", results); count += results.length; }
      }
    });
  }

  if (count) console.log(`Air Bladder | repointed ${count} document(s) at the art/ gallery folders`);
  await game.settings.set(SETTINGS_NS, "art-migration-generation", ART_MIGRATION_GENERATION);
};

/**
 * Spellscrolls were generated as `type: "item"` named "Spellscroll — X" until they
 * became spellbooks with `system.scroll` ticked. Convert the old shape so there is
 * ONE representation of a scroll: otherwise a character's existing scrolls are
 * invisible to everything that now keys off the flag (the sheet's Scroll box, the
 * display prefix, the not-equippable rule), and a Warden looking at two scrolls
 * side by side would find only one of them editable as such.
 *
 * A document's `type` is immutable in Foundry, so this is a create-then-delete, not
 * an update — the trap the hireling merge hit. Create first, and delete only the
 * scrolls whose replacement came back, so a failure can never lose a scroll (a
 * refused create does not throw — review #34 finding 177); the transient duplicate
 * costs nothing, since a scroll is petty at both ends and no slot count moves.
 *
 * Carried across: the name (with the prefix stripped, since the inventory row adds
 * it back at display time), the spell text, cost, quantity, whether the use was
 * already spent, `sort` (so drag-ordered inventories keep their order), `folder`
 * and `ownership` (a world scroll stays where the Warden filed it and stays
 * visible to whoever could already see it) and ALL flags —
 * `flags.air-bladder.grantSource` is how a bond or question re-roll finds the
 * items it granted, so dropping it would orphan them.
 *
 * Idempotent: a converted scroll is no longer `type: "item"`, so a re-run matches
 * nothing.
 */
const STORED_SCROLL_PREFIXES = ["Spellscroll — ", "Spellscroll ("];

/** True for a pre-flag scroll. The name prefix is the only marker the old shape
 *  had — which is the defect being fixed, and it also catches a Warden's
 *  hand-built "Spellscroll — X" generic item, the only authoring path there was. */
const isLegacyScroll = (item) =>
  item.type === "item" && STORED_SCROLL_PREFIXES.some((p) => item.name?.startsWith(p));

/** "Spellscroll — Adhere" / "Spellscroll (Adhere)" -> "Adhere". */
const bareScrollName = (name) => {
  const s = String(name ?? "");
  for (const p of STORED_SCROLL_PREFIXES) {
    if (!s.startsWith(p)) continue;
    const rest = s.slice(p.length);
    return (p.endsWith("(") ? rest.replace(/\)\s*$/, "") : rest).trim();
  }
  return s;
};

const asFlaggedScroll = (old) => {
  const o = old.toObject();
  return {
    name: bareScrollName(o.name),
    type: "spellbook",
    img: o.img,                       // already the scroll art, or a Warden's own
    sort: o.sort ?? 0,
    // Where it LIVES and who may see it, both of which are on the Item schema
    // (common/documents/item.mjs:55,57) and were both being dropped. A world
    // scroll filed under "Scrolls" came back at the sidebar root — `sort` was
    // preserved, so it kept its position within a folder it was no longer in —
    // and a scroll a Warden had shared with one player came back at the pack
    // default. Embedded items ignore their own ownership (item.mjs:94) so this
    // is inert for a character's scrolls and load-bearing for world ones; both
    // are handled by the same `convert` below, so both must be carried.
    ...(o.folder ? { folder: o.folder } : {}),
    ...(o.ownership ? { ownership: o.ownership } : {}),
    flags: o.flags ?? {},
    system: {
      description: o.system?.description ?? "",
      cost: o.system?.cost ?? 0,
      quantity: o.system?.quantity ?? 1,
      scroll: true,
      weightless: true,
      equipped: false,
      // A spent scroll stays spent. `max` is pinned at 1 by the invariant anyway.
      uses: { value: Math.min(o.system?.uses?.value ?? 1, 1), max: 1 },
    },
  };
};

const migrateScrollsToSpellbooks = async () => {
  let count = 0;
  const ItemCls = getDocumentClass("Item");

  /** @param {Document|null} parent  the owning Actor, or null for world items */
  const convert = async (parent, items) => {
    const legacy = items.filter(isLegacyScroll);
    if (!legacy.length) return;
    // ONLY A SCROLL WHOSE REPLACEMENT LANDED IS DELETED (review #34 finding
    // 177). Creating first protects only against a create that THROWS; core
    // skips a document a preCreateItem hook refuses, or one that fails
    // construction, and resolves a shorter array. Every legacy id used to be
    // deleted regardless. Each replacement gets a fresh id (keepId) — a batch
    // returns in no promised order — and maps back to the scroll it replaces.
    // A refused one stays in its old shape and is tried again next load.
    const copyOf = new Map();
    const payload = legacy.map((old) => {
      const data = asFlaggedScroll(old);
      data._id = foundry.utils.randomID();
      copyOf.set(data._id, old.id);
      return data;
    });
    let landed;
    if (parent) {
      // abNoStatusCard: this is a MIGRATION — without it, a world upgrading
      // through it would greet the Warden with one change-log card per actor
      // that ever owned a scroll.
      landed = await parent.createEmbeddedDocuments("Item", payload, { abNoStatusCard: true, keepId: true });
    } else {
      landed = await ItemCls.createDocuments(payload, { keepId: true });
    }
    const ids = (landed ?? []).map((d) => copyOf.get(d.id)).filter(Boolean);
    if (!ids.length) return;
    if (parent) await parent.deleteEmbeddedDocuments("Item", ids, { abNoStatusCard: true });
    else await ItemCls.deleteDocuments(ids);
    count += ids.length;
  };

  await convert(null, [...game.items]);
  for (const actor of game.actors) await convert(actor, [...actor.items]);

  // An unlinked token keeps its own copy of the actor's items in its delta, so the
  // world actor's inventory says nothing about it. Writing through the synthetic
  // `token.actor` updates that delta. Linked tokens are skipped — they ARE the
  // world actor already handled above, and converting twice would duplicate.
  //
  // SELECTED ON RAW SOURCE, before `token.actor` is read (review #36). This
  // sweep has no marker and runs on every Warden load, and `TokenDocument#actor`
  // BUILDS an unlinked token's ActorDelta and synthetic Actor the first time it
  // is read — core leaves them unbuilt until something needs them. Reading it
  // for every token cost a large world one Actor construction per unlinked
  // token per login. Nothing is lost by looking at the delta alone: a scroll
  // the token merely inherits was converted on its base actor one line up, so
  // only a scroll the delta itself holds is left, and a delta's item entry is
  // a whole item record — `isLegacyScroll` reads just its `type` and `name`.
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink) continue;
      if (!(token._source.delta?.items ?? []).some(isLegacyScroll)) continue;
      if (!token.actor) continue;
      await convert(token.actor, [...token.actor.items]);
    }
  }

  if (count) console.log(`Air Bladder | converted ${count} spellscroll(s) to flagged spellbooks`);
};


/**
 * Persist `system.role` on every npc-typed world actor, whatever it currently
 * derives to. ONE migration doing what two used to attempt: it stamps the role
 * on pre-roles documents (which store `forHire`/`inanimate` and no role at all).
 * Until 2026-08-20 it ALSO folded `role: "hireling"` into `npc`, because a
 * `migrateData` shim substituted that on every read; the split re-admitted
 * `hireling` to NPC_ROLES, deleted the shim, and `migrateHirelingSplit` writes
 * "hireling" back onto the people it covers — so this pass stamps whatever the
 * document derives to and converts nothing (review #18 caught this paragraph
 * still describing the fold).
 *
 * **It selects on NOTHING, and that is the entire design.** Both states it fixes
 * are invisible from a running client:
 *
 *   - `migrateData` rewrites `_source` during construction (the mount→companion
 *     shim still does), so a stored legacy value and its replacement read
 *     identically — the hireling→npc shim did exactly this until the split.
 *   - `cleanData` PRUNES unknown keys out of `_source`
 *     (`common/data/fields.mjs` `#cleanKeys`), so a legacy `inanimate` sitting in
 *     the database is not there to be found either.
 *
 * That second one killed its predecessor. `migrateNpcRoles` selected on
 * `"inanimate" in _source.system` and therefore matched **nothing, ever** — it
 * ran to completion, logged nothing, and set its marker, while the key it was
 * looking for sat in the database untouched. Nobody could see it, because the
 * probe that covered it read `_source` too and read the same pruned object. It
 * only surfaced once the migration probe started planting state through the raw
 * socket and reading the raw server record back. A selection is only as good as
 * the view it selects through; this one has no selection to be wrong.
 *
 * Blind is affordable because of what `{diff: false}` does, measured against
 * 14.365 rather than assumed:
 *
 *   - It skips the empty-diff `continue` in `client/data/client-backend.mjs:262`,
 *     so the key is TRANSMITTED even though the client can see no change. A
 *     value diverged in memory (updateSource) and then written this way lands on
 *     the server and survives a reload — which is precisely this migration's
 *     shape, and it was confirmed that way before this was written.
 *   - The server still answers with a real diff, so a document that already held
 *     the same role is echoed back as `{_id}` alone: no write, no `modifiedTime`
 *     bump. Re-stamping every npc costs nothing on the ones that did not need it.
 *
 * Only `role`. `forHire` is deliberately NOT written: its schema initial is
 * `true`, which is exactly what the shim gives a converted hireling, so storing
 * it would touch every npc, mount, transport, container and monster in the world
 * to record a value they already read. The one case that needs it stored — a
 * Warden unticking the box — writes itself through the sheet. A retired
 * `inanimate` is likewise left where it lies: with `role` now stored beside it,
 * `migrateData`'s guard never looks at it again, so it is inert.
 *
 * Gated on a marker, not on state — role is a pick-list, so any state test would
 * re-stamp whatever the Warden changed away from (untick, reload, it is back).
 * The marker is set even when nothing matched, and only after the writes land:
 * a throw leaves it unset so a failed migration is retried rather than recorded
 * as done.
 *
 * World actors only, like every sibling phase. An unlinked token's delta stores
 * DIFFERENCES from its base actor, so flipping the base is enough — no
 * scene-token walk (see the spellscroll migration above for the shape that DOES
 * need one). Compendium documents are read through the same shim.
 */
const migrateNpcRoles = async () => {
  if (game.settings.get(SETTINGS_NS, "roles-restamped")) return;
  const updates = game.actors
    .filter((a) => ["npc", "hireling"].includes(a.type))
    .map((a) => ({ _id: a.id, "system.role": a.system.role }));
  if (updates.length) {
    await Actor.updateDocuments(updates, { diff: false });   // one batch, so it can't half-finish
    console.log(`Air Bladder | stamped role on ${updates.length} npc(s)`);
  }
  await game.settings.set(SETTINGS_NS, "roles-restamped", true);
};

/**
 * The NPC/Hireling split (2026-08-20): every person stored as `role: "npc"`
 * becomes `role: "hireling"`, because that is what `npc` MEANT until this
 * release — a Career, a For Hire box and a Day Rate — and the key is being
 * reused for the new NPC role, which has none of those.
 *
 * User ruling: EVERY one of them, not a split on `forHire`. The 2026-08-01
 * collapse demoted the hireling role to that boolean precisely so the
 * distinction survived, so `forHire ? hireling : npc` was available and was
 * deliberately not taken — a person made BEFORE that date had `forHire`
 * deleted by the 2026-07-31 migration and reads the schema initial `true`, so
 * the signal is exact only for the last three weeks of documents. Converting
 * everything means nothing on any sheet disappears and no Warden is handed an
 * NPC they did not ask for; they re-role the handful that should be.
 *
 * THIS ONE SELECTS, AND ITS SIBLINGS CANNOT. `migrateNpcRoles` and
 * `migrateMountToCompanion` are blind restamps because `migrateData` rewrites
 * their source value at initialization, so a stored "hireling" or "mount" is
 * unobservable from a client and a filter on it matches nothing, ever. Nothing
 * rewrites a stored "npc", so `_source.system.role` reads it honestly here.
 *
 * And selecting is not a nicety, it is the whole safety property: after this
 * runs, a genuine NEW npc stores exactly the value this converts. A blind
 * restamp would turn every real NPC in the world into a hireling on the second
 * pass. The marker is what stops there being a second pass, and it is set only
 * after the world's writes land, so a failed run retries rather than recording
 * itself done. A world pack that fails retries on its own, recorded in
 * `hireling-split-pending`, and every retry is limited to documents created
 * before the first attempt began (review #34 finding 3).
 *
 * DELTAS NEED THEIR OWN WALK, for the same reason the selection works. Both
 * siblings argue that unlinked-token deltas need no pass "because they store
 * differences from a base this flips" — true only while `migrateData` does the
 * flipping. It does not here, so a delta that explicitly stores `role: "npc"`
 * would keep it and the token would come back a new-style NPC while its world
 * actor is a hireling.
 *
 * WORLD COMPENDIA TOO. A Warden's own NPC pack is not in `game.actors`, and an
 * unswept one imports as the new NPC role for the rest of the world's life —
 * with the day rate still stored and no longer shown. Only world-scoped packs:
 * the system's own ship no `role: "npc"` document at all (205 monster, 11
 * companion, 4 transport, 2 container — checked), and a module's pack is not
 * ours to write.
 */
const migrateHirelingSplit = async () => {
  const done = game.settings.get(SETTINGS_NS, "hireling-split");
  const pending = foundry.utils.deepClone(game.settings.get(SETTINGS_NS, "hireling-split-pending") ?? {});
  if (done && !pending.packs?.length) return;

  // THE FIRST ATTEMPT'S START, in the server's clock, kept until the split is
  // wholly done (review #34 finding 3). A retry used to re-run every selection
  // from the top. Since the split, a genuine NPC stores exactly the
  // `role: "npc"` it selects on, so an NPC the Warden made between a failed
  // first attempt and the retry was converted into a hireling. Every selection
  // below asks `createdBefore` too, so a retry reaches only what existed when
  // the split first ran. A document with no stamp (packed before Foundry kept
  // one) counts as old.
  //
  // THE LIMIT, STATED (review #34 finding 234, ruled 2026-11-01). Only THIS
  // code writes `started`. A world whose split had been failing under
  // 0.1.18–0.1.25 holds the marker false and no start at all (the setting did
  // not exist), so its first load of this code records THAT load as the
  // start, and every NPC the Warden made since the old first attempt is
  // converted into a hireling, once. Nothing the world holds dates that
  // attempt reliably — an existing hireling, the 0.1.18 date and the NPC-only
  // fields each misjudge some world — so it is said here rather than guessed,
  // and dev:role-migration pins it. A world whose split succeeded, or whose
  // first attempt is made by this code, is not reached by it.
  //
  // ON THE CLOCK THAT STAMPED THE DOCUMENTS. This read `game.time.serverTime`,
  // which despite its name is the server's UPTIME in ms (the server's
  // `Activity#serverTime` is `Date.now()` minus the world's launch,
  // dist/components/activity.mjs), so beside an epoch `createdTime` it read as
  // the first hour of 1970: no stamped document was ever "created before", and
  // the split's first run converted nothing (finding 234's pin caught it; the
  // finding-3 legs plant their own start and never ran this line). Nor the
  // client's `Date.now()`, which is not the server's clock. The server's own
  // stamp of a write is: record an unfinished start, and take the Setting's
  // `_stats.modifiedTime`. A load that dies between the two writes leaves the
  // placeholder, which is not finite, so the next load re-takes it — and an
  // unchanged placeholder is no write at all, which keeps the dead load's
  // stamp: the first attempt's, as it should be.
  if (!Number.isFinite(pending.started)) {
    const marked = await game.settings.set(SETTINGS_NS, "hireling-split-pending",
      { ...pending, started: "unset" }, { document: true });
    const stamp = marked?._stats?.modifiedTime;
    pending.started = Number.isFinite(stamp) ? stamp : Date.now();
    await game.settings.set(SETTINGS_NS, "hireling-split-pending", pending);
  }
  const createdBefore = (doc) => {
    const t = doc?._source?._stats?.createdTime;
    return !Number.isFinite(t) || t <= pending.started;
  };
  let count = 0;

  // `_source`, never the prepared value: the prepared one has already been
  // through migrateData and the schema, and the question here is what the
  // DATABASE holds.
  const storedNpc = (doc) => doc?._source?.system?.role === "npc";

  if (!done) {
    const updates = game.actors
      .filter((a) => ["npc", "hireling"].includes(a.type) && storedNpc(a) && createdBefore(a))
      .map((a) => ({ _id: a.id, "system.role": "hireling" }));
    if (updates.length) {
      await Actor.updateDocuments(updates, { diff: false });   // one batch, so it can't half-finish
      count += updates.length;
    }

    // Unlinked tokens: writing through the synthetic `token.actor` updates the
    // delta. Linked tokens ARE the world actor already handled above. A delta
    // carries no creation stamp of its own, so it is read through its BASE
    // actor's.
    for (const scene of game.scenes) {
      for (const token of scene.tokens) {
        if (token.actorLink || !token.actor) continue;
        if (!storedNpc(token.delta) || !createdBefore(token.baseActor)) continue;
        await token.actor.update({ "system.role": "hireling" }, { diff: false });
        count += 1;
      }
    }

    // THE MARKER, as soon as the world's own documents land (review #34
    // finding 3). It used to wait for every pack too, so one pack that failed
    // re-ran the WORLD selection on every later load. What is left after this
    // line is per pack, and retries per pack.
    await game.settings.set(SETTINGS_NS, "hireling-split", true);
  }

  // World compendia. Unlocked around the write and locked back exactly as it
  // was found — a Warden who keeps their NPC pack locked must not discover it
  // unlocked afterwards. ONE batched write per pack (review #17), the same
  // rule the world-actor batch above follows: the per-document loop this
  // replaces was a server round trip per NPC and could throw midway, leaving
  // a pack half-converted. Each pack still fails independently — one bad pack
  // must not cost the others their conversion. On a retry only the packs
  // that failed are visited.
  const retryOnly = done ? new Set(pending.packs) : null;
  const failed = [];
  for (const pack of game.packs) {
    if (pack.metadata.packageType !== "world" || pack.metadata.type !== "Actor") continue;
    if (retryOnly && !retryOnly.has(pack.collection)) continue;
    try {
      const docs = await pack.getDocuments();
      const stale = docs.filter((d) => ["npc", "hireling"].includes(d.type) && storedNpc(d) && createdBefore(d));
      if (!stale.length) continue;
      const wasLocked = pack.locked;
      try {
        if (wasLocked) await pack.configure({ locked: false });
        await getDocumentClass("Actor").updateDocuments(
          stale.map((d) => ({ _id: d.id, "system.role": "hireling" })),
          { pack: pack.collection, diff: false });
        count += stale.length;
      } finally {
        if (wasLocked) await pack.configure({ locked: true });
      }
    } catch (err) {
      failed.push(pack.collection);
      console.warn(`Air Bladder | could not split roles in world pack "${pack.metadata.label}":`, err);
    }
  }

  if (count) console.log(`Air Bladder | npc -> hireling on ${count} document(s)`);
  // A failed pack is recorded BY ID, with the start it is still judged
  // against, and retried alone on the next GM load. A pack deleted in the
  // meantime simply is not found again, and drops off the list.
  if (failed.length) {
    console.warn(`Air Bladder | hireling split incomplete in ${failed.length} world pack(s) — they retry on the next GM load`);
    await game.settings.set(SETTINGS_NS, "hireling-split-pending", { ...pending, packs: failed });
    return;
  }
  await game.settings.set(SETTINGS_NS, "hireling-split-pending", {});
};

/**
 * Restamp `role: "mount"` as `"companion"` (2026-08-08 — the role evolved; see
 * NPC_ROLES). The hireling retirement's exact machinery, reused rather than
 * rewritten: reading an actor routes the stored value through `migrateData`
 * (which already answers "companion"), so writing the READ value back with
 * `diff: false` is the whole restamp, and unlinked-token deltas need no walk
 * because they store differences from a base this flips.
 *
 * BLIND, like its sibling above, and the reason bears repeating because the
 * first draft of this function got it wrong: a stored "mount" is UNOBSERVABLE
 * from a client — migrateData rewrites the source object at initialization, so
 * `_source.system.role` already reads "companion" on every document the
 * database still holds as "mount". A filter on the stored value matches
 * nothing, ever, and the migration it guards stamps nothing while reporting
 * itself done. So: every npc, no test.
 *
 * Its own marker, not `roles-restamped` — that one is long true in every
 * existing world. Set even when nothing matched, and only after the writes
 * land, so a failed run retries instead of recording itself done.
 */
const migrateMountToCompanion = async () => {
  if (game.settings.get(SETTINGS_NS, "companion-restamped")) return;
  const updates = game.actors
    .filter((a) => ["npc", "hireling"].includes(a.type))
    .map((a) => ({ _id: a.id, "system.role": a.system.role }));
  if (updates.length) {
    await Actor.updateDocuments(updates, { diff: false });
    console.log(`Air Bladder | role restamped on ${updates.length} npc(s) (mount -> companion)`);
  }
  await game.settings.set(SETTINGS_NS, "companion-restamped", true);
};

/**
 * Give every Grimoire an identity and every bound page its book's name
 * (issue #17, fsmalecho 2026-08-16).
 *
 * Before this, `bound` was a boolean and nothing recorded WHICH book a page was
 * in. That is the whole question on a character — the one-book wall means there
 * is only one answer — and unanswerable on a pile, so dragging one of two books
 * out of a crate took every page in it. The code now matches pages to books by
 * `boundTo`/`grimoireKey`; this stamps what already exists.
 *
 * Two cases, and the split is the point:
 *
 *   - **One book on the actor** — every unkeyed page is that book's, by
 *     construction. That is the whole of a character (the one-book wall) and
 *     of most piles, and no ordering is consulted: a page transmuted from a
 *     scroll the character already carried can sit anywhere in the inventory.
 *   - **Two or more** — the data does not say, so NOTHING is matched and the
 *     actor is named in the log. A first draft assigned each page to the
 *     nearest preceding book in the actor's item order, reasoning that the only
 *     route that puts pages on a multi-book actor is the travel bundle, which
 *     creates the book and then its pages. `dev:grimoire` refuted it flat:
 *     an embedded collection does NOT come back in creation order after a
 *     reload (a page planted first came back between two planted later), so the
 *     rule filed pages under whichever book the read order happened to reach —
 *     a guess wearing the clothes of evidence, and permanent once written.
 *     Left alone, those pages stay put when a book moves, which a Warden can
 *     see and undo.
 *
 * World items and unlinked-token deltas are covered too — a Grimoire in the
 * Items directory gets its key here rather than at first use.
 *
 * Marker-gated (`grimoire-keys-stamped`), set only after the writes land so a
 * failed run retries rather than recording itself done.
 */
const migrateGrimoirePages = async () => {
  if (game.settings.get(SETTINGS_NS, "grimoire-keys-stamped")) return;
  let books = 0;
  let pages = 0;
  const unresolved = [];

  /** @param {Document|null} parent  the owning Actor, or null for world items */
  const stamp = async (parent, items) => {
    const updates = [];
    const shelf = items.filter((i) => i.type === "item" && i.system?.grimoire);
    if (!shelf.length) return;
    // Key the books first: a page's assignment below reads the key back off the
    // pending update, not off the document, which has not been written yet.
    const keyOf = new Map();
    for (const b of shelf) {
      const key = b.system.grimoireKey || foundry.utils.randomID();
      keyOf.set(b.id, key);
      if (!b.system.grimoireKey) {
        updates.push({ _id: b.id, "system.grimoireKey": key });
        books++;
      }
    }
    // Pages are matched to books only INSIDE AN INVENTORY, and only where the
    // inventory holds ONE book. The Items directory is not an inventory: a
    // loose book and a loose page sitting in the sidebar are not a library, so
    // "there is only one book here" says nothing about them. World books still
    // get their key above — that half is unconditional.
    const sole = parent && shelf.length === 1 ? keyOf.get(shelf[0].id) : null;
    const loose = parent
      ? items.filter((i) => i.type === "spellbook" && i.system.bound && !i.system.boundTo)
      : [];
    for (const i of loose) {
      if (!sole) continue;
      updates.push({ _id: i.id, "system.boundTo": sole });
      pages++;
    }
    if (!sole && loose.length) unresolved.push(`${parent.name} (${loose.length})`);
    if (!updates.length) return;
    // abNoStatusCard: a migration must not greet the Warden with a change-log
    // card per book it touched (the spellscroll migration's precedent).
    if (parent) await parent.updateEmbeddedDocuments("Item", updates, { abNoStatusCard: true });
    else await getDocumentClass("Item").updateDocuments(updates, { abNoStatusCard: true });
  };

  await stamp(null, [...game.items]);
  for (const actor of game.actors) await stamp(actor, [...actor.items]);
  // An unlinked token carries its own item copies in its delta; the world
  // actor's inventory says nothing about them. Linked tokens ARE the world
  // actor already handled above.
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink || !token.actor) continue;
      await stamp(token.actor, [...token.actor.items]);
    }
  }

  if (books || pages) {
    console.log(`Air Bladder | grimoire keys: ${books} book(s) stamped, ${pages} page(s) matched to theirs`);
  }
  if (unresolved.length) {
    console.warn(`Air Bladder | bound pages sitting with SEVERAL Grimoires, where nothing in the`
      + ` data says which book each belongs to: ${unresolved.join(", ")}. They are left as they`
      + ` are — they stay put when a book moves, rather than travelling with the wrong one. Move`
      + ` the books out one at a time: the last book on the shelf takes what is left.`);
  }
  await game.settings.set(SETTINGS_NS, "grimoire-keys-stamped", true);
};

/**
 * The world-compendium leg of a one-off item stamp (review #35), and the last
 * leg of `stampItemsEverywhere`. `pick` turns a list of items into the updates
 * they need ([] when none). A WORLD Item pack's documents are written in one
 * batch; a world Actor pack's actors have their embedded items written. System
 * packs are left alone: shipped content is replaced on update and is not the
 * world's to rewrite. A locked pack is unlocked for the write and locked again
 * (compendium.js `withUnlockedPack`); a pack that fails is skipped with a
 * console warning, so one bad pack does not cost the others theirs.
 * @param {(items: Item[]) => Object[]} pick
 * @param {String} label   for the warning
 * @returns {Promise<Number>} how many items were written
 */
const stampWorldPacks = async (pick, label) => {
  let count = 0;
  for (const pack of game.packs) {
    const type = pack.metadata.type;
    if (pack.metadata.packageType !== "world" || (type !== "Item" && type !== "Actor")) continue;
    try {
      const docs = await pack.getDocuments();
      const writes = type === "Item"
        ? [{ parent: null, updates: pick(docs) }]
        : docs.map((a) => ({ parent: a, updates: pick([...a.items]) }));
      const todo = writes.filter((w) => w.updates.length);
      if (!todo.length) continue;
      await withUnlockedPack(pack, async () => {
        for (const { parent, updates } of todo) {
          if (parent) await parent.updateEmbeddedDocuments("Item", updates, { abNoStatusCard: true });
          else await getDocumentClass("Item").updateDocuments(updates, { pack: pack.collection, abNoStatusCard: true });
          count += updates.length;
        }
      });
    } catch (err) {
      console.warn(`Air Bladder | ${label}: could not stamp world pack "${pack.metadata.label}":`, err);
    }
  }
  return count;
};

/**
 * A one-off item stamp over world items, every world actor's items, each
 * unlinked token's own items (its delta; a linked token IS the world actor,
 * and a token with no actor is skipped), then the world Item and Actor
 * compendiums (`stampWorldPacks`). World Scene and Adventure compendiums
 * aren't visited, so an item on a token or in a bundle there isn't stamped.
 * `pick` turns a list of items into the
 * updates they need ([] when none). Nothing outside the packs is caught, so a
 * write that fails there stops the walk and the caller never sets its marker.
 *
 * migrateShieldFlags and migrateGnarledStaff share it. Their walks were the
 * same to the character, and each keeps its own marker, test and log line.
 * @param {(items: Item[]) => Object[]} pick
 * @param {String} label   for stampWorldPacks' warning
 * @returns {Promise<Number>} how many items were written
 */
const stampItemsEverywhere = async (pick, label) => {
  let count = 0;
  /** @param {Document|null} parent  the owning Actor, or null for world items */
  const stamp = async (parent, items) => {
    const updates = pick(items);
    if (!updates.length) return;
    // abNoStatusCard: a migration must not post a change-log card per item.
    if (parent) await parent.updateEmbeddedDocuments("Item", updates, { abNoStatusCard: true });
    else await getDocumentClass("Item").updateDocuments(updates, { abNoStatusCard: true });
    count += updates.length;
  };

  await stamp(null, [...game.items]);
  for (const actor of game.actors) await stamp(actor, [...actor.items]);
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink || !token.actor) continue;
      await stamp(token.actor, [...token.actor.items]);
    }
  }
  count += await stampWorldPacks(pick, label);
  return count;
};

/**
 * Tick `system.shield` on existing copies of the shipped shields (2026-11-20,
 * the "Hold shield" switch; the user's pick: "matched once by name").
 *
 * A copy made before the field existed stores nothing, so it reads false and
 * the character holding it would get no switch. Two signals mark a copy, and
 * either is enough: its stored ENGLISH name is exactly one of the three
 * shipped names (stored names are English; the content overlay is display-
 * only), or its `_stats.compendiumSource` is one of the three pack documents
 * — which also catches a copy the Warden has renamed. Exact names, never a
 * substring: "Shield Spikes" is not a shield. Armor type only, so the GLOG
 * "Shield" spellbook is never touched.
 *
 * World items, every actor's items, unlinked-token deltas and WORLD
 * compendiums, by `stampItemsEverywhere` (the compendiums since review #35: a
 * copy kept in a Warden's own pack was missed, then the marker closed for
 * good). Marker-gated (`shield-flag-stamped`), set only after the writes land,
 * so a shield a Warden unticks afterwards stays unticked.
 *
 * EXPORTED for dev:shield, which runs it in-page with its marker shadowed.
 */
const SHIPPED_SHIELD_NAMES = new Set(["Shield", "Hacked Shield", "Steadymade Buckler"]);
const SHIPPED_SHIELD_SOURCES = new Set([
  "Compendium.air-bladder.armor.Item.7r2YpGYPQI2SarO3",
  "Compendium.air-bladder.background-items.Item.CBziqgsnPhtbysXq",
  "Compendium.air-bladder.background-items.Item.3QHTT61bXqb2dAeB",
]);
export const migrateShieldFlags = async () => {
  if (game.settings.get(SETTINGS_NS, "shield-flag-stamped")) return;
  const isShippedShield = (i) => i.type === "armor" && i._source.system?.shield !== true
    && (SHIPPED_SHIELD_NAMES.has(i._source.name) || SHIPPED_SHIELD_SOURCES.has(i._stats?.compendiumSource));

  const pick = (items) => items.filter(isShippedShield).map((i) => ({ _id: i.id, "system.shield": true }));
  const count = await stampItemsEverywhere(pick, "shield flags");
  if (count) console.log(`Air Bladder | shield flags: ${count} shield(s) ticked`);
  await game.settings.set(SETTINGS_NS, "shield-flag-stamped", true);
};

/**
 * Unbulk the Gnarled Staff ONCE (2026-11-20, the weapon data review, user
 * ask). Foundling grants "a Gnarled Staff (d8)" with no "bulky", but the pack
 * shipped it Bulky; the pack is corrected, and this fixes the copies already
 * made from it. migrateShieldFlags' shape: a copy is a WEAPON whose stored
 * English name is exactly "Gnarled Staff", or whose `_stats.compendiumSource`
 * is the pack's staff (a renamed copy); world items, every actor's items,
 * unlinked-token deltas and world compendiums (review #35), by the same walk,
 * `stampItemsEverywhere`. Marker-gated (`gnarled-staff-unbulked`), set after
 * the writes land, so a staff a Warden ticks Bulky again stays Bulky.
 *
 * EXPORTED for dev:shield, which runs it in-page with its marker shadowed —
 * never a real marker write. Importing migrations.js from the page returns
 * this already-loaded module; it does not run it again.
 */
const GNARLED_STAFF_SOURCE = "Compendium.air-bladder.background-items.Item.TSn8DasTWv7D9gWy";
export const migrateGnarledStaff = async () => {
  if (game.settings.get(SETTINGS_NS, "gnarled-staff-unbulked")) return;
  const isBulkyStaff = (i) => i.type === "weapon" && i._source.system?.bulky === true
    && (i._source.name === "Gnarled Staff" || i._stats?.compendiumSource === GNARLED_STAFF_SOURCE);

  const pick = (items) => items.filter(isBulkyStaff).map((i) => ({ _id: i.id, "system.bulky": false }));
  const count = await stampItemsEverywhere(pick, "Gnarled Staff");
  if (count) console.log(`Air Bladder | Gnarled Staff: ${count} copy(ies) no longer Bulky`);
  await game.settings.set(SETTINGS_NS, "gnarled-staff-unbulked", true);
};

/**
 * Take the grant bullets back off every character that has them (user ruling
 * 2026-08-16: "I want this gone").
 *
 * Generation used to write one line onto a character's Background & Notes for
 * each thing a background, question or bond granted them — "Companion: Raven
 * [Question] — A Raven Familiar…" — and keep a LEDGER of exactly what it wrote
 * in `flags.air-bladder.grantNotes` so a deleted beast could take its own line
 * away again. The feature is gone; the granted Actors are NOT, and are not
 * touched here.
 *
 * The ledger is what makes the removal safe, and it is the only reason this can
 * be done at all. `notes` is an htmlField the PLAYER owns, so nothing here
 * recomputes what an earlier version of the code would have written and matches
 * on that — it deletes the exact string the ledger recorded. A player who has
 * since edited a line by hand simply keeps it, which is the right way round for
 * a field that is theirs.
 *
 * NO MARKER SETTING, unlike every migration above, and the difference is real:
 * those undo states a Warden can put BACK (a role, an ownership default), so a
 * state test would re-answer the question on every load. This one selects on the
 * flag, and once the flag is gone nothing in the system writes another — the
 * state cannot recur, so a state test is exact and free.
 *
 * WHICH IS ONLY TRUE IF THE MISS OUTLIVES THE FLAG (review #15). The first
 * version pushed the notes AND the flag deletion unconditionally, so a record
 * whose string did not match lost its bullet's only description in the same
 * write that failed to use it — leaving a bullet nothing could ever find again,
 * no marker to clear, no flag to select on, and a console line reporting
 * success. The accepted case above and the unrecoverable case were the same
 * case. So a record that missed is KEPT, and whatever is left over is NAMED —
 * the shape `migrateGrimoirePages` already uses for what it cannot resolve.
 *
 * KEEPING IT IN `grantNotes` HAD NO TERMINAL STATE (review #16). That fix left
 * the record where this migration SELECTS, and skipped the write entirely when
 * nothing matched — so a total miss met the identical state on the next load
 * and warned again, and again, for the life of the world. The warning's own
 * advice could not stop it either: deleting the line by hand is precisely what
 * makes a match impossible, which is the condition that keeps it coming.
 *
 * So the two jobs are split across two flags. `grantNotes` is what this selects
 * on and it ALWAYS goes, on the single load that reads it; the records that
 * missed move to `grantNotesUnmatched`, which nothing selects on and nothing
 * ever writes again. The description stays where a person can read it, the
 * state cannot recur, and the warning is said once. The notes field itself is
 * still touched only when a bullet actually left it, so an actor nothing
 * matched on is still byte-identical afterwards.
 */

/**
 * Strip the recorded bullets from one actor's notes.
 * @param {CairnActor} actor
 * @returns {{notes: string, unmatched: object[], removed: number}|null}
 *   null only when this actor carries no ledger at all. Anything else is
 *   written exactly once, including the actor NOTHING matched on: that one is
 *   both the most in need of naming and the one that used to be skipped, which
 *   is what left the warning with no way to ever stop.
 */
const grantNoteRemoval = (actor) => {
  const ledger = actor.getFlag("air-bladder", "grantNotes");
  if (!Array.isArray(ledger) || !ledger.length) return null;
  const before = String(actor.system.notes ?? "");
  let notes = before;
  const unmatched = [];
  let removed = 0;
  for (const rec of ledger) {
    const body = String(rec?.html ?? "").trim();
    // A record with no html describes no bullet, so there is nothing to miss:
    // it is dropped rather than kept as permanent unfinished business.
    if (!body) continue;
    const bullet = `<li>${body}</li>`;
    if (!notes.includes(bullet)) { unmatched.push(rec); continue; }
    notes = notes.split(bullet).join("");
    removed += 1;
  }
  // A list left holding nothing goes with its last bullet; a list still
  // holding the player's own items stays exactly as they left it.
  notes = notes.split("<ul></ul>").join("").trim();
  return { notes, unmatched, removed };
};

/** The change to write for one removal. The ledger flag always goes with it. */
const grantNoteUpdate = ({ notes, unmatched, removed }) => ({
  // The notes are the PLAYER'S field. Touch them only when a bullet actually
  // left, so an actor nothing matched on comes through byte-identical rather
  // than merely unchanged-looking — the trim above would otherwise rewrite it.
  ...(removed ? { "system.notes": notes } : {}),
  // ForcedDeletion, not the legacy `-=key: null` spelling: the shipped client
  // marks that `@deprecated since v14 until v16` (common/data/fields.mjs), and
  // under this repo's own FAILURE trip-wire the warning THROWS — swallowed by
  // `phase`, so the migration would silently do nothing, forever, with no
  // marker to say it had tried. connections.js writes it this way already.
  //
  // UNCONDITIONAL, and the second flag is why that is safe now: the ledger is
  // the selector, so leaving it behind is what made a miss permanent business.
  "flags.air-bladder.grantNotes": new foundry.data.operators.ForcedDeletion(),
  // What missed, kept where nothing selects on it. Read by no code, ever — it
  // exists so the bullet on the sheet still has a description somewhere.
  ...(unmatched.length ? { "flags.air-bladder.grantNotesUnmatched": unmatched } : {}),
});

const removeGrantNotes = async () => {
  const updates = [];
  const leftovers = [];
  let removed = 0;

  // UNLINKED TOKENS FIRST, and the order is the whole of this pass. An unlinked
  // token keeps its own copy of the actor in its delta, and the world actor says
  // nothing about it — the same reason migrateGrimoirePages walks the scenes.
  // But a delta is a SPARSE overlay merged onto the base actor
  // (`common/documents/actor-delta.mjs`, applyDelta -> mergeObject over a plain
  // ObjectField), so a token that diverged only in its notes still reads its
  // LEDGER off the world actor. Clear the world actors first and that ledger is
  // gone before this loop looks: the synthetic actor reports no flag, the walk
  // skips it, and the bullet this walk exists for stays on the token for good.
  // Reversed, the flag is still there to select on and the batch below cleans
  // the base a beat later. These cannot ride that batch either way — a token
  // actor is addressed through its own document, not by `_id` in game.actors.
  let tokenActors = 0;
  for (const scene of game.scenes) {
    for (const token of scene.tokens) {
      if (token.actorLink) continue;
      // Only a delta carrying its OWN notes needs this. A token that inherits
      // them is already covered by the batch below, and writing it here would
      // MINT an override that did not exist — pinning that token's notes away
      // from the actor they still follow, to say a thing the base actor is
      // about to say anyway.
      //
      // Asked of the token's RAW source first, before `token.actor` or
      // `token.delta` is read (review #36): either read BUILDS the token's
      // ActorDelta and synthetic Actor, which core leaves unbuilt until needed,
      // and this pass has no marker — it was building one per unlinked token in
      // the world on every Warden load to throw nearly all of them away here.
      if (token._source.delta?.system?.notes === undefined) continue;
      if (!token.actor) continue;
      if (token.delta?._source?.system?.notes === undefined) continue;
      const r = grantNoteRemoval(token.actor);
      if (!r) continue;
      removed += r.removed;
      if (r.unmatched.length) {
        leftovers.push(`${token.name} on ${scene.name} (${r.unmatched.length})`);
      }
      await token.actor.update(grantNoteUpdate(r), { abNoStatusCard: true });
      tokenActors += 1;
    }
  }

  for (const actor of game.actors) {
    const r = grantNoteRemoval(actor);
    if (!r) continue;
    removed += r.removed;
    if (r.unmatched.length) leftovers.push(`${actor.name} (${r.unmatched.length})`);
    updates.push({ _id: actor.id, ...grantNoteUpdate(r) });
  }
  if (updates.length) {
    // abNoStatusCard: a migration must not greet the Warden with a change-log
    // card per character it touched.
    await Actor.implementation.updateDocuments(updates, { abNoStatusCard: true });
  }

  const touched = updates.length + tokenActors;
  if (touched) {
    console.log(`Air Bladder | removed ${removed} grant note(s) from ${touched} character(s)`);
  }
  // NAMED, never a bare count: the bullet is still on the sheet and this is the
  // only way anyone finds out. Said ONCE — the ledger it selects on has just
  // gone, so there is no load after this one that can say it again.
  if (leftovers.length) {
    console.warn(`Air Bladder | grant notes whose recorded line no longer matches what is on the `
      + `sheet, left exactly as they are: ${leftovers.join(", ")}. A line edited by hand is the `
      + `player's now — delete it on the sheet if it is not wanted. What generation originally `
      + `wrote is kept on each of them under flags.air-bladder.grantNotesUnmatched, because this `
      + `is the last time anything reports it.`);
  }
};

/**
 * Flatten the connection graph and normalize connection-driven ownership —
 * Phase B of the 2026-08-01 redesign, running after the role re-stamp above.
 *
 * The FLAT rule ("every `connectedTo` points at a character") shipped with
 * the code the day before this migration; the data a world accumulated under
 * Round 2 can still say PC → hireling → sack. For each npc/hireling-typed
 * world actor with a link, walk UP from its immediate keeper with a seen-set:
 *
 *   - immediate keeper is a character           → already flat, keep it;
 *   - the chain ROOTS in a character            → re-point at that root — the
 *     sack a hireling carried belongs to the hireling's PC, which is what the
 *     table always meant by it;
 *   - npc root / dangling uuid / cycle          → clear the link and stamp
 *     `formerlyBelongedTo` with the immediate keeper's name when it still
 *     resolves — the same labelled-loot-pile shape every other break leaves.
 *
 * Ownership rides the same batch, because the shape needs the FINAL keeper
 * and only the flatten knows it (the reason this is ONE phase, ONE marker):
 * a connected non-monster takes the connected shape from its final keeper; an
 * unconnected non-monster whose STORED default is NONE is raised to LIMITED —
 * and never lowered from anything else, because a default the Warden raised
 * is a grant, and fighting the Warden's grants is exactly what the
 * transitions-only rule forbids. Monsters are untouched throughout.
 *
 * The CAP is deliberately NOT enforced here: a PC may come out of the flatten
 * keeping more than maxConnections(). The cap gates NEW connections only —
 * a migration never destroys data.
 *
 * World actors only, one batched update, marker set only after success, like
 * every sibling phase. Unlinked-token deltas inherit from their base actor;
 * no scene-token walk (see migrateNpcRoles' docblock for why not).
 */
const flattenConnections = async () => {
  if (game.settings.get(SETTINGS_NS, "connections-migrated")) return;
  const L = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  const ops = foundry.data.operators;
  const updates = [];
  for (const a of game.actors) {
    if (!["npc", "hireling"].includes(a.type)) continue;
    const u = { _id: a.id };
    let keeper = null;
    const link = a.system.connectedTo || "";
    if (link) {
      const immediate = worldActorByUuid(link);
      // Walk up until a character, a chain end, or a repeat. The seen-set is
      // what keeps a pre-existing A→B→A corruption from hanging the phase.
      let cur = immediate;
      const seen = new Set();
      while (cur && cur.type !== "character") {
        if (seen.has(cur.uuid)) { cur = null; break; }   // cycle → treat as rootless
        seen.add(cur.uuid);
        const up = cur.system?.connectedTo || "";
        cur = worldActorByUuid(up);
      }
      if (immediate?.type === "character") {
        keeper = immediate;
      } else if (cur?.type === "character") {
        keeper = cur;
        u["system.connectedTo"] = cur.uuid;
      } else {
        u["system.connectedTo"] = "";
        // The stored formerlyBelongedTo survives when the immediate keeper is
        // gone — a dangling uuid preserves nothing worth overwriting it with.
        if (immediate) u["system.formerlyBelongedTo"] = immediate.name;
      }
    }
    if (a.system.role !== "monster") {
      if (keeper) {
        u.ownership = ops.ForcedReplacement.create(connectedOwnershipShape(keeper));
      } else if ((a._source.ownership?.default ?? 0) === L.NONE) {
        u["ownership.default"] = L.LIMITED;
      }
    }
    if (Object.keys(u).length > 1) updates.push(u);
  }
  if (updates.length) {
    await Actor.updateDocuments(updates);                 // one batch, so it can't half-finish
    console.log(`Air Bladder | flattened/ownership-normalized ${updates.length} connected actor(s)`);
  }
  await game.settings.set(SETTINGS_NS, "connections-migrated", true);
};
