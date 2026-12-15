/**
 * What the content overlay shows a reader, surface by surface: the names and
 * the search of the world sidebar and the compendium browser, the compendium
 * sidebar's document search, a RollTable sheet in view mode, a table draw's
 * chat card, and the journal sheets and their page search.
 *
 * Display-only, like the rest of the overlay (module/i18n-content.js): each
 * hook rewrites one client's rendered DOM, or wraps a search so it matches
 * what that DOM now reads, and nothing stored ever changes.
 *
 * These sat in cairn.js until 2026-12-15 and moved word for word. Nothing
 * subscribes when this file is imported: cairn.js calls
 * `registerContentDisplayHooks` once, at its top level, where the hooks used
 * to be, so each keeps its place among the other listeners on the same hook.
 * The chat card's half, `localizeTableResults`, runs from cairn.js's
 * `renderChatMessageHTML` hook.
 */
import { contentLocalized, t, translationOf, actorDisplayName, LOCALIZED_DIRECTORIES, localizeJournalBlocks } from "./i18n-content.js";
import { resolveTable } from "./encounters.js";

/**
 * Rewrite the visible `.entry-name` of every row in a directory-shaped list.
 * `displayOf` maps one entry (a pack index record, or a world document) to what
 * the eye should read; returning the input unchanged leaves the row alone.
 *
 * Shared by the compendium browser and the world sidebar because core builds
 * both from the same partial (`templates/sidebar/partials/document-partial.hbs`:
 * `li.directory-item[data-entry-id] > a.entry-name`). Display-only — nothing
 * stored moves — and idempotent, since each render rebuilds the row from the
 * collection.
 */
const localizeDirectoryNames = (root, collection, displayOf) => {
  // `collection.index` for a compendium, the collection itself for a world one:
  // a pack's DOCUMENTS are not loaded until something fetches them, so `.get()`
  // on the pack returns nothing for a row that is merely listed. The index
  // record carries `name`, `type` and `folder`, which is everything read here.
  const source = collection?.index ?? collection;
  for (const el of root?.querySelectorAll?.(".entry-name") ?? []) {
    if (el.children.length) continue; // don't clobber an icon/child, only plain-text names
    const entry = source?.get?.(el.closest("[data-entry-id]")?.dataset.entryId);
    if (!entry) continue;
    const display = displayOf(entry);
    if (display && display !== el.textContent.trim()) el.textContent = display;
  }
};

/**
 * Make SEARCH match what the eye reads, for any directory whose names this
 * system rewrote above.
 *
 * Core's `_matchSearchEntries` tests the query against the COLLECTION's names —
 * never the DOM — so a rewritten list answers only to the English string that is
 * no longer on screen: typing the Spanish empties the list (review #9, on the
 * compendium browser; the same trap on the world sidebar as of 2026-08-14).
 *
 * Wrapped PER INSTANCE and ADDITIVE: core's English pass runs first and
 * untouched, then entries whose translated name matches are added, with their
 * folder marked matched and auto-expanded the way core's own name pass does. A
 * query can therefore never LOSE an English match by this, so someone typing
 * English into a Spanish world keeps both routes.
 *
 * Forwarding by `…args` is deliberate: `_matchSearchEntries` is @private and
 * Foundry may change its signature in a stable release. Core keeps working
 * verbatim through any such change, and our pass — which reads the first four
 * positionally — is wrapped so a shape change degrades to "translated search
 * stops matching" rather than throwing inside a render hook on every open.
 */
