#!/usr/bin/env node
/**
 * Every sheet's computed styles, recorded so two runs can be compared: a diff
 * tool for CSS refactors (refactor survey 2026-12-14, batch 35).
 *
 *   npm run dev:css-snapshot                          (needs Foundry running)
 *   npm run dev:css-snapshot -- --diff a.log b.log    (offline: compare two runs)
 *
 * WHAT IT'S FOR. A refactor of css/cairn.css that's meant to change nothing
 * has to be shown to change nothing, and the probes can't show that: each one
 * reads the few properties its own feature needs. This renders every sheet
 * the same way every time and records every element's computed style, so a
 * run on the old stylesheet and a run on the new one can be compared property
 * by property. It PASSES whenever every surface renders and the states
 * character draws its four states. It's a recorder, not
 * a judge: the judging is `--diff`, which a person runs on the two fleet logs
 * (the fleet keeps each probe's log, so the snapshot rides in it).
 *
 * WHAT IT RENDERS, as the Warden and as a player:
 *   - a character made under Cairn 2e (the Aurifex, two bonds, a question, an
 *     omen, a scar, Deprived, and an inventory with every kind of row), one
 *     made under Barebones (the Acolyte, a failed career, kit tagged as kit)
 *     and one with no background, so the background field shows;
 *   - one more 2e character in the states those don't reach: Armor
 *     overridden, a shield and a light equipped, and too much gold. A check
 *     fails unless the Warden's captures of it draw all four, so it can't
 *     quietly stop covering them;
 *   - an npc in every role NPC_ROLES lists, each filled in with what that role
 *     shows;
 *   - a world item of every type CONFIG.Item.dataModels registers, plus a
 *     spellscroll and a relic, which grow fields and a tab of their own;
 *   - each in BOTH colour schemes, through core's own configureUI with nothing
 *     written (the dev:theme recipe), on every page the sheet lists;
 *   - the actors with Character Creation Mode on and off (editable and locked);
 *   - all of it again as Alice, an OBSERVER, Creation Mode off, plus a
 *     character and a person she only has LIMITED rights to.
 * A role or an item type with no fixture fails, so a new one can't slip past.
 *
 * WHAT MAKES TWO RUNS LINE UP:
 *   - fixed fixtures: fixed names, text, numbers and pictures (an npc person
 *     with no picture gets a random portrait), a fixed `sort` on every row, and
 *     nothing rolled. Each one carries `probeFixture` and is deleted by that
 *     stamp, never by name, from the catch and the finally, and at the start of
 *     the next run if a run was killed;
 *   - the settings that change what a sheet shows (PINS) are set for the run
 *     and put back after (withSettings). Every other air-bladder setting is
 *     recorded in the snapshot's meta, with Foundry's and the system's
 *     versions, the active modules and a hash of each stylesheet the system
 *     loaded, so `--diff` can say when the two runs weren't alike;
 *   - a fixed viewport, every window at one fixed place (AT), transitions and
 *     animations switched off by an injected rule (core's buttons carry
 *     `transition: 0.5s`, so a colour read straight after a scheme switch can
 *     be caught mid-fade), the mouse parked in the far corner, away from every
 *     window, and the focus taken off before each capture;
 *   - every fixture rendered once, page by page and unrecorded, before anything
 *     is recorded, so every face is loaded before the first measure (a slot
 *     label fitted to a fallback face would differ from run to run). Then,
 *     before each capture, document.fonts.ready, every image decoded and the
 *     DOM quiet for 250ms; after it the DOM is watched for 200ms, and a capture
 *     something changed under is taken again, three times at most;
 *   - one surface captured a second time at the end of each pass, which has to
 *     match its first capture: a run that can't repeat itself can't be compared
 *     with another.
 *
 * WHAT IT RECORDS. For every element under the window's root, getComputedStyle
 * for the fixed property lists PROPS and GEOMETRY, plus ::before and ::after
 * (PSEUDO_PROPS) wherever they draw something and on every checkbox, whose
 * box is drawn by them. A page that isn't the one standing is recorded but not
 * walked into: it gets a capture of its own when it's turned to. Each element
 * is keyed by its path from the root, each step of which is the tag, the
 * classes sorted, the data-* attribute NAMES sorted (values only for
 * data-tab, data-group and data-action), the name and type values, and its
 * place among its siblings of that tag. No ids and no document ids, which
 * change every run; anything left that looks like one is masked. So the same
 * element has the same path in two runs. The window's own z-index is left
 * out: it counts up with every window opened. So is transform-origin wherever
 * transform, translate, rotate and scale are all none: there it's only the
 * box's centre, which width and height already say.
 *
 * THE OUTPUT. Identical styles are stored once, the layout-dependent half
 * (GEOMETRY: sizes, offsets, margins, grid tracks) apart from the rest, since
 * that half differs from element to element and the rest mostly doesn't. A
 * surface is six columns of ids (parent, path step, style, geometry, ::before,
 * ::after), and identical columns are stored once too, so a page's light and
 * dark surfaces share their paths and, as a rule, their geometry. The whole
 * is JSON, gzipped and base64'd, and printed between a BEGIN line, which
 * carries its length and sha256, and an END line, in numbered lines of CHUNK
 * characters. Above it is one `digest` line per surface: its element count and
 * a hash of its paths and values, so two runs can be compared by eye. A
 * snapshot over MAX_B64 characters fails, naming the largest surfaces, and
 * isn't printed.
 *
 * --diff a.log b.log reads the snapshot out of each log (a line can carry any
 * prefix), checks its length and hash, and prints every (surface, element,
 * property) that differs, the same change on the same element grouped across
 * the surfaces it shows in (--verbose names all of them), after the meta that
 * differs. It exits 0 when no style differs, 1 when one does and 2 when a log
 * can't be read. It's a mode of this file, not a file of its own, so it needs
 * no npm script, and the fleet, which runs this with no arguments, never runs
 * it.
 */
import fs from "node:fs";
import process from "node:process";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import {
  FOUNDRY_URL, VIEWPORT, createReport, joinAs, joinAsGM, stampNewActors, watchErrors, watchdog, withSettings,
} from "./lib.mjs";

const FIXTURE = "css-snapshot";
const PLAYER = "Alice";
const FORMAT = 1;
const BEGIN = "=== BEGIN air-bladder css-snapshot";
const BEGIN_RE = /=== BEGIN air-bladder css-snapshot v(\d+) characters=(\d+) sha256=([0-9a-f]{64}) ===/;
const END = "=== END air-bladder css-snapshot ===";
const LINE = "CSSSNAP";
const LINE_RE = /CSSSNAP (\d+) ([A-Za-z0-9+/=]+)\s*$/;
const CHUNK = 1000;
const MAX_B64 = 2_000_000;
/** The fewest elements a page can render and still be a page, not a broken window. */
const MIN_ELEMENTS = 25;
/**
 * The same floor for a LIMITED view, which draws the window and the wall and
 * nothing else. The window is 13 elements (the root, the header with its icon,
 * its title, Pop Out and Print with their glyphs, Copy UUID, the menu and
 * close, then the content and the resize handle; Print's hidden there but
 * still drawn), and the rail adds its empty, hidden nav. The wall is the
 * portrait and the name in their box, and a person's description too: 17 on
 * a character, 19 on a person. So a window whose sheet drew nothing (13, or
 * 14 with the rail) fails, and the character clears it with two to spare.
 */
const MIN_LIMITED = 15;
/** Where every window opens, clear of the scene controls and with room for the rail on its left. */
const AT = { left: 240, top: 40 };
/** Where the mouse waits: the far corner, away from every window. */
const MOUSE_AT = { x: VIEWPORT.width - 1, y: VIEWPORT.height - 1 };
const SCHEMES = ["light", "dark"];
/** Joins one style's values into one key. */
const SEP = "\u0001";

/**
 * The settings that change what a sheet shows, set for the run (withSettings
 * puts them back). Each is world-scope, and moving it only re-renders the open
 * sheets. The others are recorded in the meta instead: the ones that need a
 * reload can't move mid-run, and the GLoG and content-source switches convert
 * the world when they do.
 */
const PINS = {
  "show-omens": true,
  "show-traits": true,
  "use-bonds": true,
  "barebones-failed-career": true,
  "allow-player-randomization": true,
  "allow-player-marketplace": true,
  "hands-full": false,
  "shield-weapon": false,
};

