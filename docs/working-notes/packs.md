# Pack YAML and the build guard (detail)

Moved word for word from CLAUDE.md (2026-11-01); CLAUDE.md points here.

The rule itself, and EXTRACT BEFORE YOU BUILD, stay in CLAUDE.md (Deliberate deviations).

  - The guard compares against `.pack-sync.json` using `canonicalDoc` (meaning, not
    bytes). **`MARKER_FORMAT` and `GOLDEN` move together.** `GOLDEN`, beside
    `MARKER_FORMAT` in `tools/pack-guard.mjs`, is what this format's fingerprint
    makes of a fixture document and a fixture pack. Change `canonicalDoc` or
    `packFingerprint` in a way the fixtures exercise and the self-test fails on
    the hashes. It doesn't check the number: new hashes under the old number pass
    it, and then every existing marker is compared with fingerprints that mean
    something else, so the guard cries wolf. Bump `MARKER_FORMAT` and
    `GOLDEN.format` first, by hand, then record the new hashes.
  - What the guard decides lives in `tools/pack-guard.mjs` (`comparableMarker`,
    `preDecide`, `postDecide`), which reads nothing and runs nothing when it's
    imported. `tools/packs.mjs` does the reading, the backups and every message.
    The order is the one it's always had: `--force` skips the guard before it
    reads the marker or `packs/` (the re-stamp afterwards still parses the
    marker, so `--force` doesn't mend an unparseable one); a marker of another
    format counts as none; with no
    comparable marker, a build backs up if anything at all is built; with one,
    `packs/` is fingerprinted, and a pack that can't be read refuses before one
    that changed, which refuses before a pack with no baseline is backed up.
  - `node tools/pack-guard.mjs --self-test` runs every branch of that decision and
    the golden in memory: no `packs/`, no marker, no backup. It also shows each
    check can fail, by defeating one thing at a time in its own copy of the guard
    and expecting the cases it names to go red. It's a manual command, not a CI
    gate. Run it after any change to `pack-guard.mjs`. A change to the guard's I/O
    in `packs.mjs` still needs a throwaway clone with `AB_FOUNDRY_HOME` in scratch.
  - A built pack that `system.json` no longer declares is compared like a declared
    one BEFORE the build prunes it (since 2026-12-14): changed since the last sync
    refuses, no baseline takes a backup, unchanged goes. Only `--force` prunes
    unguarded. An `extract` keeps such a pack's old baseline in the marker (it
    doesn't read the pack), so the refusal survives the extract its advice asks
    for. An unreadable one (an empty or half-deleted folder) says to move it out
    of `packs/` by hand, not to `--force`.
  - The backup the build relies on fails (exit 1) when any data file under
    `packs/` doesn't copy; a skipped `LOCK` file is harmless and doesn't count.
    The failed snapshot is kept as `<stamp>_PARTIAL` and doesn't count toward the
    24 complete ones kept. A world file that doesn't copy is named in README.txt
    and leaves the exit code alone.
  - Drift that survives normalization is a REAL write — classify it before
    `--force`. A probe updating a pack doc in place leaves schema defaults; fix the
    data, do not widen `FOUNDRY_FILLED`.
  - **Never `extract` when `src/packs` is newer than `packs/`** — it reverts your
    work. Extract to a scratch directory and diff.
  - `extract` renames to `<Name>_<id>.yml`. To undo: `git checkout -- src/packs`
    THEN `git clean -fd src/packs`. Finish with `git status src/packs` clean.
  - The v14 schema fold-in is DONE; do not re-plan it.
  - **Pack data arrives as the statblock it is** — nothing on import lifts a
    value to its max or renames a token. `check:fields` holds four rules since
    review #36 (`auditStatblock` in `tools/dev/field-audit.mjs`): an Actor's HP
    and ability `value` equal their `max`; its `prototypeToken.name` is its
    `name`; a `damageFormula` never keeps the highest of ONE die (`d6k` is a
    truncated `2d6k`); a top-level Item in an Item pack doesn't ship
    `equipped: true`. Items embedded on a pack Actor are exempt (a monster's
    armour is worn on purpose). No pack is exempt: `armor` and `weapons`
    shipped mixed until 2026-11-25 and are flat now. **Ruled 2026-11-24
    (review #37): a bought or dragged item arrives UNEQUIPPED whatever its
    pack says** (`_onDropItem` in actor-sheet.js, `acquire` in marketplace.js),
    and generation sets `equipped` itself. A Kettlewright import copies the
    matched pack item's flag, so its weapons and armour arrive unequipped,
    as its unmatched gear always did (its Armor comes from `armorOverride`).