const wrapTranslatedSearch = (app, displayOf) => {
  if (app._abSearchWrapped || typeof app._matchSearchEntries !== "function") return;
  app._abSearchWrapped = true;
  const coreMatch = app._matchSearchEntries.bind(app);
  app._matchSearchEntries = (...args) => {
    coreMatch(...args);
    try {
      const [query, entryIds, folderIds, autoExpandIds] = args;
      if (!contentLocalized() || !query) return;
      const clean = foundry.applications.ux.SearchFilter.cleanQuery;
      const entries = app.collection.index ?? app.collection.contents;
      for (const e of entries) {
        const id = e._id ?? e.id;
        if (entryIds.has(id)) continue;
        const display = displayOf(e);
        if (!display || display === e.name || !query.test(clean(display))) continue;
        entryIds.add(id);
        // The entry's folder AND EVERY ANCESTOR (review #34 finding 68), the
        // way core's `#onMatchFolder` recurses up `folder.folder`. Marking only
        // the immediate folder left a match two levels deep inside a hidden
        // parent — and the take-over doors make exactly that shape, a "Custom …"
        // folder with one subfolder per source compendium.
        let fid = e.folder?.id ?? e.folder?._id ?? e.folder;
        const seen = new Set();
        while (fid && !seen.has(fid)) {
          seen.add(fid);
          folderIds.add(fid);
          autoExpandIds.add(fid);
          const folder = app.collection.folders?.get?.(fid) ?? game.folders?.get(fid);
          fid = folder?.folder?.id ?? folder?.folder ?? null;
        }
      }
    } catch (err) {
      console.warn("Air Bladder | translated directory-search pass failed; English search is unaffected", err);
    }
  };
};

/**
 * What one WORLD document's row should read.
 *
 * Per DOCUMENT rather than per collection, unlike the compendium browser below:
 * a world Actor directory holds player characters, and a PC's name is NEVER
 * localized (ruled 2026-08-04 — `actorDisplayName` is the one place that gate
 * lives, and a PC named "Horse" is exactly what it was written for). A world
 * Item directory mixes backgrounds with gear for the same reason.
 *
 * Macros return their own name unchanged: there is no macro overlay namespace,
 * deliberately, and the extractor skips them for the same reason.
 */
const worldDisplayName = (doc) => {
  switch (doc?.documentName) {
    case "Actor": return actorDisplayName(doc);
    case "Item": return t(doc.type === "background" ? "bg.name" : "item.name", doc.name);
    case "RollTable": return t("table.name", doc.name);
    case "JournalEntry": return t("journal.name", doc.name);
    default: return doc?.name;
  }
};

/**
 * Which overlay namespace a PACK's entry names live under, from its metadata.
 *
 * A pack is single-type, so the namespace is a property of the PACK — unlike the
 * world sidebar above, which must decide per DOCUMENT because its Actor list
 * mixes player characters (never localized) with everything else. A compendium
 * Actor pack holds monsters and mounts and no PCs, which is what lets this skip
 * the `actorDisplayName` gate.
 *
 * Named document types come FIRST, and the `item.name` fallthrough is the last
 * resort rather than the catch-all it used to be. Deriving by elimination put
 * JournalEntry and Macro rows through `item.name` — latent (no name collides
 * today) but wrong in the same way the extractor's fallthrough was, and it
 * quietly contradicted the macro skip's stated reason for existing ("macro names
 * have no overlay surface" is only true if nothing looks them up here). A Macro
 * pack resolves to no namespace at all and is left alone.
 *
 * ONE copy, read by the compendium browser and by the sidebar's document search
 * below. A second copy of a mapping is how the Macro fallthrough got written in
 * the first place.
 */
const packNameNamespace = (meta) =>
  meta?.type === "Actor" ? "monster.name" :
  meta?.type === "RollTable" ? "table.name" :
  meta?.type === "JournalEntry" ? "journal.name" :
  meta?.type === "Macro" ? null :
  (meta?.name ?? "").startsWith("backgrounds") ? "bg.name" :
  "item.name";

/**
 * The namespace for ONE entry of a pack (review #34 finding 69), refining the
 * pack's by the entry's own `type`, which an index entry carries. Two kinds of
 * WORLD pack break the per-pack premise above: the system's own
 * `world.custom-backgrounds` is an Item pack whose name does not start
 * "backgrounds", so the 2e door's copies read through item.name and stayed
 * English beside the Spanish originals; and a Warden's world Actor pack can
 * hold player characters, whose names are never localized (the 2026-08-04
 * ruling — `worldDisplayName`'s and `actorDisplayName`'s rule, here per entry).
 * @returns {string|null}  null = leave the name as it is
 */
const packEntryNamespace = (meta, entry) => {
  if (meta?.type === "Actor") return entry?.type === "character" ? null : "monster.name";
  if (meta?.type === "Item" && entry?.type) return entry.type === "background" ? "bg.name" : "item.name";
  return packNameNamespace(meta);
};

