/**
 * Portraits and token art: the four shipped gallery manifests, the Warden's
 * custom portrait folder (its scan, its reserved category folders and the pool
 * each category draws from), and the picks that generation and the portrait
 * die make from all of them.
 *
 * This was the "Portrait / token art" section of character-generator.js until
 * 2026-12-15, and it moved here word for word, except that the four manifest
 * getters now share one fetch-and-cache helper, `lazyJson`. The art picker
 * needs nothing else from the generator, and importing the generator to get
 * this put the picker above the whole of generation in the import graph.
 * character-generator.js still re-exports every name here, so
 * game.cairn.characterGenerator and every file that imports these from there
 * see what they always did.
 *
 * Its only imports are settings.js and data-models.js. settings.js calls two of
 * its functions through import() rather than a static import, because this
 * file imports SETTINGS_NS from settings.js.
 */

import { SETTINGS_NS } from "./settings.js";
import { PERSON_ROLES, NPC_ACTOR_TYPES } from "./data-models.js";

/* -------------------------------------------------------------------------- */
/*  Portrait / token art                                                       */
/* -------------------------------------------------------------------------- */

/**
 * A getter for one of the JSON manifests that ship in module/. The first call
 * fetches it and keeps what comes back, and later calls get that same object
 * (a file that parses to `null` counts as not fetched yet). When the fetch
 * fails (an error status, a network error, JSON that won't parse) it keeps
 * what `emptyFactory` builds instead, so a missing manifest is asked for once
 * per page load, not on every call. It keeps the answer, not the request:
 * calls made while the first fetch is still out fetch too, each gets what its
 * own fetch brought back, and whichever finishes last is the one kept. Each of
 * the four getters below did exactly this when it was written out by hand.
 * @param {String} url
 * @param {() => Object} emptyFactory  the empty shape a caller gets in place of a manifest
 * @returns {() => Promise<Object>}
 */
const lazyJson = (url, emptyFactory) => {
  let cached = null;
  return async () => {
    if (cached === null) {
      try {
        const resp = await fetch(url);
        cached = resp.ok ? await resp.json() : emptyFactory();
      } catch {
        cached = emptyFactory();
      }
    }
    return cached;
  };
};

// The manifest is a list of paired basenames that live in BOTH of its own
// `portraitDir` and `tokenDir` — art/jon-aspeheim/portraits and /tokens (see
// tools/import/portraits.mjs).
// Fetched lazily and cached so neither generation nor the gallery needs the
// FILES_BROWSE permission that listing a server folder would require -- both run
// player-side.

/** @returns {Promise<{portraitDir:String, tokenDir:String, names:String[]}>} */
export const getPortraitManifest = lazyJson("systems/air-bladder/module/portrait-manifest.json", () => ({ names: [] }));

// The Game-Icons gallery: 2,275 game-icons.net glyphs in 38 categories, browsed
// category-first in the portrait picker (see tools/import/game-icons.mjs). Same
// lazy-fetch-and-cache shape as the portraits above, and for the same reason —
// a player picking art cannot enumerate a server folder. Kept here rather than
// in icons.js because that file is deliberately Foundry-free so the Node
// importers can import it; a fetch would end that.

/** @returns {Promise<{iconDir:String, categories:{key:String, names:String[]}[]}>} */
export const getGameIconManifest = lazyJson("systems/air-bladder/module/game-icons-manifest.json", () => ({ categories: [] }));

// The Tlomdev gallery: tlomdev's CC BY-SA 4.0 token drawings, browsed by the
// artist's own category folders, plus Kettlewright's copies under
// "kettlewright-portraits" (see tools/import/tlomdev.mjs). Same
// lazy-fetch-and-cache shape as the two above, for the same reason.

/** @returns {Promise<{artDir:String, categories:{key:String, names:String[]}[]}>} */
export const getTlomdevManifest = lazyJson("systems/air-bladder/module/tlomdev-manifest.json", () => ({ categories: [] }));

// The Lydia Comer galleries: her art (CC BY-NC-SA 4.0; see
// lydia-comer/license.txt — the logo beside them stays all rights reserved).
// Same lazy-fetch-and-cache shape as the three above, for the same reason.
//
// Shaped unlike either of them: TWO PAIRED galleries under `sets` —
// `characters` (portraits/ + tokens/) and `monsters` (portraits-monsters/ +
// tokens-monsters/) — each a flat list of {portrait, token} the way Aspeheim's
// is, not category folders. Each drawing is a square plus the circle-cropped
// token made from it, matched by stem. `pairs` holds BOTH filenames rather
// than one shared name the way portrait-manifest.json does — a habit from when
// the halves carried different extensions (.jpg square, .png circle), kept now
// that both are .webp because the two halves live in different folders and
// nothing should quietly depend on their names agreeing.