/** Every element's styles, bar the layout-dependent ones (GEOMETRY). */
const PROPS = [
  "display", "visibility", "position", "box-sizing", "float", "clear", "vertical-align", "order", "z-index",
  "min-width", "max-width", "min-height", "max-height", "aspect-ratio",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
  "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
  "border-collapse", "border-spacing", "table-layout",
  "outline-width", "outline-style", "outline-color", "outline-offset", "box-shadow",
  "grid-template-areas", "grid-auto-flow", "grid-auto-columns", "grid-auto-rows",
  "grid-row-start", "grid-row-end", "grid-column-start", "grid-column-end", "row-gap", "column-gap", "column-count",
  "flex-direction", "flex-wrap", "flex-grow", "flex-shrink", "flex-basis",
  "align-items", "align-content", "align-self", "justify-content", "justify-items", "justify-self",
  "font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-variant-caps",
  "font-variant-numeric", "font-feature-settings", "line-height", "letter-spacing", "word-spacing",
  "text-align", "text-transform", "text-indent", "text-overflow", "text-shadow",
  "text-decoration-line", "text-decoration-style", "text-decoration-color",
  "white-space", "overflow-wrap", "word-break", "hyphens", "-webkit-line-clamp", "-webkit-text-fill-color",
  "color", "opacity", "background-color", "background-image", "background-position", "background-size",
  "background-repeat", "background-clip", "background-origin",
  "overflow-x", "overflow-y", "scrollbar-width", "scrollbar-gutter", "scrollbar-color", "resize",
  "appearance", "accent-color", "cursor", "pointer-events", "user-select",
  "transform", "translate", "rotate", "scale", "filter", "backdrop-filter", "mix-blend-mode", "clip-path",
  "object-fit", "object-position", "list-style-type", "list-style-position",
];

/** The styles that come from layout, so they vary element by element: kept in a table of their own. */
const GEOMETRY = [
  "width", "height", "top", "right", "bottom", "left",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "grid-template-columns", "grid-template-rows", "transform-origin",
];

/** What's read off a ::before or ::after that draws something. */
const PSEUDO_PROPS = [
  "content", "display", "position", "top", "right", "bottom", "left", "width", "height",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
  "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "border-top-left-radius", "transform", "color", "opacity", "background-color", "background-image",
  "font-family", "font-size", "font-weight", "line-height", "box-shadow", "outline-style",
];

/* ------------------------------------------------------------------------ */
/*  The page half                                                            */
/* ------------------------------------------------------------------------ */

/**
 * Installed once per client as globalThis.__abCssSnap. Everything it records
 * is a string, as getComputedStyle gives it, with this page's own origin taken
 * out of any url(), so two hosts compare. Ids are this page's own; the Node
 * half maps each page's onto one set (absorb).
 */
function installSnapshot({ props, geometry, pseudo, at }) {
  const ORIGIN = location.origin;
  const SEP = "\u0001";
  const norm = (v) => (v.includes(ORIGIN) ? v.split(ORIGIN).join("") : v);
  const read = (cs, list) => list.map((p) => norm(cs.getPropertyValue(p)));
  const Z = props.indexOf("z-index");
  const ORIGIN_AT = geometry.indexOf("transform-origin");
  const MOVES = ["transform", "translate", "rotate", "scale"].map((p) => props.indexOf(p)).filter((k) => k >= 0);
  const ids = { seg: new Map(), style: new Map(), geom: new Map(), pseudo: new Map() };
  const fresh = { seg: [], style: [], geom: [], pseudo: [] };
  const idOf = (kind, key, row) => {
    let id = ids[kind].get(key);
    if (id === undefined) {
      id = ids[kind].size;
      ids[kind].set(key, id);
      fresh[kind].push(row);
    }
    return id;
  };
  const flush = () => ({
    seg: fresh.seg.splice(0), style: fresh.style.splice(0), geom: fresh.geom.splice(0), pseudo: fresh.pseudo.splice(0),
  });

  // A document id, or anything shaped like one: sixteen letters and digits,
  // with at least one of each, standing alone.
  const ID_LIKE = /(?<![A-Za-z0-9])(?=[A-Za-z]*[0-9])(?=[0-9]*[A-Za-z])[A-Za-z0-9]{16}(?![A-Za-z0-9])/g;
  const VALUED = new Set(["data-tab", "data-group", "data-action"]);
  const segOf = (el) => {
    let s = el.localName;
    const cls = [...el.classList].sort();
    if (cls.length) s += `.${cls.join(".")}`;
    const data = [...el.attributes].map((a) => a.name).filter((n) => n.startsWith("data-")).sort();
    for (const n of data) s += VALUED.has(n) ? `[${n}="${el.getAttribute(n)}"]` : `[${n}]`;
    for (const n of ["name", "type"]) if (el.hasAttribute(n)) s += `[${n}="${el.getAttribute(n)}"]`;
    let nth = 1;
    for (let sib = el.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.localName === el.localName) nth++;
    if (nth > 1) s += `:nth-of-type(${nth})`;
    return s.replace(ID_LIKE, "*");
  };
  const pseudoOf = (el, which) => {
    const ps = getComputedStyle(el, which);
    const content = ps.getPropertyValue("content");
    const draws = !!content && content !== "none" && content !== "normal";
    if (!draws && !el.matches('input[type="checkbox"]')) return -1;
    const row = read(ps, pseudo);
    return idOf("pseudo", row.join(SEP), row);
  };
  /** A page that isn't the one standing: recorded, not walked into. */
  const restingPage = (el) => el.matches(".tab[data-group][data-tab]:not(.active)") && !el.closest(".tabs");
  /** Six numbers per element, in document order: how far back its parent is, then its path step, style, geometry, ::before and ::after. */
  const capture = (root) => {
    const nodes = [];
    let count = 0;
    const walk = (el, parent) => {
      const i = count++;
      const cs = getComputedStyle(el);
      const style = read(cs, props);
      if (el === root && Z >= 0) style[Z] = "(the window's own)";
      const geom = read(cs, geometry);
      // Where nothing's transformed, the computed transform-origin is just the
      // box's centre in px: width and height again, a third unique value on
      // nearly every element, and it can't show on screen.
      if (ORIGIN_AT >= 0 && MOVES.every((k) => style[k] === "none")) geom[ORIGIN_AT] = "(nothing transformed)";
      const seg = segOf(el);
      nodes.push(parent < 0 ? 0 : i - parent, idOf("seg", seg, seg), idOf("style", style.join(SEP), style),
        idOf("geom", geom.join(SEP), geom), pseudoOf(el, "::before"), pseudoOf(el, "::after"));
      if (restingPage(el)) return;
      for (const child of el.children) walk(child, i);
    };
    walk(root, -1);
    return { nodes, count };
  };

  const frames = (n) => new Promise((res) => {
    const step = (k) => (k > 0 ? requestAnimationFrame(() => step(k - 1)) : res());
    step(n);
  });
  /** Whether anything under `el` changes within `ms`. */
  const changesWithin = (el, ms) => new Promise((res) => {
    let timer = null;
    const obs = new MutationObserver(() => {
      obs.disconnect();
      clearTimeout(timer);
      res(true);
    });
    obs.observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
    timer = setTimeout(() => {
      obs.disconnect();
      res(false);
    }, ms);
  });
  /** True once `el` has gone `ms` without a change, false if it's still changing after `cap`. */
  const quiet = async (el, ms, cap) => {
    const until = performance.now() + cap;
    while (performance.now() < until) {
      if (!(await changesWithin(el, ms))) return true;
    }
    return false;
  };
  const facesLoaded = () => [...document.fonts].filter((f) => f.status === "loaded").length;
  const settle = async (el) => {
    await frames(2);
    void el.getBoundingClientRect();
    await document.fonts.ready;
    await Promise.all([...el.querySelectorAll("img")].map((img) => (img.complete ? null : img.decode().catch(() => null))));
    const still = await quiet(el, 250, 4000);
    await document.fonts.ready;
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    await frames(1);
    return still;
  };
  /**
   * Capture `el` once it has settled, then watch it for 200ms. If anything
   * moved (an element, an attribute, a face finishing its load), it settles
   * again and is captured again, three times at most.
   */
  const captureSettled = async (el) => {
    let still = await settle(el);
    let taken = null;
    let moved = true;
    let attempts = 0;
    while (moved && attempts < 3) {
      if (attempts > 0) still = await settle(el);
      attempts++;
      const faces = facesLoaded();
      taken = capture(el);
      moved = (await changesWithin(el, 200)) || facesLoaded() !== faces;
    }
    return { ...taken, attempts, settled: still && !moved };
  };

  // The dev:theme recipe: core's own configureUI, both schemes at once, and
  // nothing written; restoreScheme puts the client back to its stored setting.
  const setScheme = (scheme) => {
    const cfg = foundry.utils.deepClone(game.settings.get("core", "uiConfig"));
    cfg.colorScheme = { applications: scheme, interface: scheme };
    game.configureUI(cfg);
  };
  const restoreScheme = () => game.configureUI(game.settings.get("core", "uiConfig"));

  const open = async (uuid) => {
    const doc = await fromUuid(uuid);
    if (!doc) throw new Error(`no document ${uuid}`);
    const sheet = doc.sheet;
    if (sheet.rendered) await sheet.close({ animate: false });
    await sheet.render({ force: true, position: { ...at } });
    sheet.setPosition({ ...at });
    return sheet;
  };
  /**
   * Turn to every page the sheet lists AND draws a tab for, the one it opened
   * on first, calling `each` on each; then turn back, so the next render opens
   * where this one did. A LIMITED view draws no tabs, so it's one capture.
   */
  const walkPages = async (sheet, each) => {
    const listed = (sheet._getTabsConfig("primary")?.tabs ?? []).map((t) => t.id);
    const nav = [...new Set([...sheet.element.querySelectorAll('.tabs [data-group="primary"][data-tab]')].map((n) => n.dataset.tab))];
    const initial = sheet.tabGroups.primary ?? null;
    const pages = listed.filter((id) => nav.includes(id));
    await each(pages.length ? initial : "no-pages");
    for (const page of pages) {
      if (page === initial) continue;
      sheet.changeTab(page, "primary");
      await each(page);
    }
    if (pages.length && sheet.tabGroups.primary !== initial) sheet.changeTab(initial, "primary");
    return { listed, nav, initial };
  };
  // Windows close without their animation: with transitions off, core's close
  // would wait a second for a transitionend that never comes.
  const surfaces = async ({ uuid, scheme }) => {
    setScheme(scheme);
    const sheet = await open(uuid);
    const captures = [];
    let pages = null;
    try {
      pages = await walkPages(sheet, async (page) => captures.push({ page, ...(await captureSettled(sheet.element)) }));
    } finally {
      await sheet.close({ animate: false });
    }
    return { ...pages, captures, fresh: flush() };
  };
  const warm = async (uuid) => {
    const sheet = await open(uuid);
    try {
      await walkPages(sheet, () => settle(sheet.element));
    } finally {
      await sheet.close({ animate: false });
    }
  };

  /**
   * What this client was: versions, settings, modules, scheme config, and the
   * system's stylesheets as loaded. A long setting and each stylesheet come
   * back as `{ sha256Of }`, and `hashMeta` hashes them in Node: the page can't,
   * because `crypto.subtle` exists only in a secure context and the fleet
   * serves Foundry over plain http.
   */
  const meta = async () => {
    const ns = game.system.id;
    const settings = {};
    for (const [key, cfg] of game.settings.settings) {
      if (!key.startsWith(`${ns}.`)) continue;
      let json;
      try {
        json = JSON.stringify(game.settings.get(ns, key.slice(ns.length + 1))) ?? "undefined";
      } catch {
        json = "\"(unreadable)\"";
      }
      settings[key.slice(ns.length + 1)] = json.length > 200 ? { scope: cfg.scope, sha256Of: json } : `${cfg.scope}: ${json}`;
    }
    const hrefs = new Set();
    const visit = (sheet) => {
      if (sheet.href?.includes(`/systems/${ns}/`)) hrefs.add(sheet.href);
      let rules = [];
      try {
        rules = sheet.cssRules;
      } catch {
        return;
      }
      for (const rule of rules) if (rule instanceof CSSImportRule && rule.styleSheet) visit(rule.styleSheet);
    };
    for (const s of document.styleSheets) visit(s);
    const css = {};
    for (const href of [...hrefs].sort()) {
      css[new URL(href).pathname] = { sha256Of: await (await fetch(href)).text() };
    }
    let sheetThemes = null;
    try {
      sheetThemes = game.settings.get("core", "sheetThemes");
    } catch { /* not registered */ }
    return {
      foundry: game.version, system: game.system.version, world: game.world.id, user: game.user.name,
      language: game.i18n.lang,
      modules: [...game.modules].filter((m) => m.active).map((m) => `${m.id}@${m.version}`).sort(),
      uiConfig: game.settings.get("core", "uiConfig"), sheetThemes, css, settings,
      window: { innerWidth, innerHeight, devicePixelRatio },
      userAgent: navigator.userAgent,
      faces: { declared: document.fonts.size, loaded: facesLoaded() },
    };
  };

  if (!document.getElementById("ab-css-snapshot-freeze")) {
    const freeze = document.createElement("style");
    freeze.id = "ab-css-snapshot-freeze";
    freeze.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
    document.head.append(freeze);
  }
  globalThis.__abCssSnap = { surfaces, warm, meta, restoreScheme };
}

