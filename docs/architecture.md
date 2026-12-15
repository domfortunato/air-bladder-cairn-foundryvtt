# How Air Bladder is put together

A map of the code, for anyone who needs to see the shape of the system before
touching it — a contributor sizing up a change, a reviewer deciding whether a
claim is plausible, or the maintainer working through it a piece at a time.

It is a map, not a specification. It says where things are, which parts depend
on which, and which parts are genuinely hard. It does not restate what the code
says; the code and its comments do that at length.

Two companion documents: [`provenance.md`](provenance.md) records who authored
what, and [`release-testing.md`](release-testing.md) lists every automated check
and when to run it. `CLAUDE.md` in the repository root is the working notes —
candid, dated, and argumentative, and the best record of *why* anything is the
way it is.

**This document names files and functions, not line numbers.** A line number in
prose is a copy that goes stale on the next commit, and a guide that sends you
to the wrong line is worse than one that sends you to the right file. Function
names here are greppable and stable. When you want a line, ask the repository:

```
git grep -n "_prepareContext" -- module/
```

---

## The one-paragraph version

`system.json` names exactly one JavaScript file, `module/cairn.js`. Everything
that runs in the browser is reachable from that file's imports; nothing else in
the repository executes at all. It imports 35 of the system's 53 JavaScript
files statically (one more, `weather-log.js`, through `import()`),
registers the document classes, sheets and settings, subscribes to 21 named
hooks (20 of Foundry's and one of its own) and one socket channel, and then
gets out of the way.
Play happens inside two document classes, two sheet classes, a combat tracker,
and a set of feature files that mostly do not know about each other.

---

## How big it actually is

| | |
|---|---|
| `module/`, physical lines | **~47,400** |
| `module/`, code lines | **~18,900** |
| Comment and blank share | **~60%** |
| JavaScript files | 53 |
| Handlebars templates | 34 files, ~3,900 lines |
| Stylesheet | 1 file, ~6,000 lines |
| Compendium source documents | ~1,140 YAML files across 29 packs |
| Interface translations | 7 languages, plus 1 content overlay |
| Development tooling | ~101,300 lines of `.mjs`, none of it shipped to a browser |

Rounded on purpose, every row measured 2026-11-21, after the Equip round and
review #36 (the time before was 2026-11-01, review #34), except the tooling
row, re-measured 2026-12-15 when the importers' shared `lib.mjs` landed. An exact line
count in prose drifts with every commit, and this table did, the day after it
was written (review #27) — and again when one row was re-measured and the rest
kept the old date (review #34 finding 261). A **code line** is a line carrying
at least one token outside a comment, by a JavaScript tokenizer (acorn), so a
`//` inside a string or a regex is not taken for a comment.

**Do not size a job here with `wc -l`.** More than half of `module/` is prose.
`connections.js` is 352 physical lines of which 86 are code; `compendium.js` is
383 of which 96; `art-picker.js` is 617 of which 309. The ratio is not uniform,
either, so scaling a page count by half is also wrong.

The code figure counts non-blank lines outside comments, with quotes and
template literals handled so that a `//` inside a string is not mistaken for a
comment. Different tools will give slightly different answers. The ratio is the
point, not the third digit.

---

## The boot, in four moments

Foundry loads a system by reading its manifest and then firing a fixed sequence
of hooks. Air Bladder does something at each of them, and *which* moment a thing
happens in is load-bearing more often than it looks.

**The manifest.** `system.json` declares one entry point (`module/cairn.js`),
one stylesheet, 29 compendium packs, a socket channel, and the document subtypes
— three for Actor (`character`, `npc`, `hireling`) and seven for Item. It also
declares each subtype's `htmlFields`, which is a security control rather than
metadata: the Foundry *server* never loads the data models, so a rich-text field
missing from the manifest is never sanitized. `npm run check:fields` holds the
manifest and the models in step.

**`init`** — before any world data exists. Everything structural happens here:
the document classes and their data models are attached to `CONFIG`, the sheets
are registered, the settings are registered, the Handlebars helpers are
installed, and the socket listener is attached. Nothing may read a document at
`init`, because there are none yet.

**`setup`** — settings are readable, no interface has rendered. Exactly one
thing uses this window, and it needs it: when the "Warden" title is switched on,
the localized Game Master role labels are overwritten before any panel that
reads them draws.

**`ready`** — the world is loaded and the interface exists. This is where the
world migrations run, where the clock is attached to the interface, and where
anything that has to read or write a document lives. Several `ready` callbacks
are guarded to the *active* GM alone, so that a table with two Wardens does not
run a migration twice. The migrations themselves sit in `migrations.js`, which
registers no hook: the boot file's GM `ready` hook keeps the guards, waits for
the settings-namespace migration, and then calls `runWorldMigrations`.

Two traps recorded in the code and worth carrying into any new work:

- **Hook callbacks are never awaited.** Foundry calls them inside a synchronous
  try/catch, so registration order is not execution order past the first
  `await`. Where one `ready` callback must observe another's result, the code
  shares a promise between them rather than relying on order.
- **A world setting reaches other clients only through its own `onChange`.**
  Writing a setting on one client does not notify the others by itself.

---

## The import graph, in tiers

Sorting the 53 files by the longest chain of internal imports beneath each one
gives this. Tier says **how much has to exist before a file can load** — not how
complicated it is. `table-banner.js` sits at tier 9 and is 116 lines of code.

| Tier | Files |
|---|---|
| **0** — no internal imports at all | `actor/tab-rail.js`, `art-paths.js`, `compendium.js`, `config.js`, `i18n-content.js`, `icons.js`, `light-sources.js`, `settings-menus.js`, `welcome-data.js` |
| **1** | `settings.js`, `data-models.js`, `gear-data.js` |
| **2** | `utils.js`, `connections.js`, `portraits.js`, `welcome.js`, `change-log.js` |
| **3** | `art-picker.js`, `combat.js`, `game-time.js`, `glog.js`, `in-hand.js` |
| **4** | `calendar-events.js`, `gear.js`, `grimoire.js`, `item/item.js`, `macros.js`, `migrations.js` |
| **5** | `item-offer.js`, `marketplace.js`, `party-pile.js`, `vald-calendar.js`, `weather-log.js` |
| **6** | `actor/actor.js`, `party-sheet.js`, `watch-clock.js` |
| **7** | `character-generator.js`, `damage.js` |
| **8** | `actor/print-page.js`, `damage-card.js`, `encounters.js`, `faction-generator.js`, `item/item-sheet.js`, `kettlewright-import.js`, `monster-generator.js`, `take-over.js`, `warden-damage.js` |
| **9** | `actor/actor-sheet.js`, `content-display.js`, `player-relay.js`, `table-banner.js`, `warden-dashboard.js` |
| **10** | `cairn.js` |

Measured over static `import` and `export … from`, in BOTH quote styles.
Dynamic `import()` is left out, because it does not have to exist before a file
loads. `damage.js` is the one module that writes its imports in single quotes.
An earlier measurement missed them and put it in tier 0, along with the two
files above it (review #34).

The other measure worth having is the reverse one — how many files import each
file. It identifies the shared vocabulary, which is the part you cannot avoid
learning:

| Imported by | File | What it is |
|---|---|---|
| 28 | `i18n-content.js` | the content-translation overlay; every displayed name goes through it |
| 28 | `settings.js` | every behavioural switch, the scope every document flag is filed under (`FLAG_SCOPE`), and the Omen and traits gates the sheet and its printed page share (`omenVisible`, `traitsVisible`) |
| 24 | `utils.js` | dice formulas, damage helpers, the Attack window and the "which one?" picker |
| 15 | `compendium.js` | every lookup into a compendium pack, and the unlock and relock around a write into a locked one (`withUnlockedPack`) |
| 12 | `in-hand.js` | what's in hand: held shields, lights and books, Hands full, Both hands, lighting and its chat card; the light vocabulary the loadout's light band reads too (`isLightGear`, `LIGHT_FUEL`); and what a Grimoire is (`isGrimoireBook`) |
| 10 | `character-generator.js` | generation, and the helpers other features borrow from it |
| 10 | `data-models.js` | the schemas, the named role lists (`NPC_ROLES` and its three subsets), each role's label key (`ROLE_LABEL_KEYS`) and the npc/hireling type pair (`NPC_ACTOR_TYPES`) |
| 9 | `icons.js` | the class-art table, and the Kind and role vocabulary the shop, generation and `mounts.mjs` share (`TRANSPORT_KINDS`, `ROLE_OF_KIND`, `KIND_OF_ROLE`) |
| 8 | `gear.js` | gear resolution, loadout order and capacity verdicts |
| 8 | `glog.js` | the GLoG hack's two switches (`glogEnabled`, `grimoiresEnabled`) and its conversion |
| 8 | `item/item.js` | the Item document class, and the Spellscroll option in core's Create Item dialog |
| 7 | `config.js` | `CONFIG.Cairn`: the declared tables and dice tiers |
| 7 | `connections.js` | the connection cap (`MAX_CONNECTIONS`), the ownership a connection grants and a break leaves, how a connect or break that a player's client might make writes that ownership (`ownershipFields`, then `askWardenToSync`), and the GM-side write a player's connect or break asks for (`syncPendingOwnership`) |
| 6 | `game-time.js` | watches and the calendar |
| 6 | `party-pile.js` | the Party folder (`findPartyFolder`, `partyFolderId`) and the Dropped Item Pile: what a pile is (`isDroppedPile`), the drop onto it (`dropItemToPile`) and the Warden's half of that drop (`handlePileQuery`) |

These are static imports, counted the same way as the tiers. Four rows also
have importers that reach them only through `import()`: `character-generator.js`
(the Actor class and the dashboard), `glog.js` (`settings.js`,
where the `import()` breaks a cycle, since `glog.js` imports `settings.js`),
`party-pile.js` (`character-generator.js` and `kettlewright-import.js`, for
the Party folder) and `utils.js` (`settings.js`).

Two files are imported by nothing: `cairn.js`, because it is the entry point,
and `weather-log.js`, which `cairn.js` reaches through a dynamic `import()` so
that a player's client never fetches it.

---

## The spine

Six things carry roughly half the logic, and nothing routes around them.

1. **`module/cairn.js` — the boot and the switchboard.** Registration, 30
   hook subscriptions (29 of them name 21 hooks between them, one of which,
   `cairnWeatherChanged`, is the system's own; the other sits in a loop over
   a list of hook names), the socket listener, and the GM `ready` hook that
   runs the world migrations. The migrations themselves moved to
   `migrations.js` on 2026-12-15, and the player relays the listener hands on
   moved to `player-relay.js` the same day, which took cairn.js from 1,274
   code lines, the third-largest file in the system, to 442, the twelfth.
   It's still three unrelated jobs sharing an address.

2. **`module/settings.js` — the switches.** 59 setting registrations, grouped
   into four submenus by one declaration (`SETTING_GROUPS`) that both the
   registration code and the tests read. Twenty-eight files import it. If a
   behaviour has an "unless the Warden turned it off" clause, it is here.

3. **`module/data-models.js` — what a document *is*.** Nine schema classes over
   a shared base, built from seventeen small field factories (`str`, `int`,
   `bool`, `vitals`, `capacity`…). Two-thirds of the file is prose explaining
   the choices. This replaced Foundry's older `template.json`, which is gone.

4. **`module/actor/actor.js` — the Actor lifecycle.** Creation defaults,
   derived data, the rename that follows an actor onto its placed tokens, and
   the role switchboard that replaces Foundry's Create Actor dialog. This is
   where Foundry's document model has to be understood properly rather than
   worked around. The change log is the Actor's too: since 2026-12-15 its
   tables, card and posters sit in `change-log.js`, and the Actor's update
   and descendant-document overrides call them, in the order they always
   have. The only other file that imports it is the boot file, for its chat
   hook.

5. **`module/actor/actor-sheet.js` — the actor sheet.** 2,573 code lines,
   about 14% of all the logic in the system, in one class, and since
   2026-11-20 the one sheet every actor type and role opens in. It is the
   largest single thing to learn and the one most changes touch.

6. **`module/i18n-content.js` and `module/compendium.js` — content in and out.**
   Every compendium lookup goes through one; every user-visible *content* name
   goes through the other. Between them they are imported by more files than
   anything else, and both are small. `compendium.js` is 96 lines of code with
   no classes, no interface and no state, which makes it the best first real
   file in the repository. It also holds `withUnlockedPack`, the unlock and
   relock around a write into a locked world pack, which the migrations and
   the GLoG sweep share.

---

## The leaf features

Nineteen files are imported statically only by the boot file or by a sheet,
which means **no other feature needs them to load**. The actor sheet's printed
page, `actor/print-page.js`, counts as part of that sheet here, because only the
sheet imports it (so `grimoire.js`, which it imports too, is still a leaf).
`content-display.js`, the content overlay's display hooks, counts as part of
the boot file for the same reason (so `encounters.js`, whose table resolver it
borrows, is still one), and so does `player-relay.js`, the player relays the
boot file's socket listener hands on (so `kettlewright-import.js`, whose
import it runs for a player, is still one too).
Each can be read, understood and changed on its own once the spine is familiar:

`actor/print-page.js` · `art-picker.js` · `combat.js` · `content-display.js` · `damage-card.js` · `encounters.js` · `faction-generator.js` ·
`grimoire.js` · `item-offer.js` · `kettlewright-import.js` · `macros.js` ·
`migrations.js` · `monster-generator.js` · `player-relay.js` · `table-banner.js` ·
`warden-dashboard.js` · `watch-clock.js` · `weather-log.js` · `welcome.js`

Four of them are also fetched by another feature through `import()`, at the
moment it needs them: `monster-generator.js` by `character-generator.js`,
`grimoire.js` by `party-pile.js`, `watch-clock.js` by `settings.js`, and
`faction-generator.js` by `warden-dashboard.js`. Those edges aren't in the
tiers, but they are dependencies: the functions each caller pulls out of the
`import()` are part of that leaf's contract.

Six more are shared by a few features rather than the system:
`vald-calendar.js` (imported by the boot file, the dashboard and the clock),
`calendar-events.js` (by the Vald calendar, the weather log and the party pile),
`warden-damage.js` and `party-sheet.js` (each by the dashboard alone, whose pages they are since
2026-11-21), `actor/tab-rail.js` (by the actor sheet and the dashboard, both of which hang its rail, and by `settings.js` for the default side and to move every rail when the side changes),
and `portraits.js`, the portrait and gallery code (by the character generator,
the art picker and the migrations' login portrait scan; the sheet, the monster
generator and the Kettlewright importer reach it through the generator, which
re-exports every name in it, the Actor class's `_preCreate` reaches
`randomPortraitPair` through an `import()` of the generator, and `settings.js`
fetches it directly through `import()` when the custom portrait folder
changes). `settings-menus.js`
is a leaf of `settings.js` rather than of the system, and `welcome-data.js` a
leaf of `welcome.js` (it has no Foundry in it, so `tools/build-readme.mjs`
reads it too: README.md's top and bottom are the welcome window's words).
`i18n-content.js` is read by the tools the same way: its top level has no
Foundry in it, so `tools/i18n` imports `normalizeKey` and `JOURNAL_BLOCKS` from
it instead of keeping copies. `gear-data.js` is a leaf of `gear.js` for the same
reason: it holds the gear pool's pack lists, the grant aliases, the two
spell-grant parsers and `buildGearItem`, with no Foundry in it, so the importers
and audits under `tools/` import it rather than each keeping a copy, and
`npm run check:refs` loading it in Node is what keeps it that way. `gear.js`
re-exports all six names, which is how the rest of the system and the probes
still reach them. `party-pile.js` is NOT a
leaf: the Actor class, its sheet, the Party sheet and the damage card import it as well as the boot file, because
the pile's identity test (`isDroppedPile`) and the drop sit under every actor.
`light-sources.js` isn't one either: it has no imports of its own, and `in-hand.js`,
`utils.js`, the actor sheet and the Party sheet all read the light table and the
badge icons from it. `in-hand.js` came out of `gear.js` on 2026-12-15 (207 code
lines; `gear.js` kept 153). It holds the light vocabulary as well as what's in
hand, because loadout order reads that vocabulary too: `gear.js` imports it from
`in-hand.js`, never the other way round, and doesn't re-export any of it, so
every other importer names `in-hand.js` itself.
`marketplace.js` and `take-over.js` left this list on 2026-09-15, when
`table-banner.js` began importing both: the aisle helper, the alphabetical
predicate and the re-sort from the first, the button-to-table lookup from the
second. The row hook that keeps every read world table rollable lives in
`table-banner.js` too, beside the banner it makes true.

This is the practical consequence: **a change to a leaf feature cannot break
another feature except through the spine**, or, for those four, through the
functions their `import()` callers name. That is worth checking before
estimating the blast radius of any change.

---

## Long is not the same as hard

Several of the biggest files are repetitive rather than complex, and reading
them line by line wastes days.

- **`settings.js`** is 59 near-identical registration calls. Read two of them
  and you have read the file; the interesting part is `SETTING_GROUPS` at the
  top and the menu registration at the bottom.
- **`data-models.js`** is nine schemas assembled from the same handful of field
  factories, and two-thirds prose.
- **`config.js` and `icons.js`** are lookup tables with no logic at all.
- **Declarative blocks inside otherwise-logical files** should be skimmed, not
  studied: `PANELS` in `warden-dashboard.js` is a 147-line table declaring
  47 of the dashboard's buttons (39 table draws, four combined draws and
  four Create buttons), and `VALD_CALENDAR_CONFIG` in
  `game-time.js` is a calendar written out as data.

The inverse also holds. `item-offer.js` is only 543 code lines and is one of
the hardest things here.

---

## The five places where "explain it" is a real test

1. **`_prepareContext` in `actor/actor-sheet.js`** — the sheet's whole context
   object, re-run on *every* committed keystroke because `submitOnChange` is
   on. That is why the pack-document cache exists near the top of the same
   file: without it, every keystroke would re-read compendium packs. About 195
   lines of its own. It leaves the inventory rows to `#inventoryRows` (about 70
   lines, with `#annotateRow` annotating each character's row) and hands each
   sheet type's part to `_prepareCharacterContext` or `_prepareNpcContext`
   (about 190 and 230 lines), which share `_computeStatContext` and
   `_prepareBiographyContext`.

2. **`fillPrintPage` in `actor/print-page.js`** — about 350 lines that write
   a whole document into a browser window its caller opened. Self-contained, and
   unlike anything else in the system. It was a method of the sheet until
   2026-12-15 and still takes the sheet as an argument, for its actor and for
   three of the helpers the screen uses (`_sortItemsForDisplay`,
   `_itemNamespaces`, `_buildTraitSentence`).

3. **The socket listener in `cairn.js`, the player relays in
   `player-relay.js`, and the migrations in `migrations.js`** — one 96-line
   listener that dispatches every message on the system's socket channel and
   answers only two of them in place (showTable and ownershipSync); the two
   request-and-reply brokers, `handlePileQuery` and `handleChoiceQuery`, ride
   core's `User#query` through `CONFIG.queries` instead. Behind the listener,
   the privilege boundary a player's Create PC, Kettlewright import and
   background grants cross, where every check those requests meet sits
   (`handleRelaySocket`, 357 lines, most of what was a 432-line listener until
   2026-12-15, and `handleGrantActors`, 129); and the world migrations: the
   `phase` chain in `runWorldMigrations`, which the GM's `ready` hook in
   `cairn.js` calls, and whose list is the one to read.
   Most record a done-marker setting and run once;
   `migrateIconsToSvg`, `migrateScrollsToSpellbooks` and `removeGrantNotes`
   keep none and re-check on every GM load, finding nothing left to change.
   The migrations have the highest consequence per line in the repository:
   they rewrite documents in somebody's world, with no undo.

4. **The document lifecycle in `actor/actor.js`** — in particular the rename
   that propagates to placed tokens. An unlinked token's rename travels through
   a request rewrite inside Foundry's own backend, so the obvious hook for it
   never fires. Understanding *why* is understanding Foundry's document model.

5. **`_decomposeTimeYears` in `game-time.js`** — 49 lines that reimplement
   Foundry's leap-year arithmetic in order to fix a bug in the shipped client.
   Its correctness argument is a round-trip property test over 2,000 dates, not
   a reading of the code. The hardest pure logic here.

Add `item-offer.js` to that list. It is a two-client protocol with a
single-writer state machine, and it has one of the lowest comment ratios of
the large files. Its automated probe also has a recorded intermittent failure
that was investigated, left unattributed, and written down rather than papered
over — the header of `tools/dev/e2e-item-offer.mjs` records what was tried and
what each attempt did.

---

## What is not hand-written logic

Worth knowing before anyone counts lines and draws a conclusion.

- **Five JSON manifests live inside `module/`** and look like source: the
  game-icons manifest alone is 2,471 lines. All five are generated by
  `tools/import/` and fetched at runtime. Together, 3,616 lines.
- **Everything under `src/packs/` and `packs/`** is game content — about 1,140
  YAML documents compiled into 29 compendium packs (the table above is the one
  place the figure is kept; this line used to carry its own copy, which drifted
  by two hundred when the More Spellbooks pack left).
- **`lang/`** is translation data.
- **`art/` and `icons/`** are images: roughly 2,900 gallery images plus 25
  interface icons. Provenance for every set is in
  [`provenance.md`](provenance.md).
- **`tools/`** never reaches a browser. It holds 114 browser probes
  (`tools/dev/e2e-*.mjs`), 27 scripts under `tools/import/` (three of them,
  `lib.mjs`, `uuid.mjs` and `svg-size.mjs`, are code the importers share), and
  the offline gates and translation tooling — around 101,300 lines, more than
  twice the system itself. [`release-testing.md`](release-testing.md) lists what
  each probe covers.

---

## How to read this repository's comments

Fifty-eight per cent of `module/` is prose, and it is not written in the usual
way. It is a running argument the project has had with itself, with dates, and
much of it is **history rather than specification**: "this was true for a day
and was reversed", "this comment claimed the opposite of the line beneath it for
months".

So read in this order: **the code, then the comment, then check the comment
against the code.** A correct-sounding comment sitting on contradicting code
reads as verification, which is exactly how such disagreements survive review.
There is at least one recorded case here of a stale comment naming a mechanism
that had been deleted a month earlier.

The same applies to `CLAUDE.md` and the subsystem notes it points to in
`docs/working-notes/`, which are the same material and have carried stale claims
for weeks at a time. Both are valuable precisely because
they record reversals, but neither is authoritative about the current state. The
code is.

Where a comment cites Foundry itself, the order of authority is fixed: **the
shipped client outranks the documentation.** Only the client states deprecation
and removal versions. The published API pages carry no version boundaries at
all, and Foundry's GitHub repository is an issue tracker with no source in it.

---

## Where to start

Not file order, and deliberately not size order:

1. `system.json` and the `init` hook in `cairn.js` — what a system *is*.
2. `compendium.js` — no classes, no interface, no state.
3. `settings.js` — read two registrations, then `SETTING_GROUPS`.
4. `data-models.js` — what a character and an item are made of.
5. `item/item-sheet.js` — a small sheet is a gentler introduction to Foundry's
   object model than the document lifecycle is.
6. `item/item.js` and `actor/actor.js` — the documents themselves.
7. `damage.js`, `gear.js` and `in-hand.js` — the rules in play.
8. `actor/actor-sheet.js` — the big one, last of the spine.

Then the leaf features in any order, and the migrations in `migrations.js` last,
because they are the highest consequence per line.

One thing worth reading early for its own sake: the two guard wrappers near the
top of `actor-sheet.js`, `mayRandomize` and `owned`. Each takes a function and
returns a wrapped one, and between them they are applied seventy-seven times,
every one of them in the single action table just below.
They are ordinary functions rather than arrow functions, deliberately, because
the wrapped call needs Foundry's `this`. That one pattern explains a large
amount of the file.

---

## Keeping this document honest

Every count here was measured on the working tree, not estimated, and every
function named was opened. Counts drift; the structural claims drift more
slowly. If you are relying on a number, re-measure it — the commands are short
enough that no number here is worth trusting over the repository.

What should be corrected rather than tolerated: a named function that no longer
exists, a file listed as a leaf that something else has started importing, or a
tier that a new import has moved. Those are the claims that mislead.