/** @returns {Promise<{sets: Object<String, {portraitDir:String, tokenDir:String, pairs:{portrait:String, token:String}[]}>}>} */
export const getLydiaManifest = lazyJson("systems/air-bladder/module/lydia-manifest.json", () => ({ sets: {} }));

/** Full portrait paths for ONE Lydia set, in manifest order. */
const lydiaSetPortraits = (set) =>
  (set?.pairs ?? []).map((p) => `${set.portraitDir}/${p.portrait}`);

// --- Custom portraits (GM-curated, per-world local pool) --------------------
// A folder of the GM's own portraits, scanned into a world setting so players
// (who lack FILES_BROWSE) can still see and pick them. When non-empty it REPLACES
// the shipped art for auto-assignment; empty, everything falls back to the
// default pool (`defaultPortraitPool`: tlomdev's `humanoid` folder since
// 2026-08-18).
// Custom portraits have no paired token file, so each image doubles as its token.

const IMAGE_RE = /\.(?:webp|png|jpe?g|gif|svg|avif|bmp)$/i;

// How far the custom-portrait scan walks, and how many folders it will visit.
// Both exist because the scan is one server request per folder, run on the
// Warden's client while they wait, and the setting is a free-text path — point
// it at the data root by mistake and an uncapped walk would crawl the whole
// install. Six levels is deeper than anyone files portraits; 200 folders is far
// above a portrait collection and far below a Foundry data directory. Hitting
// either is warned about rather than passed over in silence, because a short
// list looks exactly like a small collection. A level's folders are asked
// side by side, `SCAN_PARALLEL` at a time (review #34 finding 208): they do not
// depend on each other, and a cap keeps a wide level from landing 200
// requests on the server at once.
const MAX_SCAN_DEPTH = 6;
const MAX_SCAN_DIRS = 200;
const SCAN_PARALLEL = 8;

/**
 * The FilePicker implementation. Named in full, not resolved through a
 * v13/v14 chain: the target is v14 and nothing older, and the global
 * `FilePicker` such a chain ends on is a deprecation shim (client.mjs:213,
 * 230). The same three-way lookup stood in art-picker.js and went with this
 * one.
 */
const filePicker = () => foundry.applications.apps.FilePicker.implementation;

/** The configured custom-portrait folder (data-root-relative), or "" if blank. */
export const customPortraitFolder = () =>
  String(game.settings.get(SETTINGS_NS, "custom-portrait-folder") ?? "").trim();

/**
 * The cached custom portrait image paths. Written by a GM refresh, read by anyone
 * — so players need no FILES_BROWSE to use custom portraits. Always a string[].
 * @returns {String[]}
 */
export const getCustomPortraitPaths = () => {
  const list = game.settings.get(SETTINGS_NS, "custom-portrait-list");
  return Array.isArray(list) ? list.filter((s) => typeof s === "string" && s) : [];
};

/* --- Reserved category folders (issue #18, fsmalecho) ----------------------
 * A Warden can keep one custom folder per KIND of thing being made: a folder
 * named `pc`, `npc`, `monster` or `companion` at the TOP LEVEL of the custom
 * folder becomes that category's auto-assignment pool. Everything else is one
 * general pool, which is what a Warden using none of these names has always
 * had.
 *
 * Reserved by CONVENTION rather than by four more settings, deliberately: it
 * would be four more rows in the Character Generation submenu, a
 * second folder setting is a second folder to scan on every Warden's login
 * (the scan is one server request per directory, capped at 200), and the
 * picker already renders subfolders as tiles. Nothing here adds a register()
 * call, so the settings counts (docs/working-notes/settings.md) stand.
 *
 * THE GENERAL POOL EXCLUDES THE RESERVED FOLDERS, and that is a ruling rather
 * than an implementation detail. If it did not, a Warden who filed only
 * `monster/` would have every player character generated from monster art —
 * the reserved folder would have made things worse for the one category they
 * had bothered to sort.
 *
 * No cross-category fallback either: a Warden with only `pc/` filled gets the
 * shipped art on NPCs, not their PC art. "NPCs borrow PC art but monsters do
 * not" is a rule nobody can hold in their head.
 *
 * TOP LEVEL only, so `Kindred/monster` is an ordinary folder — but anything
 * NESTED inside a reserved one counts toward it, which keeps the "file them
 * however you like" promise inside each category.
 *
 * `character`/`characters` is deliberately NOT reserved. It is the likeliest
 * name for a folder a Warden already uses to mean ALL their portraits, and
 * capturing it would silently take their NPC art away.
 */