/** Set the pinned settings that differ, then read every one back. */
async function pinSettings(pins) {
  const ns = game.system.id;
  for (const [key, value] of Object.entries(pins)) {
    if (game.settings.get(ns, key) !== value) await game.settings.set(ns, key, value);
  }
  return Object.fromEntries(Object.keys(pins).map((key) => [key, game.settings.get(ns, key)]));
}

/** Turn an actor fixture's Character Creation Mode on or off. */
async function setCreation({ uuid, on }) {
  const actor = await fromUuid(uuid);
  if (actor.system.generationEnabled !== on) await actor.update({ "system.generationEnabled": on }, { abNoStatusCard: true });
  return actor.system.generationEnabled;
}

/**
 * Every fixture, stamped. Plain probe text throughout ("ZZ Snapshot …"); the
 * trait words are the ones dev:sheet-rail plants, and the scar is the first row
 * of the shipped Scars table, read here rather than copied.
 */
async function buildFixtures({ fixture, player }) {
  const ns = game.system.id;
  const flags = { [ns]: { probeFixture: fixture } };
  const user = game.users.getName(player);
  if (!user) return { error: `no user named ${player}: run npm run dev:players first` };
  const LEVELS = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  const seen = (level) => ({ default: LEVELS.NONE, [user.id]: level });
  const PORTRAIT = "icons/svg/mystery-man.svg";
  const ICON = "icons/svg/item-bag.svg";
  const { NPC_ROLES } = await import(`/systems/${ns}/module/data-models.js`);
  const { resultText } = await import(`/systems/${ns}/module/compendium.js`);
  const aurifex = await fromUuid(`Compendium.${ns}.backgrounds-2e.Item.KsadW5unsUjCtKoD`);
  const acolyte = await fromUuid(`Compendium.${ns}.backgrounds-barebones.Item.RtI3VzNTXIBRK6mx`);
  if (!aurifex || !acolyte) return { error: "the Aurifex (backgrounds-2e) or the Acolyte (backgrounds-barebones) is missing" };
  const tables = (await game.packs.get(`${ns}.tables-2e`)?.getDocuments()) ?? [];
  const scarRow = [...(tables.find((t) => t.name === "Scars")?.results ?? [])].sort((a, b) => a.range[0] - b.range[0])[0];
  const scars = scarRow ? [resultText(scarRow)] : [];
  const p = (text) => `<p>${text}</p>`;
  const row = (sort, name, type, system = {}, grant = null) => ({
    name, type, img: ICON, sort, system, ...(grant ? { flags: { [ns]: { grantSource: grant } } } : {}),
  });
  const made = [];
  const actor = async (key, data, view = "observer") => {
    const level = view === "limited" ? LEVELS.LIMITED : LEVELS.OBSERVER;
    const doc = await CONFIG.Actor.documentClass.create({ img: PORTRAIT, ownership: seen(level), flags, ...data }, { abNoStatusCard: true });
    made.push({ key, kind: "actor", uuid: doc.uuid, view });
    return doc;
  };
  const item = async (key, data) => {
    const doc = await CONFIG.Item.documentClass.create({ img: ICON, ownership: seen(LEVELS.OBSERVER), flags, ...data });
    made.push({ key, kind: "item", uuid: doc.uuid, view: "observer" });
    return doc;
  };

  // Nine slots of ten: not encumbered. The Shield and the Torch stay in the
  // pack here; pc-states, below, is the one that holds them.
  const pc = await actor("pc-2e", {
    name: "ZZ Snapshot 2e", type: "character",
    system: {
      contentSource: "2e", generationEnabled: true, background: aurifex.name, backgroundUuid: aurifex.uuid,
      hp: { value: 4, max: 6 },
      abilities: { STR: { value: 9, max: 12 }, DEX: { value: 8, max: 10 }, WIL: { value: 13, max: 13 } },
      age: "30", pronouns: "they/them",
      traits: { physique: "Athletic", skin: "Pale", hair: "Braided", face: "Broken", speech: "Booming", clothing: "Antique", virtue: "Honest", vice: "Lazy" },
      bonds: [
        { id: "zz-snapshot-bond-1", description: "ZZ Snapshot first bond.", gold: 0 },
        { id: "zz-snapshot-bond-2", description: "ZZ Snapshot second bond.", gold: 5 },
      ],
      questions: [{ question: "ZZ Snapshot question?", answer: "ZZ Snapshot answer.", gold: 0 }],
      omenEnabled: true, omen: "ZZ Snapshot omen.",
      scarEnabled: true, scars, deprived: true, gold: 50,
      description: p("ZZ Snapshot description."), biography: p("ZZ Snapshot biography."),
      notes: p("ZZ Snapshot notes."), growth: p("ZZ Snapshot growth."),
    },
    items: [
      row(100, "ZZ Snapshot Sword", "weapon", { damageFormula: "1d8", equipped: true, cost: 10 }),
      row(200, "ZZ Snapshot Brigandine", "armor", { armor: 1, bulky: true, equipped: true }),
      row(300, "ZZ Snapshot Shield", "armor", { armor: 1, shield: true }),
      row(400, "Torch", "item", { uses: { value: 3, max: 3 } }),
      row(500, "ZZ Snapshot Rations", "item", { uses: { value: 2, max: 3 } }),
      row(600, "ZZ Snapshot Charm", "item", { weightless: true }),
      row(700, "ZZ Snapshot Lantern", "item", { broken: true }),
      row(800, "ZZ Snapshot Kit", "item", {}, "background"),
      row(900, "Fatigue", "item"),
      row(1000, "ZZ Snapshot Scroll", "spellbook", { scroll: true, weightless: true, uses: { value: 1, max: 1 }, description: p("ZZ Snapshot spell.") }),
      row(1100, "ZZ Snapshot Relic", "object", { relic: true, weightless: true, recharge: p("ZZ Snapshot recharge."), uses: { value: 1, max: 3 } }),
    ],
  });
  await actor("pc-barebones", {
    name: "ZZ Snapshot Barebones", type: "character",
    system: {
      contentSource: "barebones", generationEnabled: true, background: acolyte.name, backgroundUuid: acolyte.uuid,
      failedCareer: "ZZ Snapshot Career",
      hp: { value: 3, max: 5 },
      abilities: { STR: { value: 11, max: 11 }, DEX: { value: 12, max: 12 }, WIL: { value: 7, max: 9 } },
      age: "45", bonds: [{ id: "zz-snapshot-bond-3", description: "ZZ Snapshot bond.", gold: 0 }],
      gold: 20, description: p("ZZ Snapshot description."), notes: p("ZZ Snapshot notes."),
    },
    items: [
      row(100, "ZZ Snapshot Keepsake", "item", { weightless: true }, "failed-career"),
      row(200, "ZZ Snapshot Rope", "item", {}, "barebones-kit"),
      row(300, "ZZ Snapshot Knife", "weapon", { damageFormula: "1d6", equipped: true }, "barebones-kit"),
    ],
  });
  await actor("pc-blank", { name: "ZZ Snapshot Blank", type: "character", system: { contentSource: "2e", generationEnabled: true } });

  // The states pc-2e doesn't reach: Armor overridden (its reset control), a
  // shield and a light equipped (the "+1 Armor" and the radius under their
  // badges), and too much gold, which is being encumbered while coins fill a
  // slot (actor.js). The shield and the light are equipped in the create
  // itself, where nothing reacts: in-hand.js lights a light (a use spent, a
  // card posted, Torch asked) and puts books away only on an UPDATE, and
  // items made inside their actor's create reach no create hook either. The
  // coins fill one slot and the Stones fill the rest, or one more with Bulky
  // shields. use-gold-threshold and max-equip-slots need a reload, so they
  // aren't pinned: both are read off pc-2e as prepared, and neither
  // character has a slot limit of its own, so this one reads them the same.
  // Coins that don't weigh anything (a threshold of 0) can't be too much: the
  // check on this fixture's captures goes red and says so.
  const coinsPerSlot = Number(pc.system.coinsPerSlot) || 0;
  const room = Number(pc.system.slotsMax);
  const states = await actor("pc-states", {
    name: "ZZ Snapshot States", type: "character",
    system: {
      contentSource: "2e", generationEnabled: true, background: aurifex.name, backgroundUuid: aurifex.uuid,
      hp: { value: 5, max: 6 },
      abilities: { STR: { value: 10, max: 10 }, DEX: { value: 9, max: 9 }, WIL: { value: 11, max: 11 } },
      armorOverride: 2, gold: coinsPerSlot * 2,
    },
    items: [
      row(100, "ZZ Snapshot Buckler", "armor", { armor: 1, shield: true, equipped: true }),
      row(200, "Torch", "item", { uses: { value: 3, max: 3 }, equipped: true }),
      row(300, "ZZ Snapshot Stones", "item", { quantity: Number.isFinite(room) ? Math.max(1, room - 3) : 1 }),
    ],
  });
  const stateReport = {
    coinsPerSlot, gold: states.system.gold, goldSlots: states.system.goldSlots,
    slotsUsed: states.system.slotsUsed, slotsMax: states.system.slotsMax,
    tooMuchGold: states.system.maybeTooMuchGold === true, armorOverridden: states.system.armorOverridden === true,
  };

  const ROLES = {
    npc: {
      system: {
        background: "ZZ Snapshot Background", faction: "ZZ Snapshot Faction", age: "40", pronouns: "she/her",
        traits: { quirk: "ZZ Snapshot quirk", goal: "ZZ Snapshot goal", virtue: "Honest", vice: "Lazy" },
        scarEnabled: true, scars, panicked: true, hp: { value: 3, max: 4 },
        biography: p("ZZ Snapshot biography."), description: p("ZZ Snapshot description."), notes: p("ZZ Snapshot notes."),
      },
      items: [row(100, "ZZ Snapshot Club", "weapon", { damageFormula: "1d6", equipped: true })],
    },
    hireling: {
      system: {
        profession: "ZZ Snapshot Career", forHire: true, dayRate: 3, hp: { value: 2, max: 3 },
        description: p("ZZ Snapshot description."), notes: p("ZZ Snapshot notes."),
      },
      items: [row(100, "ZZ Snapshot Spade", "item")],
    },
    monster: {
      system: {
        armor: 1, hp: { value: 5, max: 5 },
        abilities: { STR: { value: 14, max: 14 }, DEX: { value: 11, max: 11 }, WIL: { value: 6, max: 6 } },
        description: p("ZZ Snapshot description."), notes: p("ZZ Snapshot notes."),
      },
      items: [row(100, "ZZ Snapshot Claws", "weapon", { damageFormula: "1d8", equipped: true })],
    },
    companion: {
      system: { containerClass: "horse", slots: 4, connectedTo: pc.uuid, hp: { value: 3, max: 3 }, description: p("ZZ Snapshot description.") },
      items: [row(100, "ZZ Snapshot Saddlebag", "item")],
    },
    transport: {
      system: { containerClass: "cart", slots: 4, connectedTo: pc.uuid, description: p("ZZ Snapshot description.") },
      items: [row(100, "ZZ Snapshot Barrel", "item", { bulky: true })],
    },
    container: {
      system: { containerClass: "backpack", slots: 4, connectedTo: pc.uuid, description: p("ZZ Snapshot description.") },
      items: [row(100, "ZZ Snapshot Blanket", "item")],
    },
  };
  const missingRoles = NPC_ROLES.filter((r) => !ROLES[r]);
  for (const role of NPC_ROLES.filter((r) => ROLES[r])) {
    await actor(role, {
      name: `ZZ Snapshot ${role}`, type: "npc",
      system: { role, generationEnabled: true, ...ROLES[role].system }, items: ROLES[role].items,
    });
  }
  await actor("pc-limited", {
    name: "ZZ Snapshot Limited 2e", type: "character", system: { contentSource: "2e", description: p("ZZ Snapshot description.") },
  }, "limited");
  await actor("npc-limited", {
    name: "ZZ Snapshot Limited Person", type: "npc", system: { role: "npc", description: p("ZZ Snapshot description.") },
  }, "limited");

  const critical = p("ZZ Snapshot critical damage.");
  const ITEMS = {
    item: [["item", { name: "ZZ Snapshot Item", system: { description: p("ZZ Snapshot item."), damageFormula: "1d6", criticalDamage: critical, uses: { value: 1, max: 2 }, cost: 5 } }]],
    weapon: [["weapon", { name: "ZZ Snapshot Weapon", system: { description: p("ZZ Snapshot weapon."), damageFormula: "1d10", bulky: true, criticalDamage: critical, cost: 10 } }]],
    armor: [["armor", { name: "ZZ Snapshot Armor", system: { description: p("ZZ Snapshot armor."), armor: 1, criticalDamage: critical, cost: 20 } }]],
    spellbook: [
      ["spellbook", { name: "ZZ Snapshot Spellbook", system: { description: p("ZZ Snapshot spell.") } }],
      ["spellscroll", { name: "ZZ Snapshot Spellscroll", system: { scroll: true, description: p("ZZ Snapshot spell.") } }],
    ],
    object: [
      ["object", { name: "ZZ Snapshot Object", system: { description: p("ZZ Snapshot object.") } }],
      ["relic", { name: "ZZ Snapshot Relic", system: { description: p("ZZ Snapshot relic."), relic: true, recharge: p("ZZ Snapshot recharge."), uses: { value: 1, max: 3 } } }],
    ],
    background: [["background", { name: "ZZ Snapshot Background", system: aurifex.toObject().system }]],
    transport: [["transport", { name: "ZZ Snapshot Transport", system: { description: p("ZZ Snapshot transport."), transportKind: "vehicle", slots: 4, slow: true, cost: 30 } }]],
  };
  const types = Object.keys(CONFIG.Item.dataModels ?? {});
  const missingTypes = types.filter((t) => !ITEMS[t]);
  for (const type of types.filter((t) => ITEMS[t])) {
    for (const [key, data] of ITEMS[type]) await item(`item-${key}`, { type, ...data });
  }
  return { fixtures: made, roles: NPC_ROLES, types, missingRoles, missingTypes, scar: scars[0] ?? null, states: stateReport };
}

