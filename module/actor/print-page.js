/**
 * The printed page: one standalone page holding a whole actor, which the
 * sheet's Print button opens (`#onPrintSheet` in actor-sheet.js).
 *
 * It was a private method of the sheet class until 2026-12-15 and moved here
 * unchanged, except that it's handed the sheet rather than reading `this`,
 * and its art-credit table, `ART_CREDITS`, now sits at the top of this file:
 * the "…and the background credits" note in the body picks up from that
 * table's comment. It still asks that sheet for its actor, its row order
 * (`_sortItemsForDisplay`), its name namespace (`_itemNamespaces`) and its
 * trait sentence (`_buildTraitSentence`), so paper and screen keep one answer
 * each.
 *
 * The sheet imports this file STATICALLY, and has to: the window is opened
 * inside the click, before anything awaits, and a lazy `import()` ahead of
 * `window.open` would let a popup blocker eat it.
 */
import { enrichForDisplay, holdsProse, formatCount, sourceLabel, slotsMaxLabel } from "../utils.js";
import { bondsEnabled, backgroundDescriptionText, failedCareerActive } from "../character-generator.js";
import { groupPagesUnderBooks } from "../grimoire.js";
import { itemRowName } from "../item/item.js";
import { PERSON_ROLES, roleLabelKey } from "../data-models.js";
import { actorDisplayName, t } from "../i18n-content.js";
import { SETTINGS_NS, omenVisible, traitsVisible } from "../settings.js";

// The footer credits the art actually ON the page (user ruling
// 2026-08-08): the portrait's PATH picks its attribution line, so an
// Aspeheim page never credits Tlomdev and vice versa. Lydia Comer's
// line says CC BY-NC-SA 4.0 — her galleries' licence since 2026-09-07
// (only the logo stays all rights reserved, and a logo is never sheet
// art). A custom image or core's mystery-man earns no art line at all;
// the game-text credit always prints, because the page always
// reproduces licensed prose.
const ART_CREDITS = [
  ["art/jon-aspeheim/", "CAIRN.PrintCreditAspeheim"],
  ["art/tlomdev/", "CAIRN.PrintCreditTlomdev"],
  ["art/lydia-comer/", "CAIRN.PrintCreditLydiaComer"],
  ["art/game-icons/", "CAIRN.PrintCreditGameIcons"],
  ["air-bladder/icons/", "CAIRN.PrintCreditGameIcons"],
];

/**
 * Build the print page into an already-open window, then offer the print
 * dialog (user ruling: the button means print; cancelling leaves the page
 * open to read or re-print).
 *
 * Everything the page needs is made ABSOLUTE (`about:blank` has no base URL
 * to resolve a relative path against), item names and descriptions go
 * through the content overlay so a Spanish player prints Spanish, and the
 * two ProseMirror fields are enriched so an `@UUID` link prints as its
 * name — the page CSS then renders every anchor as plain text, because a
 * content link is useless on paper.
 * @param {CairnActorSheet} sheet  the sheet whose Print button was pressed
 * @param {Window} win
 */