export const PORTRAIT_CATEGORIES = ["pc", "npc", "monster", "companion"];

const RESERVED_FOLDERS = new Map([
  ["pc", "pc"], ["pcs", "pc"],
  ["npc", "npc"], ["npcs", "npc"],
  ["monster", "monster"], ["monsters", "monster"],
  ["companion", "companion"], ["companions", "companion"],
]);

/**
 * The category a top-level folder name reserves, or null for an ordinary one.
 * Percent-decoded first: `browse` hands back web paths, so a folder arrives as
 * "OSR%20Fantasy". None of the reserved names contains a character that
 * encodes, but decoding is what keeps that true of the COMPARISON rather than
 * true by luck.
 *
 * EXPORTED so the art picker can label a reserved folder tile without keeping
 * a second copy of the alias list. A second copy of one list is this project's
 * most-repeated bug: CREATURE_CATEGORIES, the settings groups and the pack
 * count have each gone stale that way.
 * @param {String} segment
 * @returns {String|null}
 */
export const reservedPortraitCategory = (segment) => {
  let name = String(segment ?? "");
  try { name = decodeURIComponent(name); } catch { /* malformed escape: match as written */ }
  return RESERVED_FOLDERS.get(name.trim().toLowerCase()) ?? null;
};

/**
 * A folder root in the form the SERVER hands paths back in (review #34 finding
 * 97). Browse returns every file through `toClientPath` — percent-encoded per
 * segment by `foundry.utils.encodeURL`, unless already encoded
 * (dist/files/local.mjs) — so a root typed with a space or an accent ("My
 * Portraits", "Retratos/Niños") never prefixed its own files: every image fell
 * to LOOSE in the picker and to GENERAL here, and a reserved `monster/` folder's
 * faces went to the PC pool. Encoded the same way, core's own already-encoded
 * test included. "" for no root.
 * @param {string} root
 * @returns {string}  the prefix, with its trailing slash
 */
export const clientPathPrefix = (root) => {
  const trimmed = String(root ?? "").replace(/\/+$/, "");
  if (!trimmed) return "";
  let encoded;
  try {
    encoded = decodeURIComponent(trimmed) !== trimmed ? trimmed : foundry.utils.encodeURL(trimmed);
  } catch {
    encoded = foundry.utils.encodeURL(trimmed);
  }
  return `${encoded}/`;
};

/**
 * The flat cached list, bucketed into the four reserved categories plus
 * `general`. Derived on every call rather than cached: the list changes under
 * a Warden's Refresh and there is no invalidation hook worth owning for a walk
 * over a few hundred strings.
 *
 * A path that does not sit under the configured root falls to GENERAL — the
 * same rule `splitCustomPaths` states in art-picker.js: a path this cannot
 * classify must never become a path this hides.
 * @returns {Object<String, String[]>}
 */
const customBuckets = () => {
  const prefix = clientPathPrefix(customPortraitFolder());
  const buckets = { general: [] };
  for (const cat of PORTRAIT_CATEGORIES) buckets[cat] = [];
  for (const p of getCustomPortraitPaths()) {
    const rest = prefix && p.startsWith(prefix) ? p.slice(prefix.length) : null;
    const cut = rest === null ? -1 : rest.indexOf("/");
    const cat = cut > 0 ? reservedPortraitCategory(rest.slice(0, cut)) : null;
    buckets[cat ?? "general"].push(p);
  }
  return buckets;
};