/**
 * Close the fixtures' sheets and delete them, by stamp: the messages they
 * spoke, the connected ones (before their keeper, whose delete would write to
 * them), then the rest, then the world items. Returns what it found.
 */
async function clearFixtures(fixture) {
  const ns = game.system.id;
  const mine = (d) => d?.getFlag?.(ns, "probeFixture") === fixture;
  for (const app of [...foundry.applications.instances.values()]) {
    if (mine(app.document) || mine(app.document?.parent)) await app.close({ animate: false });
  }
  const actors = game.actors.filter(mine);
  const items = game.items.filter(mine);
  const ids = new Set(actors.map((a) => a.id));
  const messages = game.messages.filter((m) => mine(m) || ids.has(m.speaker?.actor));
  if (messages.length) await CONFIG.ChatMessage.documentClass.deleteDocuments(messages.map((m) => m.id));
  const children = actors.filter((a) => a.system?.connectedTo);
  if (children.length) await CONFIG.Actor.documentClass.deleteDocuments(children.map((a) => a.id));
  const rest = game.actors.filter(mine);
  if (rest.length) await CONFIG.Actor.documentClass.deleteDocuments(rest.map((a) => a.id));
  if (items.length) await CONFIG.Item.documentClass.deleteDocuments(items.map((i) => i.id));
  return { actors: actors.length, items: items.length, messages: messages.length, left: game.actors.filter(mine).length + game.items.filter(mine).length };
}