export async function fillPrintPage(sheet, win) {
  const actor = sheet.actor;
  const sys = actor.system;
  const L = (k) => game.i18n.localize(k);
  // getRoute, not a bare origin join (review #13): a server behind a
  // routePrefix serves systems/ and icons/ under that prefix, and resolving
  // against location.origin alone printed every portrait and item icon as a
  // broken image on such a host. getRoute prepends ROUTE_PREFIX
  // (public/scripts/foundry.mjs:2265) — and must NOT see an already-absolute
  // URL (a remote portrait): it strips and re-joins slashes, so a scheme'd
  // URL comes back mangled. Those are absolute already; pass them through.
  const abs = (p) => {
    if (!p) return null;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(p)) return p;
    return new URL(foundry.utils.getRoute(p), `${location.origin}/`).href;
  };
  // Enriched print fields are written into the print window via document.write
  // (below), so each goes through enrichForDisplay, which cleans after it
  // enriches — the same innerHTML sink the live sheet guards (see
  // cleanDescription in utils.js). The print window is the viewer's own
  // browser: an injected on*/data-action in a player-owned description would
  // otherwise execute there.
  // `secrets: false`, on purpose: paper doesn't carry a Secret block. Said
  // outright, because an @Embed'd journal page or table reads a missing
  // `secrets` as its own owner test (core's `_embedTextPage` and
  // `_buildEmbedHTML`), which would print the printer's own embedded ones.
  // "" for a field that doesn't `holdsProse` (the sheet's own test, review #34
  // finding 55), so its section is dropped, heading included: an editor somebody
  // emptied can still store blank paragraphs.
  const enrich = (html) => (holdsProse(html)
    ? enrichForDisplay(html, { relativeTo: actor, secrets: false })
    : "");

  // Read once for both inventory surfaces (main + connected sections).
  const printGrantTags = game.settings.get(SETTINGS_NS, "show-grant-tags-print");
  // A row per item, Kettlewright's annotations: (petty), (N uses), (dN),
  // bulky and quantity. Notes are TEXT assembled here and escaped by the
  // template — item names are authored free text.
  // `owner` is the actor these items belong to, which is NOT always the one
  // being printed: the connected sections below render a companion's gear,
  // and grouping a page under a book asks about that companion's shelf.
  const rows = (owner, items, nameNs) => groupPagesUnderBooks(
    owner, sheet._sortItemsForDisplay(items, nameNs), (i) => i.id,
  ).map((it) => {
    const notes = [];
    // A bound page is the book's, not the carrier's, so it carries neither of
    // the two annotations that describe how the CARRIER got it (user ruling
    // 2026-08-16): not Petty — the page weighs nothing because the Grimoire
    // holds it, which the grouping already says — and not the grant tag,
    // because "Background" describes a spellscroll a background handed over,
    // and that scroll stopped existing when it was written into the book.
    // The inventory tab has suppressed Petty on a page since it shipped; this
    // is the printed page catching up, and the grant tag going on both.
    const isPage = it.type === "spellbook" && it.system.bound;
    // The translator's strings AS WRITTEN — no locale-less case transform
    // (review #11: the print page was the only surface lowercasing a
    // localized value, wrong for any language that capitalises the term).
    if (it.system.weightless && !isPage) notes.push(`(${L("CAIRN.Weightless")})`);
    const uses = it.system.uses?.value ?? 0;
    // formatCount, not a hand-rolled binary fork (review #11): the item
    // sheet and marketplace both learned this in review #9, and the fork
    // here duplicated CAIRN.NUses under two print-only keys while cutting
    // Polish off from its _few form.
    if (uses > 0) notes.push(`(${formatCount("CAIRN.NUses", uses)})`);
    if (it.system.damageFormula) notes.push(`(${it.system.damageFormula})`);
    // An armor row states its Armor points — the book's own notation,
    // "Brigandine (1 Armor)" (user ask 2026-08-11). Whole-string key so
    // the translator owns the word order; the code owns the parens, like
    // every note here. Only ArmorData carries the field, so no type test.
    if ((it.system.armor ?? 0) > 0) notes.push(`(${game.i18n.format("CAIRN.PrintArmorPoints", { armor: it.system.armor })})`);
    // The grant-source tag, under its OWN switch (user ask 2026-08-11) —
    // brackets, and italic via the .notes span like every note here. The
    // UNGATED grantLabelRaw, deliberately: system.grantLabel is emptied
    // whenever the INVENTORY switch is off, and the two switches must not
    // couple (the probe's inv-off leg is the witness).
    if (printGrantTags && it.system.grantLabelRaw && !isPage) notes.push(`[${it.system.grantLabelRaw}]`);
    if (it.system.isBulky) notes.push(`(${L("CAIRN.Bulky")})`);
    if ((it.system.quantity ?? 1) > 1) notes.push(`×${it.system.quantity}`);
    // The name the sheet's row shows, under the OWNING actor's namespace
    // (`itemRowName`, item.js, which keeps review #12's history).
    const name = itemRowName(it, nameNs);
    // A spellbook row carries the same "Spellbook — " / "Spellscroll — "
    // prefix the inventory shows (user report 2026-08-08: the printed sheet
    // dropped it, so a book and its spell read as loose gear). THROUGH the
    // registered helper, so the two surfaces cannot drift — idempotence
    // included: a stored name already carrying a prefix gets no second one.
    const prefix = it.type === "spellbook"
      ? Handlebars.helpers.spellbookPrefix(it.name, it.system.scroll, it.system.bound)
      : "";
    // `page` indents the row under its book, the printed answer to the
    // inventory's Page chip — a chip would be a badge on a paper sheet.
    return { name: `${prefix}${name}`, notes: notes.join(" "), page: isPage };
  });

  const isChar = actor.type === "character";
  const mainRows = rows(actor, actor.items.contents, sheet._itemNamespaces(actor).nameNs);
  // The status line: critical, plus deprived/panicked as text on an NPC
  // page. A CHARACTER prints those two as ALWAYS-PRESENT mark boxes
  // instead (user ask 2026-08-10: the paper sheet needs somewhere to
  // pencil them mid-session even when printed clean) — filled at print
  // time when the condition is already on. Panicked prints only while the
  // rule is on (`usePanic`, the switch the sheets draw it under): a field
  // the Warden has hidden does not reappear on paper (review #34 finding
  // 222, the show-omens ruling).
  const status = [
    !isChar && sys.deprived && L("CAIRN.Deprived"),
    !isChar && sys.usePanic && sys.panicked && L("CAIRN.Panicked"),
    sys.critical && L("CAIRN.CriticalDamage"),
  ].filter(Boolean).join(" · ");
  // Empty when the Warden hides rolled flavor (show-traits, 2026-09-07):
  // the {{#if traitsProse}} section drops heading and body together under
  // the page's empty-sections rule, and hasSide collapses the band. Age
  // reaches paper only inside this sentence, so it goes with it.
  // The biography block — pronouns, traits and age, scars — prints only
  // where the sheet shows it (review #34 finding 114): a character, or a
  // person role (`showBiography`). A role change keeps the stored values on
  // purpose (`_traitTableMapping`), so a person re-roled to Monster still
  // carries them, and paper printed what the sheet had stopped showing.
  const showsBiography = isChar || PERSON_ROLES.includes(actor.npcRole);
  const traitsProse = showsBiography && traitsVisible() ? sheet._buildTraitSentence(sys.traits, sys.age) : "";

  // The background's own prose and its rolled question/answer pairs (user
  // additions 2026-08-08), routed exactly as the sheet routes them —
  // bg.desc / bg.question / bg.optionDesc — so a Spanish player prints
  // Spanish. Each Q&A stays its OWN pair of paragraphs: Kettlewright smushes
  // them into one blob, and the ruling is exactly not that.
  const bg = isChar && sys.backgroundUuid ? await fromUuid(sys.backgroundUuid) : null;
  const backgroundDesc = await enrich(backgroundDescriptionText(bg));
  const questions = (sys.questions ?? [])
    .filter((q) => String(q?.answer ?? "").trim())
    .map((q) => ({
      question: t("bg.question", q.question ?? ""),
      answer: t("bg.optionDesc", q.answer ?? ""),
    }));

  // A Connections SECTION was built here from 2026-08-08 and REMOVED
  // 2026-08-13 (user ruling). It printed every connected actor's name, role,
  // stat line and description — and all of that was already on the page: the
  // question or bond that granted the beast prints its prose under its own
  // heading, and whatever a transport or container HOLDS prints as its own
  // inventory section above. Talon's sheet carried the horse three times over.
  // The connected actors themselves still print their inventories (`containers`
  // below); it is only the summary that goes.

  // The line under the name: a character's background (source parenthetical
  // beside it, user ruling 2026-08-08), a person's role and job, a monster's
  // role. Overlay-routed like the sheet header.
  //
  // "Job" is two fields since the 2026-08-20 split, and the printed line asks
  // the same question the sheet does: a hireling's Career (`profession`), an
  // NPC's Background (`background`). Read from the role rather than by
  // falling back through both keys — a hireling stores a blank `background`
  // and an NPC a blank `profession`, so a fallback chain would print the
  // wrong one the moment a Warden re-roled somebody.
  const role = actor.npcRole ?? "hireling";
  const roleLabel = isChar ? "" : L(roleLabelKey(role));
  const jobField = role === "hireling" ? sys.profession : role === "npc" ? sys.background : "";
  // The overlay NAMESPACE splits with the field: the sheet header shows a
  // hireling's Career through `npc.career` and an NPC's Background through
  // `table.result` (_prepareNpcContext, professionDisplay/backgroundDisplay),
  // and the printed line must ask the same one — all twelve careers are
  // translated under npc.career and none under table.result, so one lookup
  // for both printed "Blacksmith" under a sheet reading "Herrero"
  // (review #17).
  const career = isChar ? ""
    : t(role === "hireling" ? "npc.career" : "table.result", String(jobField ?? "").trim());
  const subtitle = isChar
    ? t("bg.name", sys.background ?? "")
    : career ? game.i18n.format("CAIRN.PrintRoleCareer", { role: roleLabel, career }) : roleLabel;
  // "Custom" is MEMBERSHIP, not a stored source (the recorded definition:
  // not in the Player's Guide, nothing more — a custom character still
  // stores contentSource "2e"). A 2e background resolved from anywhere but
  // the canon pack — the shipped custom pack, the world compendium, a
  // module, a bare world item — prints the custom label (user ruling
  // 2026-08-08).
  const isCustomBg = !!bg && sys.contentSource === "2e" && bg.pack !== "air-bladder.backgrounds-2e";

  const artCredit = ART_CREDITS.find(([prefix]) => (actor.img ?? "").includes(prefix))?.[1];
  // …and the background credits whoever WROTE it, straight off the document's
  // own `attribution` field. The shipped class backgrounds carry Gordon
  // McCormick's citation because the page reproduces his prose — the tagline
  // under Traits and both rolled question/answer pairs are his sentences
  // verbatim, and the Yochai Gal line above does not attribute him.
  //
  // This was a FLAG lookup for one day (2026-08-15) and the field replaced it
  // the same day, on the user's reading: derived from provenance, the credit
  // could never be turned off, so a Warden who duplicated a Cleric and
  // rewrote every word was stuck printing his name over their own writing.
  // A field is editable, so the line belongs to whoever owns the text. The
  // canon 2e and Barebones backgrounds ship with it EMPTY and print one
  // credit as before — Cairn's own line is unconditional, and filling theirs
  // would name Yochai Gal twice.
  //
  // Authored text on the printed page: it goes into the joined string that
  // reaches `{{ credits }}`, which escapes. Never move it to a triple-stash.
  // The other two lines are sentences and end in a stop; an authored citation
  // ends in "CC BY-SA 4.0" and ran straight into the art credit beside it. The
  // stop is added HERE rather than asked of the author, because "remember to
  // end with a period" is not a thing a licence field should demand.
  const bgCredit = String(bg?.system?.attribution ?? "").trim();
  // The generated-with line is unconditional and joined LAST (user ask
  // 2026-08-21): every footer, every role, ENDS with it.
  const credits = [L("CAIRN.PrintCreditText"),
    bgCredit && (/[.!?]$/.test(bgCredit) ? bgCredit : `${bgCredit}.`),
    artCredit ? L(artCredit) : "",
    L("CAIRN.PrintCreditGenerated")].filter(Boolean).join(" ");

  const context = {
    lang: game.i18n.lang,
    isChar,
    credits,
    // THROUGH the overlay, like every other name on this page (review #15).
    // It was the one that was not: the containers below, the item rows, the
    // subtitle and the statblock prose all route, so a Spanish Warden printed
    // a transport titled "Cart" over a cargo list in Spanish, while the sheet
    // it was printed from said "Carreta". `actorDisplayName` is the one place
    // the never-localize-a-PC gate lives (2026-08-04), which is exactly why
    // the raw read had to become this call and not a bare `t()`.
    name: actorDisplayName(actor),
    portrait: abs(actor.img),
    // The "Compatible with Cairn 2e" badge, top right of a character page
    // (user ask 2026-08-16 — the header's right side was empty). The SAME
    // unmodified file the sheet shows, shipped under CC BY-SA 4.0 from
    // cairnrpg.com/resources/logos; its attribution to Yochai Gal is the
    // footer credit that already prints on every page, which is why no
    // caption rides with it here (see logo/README.md — ship it unmodified).
    // Character pages only, matching the on-screen surface.
    compatBadge: isChar ? abs(`systems/${game.system.id}/logo/Cairn_Stamp.jpg`) : "",
    subtitle,
    // The source line prints only where it SAYS something (user ask
    // 2026-08-16). Canon 2e is dropped: the compatibility badge above it now
    // states Cairn 2e outright, and a parenthetical repeating the picture
    // beside it is noise. Custom stays — it is the one thing nothing else on
    // the page says — and so does Barebones, which names a different
    // generator rather than restating the badge.
    subtitleSource: !isChar ? ""
      : isCustomBg ? L("CAIRN.PrintSourceCustom")
        : sys.contentSource === "2e" ? ""
          : sourceLabel(sys.contentSource),
    // Barebones only, below the background, labelled per the user's exact
    // wording (2026-08-08). Same gate as the sheet, `failedCareerActive`.
    failedCareer: isChar && failedCareerActive(actor)
      ? t("bg.name", sys.failedCareer ?? "") : "",
    pronouns: showsBiography ? sys.pronouns : "",
    stats: {
      str: sys.abilities.STR.value, strMax: sys.abilities.STR.max,
      dex: sys.abilities.DEX.value, dexMax: sys.abilities.DEX.max,
      wil: sys.abilities.WIL.value, wilMax: sys.abilities.WIL.max,
      // The SOURCE HP, not the derived value: encumbrance and panic zero the
      // derived one, and a printout of "HP 0/4" for a loaded-but-healthy
      // character reads as dying rather than as slow.
      hp: actor._source.system.hp.value, hpMax: sys.hp.max,
      armor: sys.armor ?? 0,
      gold: sys.gold ?? 0,
    },
    status,
    // A thing's page is its CARGO (user ruling 2026-08-11, the ruling
    // that put Print on every sheet): the schema's 10/10/10 on a sack is
    // noise, not information, so the statblock section is creatures-only.
    showStats: !actor.isThing,
    marks: isChar
      ? { deprived: !!sys.deprived, showPanicked: !!sys.usePanic, panicked: !!sys.panicked }
      : null,
    traitsProse,
    // Kettlewright's two-column band (user rulings 2026-08-08): Stats and
    // Items on the left; the background's description then Traits beside
    // them (Background on top since 2026-08-21). With nothing for the right
    // column — a monster, usually — the band collapses to one column rather
    // than printing at half width. The Q&A prints full-width below the
    // band. Connections was the third right-column section until
    // 2026-08-13; see above.
    hasSide: !!(traitsProse || backgroundDesc),
    backgroundDesc,
    questions,
    // The actor this page is FOR always has its slot numbers, the same two
    // its sheet's slots line shows (user, 2026-12-16): a monster's, hireling's
    // or NPC's heading read "Slots used" with nothing after it, because the
    // numbers printed only where slots are AUTHORED. Authored slots still
    // decide two things: the connected sections below (the falcon trap), and
    // whether a creature carrying nothing gets an Items section at all. A
    // character always does.
    main: {
      used: sys.slotsUsed, max: slotsMaxLabel(actor), rows: mainRows,
      show: isChar || mainRows.length > 0 || (sys.slots ?? 0) > 0,
    },
    // One inventory section per connected actor that can HOLD something —
    // KW's multi-container layout, without the slot fraction for 0 slots. A
    // 0-slot companion carrying nothing is Connections' business, not an
    // empty inventory heading. The test is the AUTHORED `slots` override,
    // never derived slotsMax: calcCurrentMaxSlots floors an npc's maximum
    // at the world's max-equip-slots setting, so a falcon's slotsMax reads
    // 10 while the creature owns no slots at all — the probe's first run
    // caught exactly that.
    containers: actor.connectedActors().map((c) => ({
      name: t("monster.name", c.name),
      used: c.system.slotsUsed,
      max: slotsMaxLabel(c),
      showSlots: (c.system.slots ?? 0) > 0,
      rows: rows(c, c.items.contents, sheet._itemNamespaces(c).nameNs),
    })).filter((s) => s.showSlots || s.rows.length),
    // A character's description is the player's own prose; an NPC's is the
    // statblock prose the overlay files under monster.desc.
    description: await enrich(isChar ? sys.description : t("monster.desc", sys.description ?? "")),
    // Bonds, the omen and scars are table text — through the overlay
    // (table.result), the same routing the sheet gives them.
    // The Warden's use-bonds switch reaches the paper too (show-omens'
    // one-switch-both-surfaces ruling): an empty list drops the section.
    bonds: bondsEnabled()
      ? (sys.bonds ?? []).map((b) => t("table.result", String(b?.description ?? "").trim())).filter(Boolean)
      : [],
    // The Warden's show-omens switch reaches the PAPER too (ruling
    // 2026-08-17: one switch, both surfaces — a field hidden on the sheet
    // must not reappear in print). No template change needed: the section is
    // `{{#if omen}}`, so an empty string drops it whole, heading included —
    // the same empty-sections-are-OMITTED rule the disabled omen already
    // rode.
    //
    // `omenVisible`, not the setting alone: this read carried ONLY the switch
    // and so printed an Omen section for a legacy Barebones character whose
    // own sheet hides it (review #16). The sheet reads the same helper, which
    // is what stops the two answering differently again.
    omen: sys.omenEnabled && omenVisible(actor)
      ? t("table.result", String(sys.omen ?? "").trim())
      : "",
    scars: showsBiography ? (sys.scars ?? []).map((s) => t("table.result", s)) : [],
    notes: await enrich(sys.notes),
  };

  const html = await foundry.applications.handlebars.renderTemplate(
    "systems/air-bladder/templates/print/character-print.html", context);
  win.document.open();
  win.document.write(html);
  win.document.close();

  // Print only after the portrait has settled — the browser otherwise
  // snapshots a page with an empty circle where the face goes. The timeout
  // keeps a dead image path from holding the dialog hostage.
  const img = win.document.querySelector("header.pc img");
  if (img && !img.complete) {
    await new Promise((res) => {
      img.addEventListener("load", res, { once: true });
      img.addEventListener("error", res, { once: true });
      setTimeout(res, 3000);
    });
  }
  win.focus();
  win.print();
}