/**
 * The categories that inherit the GENERAL pool when they have no reserved
 * folder of their own — and the two that do not.
 *
 * The general pool is historically a pool of PEOPLE: until this change the
 * custom folder fed exactly three things, all of them someone with a face
 * (a player character, an npc person, a Kettlewright import). So `pc` and
 * `npc` inheriting it IS the old behaviour, unchanged for every Warden who
 * never adopts a reserved name.
 *
 * `monster` and `companion` deliberately do NOT inherit it, and that is the
 * opposite of what it looks like. Both already have a category-appropriate
 * shipped fallback — game-icons creature glyphs for a monster, the pack
 * document's own art or a class icon for a beast — and handing them the
 * general pool instead would mean a Warden with an unsorted folder of
 * portraits woke up to every generated monster wearing a shopkeeper's face
 * and every granted mule wearing a woman's. Neither of them ever drew from
 * this pool before; opting in by naming a folder is how they start.
 */
const GENERAL_POOL_CATEGORIES = new Set(["pc", "npc"]);

/**
 * The custom images a category may draw from: its own reserved folder when
 * that holds anything, else the general pool for the two categories above,
 * else nothing. Empty means "no custom art for this category" and the caller
 * falls back to whatever shipped art it owns — which is NOT the same art for
 * every category, so that fallback stays with the caller rather than being
 * decided here.
 *
 * `null` asks for the general pool outright, which is what an un-converted
 * caller gets and what every caller got before this existed.
 * @param {String|null} [category] one of PORTRAIT_CATEGORIES
 * @returns {String[]}
 */
export const customPoolFor = (category = null) => {
  const buckets = customBuckets();
  if (!category) return buckets.general;
  if (buckets[category]?.length) return buckets[category];
  return GENERAL_POOL_CATEGORIES.has(category) ? buckets.general : [];
};

/**
 * The portrait category an actor belongs to, or null for one that wears no
 * portrait at all (a cart, a chest — they take class icons from the container
 * gallery). BOTH person roles land on `npc`: a hireling SHARES the npc folder
 * (user ruling 2026-08-21), deliberately not a fifth reserved name — the
 * generator's own call sites have always passed "npc" for hirelings, and this
 * mapping said `role === "npc"` instead, which went stale the day the split
 * brought the hireling role back and sent the sheet die to the general pool.
 * @param {Actor} actor
 * @returns {String|null}
 */
export const portraitCategoryFor = (actor) => {
  if (!actor) return null;
  if (actor.type === "character") return "pc";
  const role = actor.npcRole
    ?? (NPC_ACTOR_TYPES.includes(actor.type) ? (actor.system?.role || "npc") : null);
  if (role === "monster" || role === "companion") return role;
  return PERSON_ROLES.includes(role) ? "npc" : null;
};

/**
 * Ensure the custom-portrait folder exists (GM-side; needs FILES permission).
 * Non-fatal: a host that forbids creation just leaves it absent and the feature
 * falls back to shipped art. Never throws.
 */
export const ensureCustomPortraitFolder = async () => {
  const dir = customPortraitFolder();
  if (!dir) return;
  const FP = filePicker();
  try {
    await FP.browse("data", dir); // already there
  } catch {
    try { await FP.createDirectory("data", dir); }
    catch { /* permission/quirk — leave absent, shipped art still works */ }
  }
};

/**
 * Scan the custom-portrait folder and cache its image list into the world setting.
 * GM only (writing a world setting and listing a folder both require it). Returns
 * the fresh list; non-fatal — on failure keeps and returns the prior cache.
 * @returns {Promise<String[]>}
 */