/* ------------------------------------------------------------------------ */
/*  The snapshot: one set of tables, every page's ids mapped onto it         */
/* ------------------------------------------------------------------------ */

const table = () => ({ ids: new Map(), rows: [] });
const intern = (t, key, row = key) => {
  let id = t.ids.get(key);
  if (id === undefined) {
    id = t.rows.length;
    t.ids.set(key, id);
    t.rows.push(row);
  }
  return id;
};

function newSnapshot() {
  return {
    values: new Map(), segs: table(), styles: table(), geoms: table(), pseudos: table(),
    remaps: new Map(), surfaces: [], repeats: [],
  };
}

/** Take a page's new path steps and styles into the snapshot's tables, noting where each of the page's ids landed. */
function absorb(snap, viewer, fresh) {
  if (!snap.remaps.has(viewer)) snap.remaps.set(viewer, { seg: [], style: [], geom: [], pseudo: [] });
  const r = snap.remaps.get(viewer);
  const indices = (names, row) => names.map((name, k) => {
    if (!snap.values.has(name)) snap.values.set(name, table());
    return intern(snap.values.get(name), row[k]);
  });
  const add = (t, names, row) => {
    const v = indices(names, row);
    return intern(t, v.join(","), v);
  };
  for (const s of fresh.seg) r.seg.push(intern(snap.segs, s));
  for (const row of fresh.style) r.style.push(add(snap.styles, PROPS, row));
  for (const row of fresh.geom) r.geom.push(add(snap.geoms, GEOMETRY, row));
  for (const row of fresh.pseudo) r.pseudo.push(add(snap.pseudos, PSEUDO_PROPS, row));
}

/** One capture as a surface: a column per field, in the snapshot's ids. */
function surfaceOf(snap, viewer, key, nodes) {
  const r = snap.remaps.get(viewer);
  const s = { key, n: nodes.length / 6, parent: [], seg: [], style: [], geom: [], before: [], after: [] };
  for (let i = 0; i < nodes.length; i += 6) {
    s.parent.push(nodes[i]);
    s.seg.push(r.seg[nodes[i + 1]]);
    s.style.push(r.style[nodes[i + 2]]);
    s.geom.push(r.geom[nodes[i + 3]]);
    s.before.push(nodes[i + 4] < 0 ? -1 : r.pseudo[nodes[i + 4]]);
    s.after.push(nodes[i + 5] < 0 ? -1 : r.pseudo[nodes[i + 5]]);
  }
  return s;
}

const COLUMNS = ["parent", "seg", "style", "geom", "before", "after"];

/**
 * A surface's key reordered so one sheet's page sorts together whoever's
 * looking and in whichever state: `${viewer}/${fixture}/${state}/${scheme}/${page}`
 * (runPass builds it) becomes fixture, page, scheme, viewer, state.
 */
const pageOrder = (key) => {
  const [viewer, fixture, state, scheme, page] = key.split("/");
  return [fixture, page, scheme, viewer, state].join("/");
};

/**
 * The snapshot as it's stored. Every surface's six columns go into one table
 * of columns, each stored once however many surfaces share it: a page's paths
 * are the same in both schemes and its geometry usually is, so its light and
 * dark surfaces mostly differ only in their style and pseudo-element columns.
 * The table is filled a kind at a time, a page's surfaces side by side, so a
 * page's columns as the Warden in each Creation Mode and as Alice, which
 * mostly run alike, sit close enough for gzip (it only looks 32KB back) to
 * store the long stretches they share as repeats.
 */
