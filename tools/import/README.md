# Content importers

Six importers — `barebones.mjs`, `marketplace.mjs`, `backgrounds-2e.mjs`,
`npc-careers-2e.mjs`, `vald.mjs` and `reliquary.mjs` — fetch the Cairn SRD's
markdown from **`yochaigal/cairn`** at run time. None of them
reads a copy of the SRD off the local disk or out of a checked-in snapshot, so a
rerun surfaces upstream changes rather than freezing whatever was true the day
it was first run. The SRD's game text is CC BY-SA 4.0, Yochai Gal — attribution
required, see the README.

The rest read something else:

- **INLINE transcriptions** — `class-backgrounds.mjs`, `glog-spells.mjs`,
  `glog-content.mjs` and `cairn-rules.mjs` carry their text in the script,
  because the source has no machine-readable form. The script is the artifact
  of record.
- **`docs/*.md`** — `system-docs.mjs` mirrors the Warden guides into a journal
  pack.
- **This repo's own packs and shipped folders** — `mounts.mjs` (its numbers are
  in the script; the beasts come from `src/packs/backgrounds-2e`),
  `spell-tables.mjs`, the post-import steps (`background-items.mjs`,
  `item-icons.mjs`, `table-icons.mjs`), the two art proposers, and
  `portraits.mjs`, which lists the shipped portrait and token folders.
- **Downloads you pass with `--src`** — `game-icons.mjs`, `tlomdev.mjs` and
  `lydia-comer.mjs`. They aren't reproducible from the network, so the
  committed art is the artifact of record.

`icons.mjs` is the odd one out: it fetches the class icons from game-icons.net.
And `tokens-from-png.mjs` isn't an importer at all; it re-encodes token art you
drop into `new-tokens/`.

## Run order

```
node tools/import/barebones.mjs      # gear gap, 100 backgrounds, 3 creation tables
node tools/import/marketplace.mjs    # prices onto pool items, shop-only goods, 3 shop tables
node tools/import/mounts.mjs         # mounts, transports, containers as Actors + their shop table
node tools/import/table-icons.mjs    # re-stamp every table row's img from the document it lists
npm run build:packs                  # src/packs -> packs   (stop Foundry first)
```

The order matters three times, and every case is a silent failure rather than an error:

- **barebones before marketplace** — the shop authors a market-only near-duplicate
  of anything it cannot find in the pool, so the Barebones gear has to exist first
  or you get a second "Sewing kit" beside the real "Sewing Kit".
- **mounts after marketplace** — marketplace wipes the whole marketplace table
  dir, which would delete the `Market: Transports & Containers` table mounts.mjs
  writes into it.
- **table-icons last** — a table row keeps its own copy of the `img` it was
  authored with, so rows written before the documents they list were re-arted
  show the old art until it runs.

These don't depend on the order above:

```
node tools/import/backgrounds-2e.mjs # rewrite the 20 2e backgrounds' TEXT
node tools/import/class-backgrounds.mjs # the shipped CUSTOM pack (7 class backgrounds)
node tools/import/glog-spells.mjs       # the GLOG spell pack (100 re-worded canon spells)
node tools/import/glog-content.mjs      # the GLOG Mishaps table + player handout
node tools/import/spell-tables.mjs      # the two spell tables — AFTER glog-content, which wipes tables-glog
node tools/import/npc-careers-2e.mjs # module/npc-careers-2e.json
node tools/import/portraits.mjs      # module/portrait-manifest.json
node tools/import/game-icons.mjs --src <dir>   # art/game-icons/ + its manifest
```

Like `tlomdev.mjs` and `lydia-comer.mjs`, `game-icons.mjs` is **not reproducible
from this repo**: its input is a hand-curated download from game-icons.net, so
which icons ship is a decision rather than a query. `art/game-icons/` and `art/game-icons/CREDITS.md` are
therefore the artifacts of record — committed, and rebuilt only when the
curation changes. Point `--src` at the unpacked download.