export const refreshCustomPortraits = async () => {
  if (!game.user?.isGM) return getCustomPortraitPaths();
  const dir = customPortraitFolder();
  if (!dir) { await game.settings.set(SETTINGS_NS, "custom-portrait-list", []); return []; }
  try {
    const FP = filePicker();
    const root = await FP.browse("data", dir);
    const files = (root?.files ?? []).filter((f) => IMAGE_RE.test(f));
    // SUBFOLDERS, to any depth (2026-08-14, user report, twice). `browse`
    // returns `{dirs, files}` for the target directory ALONE and does not
    // recurse — and this read only `files`, throwing the folder list away. A
    // Warden who had organised their portraits into category folders
    // (clerics-paladins, thieves, magic-users…) therefore got a browse that
    // returned eleven dirs and zero files, an empty cache, and a picker reading
    // "No custom portraits found" over a folder that was full. The information
    // was already arriving; nothing was reading it.
    //
    // The first fix walked ONE level, on the reasoning that one level is what
    // the shipped galleries use. That reasoning was about OUR folders, not the
    // Warden's: a folder inside a category folder is an ordinary way to file
    // art, and on the live server it produced the same silent nothing the
    // original bug did — a category tile that simply never appeared. So the
    // walk is now breadth-first to `MAX_SCAN_DEPTH`, and the limits are stated
    // in the constants rather than implied by the code.
    //
    // A failed subfolder is skipped, not fatal: one unreadable folder must not
    // cost the Warden every other portrait they have. `seen` guards against a
    // directory link that points back up its own tree — the walk is over paths,
    // so a cycle would otherwise never terminate.
    //
    // ONE LEVEL AT A TIME, ITS FOLDERS SIDE BY SIDE (review #34 finding 208).
    // Each folder used to wait for the one before it, so Refresh, the folder
    // setting's toast and the login scan waited for the sum of every round
    // trip. A level's replies are merged in the order its folders were listed,
    // so the list (and which folder the 200th visit cuts off) is the one the
    // one-at-a-time walk made.
    const browseOrSkip = async (path) => {
      try { return await FP.browse("data", path); } catch (e) {
        console.warn(`Air Bladder | could not scan custom portrait subfolder ${path}:`, e);
        return null;
      }
    };
    const seen = new Set([dir]);
    let level = root?.dirs ?? [];
    let scanned = 0;
    let truncated = false;
    for (let depth = 1; level.length; depth++) {
      const batch = [];
      for (const path of level) {
        if (seen.has(path)) continue;
        seen.add(path);
        if (++scanned > MAX_SCAN_DIRS) { truncated = true; break; }
        batch.push(path);
      }
      const next = [];
      for (let i = 0; i < batch.length; i += SCAN_PARALLEL) {
        for (const res of await Promise.all(batch.slice(i, i + SCAN_PARALLEL).map(browseOrSkip))) {
          if (!res) continue;
          files.push(...(res.files ?? []).filter((f) => IMAGE_RE.test(f)));
          const subs = res.dirs ?? [];
          if (depth < MAX_SCAN_DEPTH) next.push(...subs);
          else if (subs.length) truncated = true;
        }
      }
      level = scanned > MAX_SCAN_DIRS ? [] : next;
    }
    if (truncated) {
      console.warn(`Air Bladder | custom portrait scan stopped early in "${dir}" — `
        + `more than ${MAX_SCAN_DIRS} folders or deeper than ${MAX_SCAN_DEPTH} levels. `
        + "Some portraits will be missing from the Custom tab.");
    }
    // A SUPERSEDED SCAN WRITES NOTHING (2026-10-04). The walk is seconds long on
    // a remote server (290 images, ~10s on CT 123) and the login scan is the
    // ready hook's LAST phase, so a folder change in a session's first moments
    // started a second scan that finished FIRST — and the login scan then landed
    // on top of it, caching the OLD folder's images under the new folder's name.
    // Measured, not inferred: dev:review-batch2's single-writer leg logged the
    // new folder's list at +3.4s and the old one over it at +7.1s. The scan for
    // the folder now set is already running, so this one has nothing to say.
    if (customPortraitFolder() !== dir) return getCustomPortraitPaths();
    await game.settings.set(SETTINGS_NS, "custom-portrait-list", files);
    return files;
  } catch (e) {
    console.warn("Air Bladder | could not scan custom portrait folder:", e);
    return getCustomPortraitPaths();
  }
};

/**
 * The tlomdev category every generated actor's portrait is drawn from
 * (user ruling 2026-08-18, replacing the Aspeheim pairs for characters, NPCs
 * and hirelings alike). 70 drawings of people; the sibling folders are beasts,
 * statues and the like, so the KEY is the whole of the decision.
 */
const DEFAULT_PORTRAIT_CATEGORY = "humanoid";

/**
 * Every path in the default portrait category, or [] when the manifest is
 * missing or has been re-keyed. Callers treat empty as "no shipped pool".
 * @returns {Promise<String[]>}
 */
const defaultPortraitPool = async () => {
  const tl = await getTlomdevManifest();
  const dir = tl?.artDir ?? "systems/air-bladder/art/tlomdev";
  const cat = (tl?.categories ?? []).find((c) => c.key === DEFAULT_PORTRAIT_CATEGORY);
  return (cat?.names ?? []).map((n) => `${dir}/${DEFAULT_PORTRAIT_CATEGORY}/${n}`);
};