/**
 * The compendium SIDEBAR's DOCUMENT search (2026-08-19, review #16).
 *
 * Typing in the compendium tab does two things: it filters the pack rows — whose
 * labels core already localizes per viewer — and, beneath them, it lists matching
 * DOCUMENTS drawn from every pack's index. That second list is the one surface of
 * the search story nobody had counted. Measured before anything was touched, with
 * one monster translated: typing the English listed it and the row read the
 * English, and typing the translation listed nothing at all. So in the one place a
 * Warden goes to find a thing BY NAME, the name they can see everywhere else is
 * both unsearchable and unreadable.
 *
 * Neither half is reachable from a render hook, which is why this wraps the app
 * instead of sweeping the DOM: the rows are built inside `_onSearchFilter`, on
 * every keystroke, long after `renderCompendiumDirectory` has fired. Both wraps
 * are ADDITIVE and per instance, exactly like `wrapTranslatedSearch` above — core
 * runs first and untouched, so an English query can never lose a match to this,
 * and a signature change upstream degrades to "translated search stops matching"
 * rather than throwing on every keystroke.
 */
const wrapCompendiumDocumentSearch = (app) => {
  if (app._abDocSearchWrapped) return;
  app._abDocSearchWrapped = true;

  // Core's word-tree semantics, reproduced: a name matches when EVERY term of the
  // query prefix-matches some word of it (helpers/document-index.mjs, "Result must
  // prefix-match all terms"). `DocumentIndex`'s own cleaner is a private method, so
  // this is a re-implementation and is allowed to drift from it — what drift costs
  // is a translated query that stops matching, never a wrong English result.
  const words = (s) => foundry.applications.ux.SearchFilter.cleanQuery(s ?? "")
    .toLocaleLowerCase(game.i18n.lang)
    .replace(/['`\u2019]/g, "")
    .replaceAll("-", " ")
    .split(/[^\p{Alphabetic}\p{Mark}\p{Decimal_Number}\p{Join_Control}]+/u)
    .filter(Boolean);

  if (typeof app._matchSearchDocuments === "function") {
    const coreMatch = app._matchSearchDocuments.bind(app);
    app._matchSearchDocuments = (query, documents, ...rest) => {
      coreMatch(query, documents, ...rest);
      try {
        if (!contentLocalized() || !query) return;
        const stop = CONFIG.i18n?.searchStopWords;
        const terms = words(query).filter((w) => w.length > 1 && !stop?.has?.(w));
        if (!terms.length) return;
        // The same guards core's own lookup applies, for the same reasons: the
        // type-filter chips, pack VISIBILITY (the Warden packs are ownership NONE
        // and must not surface for a player), and a cap — core takes 25 per type,
        // and an unbounded pass on a two-letter query would bury the English
        // results this is supposed to be adding to.
        const filters = app.activeFilters ?? new Set();
        const seen = new Set([...documents].map((d) => d?.uuid));
        let added = 0;
        for (const pack of game.packs) {
          if (added >= 25) break;
          if (!pack.visible) continue;
          if (filters.size && !filters.has(pack.documentName)) continue;
          if (packNameNamespace(pack.metadata) === null) continue;
          for (const entry of pack.index) {
            if (added >= 25) break;
            if (seen.has(entry.uuid)) continue;
            const ns = packEntryNamespace(pack.metadata, entry);
            if (!ns) continue;
            const display = t(ns, entry.name ?? "");
            if (!display || display === entry.name) continue;
            const have = words(display);
            if (!terms.every((term) => have.some((w) => w.startsWith(term)))) continue;
            documents.add(entry);
            seen.add(entry.uuid);
            added++;
          }
        }
      } catch (err) {
        console.warn("Air Bladder | translated compendium document-search pass failed; English search is unaffected", err);
      }
    };
  }

  if (typeof app._onMatchSearchDocuments === "function") {
    const coreRender = app._onMatchSearchDocuments.bind(app);
    app._onMatchSearchDocuments = (entries, listEl, ...rest) => {
      coreRender(entries, listEl, ...rest);
      try {
        if (!contentLocalized()) return;
        // Keyed on the text core has just written, which is the stored English —
        // the overlay's key. Core removes and rebuilds these rows on every
        // keystroke, so there is no half-translated state to be idempotent about;
        // a second pass over a translated row would miss and leave it alone anyway.
        for (const li of listEl?.querySelectorAll?.("li[data-document-match]") ?? []) {
          const el = li.querySelector("a[data-name]");
          if (!el || el.children.length) continue;
          let entry = null;
          try { entry = foundry.utils.fromUuidSync(li.dataset.uuid); } catch { entry = null; }
          const ns = packEntryNamespace(foundry.utils.parseUuid(li.dataset.uuid)?.collection?.metadata, entry);
          if (!ns) continue;
          const english = el.textContent.trim();
          const display = t(ns, english);
          if (display && display !== english) el.textContent = display;
        }
      } catch (err) {
        console.warn("Air Bladder | translated compendium document-search render failed; names stay English", err);
      }
    };
  }
};

// Table draws to chat: localize the drawn result text into the active language.
//
// RENDER-TIME, NOT CREATE-TIME. This rewrites the already-rendered DOM of one
// client's chat card and never touches the ChatMessage document. That is the whole
// point: the stored message stays English, so a reader sees the draw in THEIR
// language (Foundry's language setting is client-scoped, so mixed-language tables
// are normal), the log re-localizes for free if a world switches language, and
// messages this system did not author — core's own RollTable#draw cards, other
// modules' draws — are only ever restyled locally, never permanently modified.
// Doing this in preCreateChatMessage instead (via updateSource) baked the roller's
// language into the stored document, breaking the display-only invariant stated in
// i18n-content.js's DESIGN paragraph.
//
// Table-agnostic: it matches each rendered result cell against the table.result
// overlay with English fallback, so it covers EVERY draw path (world tables,
// compendium tables, our own draws in damage.js, and a Warden rolling a pack table
// by hand) without resolving the source table. An enriched result (e.g. an @UUID
// link) whose rendered HTML no longer equals its raw key simply misses and stays
// English — the same graceful degradation as the rest of the overlay. The
// .table-results markup is unique to RollTable draw cards, so non-draw messages
// (damage, saves) are never touched. See i18n-content.js.
const swapResultNode = (node, html) => {
  // Read the whole cell (text-type results land in .description, sometimes .name),
  // look it up as a table.result, and write the translation back if there is one.
  const en = (html ? node.innerHTML : node.textContent).trim();
  if (!en) return;
  // translationOf (not t) returns overlay-or-undefined, never the English source,
  // so the value written below is provably from our trusted overlay JSON — DOM text
  // can't round-trip back out as markup (js/xss-through-dom).
  const es = translationOf("table.result", en);
  if (es === undefined || es === en) return;
  if (html) node.innerHTML = es; else node.textContent = es;
};

// One rendered result's details. The SAME partial (result-details.hbs:
// strong.name for a named row, .description for a text row) serves the chat
// card's <li>s and the RollTable sheet's td.details, so the two hooks share this.
const localizeResultCells = (cells) => {
  for (const cell of cells) {
    const nameEl = cell.querySelector("strong.name, .name");
    if (nameEl && !nameEl.querySelector("a")) swapResultNode(nameEl, false); // skip @UUID document links
    const descEl = cell.querySelector(".description");
    if (descEl) swapResultNode(descEl, true);
  }
};

/**
 * Rebuild a draw card's flavor line — "Drew 1 result from the X table".
 *
 * Core stamps `TABLE.DrawFlavor` with the table's RAW name (roll-table.mjs:53-55)
 * and STORES the composed sentence, so a Spanish sidebar draw read a Spanish
 * sentence around "Warden: NPC - Reactions" over Spanish rows — the one list of
 * names on this card the overlay never reached (review #27). Rebuilt from the
 * message's own table, resolved through core's id flag (world first, then the
 * pack index — the encounter button's resolver), never parsed out of the stored
 * sentence.
 *
 * `t()`, not `translationOf()`: a miss returns the English source VERBATIM,
 * which is the whole guarantee the overlay rests on. The old code bailed on a
 * miss instead, so a Warden's own world table — a name no overlay can know —
 * kept the composing client's sentence even on a Spanish client, while the
 * Dashboard's draw of the same table rebuilt correctly through `labelForTable`
 * (review #28).
 *
 * Two cards claim this line themselves and are left alone: the Dashboard's
 * draw, relabelled with its button's UI key in `localizeDashboardCard`, and the
 * scar card.
 *
 * AND A FLAVOR SOMEBODY CHOSE IS LEFT ALONE (review #34 finding 70). Core sets
 * its default sentence and the `core.RollTable` flag together, then lets the
 * caller's `messageData.flavor` override the sentence — so a macro's or
 * another package's "Weather for the day" was rewritten to core's default for
 * every viewer, while the stored message kept the text. See isCoreDrawFlavor
 * for how core's own sentence is told apart.
 */
const relabelDrawFlavor = (message, flavor, count) => {
  if (!flavor) return;
  if (message.getFlag("air-bladder", "dashboardDraw") || message.getFlag("air-bladder", "scarCard")) return;
  const tableId = message.getFlag("core", "RollTable");
  if (!tableId) return;
  resolveTable(tableId).then((table) => {
    if (!table) return;
    if (!isCoreDrawFlavor(message.flavor, table, count)) return;
    flavor.textContent = game.i18n.format(`TABLE.DrawFlavor${count > 1 ? "Plural" : ""}`, {
      number: count, name: t("table.name", table.name),
    });
  }).catch((err) => console.error("Air Bladder | draw flavor localization failed", err));
};

/**
 * Is a stored draw flavor core's own sentence for this table?
 *
 * COMPARED AS TEXT, AND AS THE WHOLE SENTENCE (review #34 finding 238). The
 * test was "the stored flavor contains `escapeHTML(table.name)`", and both
 * halves failed: the server's cleaner stores ' and " UNescaped, so a table
 * named with an apostrophe never matched and kept the composer's language,
 * while a caller's own line that merely names the table ("Weather: …")
 * matched and was rewritten. Now the stored HTML is read as text (an inert
 * <template>, the cleanDescription idiom) and must equal core's sentence —
 * `TABLE.DrawFlavor[Plural]` with this count and name — in this client's
 * language or in English, core's fallback. A default composed in a third
 * language is left as stored: the one case this cannot recognise.
 * @param {string} stored  `message.flavor`
 * @param {RollTable} table
 * @param {number} count   the rendered result rows
 * @returns {boolean}
 */
const isCoreDrawFlavor = (stored, table, count) => {
  const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const tpl = document.createElement("template");
  tpl.innerHTML = String(stored ?? "");
  const text = norm(tpl.content.textContent);
  const key = `TABLE.DrawFlavor${count > 1 ? "Plural" : ""}`;
  return [game.i18n.translations, game.i18n._fallback]
    .map((src) => foundry.utils.getProperty(src ?? {}, key))
    .filter((s) => typeof s === "string")
    .some((s) => norm(s.replaceAll("{number}", () => String(count)).replaceAll("{name}", () => table.name)) === text);
};

export const localizeTableResults = (message, root) => {
  const flavor = root?.querySelector?.(".flavor-text");
  // The scar card (damage.js) stores its flavor in the ACTING client's
  // language under its own flag, while the scar row beneath it was already
  // swept per viewer — one card, two languages (review #27). Rebuilt from the
  // key, and BEFORE the overlay gate: it is an interface string and needs no
  // content overlay to translate.
  if (flavor && message?.getFlag?.("air-bladder", "scarCard") === true) {
    flavor.textContent = game.i18n.localize("CAIRN.ScarFlavor");
  }
  // The RESULT rows only (review #34 finding 12): a row whose description
  // holds a list adds its nested <li> to `.table-results li`, and a single
  // draw read "Draws 3 results".
  const cells = root?.querySelectorAll?.(".table-results > li");
  if (!cells?.length) return;
  // BEFORE the overlay gate, for the reason the scar card above is: this
  // sentence is core's own INTERFACE string (`TABLE.DrawFlavor`), which every
  // language module translates, and it needs no content overlay to be worth
  // rebuilding. Behind the gate it reached `es` alone — `lang/content/` holds
  // one file while the manifest declares seven languages — so a player on de,
  // fr, da, pl or pt-BR read the Warden's language on the flavor line of every
  // sidebar draw (review #28).
  relabelDrawFlavor(message, flavor, cells.length);
  if (!contentLocalized()) return;
  // The table's own description heads the draw card (14.365 table-result.hbs
  // renders it above the roll) — `table.desc`, emitted by the extractor since
  // 2026-08-06. Guarded by the cells check above, so non-draw messages that
  // happen to carry the class are never touched.
  const tableDesc = root.querySelector(".table-description");
  if (tableDesc) {
    const es = translationOf("table.desc", tableDesc.innerHTML.trim());
    if (es !== undefined) tableDesc.innerHTML = es;
  }
  localizeResultCells(cells);
};

/**
 * Subscribe every hook in this file. cairn.js calls this once, from its top
 * level, at the spot where these registrations sat until 2026-12-15, so each
 * keeps its place among the other listeners on the same hook: ahead of the
 * table banner, the take-over doors and the actor directory's buttons that
 * cairn.js registers further down, while the journal page-search wrap still
 * joins `init` after the boot's own `init` hook and before the socket's.
 * Calling it from this file's top level instead would subscribe on import and
 * put all of these, that `init` included, ahead of everything cairn.js
 * registers.
 */
export const registerContentDisplayHooks = () => {
  /**
   * The WORLD sidebar (2026-08-14, review #14 finding 14 — user ruling: both this
   * and the combat tracker translate).
   *
   * Until now exactly ONE `.entry-name` sweep existed in this system, on the
   * compendium browser. So a Spanish Warden dragged a Goblin out of a pack and
   * into the world, and from then on the sidebar said "Goblin", the sheet header
   * said "Trasgo", the tracker said "Goblin", and the damage card beneath said
   * "ataca a Trasgo" — one creature, one screen, two names. That is the project's
   * own "one surface, two answers" tell, on the surfaces six overlay rounds had
   * missed.
   *
   * Registered per directory rather than once, because each is a separate
   * Application whose render hook is named after it.
   */
  // The list lives in i18n-content.js beside the late-load refresh that must
  // re-render exactly these — see LOCALIZED_DIRECTORIES for why it is one list.
  for (const { hook } of LOCALIZED_DIRECTORIES) {
    Hooks.on(`render${hook}`, (app, html) => {
      if (!contentLocalized()) return;
      localizeDirectoryNames(html, app.collection, worldDisplayName);
      wrapTranslatedSearch(app, worldDisplayName);
    });
  }

  // Compendium browser: translate the visible entry names into the active language.
  // Display-only — the pack index and documents stay English; each render rebuilds
  // names from the index, so re-translating every render is idempotent. Drag is
  // safe (it uses data-entry-id, not text); SEARCH is not, which is why the
  // matcher wrap exists — see wrapTranslatedSearch above.
  Hooks.on("renderCompendium", (app, html) => {
    if (!contentLocalized()) return;
    const meta = app.collection?.metadata;
    if (packNameNamespace(meta) === null) return;
    const displayOf = (e) => {
      const ns = packEntryNamespace(meta, e);
      return ns ? t(ns, e.name ?? "") : (e.name ?? "");
    };
    localizeDirectoryNames(html, app.collection, displayOf);
    wrapTranslatedSearch(app, displayOf);
  });

  Hooks.on("renderCompendiumDirectory", (app) => {
    if (!contentLocalized()) return;
    wrapCompendiumDocumentSearch(app);
  });

  // The RollTable sheet's VIEW mode (14.365: the sticky default for any table
  // with rows, and the ONLY mode a locked pack table can render). It is not a
  // form — nothing in it submits to the document — so display-only translation
  // is safe for world and pack tables alike. EDIT mode is deliberately left
  // alone even though its details cells reuse the same partial: the editor
  // edits the stored English source, the same read/edit split every overlay
  // surface keeps, and a row's text is edited through TableResultConfig, whose
  // input must show the stored string.
  Hooks.on("renderRollTableSheet", (app) => {
    if (!contentLocalized() || app.mode !== "view") return;
    const root = app.element;
    if (!root) return;
    localizeResultCells(root.querySelectorAll("table[data-results] td.details"));
    // The name, twice: the sheet-body <h1> and the window title. Display only —
    // a world table the Warden renamed simply misses and stays as written.
    const esName = translationOf("table.name", app.document.name ?? "");
    if (esName !== undefined) {
      const h1 = root.querySelector(".sheet-header h1");
      if (h1) h1.textContent = esName;
      const title = root.querySelector(".window-title");
      if (title) title.textContent = esName;
    }
    // The table DESCRIPTION is deliberately not handled here, because on 14.365
    // it never renders in view mode at all: view.hbs emits it as an UNWRAPPED
    // {{{descriptionHTML}}}, and a root part keeps only ELEMENT children
    // (handlebars-application.mjs:213, replaceChildren(...htmlElement.children)),
    // so a plain-text description — every shipped one — is dropped by core
    // before it reaches the DOM. Its real surface is the DRAW CARD, translated
    // above. Code here that "translated" it would be coverage theatre.
  });

  /* -------------------------------------------- */
  /*  Journals — the player-facing rules handouts */
  /* -------------------------------------------- */

  /**
   * Every page sheet, whether it is drawn inside its entry's sheet or opened on
   * its own — the entry sheet renders each page through the page's OWN sheet
   * (`_renderPageView`, journal-entry-sheet.mjs:754-758), so this one hook covers
   * both and the entry-level hook below is left only the chrome.
   *
   * `renderJournalEntryPageSheet` rather than the concrete subclass name because
   * AppV2 fires the hook for every class in the chain, and a text page is served
   * by JournalEntryPageProseMirrorSheet in v14 — naming the subclass would tie
   * this to a class core is free to swap under us.
   *
   * VIEW MODE ONLY (`app.isView`, journal-entry-page-sheet.mjs:72-74). Edit mode
   * is an editor over the STORED English, the same read/edit split every overlay
   * surface keeps: translating there would show a Warden Spanish in a box whose
   * save writes English back, or worse, writes the Spanish.
   */
  Hooks.on("renderJournalEntryPageSheet", (app, element) => {
    if (!contentLocalized() || !app.isView) return;
    localizeJournalBlocks(element?.querySelector?.(".journal-page-content") ?? element);
    // The page's own displayed title (title.show pages — the Vald book is the
    // first translatable pack that has any): core renders it in a HEADER that
    // is a SIBLING of .journal-page-content (templates/journal/pages/text/
    // view.hbs), so the block sweep above never reaches it. Same namespace and
    // same markup guard as the TOC page row in the entry-sheet hook below.
    const heading = element?.querySelector?.(".journal-page-header :is(h1,h2,h3,h4,h5,h6)");
    if (heading) {
      const en = heading.textContent.trim();
      // A page named like its entry reads the entry's translation (see the TOC).
      const entry = app.document?.parent?.name;
      const es = en && !en.includes("<")
        ? translationOf("journal.pageName", en) ?? (en === entry ? translationOf("journal.name", en) : undefined)
        : undefined;
      if (es !== undefined && es !== en && !es.includes("<")) heading.textContent = es;
    }
  });

  /**
   * The entry sheet's chrome: the window title, and the table of contents down the
   * left. Both are built from text core captured before the hook above ran, so
   * without this a Spanish reader gets Spanish prose under an English title with an
   * English contents list beside it — the "one surface, two answers" tell, on one
   * screen.
   *
   * The TOC has TWO row shapes and they are not interchangeable, which is what the
   * first version of this got wrong (review #16). A HEADING inside a page is
   * `a.heading-link`. A PAGE is not a link at all: v14 draws it as
   * `div.page-heading > span.page-title`, with the name repeated in the
   * `data-tooltip-text` of the index bubble beside it. So a selector of `nav.toc a`
   * reaches the headings and nothing else, and the `journal.pageName` half of the
   * old single loop could never fire — a namespace the extractor fills for every
   * page of every translatable journal, asked for by nothing.
   *
   * Written through `textContent`, and only when NEITHER side carries markup: a
   * heading's overlay key is its innerHTML, so a marked-up heading's translation
   * contains tags that would render as literal text in a link. Those stay English,
   * which is the overlay's standing way of missing.
   */
  Hooks.on("renderJournalEntrySheet", (app, element) => {
    if (!contentLocalized() || !element) return;
    const esName = translationOf("journal.name", app.document?.name ?? "");
    if (esName !== undefined) {
      const title = element.querySelector(".window-title");
      if (title) title.textContent = esName;
      // The name again, as the big field atop the pages (templates/journal/
      // pages.hbs) — an <input name="name"> on EVERY sheet, read-only or not. Only
      // where it cannot be edited: the sheet is submitOnChange
      // (journal-entry-sheet.mjs:72), so a Spanish value in an editable field
      // rides the next change into a save of `name`. A Warden editing a world
      // copy sees the stored English, the same read/edit split as the page hook.
      const field = element.querySelector(".journal-header input.title");
      if (field && !app.isEditable && field.value === app.document?.name) field.value = esName;
    }

    // Headings, which are the bulk of every shipped entry.
    for (const link of element.querySelectorAll("nav.toc a.heading-link")) {
      const en = link.textContent.trim();
      if (!en || en.includes("<")) continue;
      const es = translationOf("journal.block", en);
      if (es !== undefined && es !== en && !es.includes("<")) link.textContent = es;
    }

    // The page rows they sit under. The tooltip on the index bubble is the same
    // string a second time — leaving it behind gives the row an English name on
    // hover and a Spanish one on screen, which is the same tell one element wide.
    // A page named exactly like its entry is not extracted as a page name
    // (content-strings.mjs) — it reads the entry's own translation instead.
    for (const title of element.querySelectorAll("nav.toc .page-title")) {
      const en = title.textContent.trim();
      if (!en || en.includes("<")) continue;
      const es = translationOf("journal.pageName", en) ?? (en === app.document?.name ? esName : undefined);
      if (es === undefined || es === en || es.includes("<")) continue;
      title.textContent = es;
      const tip = title.closest(".page-heading")?.querySelector("[data-tooltip-text]");
      if (tip?.dataset.tooltipText === en) tip.dataset.tooltipText = es;
    }
  });

  /**
   * The entry sheet's page SEARCH, the half the hook above cannot reach: core
   * matches the query against the COLLECTION (`page.name`, the stored English —
   * journal-entry-sheet.mjs:1073-1088), never the DOM, so once the TOC shows
   * Spanish page names, typing one of them empties the list. Same defect the
   * directory and compendium wraps close (review #16), one more surface
   * (review #17); the Vald book's nine titled pages are what make it visible.
   *
   * A PROTOTYPE wrap, the one surface where the recorded per-instance shape
   * CANNOT work: the sheet constructs its SearchFilter once with `??=` and
   * captures `this._onSearchFilter.bind(this)` at that moment
   * (journal-entry-sheet.mjs:484-488) — during the first render, before any
   * render hook fires — so an instance patch would sit shadowed behind a bound
   * reference to the original for that sheet's whole life. Wrapped at init,
   * before any instance exists, so every bind captures the wrapped method.
   * Still ADDITIVE and still degrade-don't-throw: core runs first and
   * untouched, an English query can never lose a match to this, and a failure
   * in our pass logs and leaves English search working.
   *
   * DOM-only, a real limit accepted with eyes open: core also records matches
   * in a private #filteredPages set that a mid-query RE-RENDER consults
   * (journal-entry-sheet.mjs:520), which we cannot reach — so a
   * translated-only match re-hides on a re-render until the next keystroke.
   * Overlay degradation, not a wall.
   */
  Hooks.once("init", () => {
    const proto = foundry.applications.sheets.journal.JournalEntrySheet?.prototype;
    if (!proto || typeof proto._onSearchFilter !== "function" || proto._abPageSearchWrapped) return;
    proto._abPageSearchWrapped = true;
    const coreFilter = proto._onSearchFilter;
    proto._onSearchFilter = function (event, query, rgx, html) {
      coreFilter.call(this, event, query, rgx, html);
      try {
        if (!contentLocalized() || !query) return;
        for (const el of html?.querySelectorAll?.("[data-page-id][hidden]") ?? []) {
          const page = this.entry?.pages?.get?.(el.dataset.pageId);
          const name = page?.name ?? "";
          // The TOC's own fallback (review #34 finding 9): a page named exactly
          // like its entry shows the ENTRY's translation, and the extractor emits
          // no page key for it — so asking journal.pageName alone left a row the
          // reader can see unmatchable by the words it shows.
          const es = translationOf("journal.pageName", name)
            ?? (name === this.entry?.name ? translationOf("journal.name", name) : undefined);
          if (es === undefined) continue;
          if (foundry.applications.ux.SearchFilter.testQuery(rgx, es)) el.hidden = false;
        }
      } catch (err) {
        console.warn("Air Bladder | translated journal page-search pass failed; English search is unaffected", err);
      }
    };
  });
};
