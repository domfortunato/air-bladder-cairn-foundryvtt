/**
 * What the offline importers share: the id hash, the YAML scalar quoter, the
 * `_stats` lines an embedded record carries, the journal builders and the spell
 * tables' id. cairn-rules.mjs, glog-content.mjs, system-docs.mjs,
 * spell-tables.mjs and mounts.mjs import them from here. Each used to keep its
 * own copy, and the copies were identical.
 *
 * THESE MAKE SHIPPED _ids. `idFor` turns a seed into the `_id` a document ships
 * with, and every world stores uuids built from those ids. Change ALPHA, the
 * hash, the slice or a seed and those uuids stop resolving, and no gate reads
 * importer code to catch it. Prove an edit here the way the move was proved:
 * run every importer that uses this file before and after the edit, in two
 * scratch clones rather than the working tree, and compare a hash of everything
 * each one writes.
 *
 * KEEP IT SIDE-EFFECT-FREE: no file reads, no argv, nothing that runs on
 * import. An importer does its work the moment it's imported, so one importer
 * can't borrow from another, and that's why what they share lives here.
 *
 * The network importers that copy these still keep their own: all of
 * barebones, marketplace, reliquary, backgrounds-2e and vald have their own
 * `y`, all but backgrounds-2e their own `idFor`, and barebones, marketplace
 * and vald their own embedded `_stats` lines. Their `y` still carries the
 * `\[` the one here keeps too (see `y`). Proving a move for them means
 * fetching yochaigal/cairn twice and trusting it didn't change in between, so
 * they were left alone. vald's journal builders
 * aren't these ones anyway: its pages show their titles, its festival pages
 * carry the flags the calendar reads, and its journalShell takes a sort.
 * class-backgrounds.mjs and glog-spells.mjs make their ids another way
 * (`stableId`), and moving them onto `idFor` would change every id they ship.
 */
import crypto from "node:crypto";

const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** A 16-character document id from a seed: the first 16 bytes of the seed's
 *  sha256, each mapped onto ALPHA. The same seed always gives the same id. */
export const idFor = (seed) => [...crypto.createHash("sha256").update(seed).digest().subarray(0, 16)]
  .map((b) => ALPHA[b % ALPHA.length]).join("");

/** A YAML scalar: bare unless it holds a YAML indicator character, starts
 *  with - or ?, or has whitespace at either end, and otherwise single-quoted
 *  with any `'` inside doubled. It doesn't look at how YAML will type a bare
 *  value, so don't hand it a string that reads as a number, a boolean or null
 *  ("100", "true", "~"), or one with a newline: quoted or not, a newline
 *  breaks the file. Every caller today passes a name, an image path or HTML. */
export const y = (s) => {
  const str = String(s);
  if (str === "") return "''";
  // eslint-disable-next-line no-useless-escape -- moved byte for byte; `\[` and `[` match the same here, and the network importers' copies keep it too
  if (/[:#{}\[\],&*?|<>=!%@`'"]/.test(str) || /^\s|\s$/.test(str) || /^[-?]/.test(str)) {
    return `'${str.replace(/'/g, "''")}'`;
  }
  return str;
};

/** The `_stats` lines every embedded record (a journal page, a table row)
 *  carries, in Foundry's own extract form, with the record's fields at
 *  `indent`. Without them the server reads the record as pre-V10 and migrates
 *  it on the first world launch after every install (review #34 findings 13
 *  and 176). '14.365' is the build that extract form came from; check:fields
 *  only refuses a coreVersion newer than system.json's minimum. */
export const embeddedStats = (indent) => [
  `${indent}_stats:`,
  `${indent}  coreVersion: '14.365'`,
  `${indent}  systemId: null`,
  `${indent}  systemVersion: null`,
  `${indent}  createdTime: null`,
  `${indent}  modifiedTime: null`,
  `${indent}  lastModifiedBy: null`,
  `${indent}  compendiumSource: null`,
  `${indent}  duplicateSource: null`,
  `${indent}  exportSource: null`,
];

/** One text page, as a list item for journalShell's `pages`. Its title is
 *  hidden, and it inherits the entry's ownership (-1). */
export const page = (ownerId, pageId, name, content, sort) => [
  `  - _id: ${pageId}`,
  `    name: ${y(name)}`,
  "    type: text",
  "    title:",
  "      show: false",
  "      level: 1",
  "    text:",
  `      content: ${y(content)}`,
  "      format: 1",
  `    sort: ${sort}`,
  "    ownership:",
  "      default: -1",
  "    flags: {}",
  ...embeddedStats("    "),
  `    _key: '!journal.pages!${ownerId}.${pageId}'`,
].join("\n");

/** A JournalEntry around `pages` (page's output), as the whole text of its
 *  YAML file. */
export const journalShell = (id, name, pages) => [
  `_id: ${id}`,
  `name: ${y(name)}`,
  "pages:",
  ...pages,
  "folder: null",
  "sort: 0",
  "ownership:",
  "  default: 0",
  "flags: {}",
  "_stats:",
  "  systemId: air-bladder",
  "  coreVersion: '14.365'",
  `_key: '!journal!${id}'`,
  "",
].join("\n");

/** A spell table's stable id, one per pool ("canon" or "glog").
 *  spell-tables.mjs writes each table under it, and glog-content.mjs uses the
 *  GLoG one to spare that table when it wipes tables-glog. Both import it from
 *  here, so the id's prefix is written once. The pool key isn't: "glog" is
 *  written in spell-tables.mjs's TABLES and again in glog-content.mjs. Change
 *  it in both places or not at all; change either and the table ships under
 *  a new _id. */
export const spellTableId = (seed) => idFor(`air-bladder-spell-table:${seed}`);