/**
 * A random {img, token} portrait pair for a new character/hireling/npc. Draws
 * ONLY from the GM's custom pool when it is non-empty; otherwise from tlomdev's
 * `humanoid` folder. Null only if BOTH are empty.
 *
 * `category` picks WHICH custom pool (issue #18): a reserved `pc/` or `npc/`
 * folder when the Warden keeps one, else the general pool. Omitting it asks
 * for the general pool, which is what every caller got before categories
 * existed — so an un-converted caller behaves exactly as it always did. The
 * shipped fallback is NOT category-aware and must not become so here: monsters
 * have their own (game-icons creatures, in monster-generator.js) and would be
 * badly served by 70 drawings of people.
 *
 * THE TOKEN IS THE PORTRAIT. Aspeheim's gallery was the one paired set this
 * drew from — two folders sharing a filename, a 1000px face and a 256px token
 * drawn for the canvas — and tlomdev ships no token half, so a drawing is its
 * own token exactly as a custom upload is. That is a real loss of the prepped
 * canvas art and it was accepted at ruling time; the 240px source is already
 * token-sized, and the sheet portrait renders well below its own resolution.
 *
 * Aspeheim's gallery still SHIPS and is still offered in the picker for every
 * face-wearing role — this changes what generation ASSIGNS, nothing else. And
 * nothing rewrites an existing actor: an img is copied onto the document at
 * creation and never re-read, so every character made before today keeps the
 * portrait and paired token it already has.
 * @param {String|null} [category] one of PORTRAIT_CATEGORIES
 * @returns {Promise<{img:String, token:String}|null>}
 */
export const randomPortraitPair = async (category = null) => {
  const custom = customPoolFor(category);
  const pool = custom.length ? custom : await defaultPortraitPool();
  if (!pool.length) return null;
  const path = pool[Math.floor(Math.random() * pool.length)];
  return { img: path, token: path };
};

/**
 * The prepped token image paired with a portrait path, or null when the
 * portrait isn't from one of the PAIRED galleries (e.g. a custom upload, a
 * game-icons glyph, a tlomdev drawing — each of which is its own token).
 * Callers decide the fallback.
 *
 * THREE galleries answer here: Aspeheim's, and both Lydia sets. Aspeheim's
 * halves share one filename across two folders, so a basename lookup settles
 * it. A Lydia set's manifest names both halves and the lookup is by the
 * PORTRAIT filename — which was load-bearing while the halves were .jpg and
 * .png, and is merely honest now that both are .webp. Matching on the
 * DIRECTORY as well as the name is the part that still matters: an Aspeheim
 * and a Lydia file could in principle share a stem — and so could the two
 * Lydia sets — and the answer must not depend on which gallery is consulted
 * first.
 * @param {String} portraitPath
 * @returns {Promise<String|null>}
 */
export const pairedTokenFor = async (portraitPath) => {
  const src = String(portraitPath ?? "");
  const base = src.split("/").pop();

  const m = await getPortraitManifest();
  if (m?.names?.includes(base) && src === `${m.portraitDir}/${base}`) return `${m.tokenDir}/${base}`;

  const l = await getLydiaManifest();
  for (const set of Object.values(l?.sets ?? {})) {
    const pair = (set.pairs ?? []).find((p) => src === `${set.portraitDir}/${p.portrait}`);
    if (pair) return `${set.tokenDir}/${pair.token}`;
  }
  return null;
};

/**
 * The pool `img` belongs to inside a category gallery (game-icons or tlomdev):
 * every file of the category the image sits in, or null when it is not from
 * one. Membership is checked against the MANIFEST, not just the path shape, so
 * a stale path to a renamed file falls through to the caller's fallback.
 */
const categoryPoolFor = (img, dir, categories) => {
  if (!dir || !img.startsWith(`${dir}/`)) return null;
  const rest = img.slice(dir.length + 1);
  const slash = rest.indexOf("/");
  if (slash === -1) return null;
  const key = rest.slice(0, slash);
  const cat = categories.find((c) => c.key === key);
  return cat?.names?.includes(rest.slice(slash + 1))
    ? cat.names.map((n) => `${dir}/${key}/${n}`)
    : null;
};