## What each one owns

| script | writes | source |
| --- | --- | --- |
| `barebones.mjs` | `backgrounds-barebones`, `tables-barebones`, + missing gear | `barebones/rules/barebones-character-creation.md` |
| `class-backgrounds.mjs` | `backgrounds-custom`, its one-off items in `background-items`, the Shield spellbook (also in `background-items` since the `more-spellbooks` pack was removed on 2026-09-14) | INLINE — "Backgrounds for Cairn" (Gordon McCormick, CC BY-SA 4.0 text), a PDF with no machine-readable upstream; the script is the artifact of record |
| `glog-spells.mjs` | `spellbooks-glog` (100 docs, `system.glog: true`) | INLINE — cairnrpg.com/hacks/glog-spells/ (CC BY-SA 4.0, stated on the page), no machine-readable form; transcription is VERBATIM including the page's own typos, and the script is the artifact of record |
| `glog-content.mjs` | `tables-glog` (the Mishaps 2–24 lookup) + `journals-glog` (the player handout — the system's first JournalEntry pack); both dirs wiped whole, except the `Spells — GLOG` table `spell-tables.mjs` owns in `tables-glog`, spared by its stable id | INLINE — cairnrpg.com/hacks/glog-magic/ (CC BY-SA 4.0, stated on the page); transcription VERBATIM including the page's own typos, the script is the artifact of record. **Run it after any extract**, same reason as spell-tables |
| `cairn-rules.mjs` | `journals-2e` (both entries; dir wiped whole) | INLINE — cairnrpg.com/second-edition/players-guide/ Overview & Principles + Core Rules (CC BY-SA 4.0, stated on every page); transcription VERBATIM, the script is the artifact of record |
| `system-docs.mjs` | `journals-docs` (the in-game Warden guides; dir wiped whole) | `docs/*.md` per its ROSTER — **rerun after editing any mirrored guide**, or the journal copy a Warden reads is the stale one |
| `vald.mjs` | `journals-vald` (one book entry, nine pages; dir wiped whole) | `second-edition/wardens-guide/vald.md` — throws on a link or a section-count change so an SRD edit forces a decision here |
| `reliquary.mjs` | `reliquary` (each relic an ordinary item type with `system.relic: true`) | `second-edition/wardens-guide/reliquary.md` — a header qualifier outside the known grammar is reported and left out, never guessed at: the relic is still written without it, and the run exits 1 |
| `spell-tables.mjs` | the "Spells — Canon (1d100)" table in `tables-2e` and the "Spells — GLOG" table in `tables-glog` (one file each, stable ids — the rest of both packs is untouched) | `src/packs/spellbooks` for canon; `spellbooks-glog` for GLOG — one document-uuid row per spellbook, alphabetical. These are the random-spell pool's shipped fallbacks (`module/config.js` `characterGenerator2e.spells`). **Run it after any extract, and after `glog-content.mjs`**: the table documents are importer-owned, so an extract that predates their first build sweeps the files |
| `backgrounds-2e.mjs` | text fields of `backgrounds-2e` | `second-edition/backgrounds/*.md` (20 files) |
| `background-items.mjs` | `background-items`: every item exactly one background grants (and nothing standard does), moved there out of `expeditionary-gear`, `tools`, `trinkets`, `weapons` and `armor` | `src/packs` itself. A post-import step: run it after an importer that authors gear into the type packs (`barebones.mjs` does). `background-items` has to stay in `CANONICAL_GEAR_PACKS` (`module/gear-data.js`), or the moved items stop resolving |
| `marketplace.mjs` | `marketplace`, `market-goods`, `cost` on pool items | `second-edition/players-guide/marketplace.md` + `marketplace-descriptions.csv` |
| `mounts.mjs` | `mounts-transports` (Containers / Mounts / Transports folders; dir wiped whole), the `Market: Transports & Containers` table in `marketplace` | self-contained (Barebones marketplace numbers), plus the beasts a 2e background grants, read from `src/packs/backgrounds-2e` |
| `npc-careers-2e.mjs` | `module/npc-careers-2e.json` | `resources/hirelings.md` |
| `portraits.mjs` | `module/portrait-manifest.json` | the shipped image folders |
| `tokens-from-png.mjs` | `art/jon-aspeheim/tokens/*.webp`, replaced in place | PNGs you drop in `new-tokens/` (gitignored). It refuses, short of `--force`, unless the PNGs name exactly the shipped tokens (none missing, none extra) and each one has a portrait of the same name. Rerun `portraits.mjs` afterwards |
| `game-icons.mjs` | `art/game-icons/` (2,275 svg + `CREDITS.md` + `license.txt`), `module/game-icons-manifest.json` | a curated game-icons.net download, via `--src` — or `--restamp`, which needs none |
| `tlomdev.mjs` | `art/tlomdev/` (the artist's category folders, `kettlewright-portraits/`, `CREDITS.md`, `license.txt`), `module/tlomdev-manifest.json` | the itch.io download of "Tlomdev's Tokens" via `--src`, plus Kettlewright's portrait files via `--kw` — or `--to-webp`, which re-encodes the shipped tree and needs neither |
| `lydia-comer.mjs` | `art/lydia-comer/`'s four gallery folders (`portraits`, `tokens`, `portraits-monsters`, `tokens-monsters`), `art/lydia-comer/CREDITS.md` and `module/lydia-manifest.json`. It never clears `art/lydia-comer/` itself, which also holds the logo and her licence | the artist's delivery folder via `--src` with `--set characters\|monsters`; with no `--src` it re-validates the shipped tree and regenerates the manifest and `CREDITS.md` from it, and `--to-webp` re-encodes the shipped tree |
| `icons.mjs` | `icons/*.svg`, the class icons for gear, spellbooks, transports, containers and monsters | game-icons.net, fetched as SVG. Its mapping is the same table as `icons/CREDITS.md`: add a row to one, add it to the other |
| `item-icons.mjs` | the top-level `img` of every doc in its item packs and `monsters` that has a class icon, set to that icon in `icons/`; an `img` outside this system's own `icons/` folder (`systems/air-bladder/icons`, `ICON_DIR` in `module/icons.js`), Foundry's `icons/svg/…` defaults included, counts as chosen by hand and is left alone unless you pass `--force`. Not `mounts-transports`, which `mounts.mjs` stamps itself | `module/icons.js`, the mapping the runtime uses. Run it after any pack re-import |
| `table-icons.mjs` | the `img` of every document result in the system's RollTable packs (never a text result's, never the table's own) | the document each result points at; a row pointing at a world document falls back to a name match against the Item and Actor packs. Run it after `item-icons.mjs` and any pack re-import |
| `monster-art.mjs` | the `img` and prototype-token art of `monsters` | the names themselves, matched against the gallery |
| `item-art.mjs` | the `img` of `armor`, `expeditionary-gear`, `market-goods`, `reliquary`, `tools`, `trinkets`, `weapons` | the names themselves, matched against the gallery |

**The two art proposers are not importers in the same sense** — nothing upstream
tells you which glyph a Dagger should wear. They read the pack names, propose,
and write only with `--apply`; both skip anything already carrying gallery art,
because that was chosen by hand and a machine should not overrule it. Both keep
an explicit table of judgements, and `item-art.mjs --search-only` shows what the
algorithm would say without one. **After either, run `table-icons.mjs`**: a
RollTable result stores its `img` as a snapshot rather than reading the document
it references, so re-arting an item leaves every table that lists it stale.

`marketplace-descriptions.csv` and `background-archetypes.csv` are **ours**, not
upstream's: the SRD price list is names and numbers with no flavour text, and
Fighter/Wizard/Thief appear nowhere in the 2e text at all.

## What the importers share

`lib.mjs` holds what the offline importers used to copy into every file:
`idFor` (a seed hashed into a document `_id`, with its `ALPHA`), `y` (the YAML
scalar quoter), `embeddedStats` (the `_stats` lines every journal page and table
row carries), the journal builders `page` and `journalShell`, and
`spellTableId`. `cairn-rules.mjs`, `glog-content.mjs`, `system-docs.mjs`,
`spell-tables.mjs` and `mounts.mjs` import from it. The other two shared files
are `uuid.mjs` (`packUuid`, for the table importers) and `svg-size.mjs` (for the
two icon importers).

Two things to know before you edit it:

- **It has to stay side-effect-free.** Importing it mustn't read a file, look
  at argv or write anything. An importer does its work the moment it's loaded,
  so one importer can't import another, and that's why what they share lives in
  a file of its own.
- **It makes shipped `_id`s.** Change `idFor`, `ALPHA` or a seed and documents
  ship under new ids, and every uuid a world has stored for them stops
  resolving. No gate reads importer code. Prove an edit in two scratch clones,
  one without it and one with it: run every importer that uses the file in each,
  in the order above, and compare a hash of everything they write. An importer
  writes into the checkout its own file sits in (its root comes from
  `import.meta.url`), not the current directory, so run each clone's own copy
  and never this tree's.

The network importers that copy these helpers (`barebones.mjs`,
`marketplace.mjs`, `reliquary.mjs`, `backgrounds-2e.mjs` and `vald.mjs`) still
keep their own copies. Proving a move
for them means fetching `yochaigal/cairn` twice with nothing changing upstream
in between. `vald.mjs`'s journal builders aren't these ones anyway: its pages
show their titles, its festival pages carry the flags the calendar reads, and
its `journalShell` takes a sort. And
`class-backgrounds.mjs` and `glog-spells.mjs` make their ids another way
(`stableId`), so moving them onto `idFor` would change every id they ship.

## The Warden tables have no importer either

`warden-encounters`, `warden-travel`, `warden-npcs`, `warden-monsters` — 26
RollTables — were authored once from cairnrpg.com, which publishes the same
CC BY-SA text as this repo's other sources. They are verified rather than
regenerated:

```
npm run check:warden        # no Foundry needed; fetches the SRD, diffs the packs
```

Regenerating them would destroy work a parser cannot reproduce. The SRD gives
these as multi-column rows; ours merge them into one presentable string, and —
more importantly — rewrite the SRD's *website* cross-links to name our own
compendium tables, which is the only form that is useful inside a VTT. The
checker knows the difference: the 14 verbatim tables are compared exactly, the 11
composed ones by containment after markup is normalised away, and every inline
rewrite is declared in `REWRITES` so an upstream rewording still trips it.

`Warden: NPC - What Do They Want?` is third-party (Modular Rules & Procedures
hack) and is reported as skipped, never silently passed.

## The gear pool has no importer, and that is deliberate

`src/packs/{expeditionary-gear,tools,trinkets,weapons,armor}` — the
bespoke 2e items that backgrounds, bonds and hirelings grant by name — are
**checked-in content, maintained by hand or in Foundry**, not generated.

They were bootstrapped once from the predecessor fork's inline gear records by two
scripts (`gear-2e.mjs`, `port-2e-content.mjs`) that have since been deleted, along
with the dependency on that repo. They are not coming back, because the data they
read cannot be recovered from the SRD: an item granted by a choice table appears
only in prose, and the SRD bolds the *salient noun*, not the item — `**eye**`,
`**foot**` and `**arm**` sit in exactly the same markup as `**Oil Can**`. A parser
over that authors a pack full of body parts. The curated references are worth more
than the reproducibility would be.

What protects the pool instead is an invariant, checked against a live world:
`tools/dev/e2e-gear.mjs` harvests every name any grant path can hand a character
— starting gear, choice-table options, bond payloads, hireling loadouts — straight
out of the shipped packs, and fails if a single one does not resolve. Add content
and it is covered immediately; delete an item something references and the probe
says so. That is the guarantee the importer used to give, enforced closer to what
actually ships.