function serialise(snap, meta) {
  const columns = table();
  const order = [...snap.surfaces].sort((a, b) => {
    const [x, y] = [pageOrder(a.key), pageOrder(b.key)];
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const at = new Map(snap.surfaces.map((s) => [s, {}]));
  for (const c of COLUMNS) for (const s of order) at.get(s)[c] = intern(columns, s[c].join(","), s[c]);
  const surfaces = snap.surfaces.map((s) => ({ key: s.key, n: s.n, ...at.get(s) }));
  return {
    format: FORMAT, meta, props: PROPS, geometry: GEOMETRY, pseudo: PSEUDO_PROPS,
    values: Object.fromEntries([...snap.values].map(([name, t]) => [name, t.rows])),
    segs: snap.segs.rows, styles: snap.styles.rows, geoms: snap.geoms.rows, pseudos: snap.pseudos.rows,
    columns: columns.rows, surfaces,
  };
}

/** A stored surface with its columns put back. */
function expand(data, s) {
  return { key: s.key, n: s.n, ...Object.fromEntries(COLUMNS.map((c) => [c, data.columns[s[c]]])) };
}

/** Each stored style as its values, and as one string to compare whole. */
function decode(data) {
  const rows = (list, names) => list.map((row) => {
    const values = row.map((v, k) => data.values[names[k]][v]);
    return { values, join: values.join(SEP) };
  });
  return { style: rows(data.styles, data.props), geom: rows(data.geoms, data.geometry), pseudo: rows(data.pseudos, data.pseudo) };
}

/** A surface's hash, over its paths and values, so two snapshots' digests compare whatever their ids. */
function digestOf(data, dec, s) {
  const h = createHash("sha256");
  const pseudo = (id) => (id < 0 ? "-" : dec.pseudo[id].join);
  for (let i = 0; i < s.n; i++) {
    h.update(`${s.parent[i]}|${data.segs[s.seg[i]]}|${dec.style[s.style[i]].join}|${dec.geom[s.geom[i]].join}|${pseudo(s.before[i])}|${pseudo(s.after[i])}\n`);
  }
  return h.digest("hex").slice(0, 12);
}

/* ------------------------------------------------------------------------ */
/*  The probe                                                                */
/* ------------------------------------------------------------------------ */

/** What's wrong with one sheet's set of captures, as a list. */
function judgeSet(prefix, job, res) {
  const problems = [];
  const sorted = (a) => JSON.stringify([...a].sort());
  if (job.view === "limited") {
    if (res.nav.length) problems.push(`${prefix}: a LIMITED view drew page tabs (${res.nav.join(", ")})`);
  } else {
    if (sorted(res.nav) !== sorted(res.listed)) problems.push(`${prefix}: the sheet lists the pages ${res.listed.join(", ")} and draws tabs for ${res.nav.join(", ")}`);
    if (res.initial !== res.listed[0]) problems.push(`${prefix}: it opened on "${res.initial}", not its first page "${res.listed[0]}"`);
    if (res.captures.length !== res.listed.length) problems.push(`${prefix}: ${res.captures.length} page(s) captured of ${res.listed.length}`);
  }
  const floor = job.view === "limited" ? MIN_LIMITED : MIN_ELEMENTS;
  for (const c of res.captures) {
    if (c.count < floor) problems.push(`${prefix}/${c.page}: only ${c.count} element(s), fewer than ${floor}`);
  }
  return problems;
}

/**
 * Every class on an element of the surfaces whose key starts with `prefix`,
 * read off their path steps. A step is the tag, then its classes joined with
 * ".", then its attributes in brackets and its place (segOf), so the classes
 * run from the first "." to the first "[" or ":".
 */
function classesIn(snap, prefix) {
  const found = new Set();
  for (const s of snap.surfaces) {
    if (!s.key.startsWith(prefix)) continue;
    for (const id of new Set(s.seg)) {
      for (const c of snap.segs.rows[id].split(/[[:]/)[0].split(".").slice(1)) found.add(c);
    }
  }
  return found;
}

/** The classes pc-states is there to draw: too much gold, an Armor override, a shield's bonus and a light's radius. */
const STATE_CLASSES = ["overburdened-gold", "armor-overridden", "shield-bonus", "light-radius"];

/** Render every fixture once, unrecorded; then record each one's surfaces, in every state and both schemes. */
async function runPass(page, viewer, jobs, snap, out) {
  const call = (fn, arg) => page.evaluate(({ fn, arg }) => globalThis.__abCssSnap[fn](arg), { fn, arg });
  for (const job of jobs) {
    try {
      await call("warm", job.uuid);
    } catch (e) {
      out.problems.push(`${viewer}/${job.key}: the unrecorded first render threw: ${e.message}`);
    }
  }
  for (const job of jobs) {
    let surfaces = 0;
    for (const state of job.states) {
      if (state.creation !== undefined) {
        const now = await page.evaluate(setCreation, { uuid: job.uuid, on: state.creation });
        if (now !== state.creation) out.problems.push(`${viewer}/${job.key}: Creation Mode didn't turn ${state.creation ? "on" : "off"}`);
      }
      for (const scheme of SCHEMES) {
        const prefix = `${viewer}/${job.key}/${state.name}/${scheme}`;
        let res = null;
        try {
          res = await call("surfaces", { uuid: job.uuid, scheme });
        } catch (e) {
          out.problems.push(`${prefix}: ${e.message}`);
          continue;
        }
        absorb(snap, viewer, res.fresh);
        out.problems.push(...judgeSet(prefix, job, res));
        for (const c of res.captures) {
          snap.surfaces.push(surfaceOf(snap, viewer, `${prefix}/${c.page}`, c.nodes));
          if (!c.settled) out.unsettled.push(`${prefix}/${c.page} (${c.attempts} tries)`);
          surfaces++;
        }
      }
    }
    console.log(`  note  ${viewer} ${job.key}: ${surfaces} surface(s)`);
  }
  await call("restoreScheme");
}

/** Capture one sheet again, at the end of a pass, to set beside its first capture. */
async function repeat(page, viewer, job, stateName, snap) {
  const res = await page.evaluate((arg) => globalThis.__abCssSnap.surfaces(arg), { uuid: job.uuid, scheme: SCHEMES[0] });
  absorb(snap, viewer, res.fresh);
  for (const c of res.captures) snap.repeats.push(surfaceOf(snap, viewer, `${viewer}/${job.key}/${stateName}/${SCHEMES[0]}/${c.page}`, c.nodes));
  await page.evaluate(() => globalThis.__abCssSnap.restoreScheme());
  return res.captures.length;
}

/**
 * Hash what a page's `meta()` handed back as `{ sha256Of }`, in the form the
 * meta has always carried: a long setting as `scope: sha256 <16 hex>, N
 * characters`, a stylesheet as `sha256 <64 hex>, N characters`.
 */
function hashMeta(m) {
  const hex = (text) => createHash("sha256").update(text).digest("hex");
  for (const [k, v] of Object.entries(m?.settings ?? {})) {
    if (v && typeof v === "object") m.settings[k] = `${v.scope}: sha256 ${hex(v.sha256Of).slice(0, 16)}, ${v.sha256Of.length} characters`;
  }
  for (const [k, v] of Object.entries(m?.css ?? {})) {
    if (v && typeof v === "object") m.css[k] = `sha256 ${hex(v.sha256Of)}, ${v.sha256Of.length} characters`;
  }
  return m;
}

async function runProbe() {
  const report = createReport();
  const { ok, fail, check } = report;
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  // The fleet's hang guard: a bound on a hang, not a timing claim.
  watchdog(1200000, "dev:css-snapshot");
  const gm = await (await browser.newContext({ viewport: VIEWPORT })).newPage();
  const gmErrors = watchErrors(gm);
  let alice = null;
  let aliceErrors = [];
  const snap = newSnapshot();
  const meta = { url: FOUNDRY_URL, node: process.version, viewport: VIEWPORT, at: AT, pins: PINS, viewers: {} };
  const out = { problems: [], unsettled: [] };
  const counted = { gm: 0, alice: 0 };
  // Set once a pass has run to its end, so a run that stopped part way can't
  // read as every surface rendered.
  const finished = { gm: false, alice: false };
  const repeats = [];
  const install = { props: PROPS, geometry: GEOMETRY, pseudo: PSEUDO_PROPS, at: AT };

  try {
    await joinAsGM(gm);
    const left = await gm.evaluate(clearFixtures, FIXTURE);
    if (left.actors || left.items) console.log(`  note  cleared a killed run's leftovers first: ${left.actors} actor(s), ${left.items} item(s)`);
    await stampNewActors(gm, FIXTURE);
    await withSettings(gm, async () => {
      const pinned = await gm.evaluate(pinSettings, PINS);
      check(Object.entries(PINS).every(([k, v]) => pinned[k] === v), "the settings that change what a sheet shows are set for the run", JSON.stringify(pinned));
      const fx = await gm.evaluate(buildFixtures, { fixture: FIXTURE, player: PLAYER });
      if (fx.error) throw new Error(fx.error);
      check(fx.missingRoles.length === 0, `every NPC role has a fixture (${fx.roles.join(", ")})`, fx.missingRoles.length ? `none for ${fx.missingRoles.join(", ")}` : "");
      check(fx.missingTypes.length === 0, `every item type has a fixture (${fx.types.join(", ")})`, fx.missingTypes.length ? `none for ${fx.missingTypes.join(", ")}` : "");
      check(!!fx.scar, "precondition: the shipped Scars table has a first row to plant", fx.scar ?? "");

      console.log("\nThe Warden's view");
      const gmJobs = fx.fixtures.filter((f) => f.view !== "limited").map((f) => ({
        ...f, states: f.kind === "actor" ? [{ name: "creation-on", creation: true }, { name: "creation-off", creation: false }] : [{ name: "editable" }],
      }));
      await gm.evaluate(installSnapshot, install);
      await gm.mouse.move(MOUSE_AT.x, MOUSE_AT.y);
      const before = snap.surfaces.length;
      await runPass(gm, "gm", gmJobs, snap, out);
      counted.gm = snap.surfaces.length - before;
      // A states fixture that stops reaching its states covers nothing, and
      // nothing else would say so.
      const reached = classesIn(snap, "gm/pc-states/");
      const unreached = STATE_CLASSES.filter((c) => !reached.has(c));
      const st = fx.states;
      check(unreached.length === 0, `the Warden's pc-states pages draw .${STATE_CLASSES.join(", .")}`,
        unreached.length
          ? `nothing has .${unreached.join(", .")}. It carries ${st.gold} gold, `
            + (st.coinsPerSlot ? `${st.goldSlots} slot(s) of it at ${st.coinsPerSlot} a slot` : "and coins don't fill a slot here (use-gold-threshold is 0)")
            + `, fills ${st.slotsUsed} of ${st.slotsMax} slots; too much gold: ${st.tooMuchGold}, Armor overridden: ${st.armorOverridden}`
          : "");
      const gmRepeat = gmJobs.find((j) => j.key === "pc-2e");
      if (gmRepeat) repeats.push(`gm/pc-2e/creation-off/${SCHEMES[0]}, ${await repeat(gm, "gm", gmRepeat, "creation-off", snap)} page(s)`);
      meta.viewers.gm = hashMeta(await gm.evaluate(() => globalThis.__abCssSnap.meta()));
      finished.gm = true;

      console.log("\nAlice's view");
      alice = await (await browser.newContext({ viewport: VIEWPORT })).newPage();
      aliceErrors = watchErrors(alice);
      await joinAs(alice, PLAYER);
      const aliceJobs = fx.fixtures.map((f) => ({ ...f, states: [{ name: f.view }] }));
      await alice.evaluate(installSnapshot, install);
      await alice.mouse.move(MOUSE_AT.x, MOUSE_AT.y);
      const mid = snap.surfaces.length;
      await runPass(alice, "alice", aliceJobs, snap, out);
      counted.alice = snap.surfaces.length - mid;
      const aliceRepeat = aliceJobs.find((j) => j.key === "item-weapon");
      if (aliceRepeat) repeats.push(`alice/item-weapon/observer/${SCHEMES[0]}, ${await repeat(alice, "alice", aliceRepeat, "observer", snap)} page(s)`);
      meta.viewers.alice = hashMeta(await alice.evaluate(() => globalThis.__abCssSnap.meta()));
      finished.alice = true;
    });
  } catch (e) {
    fail(`the run stopped: ${e.message}`);
    try {
      await gm.evaluate(clearFixtures, FIXTURE);
    } catch { /* the finally tries again, and reports */ }
  } finally {
    try {
      const after = await gm.evaluate(clearFixtures, FIXTURE);
      check(after.left === 0, "every fixture is deleted", `${after.left} left`);
    } catch (e) {
      fail(`the fixtures couldn't be deleted: ${e.message}`);
    }
  }

  console.log("\nWhat was recorded");
  for (const p of out.problems) fail(p);
  const unfinished = [finished.gm ? null : "the Warden's", finished.alice ? null : `${PLAYER}'s`].filter(Boolean);
  if (unfinished.length) {
    fail(`every pass ran to its end`, `${unfinished.join(" and ")} didn't, so this snapshot is missing surfaces`);
  } else if (!out.problems.length) {
    ok(`every surface rendered, every page each sheet lists, each at least ${MIN_ELEMENTS} elements (a LIMITED view ${MIN_LIMITED})`,
      `${counted.gm} as the Warden, ${counted.alice} as ${PLAYER}`);
  }
  if (out.unsettled.length) console.log(`  note  ${out.unsettled.length} capture(s) never went quiet: ${out.unsettled.join(", ")}`);

  const data = serialise(snap, meta);
  const dec = decode(data);
  const digests = new Map(snap.surfaces.map((s) => [s.key, digestOf(data, dec, s)]));
  const unlike = snap.repeats.filter((s) => digests.get(s.key) !== digestOf(data, dec, s)).map((s) => s.key);
  check(snap.repeats.length > 0 && unlike.length === 0, "the surfaces captured again at the end of each pass match their first capture",
    unlike.length ? `differ: ${unlike.join(", ")}` : repeats.join("; "));

  const json = JSON.stringify(data);
  const b64 = gzipSync(Buffer.from(json, "utf8"), { level: 9 }).toString("base64");
  const largest = [...data.surfaces].sort((a, b) => b.n - a.n).slice(0, 5).map((s) => `${s.key} (${s.n})`).join(", ");
  const fits = check(b64.length <= MAX_B64, `the snapshot fits in the log, under ${MAX_B64} characters`,
    `${b64.length} characters of base64, ${json.length} of JSON: ${data.surfaces.length} surfaces, ${data.styles.length} styles, `
    + `${data.geoms.length} geometries, ${data.pseudos.length} pseudo-elements, ${data.segs.length} path steps, ${data.columns.length} columns`
    + (b64.length > MAX_B64 ? `; the largest surfaces: ${largest}` : ""));
  report.consoleErrors(gmErrors, "on the Warden's client");
  if (alice) report.consoleErrors(aliceErrors, `on ${PLAYER}'s client`);
  await browser.close();

  if (data.surfaces.length && fits) {
    console.log("");
    for (const s of snap.surfaces) console.log(`  digest  ${s.key}  ${s.n}  ${digests.get(s.key)}`);
    const sha = createHash("sha256").update(b64).digest("hex");
    const lines = [`${BEGIN} v${FORMAT} characters=${b64.length} sha256=${sha} ===`];
    for (let i = 0, n = 1; i < b64.length; i += CHUNK, n++) lines.push(`${LINE} ${String(n).padStart(5, "0")} ${b64.slice(i, i + CHUNK)}`);
    lines.push(END);
    // The write's own callback, so the whole block is out before the exit.
    await new Promise((res) => process.stdout.write(`\n${lines.join("\n")}\n`, res));
  }
  return report.done();
}

/* ------------------------------------------------------------------------ */
/*  --diff                                                                   */
/* ------------------------------------------------------------------------ */

/** The last snapshot in a log, checked against its own length and hash. */
function readSnapshot(file) {
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  const begins = [];
  lines.forEach((l, i) => {
    const m = l.match(BEGIN_RE);
    if (m) begins.push({ at: i, version: Number(m[1]), characters: Number(m[2]), sha: m[3] });
  });
  if (!begins.length) throw new Error(`${file}: no "${BEGIN}" line, so no snapshot in it`);
  const b = begins.at(-1);
  if (b.version !== FORMAT) throw new Error(`${file}: its snapshot is format v${b.version}, and this reads v${FORMAT}`);
  const chunks = [];
  let ended = false;
  for (let i = b.at + 1; i < lines.length; i++) {
    if (lines[i].includes(END)) {
      ended = true;
      break;
    }
    const m = lines[i].match(LINE_RE);
    if (m) chunks.push({ n: Number(m[1]), text: m[2] });
  }
  if (!ended) throw new Error(`${file}: the snapshot has no END line, so the log was cut short`);
  const gap = chunks.findIndex((c, k) => c.n !== k + 1);
  if (gap >= 0) throw new Error(`${file}: snapshot line ${gap + 1} is missing or out of order`);
  const b64 = chunks.map((c) => c.text).join("");
  if (b64.length !== b.characters) throw new Error(`${file}: the snapshot is ${b64.length} characters, and its BEGIN line says ${b.characters}`);
  if (createHash("sha256").update(b64).digest("hex") !== b.sha) throw new Error(`${file}: the snapshot doesn't match its sha256`);
  const data = JSON.parse(gunzipSync(Buffer.from(b64, "base64")).toString("utf8"));
  return { data, note: begins.length > 1 ? `${begins.length} snapshots in it; the last was read` : "" };
}

/**
 * Each element's full path, built from its parent's. Two siblings never share
 * a step, since each step counts its place among its tag, so a path names one
 * element. Should two ever match all the same, the second gets a count, so
 * the two runs still pair them in order rather than one with the other's twin.
 */
function pathsOf(data, s) {
  const paths = new Array(s.n);
  const seen = new Map();
  for (let i = 0; i < s.n; i++) {
    const path = i === 0 ? data.segs[s.seg[i]] : `${paths[i - s.parent[i]]} > ${data.segs[s.seg[i]]}`;
    const k = (seen.get(path) ?? 0) + 1;
    seen.set(path, k);
    paths[i] = k > 1 ? `${path} (#${k})` : path;
  }
  return paths;
}

/**
 * One element's values by name. ::before and ::after each have a line saying
 * whether they draw and what (their `content`), which both runs always have,
 * and their other values only when they draw.
 */
function cellsOf(data, dec, s, i) {
  const cells = new Map();
  const put = (names, row, prefix) => names.forEach((name, k) => {
    if (!(prefix && name === "content")) cells.set(`${prefix}${name}`, row.values[k]);
  });
  put(data.props, dec.style[s.style[i]], "");
  put(data.geometry, dec.geom[s.geom[i]], "");
  const content = data.pseudo.indexOf("content");
  for (const [which, id] of [["::before", s.before[i]], ["::after", s.after[i]]]) {
    if (id < 0) {
      cells.set(which, "(draws nothing)");
      continue;
    }
    cells.set(which, `draws ${dec.pseudo[id].values[content]}`);
    put(data.pseudo, dec.pseudo[id], `${which} `);
  }
  return cells;
}

/** Flatten an object to dotted keys and JSON values. */
function flatten(obj, prefix = "", out = new Map()) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else out.set(key, JSON.stringify(v));
  }
  return out;
}

function runDiff(args) {
  const verbose = args.includes("--verbose");
  const files = args.filter((a) => !a.startsWith("--"));
  if (files.length !== 2) {
    console.error("usage: npm run dev:css-snapshot -- --diff <a.log> <b.log> [--verbose]");
    return 2;
  }
  let A = null;
  let B = null;
  try {
    A = readSnapshot(files[0]);
    B = readSnapshot(files[1]);
  } catch (e) {
    console.error(`  ${e.message}`);
    return 2;
  }
  const [a, b] = [A.data, B.data];
  a.surfaces = a.surfaces.map((s) => expand(a, s));
  b.surfaces = b.surfaces.map((s) => expand(b, s));
  const describe = (d) => {
    const css = Object.entries(d.meta?.viewers?.gm?.css ?? {}).map(([f, h]) => `${f} ${h.slice(7, 19)}`).join(", ");
    return `${d.surfaces.length} surfaces, Foundry ${d.meta?.viewers?.gm?.foundry}, system ${d.meta?.viewers?.gm?.system}, ${css || "no stylesheet recorded"}`;
  };
  console.log("css-snapshot diff");
  console.log(`  a  ${files[0]}: ${describe(a)}${A.note ? ` (${A.note})` : ""}`);
  console.log(`  b  ${files[1]}: ${describe(b)}${B.note ? ` (${B.note})` : ""}`);

  // The context: what the two runs were. A stylesheet's hash is expected to
  // differ; anything else here is a reason to read the style changes warily.
  const ma = flatten(a.meta);
  const mb = flatten(b.meta);
  const metaKeys = [...new Set([...ma.keys(), ...mb.keys()])].filter((k) => ma.get(k) !== mb.get(k));
  console.log(`\nWhat the runs were that differs (${metaKeys.length}):`);
  for (const k of metaKeys) console.log(`  ${k}: ${ma.get(k) ?? "(absent)"} -> ${mb.get(k) ?? "(absent)"}`);
  const sameLists = JSON.stringify([a.props, a.geometry, a.pseudo]) === JSON.stringify([b.props, b.geometry, b.pseudo]);
  if (!sameLists) console.log("  the two runs read different property lists, so only the properties both read can match");

  const da = decode(a);
  const db = decode(b);
  const bByKey = new Map(b.surfaces.map((s) => [s.key, s]));
  const aKeys = new Set(a.surfaces.map((s) => s.key));
  const onlyA = a.surfaces.filter((s) => !bByKey.has(s.key)).map((s) => s.key);
  const onlyB = b.surfaces.filter((s) => !aKeys.has(s.key)).map((s) => s.key);
  const groups = new Map();
  const note = (path, label, va, vb, surface) => {
    const key = [path, label, va, vb].join(SEP);
    if (!groups.has(key)) groups.set(key, { path, label, va, vb, surfaces: [] });
    groups.get(key).surfaces.push(surface);
  };
  let compared = 0;
  const touched = new Set();
  for (const sa of a.surfaces) {
    const sb = bByKey.get(sa.key);
    if (!sb) continue;
    compared++;
    const pa = pathsOf(a, sa);
    const pb = pathsOf(b, sb);
    const ib = new Map(pb.map((p, i) => [p, i]));
    const ia = new Map(pa.map((p, i) => [p, i]));
    pa.forEach((path, i) => {
      const j = ib.get(path);
      if (j === undefined) {
        // Only the topmost of a missing subtree.
        if (i === 0 || ib.has(pa[i - sa.parent[i]])) note(path, "(the element)", "present", "absent", sa.key);
        return;
      }
      const pseudo = (d, id) => (id < 0 ? "-" : d.pseudo[id].join);
      if (sameLists && da.style[sa.style[i]].join === db.style[sb.style[j]].join && da.geom[sa.geom[i]].join === db.geom[sb.geom[j]].join
        && pseudo(da, sa.before[i]) === pseudo(db, sb.before[j]) && pseudo(da, sa.after[i]) === pseudo(db, sb.after[j])) return;
      const ca = cellsOf(a, da, sa, i);
      const cb = cellsOf(b, db, sb, j);
      for (const [name, va] of ca) {
        // A name only one side has is a property only one run read, or a
        // pseudo-element's value where only one run draws it, which its
        // "::before"/"::after" line already reports.
        if (!cb.has(name) || cb.get(name) === va) continue;
        note(path, name, va, cb.get(name), sa.key);
        touched.add(`${sa.key}${SEP}${path}`);
      }
    });
    pb.forEach((path, j) => {
      if (ia.has(path)) return;
      if (j === 0 || ia.has(pb[j - sb.parent[j]])) note(path, "(the element)", "absent", "present", sa.key);
    });
  }

  if (onlyA.length || onlyB.length) {
    console.log("\nSurfaces in one run only:");
    for (const k of onlyA) console.log(`  only in a: ${k}`);
    for (const k of onlyB) console.log(`  only in b: ${k}`);
  }
  const list = [...groups.values()];
  console.log(`\nWhat differs, by element and property (${list.length}):`);
  let lastPath = null;
  for (const g of list.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))) {
    if (g.path !== lastPath) console.log(`  ${g.path}`);
    lastPath = g.path;
    const where = verbose || g.surfaces.length <= 3 ? g.surfaces.join(", ") : `${g.surfaces.slice(0, 3).join(", ")} and ${g.surfaces.length - 3} more`;
    console.log(`      ${g.label}: ${g.va} -> ${g.vb}    in ${g.surfaces.length}: ${where}`);
  }
  const elements = new Set(list.map((g) => g.path)).size;
  const differs = list.length > 0 || onlyA.length > 0 || onlyB.length > 0;
  console.log(`\n${differs ? "DIFFERENT" : "IDENTICAL"}: ${list.length} difference(s) on ${elements} element path(s), `
    + `${touched.size} element(s) with a changed style counted surface by surface, ${compared} surface(s) compared, `
    + `${onlyA.length + onlyB.length} surface(s) in one run only`);
  return differs ? 1 : 0;
}

/* ------------------------------------------------------------------------ */

const argv = process.argv.slice(2);
process.exit(argv[0] === "--diff" ? runDiff(argv.slice(1)) : await runProbe());