/**
 * The portrait die re-rolls WITHIN THE FOLDER the current portrait came from:
 * an Aspeheim face rolls another Aspeheim face, a custom portrait another from
 * the Warden's folder, a game-icons or tlomdev pick another from the SAME
 * CATEGORY — a beast stays a beast rather than turning into a librarian's
 * portrait. Only when the current image is from no known gallery folder (the
 * default mystery-man, a pasted URL, a Kind glyph) does it fall back to the
 * auto-assignment pool (custom when non-empty, else the generator's own default
 * folder), which was the die's whole behaviour before this rule.
 *
 * Avoids returning the current image while the pool holds anything else, so
 * the die always visibly does something.
 *
 * `category` scopes the CUSTOM half (issue #18). The promise in the first
 * sentence was never kept for custom art: every custom image was one folder as
 * far as this function was concerned, so the die on a monster wearing the
 * Warden's art could hand it a shopkeeper's face. With a reserved folder in
 * play the pool is that folder, so a monster stays a monster — the same
 * promise the category galleries below already make.
 * @param {String} current the actor's current img
 * @param {String|null} [category] one of PORTRAIT_CATEGORIES, from portraitCategoryFor
 * @returns {Promise<String|null>} a portrait src, or null when every pool is empty
 */
export const randomPortraitInSameFolder = async (current, category = null) => {
  const img = String(current ?? "");
  const m = await getPortraitManifest();
  const portraitDir = m?.portraitDir ?? "systems/air-bladder/art/jon-aspeheim/portraits";
  const aspeheim = (m?.names ?? []).map((n) => `${portraitDir}/${n}`);
  const custom = customPoolFor(category);
  // The WHOLE cached list, only to answer "is this image custom art at all".
  // `customPoolFor` can legitimately return nothing (a monster in a world with
  // no `monster/` folder inherits no general pool), and testing membership
  // against that would send a monster wearing the Warden's own art down to the
  // bottom fallback and hand it a tlomdev human. Today that case re-rolls
  // inside the custom folder, and it still does.
  const customAll = getCustomPortraitPaths();

  let pool = null;
  if (aspeheim.includes(img)) pool = aspeheim;
  if (!pool && customAll.includes(img)) pool = custom.length ? custom : customAll;
  if (!pool) {
    // Each Lydia set is flat, so the whole SET is the folder — a dragon can
    // roll into a were-rat, and a femme character into another femme, which is
    // the same promise the category galleries make one folder down. The die
    // never crosses sets: a monster stays a monster, a character a character.
    // Neither set is ever the FALLBACK pool at the bottom of this function,
    // though: the die on an actor wearing no known art must not hand it a
    // black pudding, nor a stranger's face.
    const l = await getLydiaManifest();
    for (const set of Object.values(l?.sets ?? {})) {
      const paths = lydiaSetPortraits(set);
      if (paths.includes(img)) { pool = paths; break; }
    }
  }
  if (!pool) {
    const gi = await getGameIconManifest();
    pool = categoryPoolFor(img, gi?.iconDir ?? "systems/air-bladder/art/game-icons", gi?.categories ?? []);
  }
  if (!pool) {
    const tl = await getTlomdevManifest();
    pool = categoryPoolFor(img, tl?.artDir ?? "systems/air-bladder/art/tlomdev", tl?.categories ?? []);
  }
  // Unknown art falls back to whatever GENERATION would have assigned, so the
  // die and the generator cannot disagree about what the house pool is. That is
  // tlomdev's `humanoid` folder since 2026-08-18 — it was Aspeheim before, and
  // an Aspeheim portrait still re-rolls within Aspeheim above, because the
  // gallery still ships and this branch is only for art from no known folder.
  if (!pool) pool = custom.length ? custom : await defaultPortraitPool();

  if (!pool.length) return null;
  const others = pool.filter((src) => src !== img);
  const choices = others.length ? others : pool;
  return choices[Math.floor(Math.random() * choices.length)];
};

/**
 * The shipped tlomdev copy of a Kettlewright stock portrait ("portrait17.webp"),
 * or null when the name is not in the shipped set. The Kettlewright importer
 * maps stock picks through this — the filenames under
 * tlomdev/kettlewright-portraits/ are Kettlewright's own numbering on purpose.
 * @param {String} name a bare filename as Kettlewright's export stores it
 * @returns {Promise<String|null>}
 */
export const kettlewrightPortraitPath = async (name) => {
  const tl = await getTlomdevManifest();
  const cat = tl?.categories?.find((c) => c.key === "kettlewright-portraits");
  return cat?.names?.includes(name) ? `${tl.artDir}/${cat.key}/${name}` : null;
};
