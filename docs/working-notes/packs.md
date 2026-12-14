# Pack YAML and the build guard (detail)

Moved word for word from CLAUDE.md (2026-11-01); CLAUDE.md points here.

The rule itself, and EXTRACT BEFORE YOU BUILD, stay in CLAUDE.md (Deliberate deviations).

  - The guard compares against `.pack-sync.json` using `canonicalDoc` (meaning, not
    bytes). **Bump `MARKER_FORMAT` on any change to `canonicalDoc`.**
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
