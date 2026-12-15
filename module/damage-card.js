/**
 * What each client draws on the damage cards, and the save buttons.
 *
 * The damage ROLL card grows its Apply control, attack line, quality badge,
 * explosion and maneuver lines and applied summary here, and the DETAIL card
 * its attribution line. The buttons those cards already carry are bound here
 * too: Roll STR save on the detail card, and Mark Critical Damage and the
 * Fatigue instead on the d20 save card. It's all done per viewer at render, and
 * none of it writes the card it draws on: the writes are the buttons', and
 * when the presser can't write the card, the Warden's client records the
 * choice for them through `handleChoiceQuery`, which cairn.js registers as a
 * query.
 *
 * These sat in cairn.js until 2026-12-15 and moved as they were, apart from an
 * `export` where cairn.js calls in and the few comments that said "this hook",
 * which now say which hook. cairn.js's
 * `renderChatMessageHTML` hook still decides the order: it calls
 * `decorateDamageRollCard`, `nameDamageSource`, `bindSaveCardButtons` and
 * `bindApplyDamage` around the calls that stay there (the card header,
 * `localizeDamageCard`, `localizeD20Card` and `localizeRollFlavor`), and its
 * comments say which of them have to come before which, and why.
 */
import { Damage, DAMAGE_APPLIED_FLAG, DAMAGE_SOURCE_FLAG } from "./damage.js";
import { FLAG_SCOPE } from "./settings.js";
import { handlePileQuery, askWhatToDrop, dropItemToPile, findDroppedPile, mayQueryWarden, sayCannotQueryWarden } from "./party-pile.js";
import { mustDropForFatigue } from "./gear.js";
import { tokenDisplayName, speakerDisplayName } from "./i18n-content.js";
import { nameableTokens, DAMAGE_QUALITY_KEYS, windowIdOf, labelIconControl, damageLineText } from "./utils.js";

/**
 * The Fatigue instead of Critical Damage option: the save card's choice, once
 * taken. On the MESSAGE, because a `disabled` attribute is local DOM and does
 * not survive a re-render — the grimoire's `fatigueApplied` precedent, and the
 * thing the Mark Critical Damage button has always lacked.
 *
 * The flag's NAME keeps the `crawler` of the mode it was born under (removed
 * 2026-10-03): it is stored on every decided card already in a log, and a
 * rename would leave those cards reading as undecided.
 */
const CRAWLER_CHOICE_FLAG = "crawlerChoiceTaken";
/** Set on a damage detail card once its Roll STR save has been rolled — the
 *  button is one-shot, and `disabled` alone is the counter-example (review #34
 *  finding 86). Written like the choice flag above: directly where the presser
 *  may, through the Warden's client otherwise (`handleChoiceQuery`). */
const STR_SAVE_FLAG = "strSaveRolled";
/** Detail cards whose Roll STR save is running on this client, by message id. */
const strSaveInFlight = new Set();

/**
 * A player's choice on a failed-save card, recorded by the Warden's client.
 *
 * THE CARD'S AUTHOR IS ITS OWNER (common/documents/chat-message.mjs), so a
 * player may write the choice flag only on a save THEY rolled. The Roll STR
 * save button is bound for the character's owner OR the Warden, and when the
 * Warden presses it for Alice the card is the Warden's: until review #33 the
 * gate was `isAuthor || isGM`, so Alice saw neither button and the Warden made
 * her choice — against "WHICH item is always the player's". The write goes
 * through here now, for an owner who is not the author, over the same
 * request-and-reply channel the pile uses; `user` is the server-authenticated
 * asker, and OWNING THE CARD'S ACTOR is the authorization, nothing in the
 * payload.
 *
 * THE FATIGUE BARGAIN CLAIMS FIRST (review #34 finding 166, ruled 2026-11-01:
 * "claim first, give it back if the drop fails"). Overburdened, Take a Fatigue
 * costs an item, and the item used to go first — a drop query, its "Dropped
 * …" card — with the choice recorded by a SECOND query after it. A Mark
 * Critical Damage landing between the two left the item gone, no Fatigue,
 * the card sealed as Critical Damage, and a toast saying no Warden was
 * connected. So the drop rides THIS query (`data.drop`), behind the claim:
 * the choice is recorded, then the item dropped through `handlePileQuery` —
 * the pile's own broker, its authorization and clamping included — and on a
 * failed drop the claim is given back. ONE query, so no release endpoint
 * exists for a crafted client to call. Every session of the Warden answers a
 * query and one wins the drop's claim (movePileItem); a session that lost it
 * reads the pile for the asker's claim id before it gives anything back, as
 * `dropItemToPile` does on the asker's side.
 * @param {Object} data            `{messageId, kind, drop?: {itemId, place, claimId}}`
 * @param {Object} ctx             `{user}` — the requesting User
 * @return {Promise<{recorded: Boolean, reason?: String}>}  whether the choice
 *   was recorded, and if not why: "answered" (the card's choice is already
 *   made), "dropFailed" (the bargain's drop did not land; nothing kept), or
 *   "refused" (not this asker's to answer)
 */
export const handleChoiceQuery = async (data, { user } = {}) => {
  const no = (reason) => ({ recorded: false, reason });
  if (!game.user.isGM || !user) return no("refused");
  const message = game.messages.get(String(data?.messageId ?? ""));
  const kind = ["fatigue", "critical", "strSave"].includes(data?.kind) ? data.kind : null;
  if (!message || !kind) return no("refused");
  const speaker = message.speaker ?? {};
  const actor = speakerActor(speaker, game.scenes.get(speaker.scene)?.tokens.get(speaker.token));
  if (!actor || !actor.testUserPermission(user, "OWNER")) return no("refused");
  // The Roll STR save's one-shot stamp rides the same channel (review #34
  // finding 86): the detail card is the Warden's, its owner presses the save.
  const flag = kind === "strSave" ? STR_SAVE_FLAG : CRAWLER_CHOICE_FLAG;
  // Only the Fatigue bargain carries a drop.
  const drop = kind === "fatigue" && data?.drop ? data.drop : null;
  if (message.getFlag(FLAG_SCOPE, flag)) return no("answered");
  // CHECK-THEN-SET IS NOT ATOMIC (review #34 finding 132): the flag lands on
  // this client only when the server replies, so two queries arriving inside
  // that round trip both read it unset and both said yes. Claimed synchronously,
  // before the first await, as the Apply-damage card claims its own.
  const claim = `${message.id}:${flag}`;
  if (choiceQueryInFlight.has(claim)) return no("answered");
  choiceQueryInFlight.add(claim);
  try {
    await message.setFlag(FLAG_SCOPE, flag, kind === "strSave" ? true : kind);
    if (drop) {
      const claimId = String(drop.claimId ?? "");
      const dropped = await handlePileQuery(
        { actorUuid: actor.uuid, itemId: drop.itemId, announce: true, place: drop.place, claimId }, { user })
        || (!!claimId && !!findDroppedPile()?.items.has(claimId));
      if (!dropped) {
        await message.unsetFlag(FLAG_SCOPE, flag);
        return no("dropFailed");
      }
    }
  } finally {
    choiceQueryInFlight.delete(claim);
  }
  return { recorded: true };
};
/** Choice queries being written on this (the Warden's) client — see above. */
const choiceQueryInFlight = new Set();
/** Cards whose Fatigue / Critical choice is mid-write on THIS client (review #34
 *  finding 132) — the in-flight half of the one-shot, by message id. */
const choiceInFlight = new Set();
export const CHOICE_QUERY = "air-bladder.choiceTaken";

/**
 * The actor a card's speaker MEANT, for the save card's buttons and the
 * broker that records their choice — one resolution, so the two cannot
 * disagree (review #34 finding 240). The token the speaker named, while it is
 * on its scene; else the world actor by the speaker's id — but only when no
 * token was named, or the named one spoke FOR that actor (a linked
 * prototype). An unlinked token's synthetic actor keeps its BASE actor's id,
 * so falling back regardless marked the world monster, and every token of
 * it, for one deleted token's failed save. Roll STR save already hides when
 * its token is gone.
 * @param {Object} speaker  a ChatMessage's speaker
 * @param {TokenDocument|undefined} token  that speaker's token, resolved
 * @returns {Actor|null}
 */
const speakerActor = (speaker, token) => {
  if (token?.actor) return token.actor;
  const worldActor = game.actors.get(speaker?.actor) ?? null;
  return !speaker?.token || worldActor?.prototypeToken?.actorLink ? worldActor : null;
};

/**
 * Give an UNTARGETED damage card the Apply control it never had.
 *
 * A roll made with nothing targeted shipped no anchor at all
 * (`dmg-roll-card.html`'s `{{#if (isNotNull targets)}}`), so the Warden had no way
 * to spend it from the log — and the card recorded nothing when the damage was
 * applied by hand. Everything downstream is id-driven, so the only thing missing
 * was the control and an answer to "who?"; `askDamageTargets` supplies the second.
 *
 * BUILT HERE AND NOT IN THE TEMPLATE, which is the whole point. The card's markup
 * is rendered once and STORED as the message's flavor, so a template change
 * reaches new rolls only and every untargeted card already in the log stays bare
 * forever. Injecting at render is what `nameDamageTargets` and `showDamageApplied`
 * already do, and it buys the same things: both producers are covered without
 * touching either, and tonight's log becomes spendable the moment this loads.
 *
 * NO `data-targets`. Its ABSENCE is the signal the handler reads to open the
 * picker, and an empty attribute would be a datum claiming to hold ids.
 *
 * ORDERING, and it is load-bearing twice over: this must run BEFORE
 * `showDamageApplied`, or the once-only greying looks for an anchor that does not
 * exist yet and an already-spent legacy card renders with a live control. And
 * before the player-trim, like its two siblings — the trim is what makes this
 * Warden-only, exactly as it is for a targeted card.
 */
const offerUntargetedApply = (html) => {
  const row = html.querySelector(".flavor-dice-roll");
  if (!row) return;                              // not a damage card
  if (row.querySelector(".apply-dmg")) return;   // targeted: it has one already
  // The roll's total is what gets applied. A damage card always has one; guarding
  // on it means no other card that happens to grow this wrapper gains a control
  // that would read `null` as its damage.
  if (!html.querySelector(".dice-total")) return;

  const wrapper = document.createElement("div");
  wrapper.className = "icon-action";
  const anchor = document.createElement("a");
  anchor.className = "btn apply-dmg";
  // A DIFFERENT tooltip from the targeted card's, deliberately. The rule this
  // leaves is meant to be readable from the card — the splat asks only when it
  // has to — and the tooltip is where that is said. Its name too: this anchor
  // is built per render and never stored, so the template's cannot reach it.
  labelIconControl(anchor, game.i18n.localize("CAIRN.ApplyDamageChoose"));
  const icon = document.createElement("i");
  icon.className = "fas fa-burst";
  anchor.append(icon);
  wrapper.append(anchor);

  // Same position as the template's: after the label, before the quality line.
  // `.icon-action` is `margin-left: auto`, so it floats right from anywhere ahead
  // of the `flex-basis: 100%` rows — placed to match the template rather than to
  // rely on that.
  const label = row.querySelector(".dmg-label") ?? row.firstElementChild;
  if (label) label.after(wrapper);
  else row.append(wrapper);
};

/**
 * Announce every exploding die on a damage card (the exploding dice option).
 *
 * THE EXPLOSIONS ARE ALREADY STORED, which is why this needs no flag, no
 * template field and no edit to either producer. Measured in the shipped client:
 * `Die#explode` stamps `r.exploded = true` on each result that explodes
 * (dice/terms/die.mjs), `DiceTerm.SERIALIZE_ATTRIBUTES` includes `"results"`
 * (terms/dice.mjs) and `RollTerm#toJSON` copies every one of those attributes
 * wholesale (terms/term.mjs) — so the flag rides in the message's roll JSON for
 * good. `Roll#dice` flattens, pushing each term's own `dice` (which covers a
 * PoolTerm's inner rolls) and each DiceTerm itself, so one walk catches every die
 * however the formula was shaped.
 *
 * Three things that buys, and they are the reason it is built this way:
 *  - Every PC damage site is covered without touching any of them (the
 *    sheet's weapon and improvised rolls and the hotbar macro, the three that
 *    can explode, all posting through `postDamageCard`), and so is any future
 *    one.
 *  - It is language-neutral BY CONSTRUCTION. The only text is built here, per
 *    viewer, from one key and a number — so this cannot join review #24's class
 *    of cards frozen in the composer's language, because there is no stored
 *    sentence to freeze.
 *  - It is RETROACTIVE: every exploded card already in the log gains its lines
 *    the moment this loads, which is `nameDamageTargets`' own argument.
 *
 * ONE LINE PER EXPLOSION, repeated (user ruling 2026-10-02, re-confirmed when
 * the consolidated "exploded: 6, 6, 3" form was offered): a 6 -> 6 -> 3 chain
 * prints two. That count is also a SECOND, INDEPENDENT WITNESS of modifier
 * order — under the correct `2d6kx` the dropped die is `active: false` and
 * `explode` skips it, so two sixes give ONE line, where `2d6xk` would give two.
 *
 * TWO behaviours that look like bugs and are not. It is driven by the ROLL and
 * not by the setting, so a card keeps its lines after the option is switched off
 * (the die really did explode — the price of being retroactive). And a Warden who
 * types `2d6x` into a weapon's formula, or into the Warden's Damage field, which
 * shares this template, is announced too: this says "a damage die exploded",
 * which is true however the `x` got there.
 */
const nameExplodedDice = (message, html) => {
  // The roll's own content is hidden from anyone who may not read it, and an
  // explosion REVEALS that the die rolled its maximum. Asked FIRST, the rule
  // localizeD20Card and markInitiativeOutcome already work to.
  if (!message?.isContentVisible) return;
  const row = html.querySelector(".flavor-dice-roll");
  if (!row) return;                                 // not a damage card
  // Idempotent: the hook fires on every render, and an appending rewrite with no
  // guard doubles its own lines the first time the log is re-rendered.
  if (row.querySelector(".dmg-exploded")) return;
  for (const roll of message.rolls ?? []) {
    for (const die of explodingDiceOf(roll)) {
      const faces = Number(die?.faces);
      if (!Number.isFinite(faces)) continue;
      const n = (die.results ?? []).filter((r) => r?.exploded).length;
      for (let i = 0; i < n; i++) {
        const line = document.createElement("div");
        line.className = "dmg-exploded";
        // textContent, never innerHTML: the number comes off a stored roll, and
        // a card value reaching a markup sink is the shape review #24 closed.
        line.textContent = game.i18n.format("CAIRN.Crawler.DieExploded", { die: faces });
        row.append(line);
      }
    }
  }
};

/**
 * The dice whose explosions a card names: every die the roll rolled, except
 * that in a keep-highest POOL (the shield added to a weapon, 2026-11-20) only
 * the KEPT member's — user ruling 2026-11-20: a losing member's "A d6
 * exploded!" read as if it had counted, and the maneuver line already follows
 * the kept die (`judgedCardDie`). The kept member is the pool's active result,
 * as there.
 * @param {Roll} roll
 * @returns {DiceTerm[]}
 */
const explodingDiceOf = (roll) => {
  const pool = keptPoolOf(roll);
  if (!pool) return roll?.dice ?? [];
  // The kept member's dice, then the kept die's chain added after the pool
  // (`explodeKeptPoolDie`, utils.js: `{a,b}kh + 1dFx…`).
  const chain = (roll.terms ?? []).slice(1).filter((t) => Array.isArray(t?.results) && Number.isFinite(Number(t?.faces)));
  return [...pool.rolls.filter((_, i) => pool.results[i]?.active).flatMap((r) => r?.dice ?? []), ...chain];
};

/**
 * The keep-highest pool a damage roll leads with: the whole roll, or — under
 * the exploding option since 2026-11-20 (keep first, then explode) — the pool
 * followed by `+` and the kept die's chain. Null for any other shape.
 * @param {Roll} roll
 */
const keptPoolOf = (roll) => {
  const terms = roll?.terms ?? [];
  const pool = terms[0];
  if (!Array.isArray(pool?.rolls) || !Array.isArray(pool?.results)) return null;
  if (terms.length === 1) return pool;
  return terms.length >= 3 && terms[1]?.operator === "+" ? pool : null;
};

/**
 * The ONE Die term a roll rolled, or null for any other shape.
 *
 * `Roll#dice` flattens a PoolTerm into its members' dice, so a `+` formula comes
 * back with two or more and this answers null — which is the same boundary
 * `judgedDie` draws in utils.js, and for the same reason: on a pool the losing
 * member may ALSO have rolled its maximum, and nothing here can tell a kept
 * member from a dropped one without walking `PoolTerm#results`.
 */
const soleDie = (roll) => {
  const dice = roll?.dice ?? [];
  return dice.length === 1 ? dice[0] : null;
};

/**
 * The die the card judges: the roll's one Die term, or — for a keep-highest
 * POOL of single dice, the shield added to a weapon (2026-11-20, `judgedPool`
 * in utils.js) — the KEPT member's one Die, found by walking
 * `PoolTerm#results` (the active result is the kept roll). The user's ruling:
 * the maneuver line follows the kept die, so a losing member's maximum earns
 * nothing. Null for any other shape.
 */
const judgedCardDie = (roll) => {
  const sole = soleDie(roll);
  if (sole) return sole;
  // The pool alone, or the pool and its kept die's chain (keptPoolOf).
  const pool = keptPoolOf(roll);
  if (!pool) return null;
  const kept = pool.results.map((r, i) => (r?.active ? i : -1)).filter((i) => i >= 0);
  return kept.length === 1 ? soleDie(pool.rolls[kept[0]]) : null;
};

/**
 * A check on the control that was taken (user ruling 2026-10-02).
 *
 * Both members of a sealed pair go plain and unglowing — the CSS does that from
 * `[disabled]` — so without this a card scrolled back to says a choice was made
 * and not WHICH. On the Fatigue pair it matters more than that: a player who
 * refuses the drop never pressed Mark Critical Damage, so the tick is the only
 * thing on screen telling them what happened instead.
 *
 * MODULE SCOPE: it was shared with a maneuver pair for the day maneuvers were a
 * choice on the card (2026-10-02/03); the save card's Fatigue pair is its one
 * caller now.
 *
 * DRAWN FROM THE FLAG, per viewer: nothing about it is stored, so it is right in
 * every language and on every client that loads the card later. An `<i>` rather
 * than a character, so it inherits the project's icon treatment and carries no
 * text for a translator to miss.
 * @param {HTMLElement|null} btn
 */
const markChoiceTaken = (btn) => {
  if (!btn) return;
  const tick = document.createElement("i");
  tick.className = "fa-solid fa-check";
  btn.prepend(tick);
};

/**
 * The maneuver option: one line on a damage card whose die rolled its maximum,
 * saying the player may also attempt a maneuver. The damage stands.
 *
 * A LINE, NOT A CHOICE (the night of 2026-10-03, user: "They get the damage AND
 * they are offered a maneuver ... the decision tree should be removed from the
 * chat"). For a day this was `nameManeuverChoice`: the card offered Explode the
 * Die / Use a Maneuver!, a maneuver FORWENT the damage and Apply refused it,
 * and Apply was withheld until one was pressed. All of that went — exploding,
 * when on, now happens at roll time (`combatDamageFormula`).
 *
 * `nameExplodedDice`'s shape, line for line: per viewer, so nothing stored can
 * freeze a language; `isContentVisible` FIRST, because a maximum REVEALS the
 * die's face; idempotent, because the hook fires on every render; appended
 * after the explosion lines. The template emits one silent datum
 * (`data-maneuver`: a player character's roll with the option on when it was
 * thrown, on a formula the recogniser accepts); everything else is read back
 * off the stored roll, fail-closed. An EXPLODED maximum is still an active
 * maximum, so the test must not exclude exploded results — the choice's old
 * test did, because there an exploded die had already been decided.
 *
 * No author gate: it is information, like the explosion lines, and every
 * viewer who may read the roll may read this.
 */
const nameManeuverAvailable = (message, html) => {
  if (!message?.isContentVisible) return;
  if (!html.querySelector("[data-maneuver]")) return;   // not an eligible card
  const row = html.querySelector(".flavor-dice-roll");
  if (!row) return;
  if (row.querySelector(".dmg-maneuver-line")) return;
  const die = judgedCardDie(message.rolls?.[0]);
  const faces = Number(die?.faces);
  if (!die || !Number.isFinite(faces) || faces < 1) return;
  if (!(die.results ?? []).some((r) => r?.active && r.result === faces)) return;
  const line = document.createElement("div");
  line.className = "dmg-maneuver-line";
  line.textContent = game.i18n.localize("CAIRN.Crawler.ManeuverAvailable");
  row.append(line);
};

/**
 * Who dealt this damage, as a display name.
 *
 * ONE rule, shared by the attack line on the roll card and the attribution line
 * on each detail card, because two copies of "resolve the token, else fall back
 * to the alias" is two things that can drift — and the drift would be invisible,
 * since both produce a plausible name either way.
 *
 * The token is PREFERRED and the alias is only a fallback: a Warden who renamed
 * a token "Goblin A" means the card must say "Goblin A", and `tokenDisplayName`
 * is also what routes a monster's name through the content overlay while leaving
 * a player-authored PC name alone.
 *
 * NOT gated on `nameableTokens`, unlike the TARGETS. On a PUBLIC roll the
 * attacker is the speaker of a card everybody can already see, so concealing the
 * name here would hide nothing that is not already in the header two cards up.
 * That premise is only true of a public roll: a private or blind one shows
 * players "privately rolled some dice", and the detail card's line asks the roll
 * card's own `isContentVisible` before calling this (nameDamageSource, review
 * #34 finding 125).
 *
 * @param {{token?: String, alias?: String}} speaker  a message speaker, or the
 *   damage-source flag, which is deliberately the same shape
 * @param {Scene} [scene]
 * @return {String}  "" when there is nobody to name
 */
const attackerDisplayName = (speaker, scene) => {
  const tok = scene?.tokens?.get(speaker?.token);
  if (tok) return tokenDisplayName(tok);
  // A TOKEN-LESS speaker — a world actor rolled from its sheet with nothing
  // placed — resolves through the shared resolver, as the card header beside
  // this line does (review #34 finding 10). The raw alias put "Goblin" under a
  // "Trasgo" header on a Spanish client.
  return speakerDisplayName({ speaker }, speaker?.alias ?? "");
};

/**
 * Rebuild the "Rolling damage with {weapon}" sentence in THIS viewer's language.
 *
 * The weapon NAME is not translated and never has been — it is whatever the
 * roller saw, and the content overlay is many-to-one so there is no way back
 * from a translated name to a key. It is the SENTENCE around it that is
 * rebuilt, from `data-weapon`, exactly as the attack line is.
 *
 * `textContent`, never innerHTML: a weapon name is authored free text, and this
 * card renders in every player's log. Same rule as the attack line below.
 *
 * `data-panic` decides which of the two whole-sentence keys was used. It is an
 * explicit datum rather than an inference from the quality badge — panic does
 * force `impaired`, so the badge would answer correctly today, but that is a
 * correlation two independent branches happen to maintain and not something
 * this line should depend on.
 *
 * `data-unarmed` picks a THIRD pair of keys, for an improvised attack with the
 * description left blank. Whole sentences rather than "an improvised attack"
 * injected as `{weapon}`, because `data-weapon` is also copied into a
 * possessive frame (`CAIRN.DamageFromWeapon`) and because the article belongs
 * to the translator. The attribute keeps the feature's earlier name on
 * purpose: it is STORED on every such card already in a log (see
 * dmg-roll-card.html).
 *
 * The sentence itself is `damageLineText` (utils.js), the one the card was
 * posted with, read here from the three data attributes.
 */
const relabelWeaponLine = (label) => {
  // A CARD OLDER THAN `data-panic` CANNOT BE REBUILT, and must be left alone
  // rather than guessed at (review #29). `data-weapon` shipped in f23962cb and
  // `data-panic` only in fb5db539, so every untargeted damage card already in a
  // log carries the first and not the second — and the attribute is now written
  // on EVERY card, "0" or "1", precisely so that its ABSENCE means "before this
  // existed" instead of "not panicked". Without the distinction those older
  // cards were rewritten with the non-panic key, silently dropping the "(Panic)"
  // their own stored content still holds; a panicked character rolling at
  // nothing targeted is the common Panic case, and nothing ever repairs the
  // card. Same shape as the rest of the class — `localizeDamageQuality` and
  // `localizeD20Card` both bail when their datum is missing.
  //
  // THE GUARD SITS ABOVE THE REBUILD, deliberately: there are two sentences to
  // rebuild now (a weapon's, and a blank improvised attack's), and the "leave
  // an older card alone" rule covers both with one line rather than being
  // spelled twice.
  if (label?.dataset?.panic === undefined) return;
  // AN IMPROVISED ATTACK WITH THE FIELD LEFT BLANK NAMES ITSELF (`unarmed`).
  // Before that this function returned on an empty weapon and the card
  // rendered an EMPTY `.dmg-label` -- a damage roll with no sentence at all.
  // Anything else with no weapon (a hazard, a card from before the improvised
  // route existed) gets "" back and still stands as posted, because there is
  // genuinely nothing to name.
  const text = damageLineText({
    weapon: label.dataset.weapon ?? "",
    panicked: label.dataset.panic === "1",
    unarmed: label.dataset.unarmed === "1",
  });
  if (text) label.textContent = text;
};

/**
 * Say "Apply damage" on the burst button in THIS viewer's language.
 *
 * The tooltip is composed by `dmg-roll-card.html` with a `localize` call and
 * STORED in the card's flavor, so it froze the roller's language for good —
 * review #28 rebuilt the two sentences on this very element and did not sweep
 * the line between them (review #29). The button is REMOVED from a player's
 * copy at the bottom of the renderChatMessageHTML hook (`bindApplyDamage`), so
 * the reader is always the Warden: a Spanish player rolls damage and the
 * English Warden hovers "Aplicar daño".
 *
 * Only the TARGETED card is touched. `offerUntargetedApply` builds its own
 * anchor per viewer and gives it a deliberately DIFFERENT tooltip
 * (`CAIRN.ApplyDamageChoose`), and `data-targets` is exactly what tells the two
 * apart — its absence is that feature's own signal.
 *
 * Runs BEFORE `showDamageApplied`, which overwrites this with the spent card's
 * "already applied" tooltip. That ordering is the point: a spent card must keep
 * saying it is spent.
 */
const relabelApplyTooltip = (html) => {
  const btn = html.querySelector(".apply-dmg[data-targets]");
  if (btn) labelIconControl(btn, game.i18n.localize("CAIRN.ApplyDamage"));
};

/**
 * Rebuild the Impaired / Enhanced badge from its KIND.
 *
 * It sat one line under an attack sentence the hook had already rebuilt, so a
 * Spanish player read a Spanish sentence over an English "Impaired" (review
 * #28). `hasOwn`, so a crafted kind finds no key rather than reaching Object's
 * own members — the guard `localizeStatusCard` already uses.
 */
const localizeDamageQuality = (html) => {
  const el = html.querySelector(".dmg-quality");
  const kind = el?.dataset?.quality;
  if (!kind || !Object.hasOwn(DAMAGE_QUALITY_KEYS, kind)) return;
  el.textContent = game.i18n.localize(DAMAGE_QUALITY_KEYS[kind]);
};

/**
 * Rewrite a damage card's flavor line to say who is attacking whom.
 *
 * The ids were always on the card — `data-targets` is what Apply damage reads —
 * and the card simply never showed them, so the log recorded "Rolling damage
 * with Crossbow" and left the table to remember who that was aimed at.
 *
 * Resolved AT RENDER rather than at roll time, and all three reasons matter:
 * the names then localize per VIEWER (so the content overlay translates a
 * monster's name in a Spanish client and leaves a player-authored PC name
 * alone), every producer is covered without touching any of them
 * (`postDamageCard`, for the sheet and the hotbar macro, and warden-damage.js
 * both render dmg-roll-card.html with the same `data-targets`), and every
 * damage card already in the log gains the line the next time it renders.
 * Resolving at creation would freeze the sentence in the roller's language and
 * have to be written twice.
 *
 * ORDERING: must run BEFORE the player-trim below, which REMOVES `.apply-dmg`
 * from a non-GM's copy and with it the only copy of the ids. Deliberately not
 * duplicated onto the label to make that safe — a second attribute holding the
 * same data is the shape that produced years of container bugs here. The Alice
 * leg in dev:enc-damage is what guards the ordering: move this after the trim
 * and a player stops seeing the names, which that leg asserts.
 */
const nameDamageTargets = (message, html, scene) => {
  const label = html.querySelector(".flavor-dice-roll .dmg-label")
    // Cards posted before the class existed: the label is the child div that is
    // not the Apply-damage wrapper.
    ?? html.querySelector(".flavor-dice-roll > div:not(.icon-action)");
  if (!label) return;
  // A HAZARD card has no attacker and no weapon, so this sentence would read
  // "Dom attacks Lisbeth with !". The Warden's own words stand instead — which
  // is the point of letting them write them — and the targets still reach the
  // card through the applied-damage summary once it is spent.
  if (label.dataset.hazard === "1") return;

  const raw = html.querySelector(".apply-dmg")?.dataset.targets ?? "";
  const ids = raw.split(";").map((s) => s.trim()).filter(Boolean);
  // NO TARGETS: the attack line cannot be written — there is nobody to name —
  // but the "Rolling damage with…" sentence underneath it still can, and it was
  // composed in the ROLLER's language and stored. `offerUntargetedApply`
  // deliberately builds its anchor without `data-targets` ("its ABSENCE is the
  // signal"), so this early return used to leave every untargeted card frozen
  // in one language for good — applying the damage later never adds the
  // attribute, so nothing ever repaired it (review #28).
  if (!ids.length) return relabelWeaponLine(label);

  const names = nameableTokens(ids, scene).map((n) => n.name);
  // Nothing this viewer may be told about: the weapon sentence stands rather
  // than a half-written one — REBUILT, for the reason the no-targets branch
  // above states. Naming the visible subset of a mixed group is fine — it
  // reveals nothing about the one left out.
  if (!names.length) return relabelWeaponLine(label);

  const attacker = attackerDisplayName(message.speaker, scene);
  // The THIRD early return, and it takes the rebuild for the same reason the
  // two above do: the attack line cannot be written without a name for the
  // attacker, but the weapon sentence underneath it never needed one. Left as a
  // bare `return` when the other two were converted (review #29). Both current
  // producers speak as an ACTOR, which always stamps a non-empty alias, so this
  // is consistency rather than a bug anyone can reach today — which is exactly
  // why it should not be left as the odd one out for the next reader to weigh.
  if (!attacker) return relabelWeaponLine(label);

  // Whole-sentence keys with every placeholder inside, per the rule the two
  // "Rolling damage with…" keys already follow: word order is not universal, so
  // a translator holds the entire sentence and can reorder, gender or drop parts
  // of it. There is NO article — an early cut said "attacks the {target}" and
  // read wrongly for any named NPC ("Lisbeth attacks the Thaddeus!").
  // Two keys, not one with an empty {weapon}: a damage roll made from a control
  // with no label has no weapon at all, and a dangling "with " is not something a
  // translator can repair.
  // NEVER innerHTML. Token and item names are authored free text and this card
  // renders into every player's log, so interpolating one into markup is the
  // player->GM injection this repo has already paid for twice (see
  // cleanDescription in module/utils.js).
  //
  // The target's name is BOLD (user ask, 2026-08-07) and bolding needs markup,
  // so the sentence is formatted against a SENTINEL, split on it, and rebuilt as
  // text nodes around one <strong>. Every authored name stays a text node —
  // nothing authored is ever parsed as HTML, so the security property
  // `textContent` was providing is preserved exactly rather than traded away.
  //
  // Two things fall out for free: `replaceChildren` replaces child NODES and not
  // attributes, so `data-weapon` survives; and a translator who drops {target}
  // gets `after === ""` and the bolded name appended, rather than losing it.
  //
  // NUL is the sentinel: it cannot occur in a translated string and needs no
  // escaping, since `game.i18n.format` is a plain replace and passes it through.
  // Kept as an ESCAPE and never a literal — a real NUL in source is invisible in
  // an editor and makes git treat the whole file as binary, which is what
  // happened the first time this line was written.
  const MARK = "\u0000";
  const weapon = label.dataset.weapon ?? "";
  // Three arms, not two. `data-unarmed` with no weapon named is a roll made
  // with nothing in hand and the field left blank, which has its own sentence —
  // "Adobe attacks Goblin!" is complete English but says nothing about how.
  // `replaceChildren` below replaces child NODES and not attributes, so
  // `data-unarmed` survives the rewrite exactly as `data-weapon` does.
  const key = weapon ? "CAIRN.AttacksTargetWeapon"
    : label.dataset.unarmed === "1" ? "CAIRN.AttacksTargetImprovised"
      : "CAIRN.AttacksTarget";
  const sentence = game.i18n.format(key, { attacker, weapon, target: MARK });
  const [before, after = ""] = sentence.split(MARK);
  const strong = document.createElement("strong");
  strong.className = "dmg-target";
  strong.textContent = game.i18n.getListFormatter().format(names);
  label.replaceChildren(
    document.createTextNode(before), strong, document.createTextNode(after));
};

/**
 * Say on a DETAIL card where its damage came from.
 *
 * The applied-damage card named the victim and nothing else — "Damage: 2 / HP: 0
 * / STR: 2 => 0" — so read on its own it does not say who hit it or with what.
 * The attribution existed one card higher up, but the two are not adjacent once
 * several targets, a Scar draw and a death bar have landed between them, and an
 * hour later in a scrolled-back log the card IS on its own.
 *
 * Rendered from the FLAG at display time rather than written into the card's
 * stored content, for the three reasons its siblings above are:
 *   - INJECTION. Token and item names are authored free text and this card
 *     renders in every player's log. The whole line is ONE text node, so nothing
 *     authored is ever parsed as markup — the strongest form of the rule, and
 *     available here because (unlike the attack line) nothing inside is bolded.
 *   - it localizes per VIEWER, so a monster attacker's name goes through the
 *     content overlay while a player-authored PC name does not;
 *   - the naming rule stays in one place (`attackerDisplayName`).
 *
 * TOP of the card body, above "Damage:", so it reads in the order the eye
 * already takes it — who was hit, where it came from, what it did — and the
 * Damage line stays clean, which matters because with armour it is already
 * "Damage: 2 (5 damage − 3 armor)".
 *
 * Two whole-sentence keys rather than one with an empty {weapon}: a roll made
 * from a control with no label has no weapon at all, and a dangling "'s " is not
 * something a translator can repair. THE POSSESSIVE IS INSIDE THE STRING —
 * "Lisbeth's crossbow" is an English form Spanish does not have, and a
 * translator handed the pieces could not rebuild it.
 */
export const nameDamageSource = (message, html, scene) => {
  const src = message.getFlag(FLAG_SCOPE, DAMAGE_SOURCE_FLAG);
  if (!src) return;                        // not a detail card, or a legacy one
  // ONLY TO A VIEWER WHO COULD READ THE ROLL CARD (review #34 finding 125). The
  // detail card is public for a visible target, and the reasoning below — the
  // attacker is the speaker of a card everybody can already see — fails for a
  // private or blind roll, where core shows players "privately rolled some
  // dice". So the line asks core's own question of the card it came from, for
  // the attacker and a Warden hazard's typed source alike. A roll card since
  // deleted cannot be asked, so it is not answered. Cards stamped before the id
  // travelled carry none and keep their old behaviour.
  if (src.sourceMessage && !game.messages.get(src.sourceMessage)?.isContentVisible) return;
  const body = html.querySelector(".message-content");
  if (!body || body.querySelector(".dmg-source")) return;   // already injected

  let sentence;
  if (src.isHazard) {
    // A Warden's hazard: no attacker and no weapon, so what the line names is
    // the Warden's own words for it. Checked BEFORE the attacker, because a trap
    // has none and the guard below would drop the line entirely.
    //
    // Branch on the BOOLEAN, not on the text: Source is optional, and an unnamed
    // hazard that fell through to the attacker branch printed the Warden's login
    // name as the thing that hit the character. With no words to quote, the card
    // stands as it is — the same choice the attacker branch makes below when it
    // has nobody to name, and the same one the roll card already made.
    if (!src.hazard) return;
    sentence = game.i18n.format("CAIRN.DamageFromHazard", { source: src.hazard });
  } else if (src.hazard && src.isHazard === undefined) {
    // A card stamped before `isHazard` existed. Named hazards were the only ones
    // this branch ever rendered correctly, and they still do.
    sentence = game.i18n.format("CAIRN.DamageFromHazard", { source: src.hazard });
  } else {
    const attacker = attackerDisplayName(src, scene);
    // Nobody to name — the token is gone and the card carried no alias. The card
    // stands as it is rather than announcing that SOMETHING hit them, the same
    // choice the attack line and the applied summary make.
    if (!attacker) return;
    // THREE FRAMES, picked by the KIND of value in `weapon` (review #33): an
    // item's name takes the possessive ("from Adobe's Dagger"), an improvised
    // attack's typed phrase cannot ("from Adobe's a chair leg" — the dev log
    // held three such cards), and a blank weapon names the attacker alone.
    // The phrase is never stored as the weapon on the blank route, which is
    // why `data-unarmed` exists; this is the one site that had not asked it.
    sentence = game.i18n.format(
      src.weapon
        ? (src.unarmed ? "CAIRN.DamageFromImprovisedWith" : "CAIRN.DamageFromWeapon")
        : "CAIRN.DamageFrom",
      { attacker, weapon: src.weapon ?? "" });
  }

  const line = document.createElement("div");
  line.className = "dmg-source";
  line.textContent = sentence;
  body.prepend(line);
};

/**
 * Say on the originating card that its damage was applied, and what it did.
 *
 * The control used to leave the tile exactly as it found it: the Warden clicked,
 * three detail cards appeared further down the log, and the card that was
 * actually clicked recorded nothing. Scrolled back an hour later there is no way
 * to tell a card that was used from one that was not.
 *
 * The detail cards STAY — they carry the armor arithmetic, the HP strike-through
 * and the Scar / STR-save buttons, and each of those needs its own card. This is
 * a one-line summary, never a second copy of them.
 *
 * Rendered from the FLAG at display time rather than written into the card's
 * HTML, for the same three reasons the attack line is: it localizes per viewer,
 * it conceals per viewer (same `nameableTokens` gate, not a second copy of it),
 * and it survives a re-render. The flag is also what disables the control, so a
 * card scrolled back to hours later is still spent.
 */
const showDamageApplied = (message, html, scene) => {
  const flag = message.getFlag(FLAG_SCOPE, DAMAGE_APPLIED_FLAG);
  if (!flag?.applied?.length) return;

  // The affordance. The refusal lives in onClickChatMessageApplyButton and reads
  // the same flag — removing either one alone would leave a change that looks
  // landed and is not.
  const btn = html.querySelector(".apply-dmg");
  if (btn) {
    btn.classList.add("spent");
    btn.setAttribute("disabled", "disabled");
    labelIconControl(btn, game.i18n.localize("CAIRN.Notify.DamageAlreadyApplied"));
  }

  const row = html.querySelector(".flavor-dice-roll");
  if (!row || row.querySelector(".dmg-applied")) return;

  const byId = new Map(flag.applied.map((a) => [a.id, a.dmg]));
  const entries = nameableTokens([...byId.keys()], scene).map((n) =>
    game.i18n.format("CAIRN.DamageAppliedEntry", { dmg: byId.get(n.id), target: n.name }));
  // Nothing this viewer may be named: the card stays as it is rather than
  // announcing that SOMETHING was hit. The control is still disabled above.
  if (!entries.length) return;

  const line = document.createElement("div");
  line.className = "dmg-applied";
  // textContent: token names are Warden-authored free text.
  line.textContent = game.i18n.format("CAIRN.DamageApplied", {
    list: game.i18n.getListFormatter().format(entries),
  });
  row.append(line);
};

/**
 * The damage ROLL card, drawn for this viewer: the Apply control an untargeted
 * card never shipped, the attack line, the quality badge, the explosion and
 * maneuver lines, the Apply tooltip and the applied summary. cairn.js's
 * renderChatMessageHTML hook calls it after the card header and before the
 * detail card's rebuild; the player-trim (`bindApplyDamage`) runs at the
 * bottom of that hook, after all of it.
 *
 * These seven calls sat in that hook, in this order, until 2026-12-15, and the
 * comments between them came along, the first one reworded to name the hook.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 * @param {Scene} [scene]  the scene the card was spoken in, as the hook
 *   resolved it (else the viewed one): the target ids are its tokens
 */
export const decorateDamageRollCard = (message, html, scene) => {
  // All three before the player-trim (`bindApplyDamage`, at the bottom of the
  // renderChatMessageHTML hook) — see the docblocks. And `offerUntargetedApply`
  // before `showDamageApplied`, which greys an anchor this may have just built.
  offerUntargetedApply(html);
  nameDamageTargets(message, html, scene);
  localizeDamageQuality(html);
  // Every exploding die on the card, one line each, derived from the stored roll
  // rather than from anything the roller composed. Ordering within this group is
  // free — nothing here replaces `.flavor-dice-roll` wholesale and this only
  // appends to it — but it rides before the player-trim like its siblings,
  // because a player watching their own die explode is the point of it.
  nameExplodedDice(message, html);
  // The maneuver option's line, AFTER nameExplodedDice so it reads beneath an
  // exploded die's lines.
  nameManeuverAvailable(message, html);
  // Before showDamageApplied, which replaces this tooltip on a spent card —
  // see its docblock.
  relabelApplyTooltip(html);
  showDamageApplied(message, html, scene);
};

/**
 * The save buttons, bound for this viewer: Roll STR save on a damage
 * detail card, and Mark Critical Damage and the Fatigue instead on a failed
 * STR save (the damage flow's or the sheet's). cairn.js's renderChatMessageHTML
 * hook calls it AFTER `localizeDamageCard` and `localizeD20Card`, which replace
 * the elements these bind to.
 *
 * Both blocks sat in that hook until 2026-12-15, the author and owner checks
 * included, and moved word for word.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 * @param {TokenDocument} [token]  the speaker's token as the hook resolved it
 *   (on the scene it spoke in, else the viewed one). Roll STR save hides
 *   without one; the Critical pair hands it to `speakerActor`.
 */
export const bindSaveCardButtons = (message, html, token) => {
  if (token?.actor) {
    // A damage detail card is only ever the Warden's (Apply is GM-only), so a
    // Roll STR save on a card a PLAYER wrote is a forgery naming somebody's
    // token, and the press rolled a save never owed (review #34 finding 123;
    // the Critical Damage pair's author test, b9f50324, below). Withheld like
    // a missing token: hidden.
    if (message.author?.isGM
        && (token.actor.testUserPermission(game.user, "OWNER") || game.user.isGM)) {
      const btn = html.querySelector(".roll-str-save");
      // ONE SAVE PER CARD, recorded on the MESSAGE (review #34 finding 86). The
      // button used to be disabled in the presser's own DOM only, so every other
      // copy — the Warden's, a co-owner's, the notification pane, the same card
      // after a reload — stayed live, and the same overflow could be saved
      // twice with each card offering its own Critical Damage. Recorded BEFORE
      // the roll, the choice pair's order — and like the pair, a Warden who
      // answers "already spent" stops it (review #34 finding 214: the answer
      // used to be thrown away). Where it cannot be recorded (no Warden
      // connected for an owner who is not the card's author, a query that
      // never answered, or a presser whose role has lost the Query Users
      // permission — `mayQueryWarden`, asked rather than left to throw) the
      // save still rolls, as it always did, sealed only on this screen.
      if (btn && message.getFlag(FLAG_SCOPE, STR_SAVE_FLAG)) {
        btn.setAttribute("disabled", "disabled");
      } else if (btn) {
        btn.onclick = async () => {
          if (message.getFlag(FLAG_SCOPE, STR_SAVE_FLAG) || strSaveInFlight.has(message.id)) return;
          strSaveInFlight.add(message.id);
          try {
            if (message.isAuthor || game.user.isGM) {
              await message.setFlag(FLAG_SCOPE, STR_SAVE_FLAG, true);
            } else if (game.users.activeGM && mayQueryWarden()) {
              let answer = null;
              try {
                answer = await game.users.activeGM.query(CHOICE_QUERY,
                  { messageId: message.id, kind: "strSave" }, { timeout: 15000 });
              } catch (err) {
                console.warn("Air Bladder | the Warden's client did not record the STR save:", err);
              }
              if (answer && !answer.recorded) return;   // spent, by the Warden's own copy
            }
            await Damage._rollStrSave(token, html);
          } finally {
            strSaveInFlight.delete(message.id);
          }
        };
      }
    } else {
      html.querySelectorAll(".roll-str-save").forEach((btn) => {
        btn.style.display = "none";
      });
    }
  } else {
    html.querySelectorAll(".roll-str-save").forEach((btn) => {
      btn.style.display = "none";
    });
  }

  // Offer (from a failed STR save — damage-flow OR the sheet's d20) to flag
  // Critical Damage. Needs only the actor, which a sheet save carries via the
  // speaker even with no token; STR is already reduced, so this only sets the
  // status.
  const critBtn = html.querySelector(".mark-critical-damage");
  const fatigueBtn = html.querySelector(".take-fatigue-instead");
  if (critBtn || fatigueBtn) {
    const critActor = speakerActor(message.speaker, token);
    // The card's AUTHOR must own the actor too (review #34 finding 6). The
    // speaker is the author's own choice and the buttons ride the stored
    // content, so a player could post a failed save naming another player's
    // character, and the Warden's press marked that character's Critical
    // Damage with the Warden's rights. A real save card is posted by an owner
    // of the actor or by the Warden, and the Warden owns everything.
    const mayAnswer = critActor && !!message.author
      && critActor.testUserPermission(message.author, "OWNER")
      && (critActor.testUserPermission(game.user, "OWNER") || game.user.isGM);
    // SPENDING THE CHOICE IS A MESSAGE WRITE, and a ChatMessage makes its AUTHOR
    // the owner (common/documents/chat-message.mjs `getUserLevel`; `update`
    // defaults to OWNER). So a second player who co-owns the character but did
    // not roll the save passes `mayAnswer` and is refused by the server on the
    // flag: the Fatigue lands on the actor, the flag does not, neither button
    // seals, and they can then ALSO mark Critical Damage -- precisely the
    // exclusivity this option promises. Found 2026-10-02, in code shipped the
    // same day.
    //
    // THE ANSWER WAS A GATE FOR A DAY AND IS A ROUTE NOW (review #33). Gating
    // on `isAuthor || isGM` hid BOTH buttons from the one person the choice
    // belongs to whenever the Warden had pressed Roll STR save for them — the
    // save button is bound for the owner OR the Warden, and the card is then
    // the Warden's. So `spend` below writes the flag itself where it may, and
    // asks the Warden's client to write it otherwise (`handleChoiceQuery`,
    // which checks that the asker OWNS the card's actor). The gate for both
    // buttons is simply `mayAnswer`.
    // THE FATIGUE OPTION: the two buttons are EXCLUSIVE, and the choice is
    // spent on the MESSAGE rather than in local DOM. `disabled` alone is what
    // the Critical Damage button has always done, and it does not survive a
    // re-render — the counter-example, not the precedent. The grimoire's
    // Fatigue card is the precedent: the disabled button is the affordance,
    // the flag check is the enforcement, and a card scrolled back to hours
    // later is still spent.
    //
    // THE FLAG RECORDS WHICH (user ruling 2026-10-02). It used to store `true`;
    // it stores `"fatigue"` or `"critical"` now, so the pair can wear a check on
    // the one that was taken. `spent()` needs no change — it is a truthiness
    // test, and a non-empty string is as truthy as `true` — which is what lets
    // every enforcement path below stay exactly as it was.
    //
    // A CARD ALREADY IN A LOG CARRIES `true` AND IS LEFT ALONE: it seals with no
    // check rather than being ticked by a default, because a default would
    // silently mislabel history on precisely the cards nothing ever repairs. The
    // `data-panic` rule — a shape older than the datum is not guessed at.
    const spent = () => !!message.getFlag(FLAG_SCOPE, CRAWLER_CHOICE_FLAG);
    /** Say why a choice was not recorded — the real reason (review #34 finding
     *  166). It used to say "no Warden is connected" for every refusal, the
     *  Warden's own earlier answer to the card included. */
    const refusedBecause = (reason) => (reason === "noPermission" ? sayCannotQueryWarden()
      : ui.notifications.warn(game.i18n.localize(
        reason === "answered" ? "CAIRN.Crawler.ChoiceAlreadyMade"
          : reason === "dropFailed" ? "CAIRN.Pile.DropRefused"
            : "CAIRN.Crawler.NoWardenForChoice")));
    /**
     * Record the choice on the message: directly where this user may write it,
     * through the Warden's client otherwise — with the Fatigue bargain's
     * `drop` riding the same query, behind the claim (`handleChoiceQuery`).
     * Returns whether it was recorded; a `false` leaves the card live, nothing
     * taken, and has said why. The direct path does not take a `drop`: its
     * caller claims, drops and gives back itself.
     */
    const spend = async (kind, drop = null) => {
      if (message.isAuthor || game.user.isGM) {
        await message.setFlag(FLAG_SCOPE, CRAWLER_CHOICE_FLAG, kind);
        return true;
      }
      const gm = game.users.activeGM;
      // A Warden is here but this user may not ask them (review #36): the query
      // would throw, and the fallback below would say no Warden is connected.
      if (gm && !mayQueryWarden()) {
        refusedBecause("noPermission");
        return false;
      }
      let answer = null;
      if (gm) {
        try {
          answer = await gm.query(CHOICE_QUERY, { messageId: message.id, kind, ...(drop ? { drop } : {}) },
            { timeout: 15000 });
        } catch (err) {
          console.warn("Air Bladder | the Warden's client did not record the choice:", err);
        }
      }
      if (answer?.recorded === true) return true;
      refusedBecause(answer?.reason ?? "noWarden");
      return false;
    };
    const seal = () => {
      critBtn?.setAttribute("disabled", "disabled");
      fatigueBtn?.setAttribute("disabled", "disabled");
    };
    /**
     * ONE WRITER FOR THE CRITICAL DAMAGE. The refusal branch below must not
     * become a second `critActor.update({"system.critical": true})` — two
     * spellings of one notion is this codebase's thrice-repeated bug — so the
     * Mark button's body lives here and both paths call it.
     *
     * It keeps the `if (fatigueBtn)` asymmetry: an ordinary Critical Damage card
     * has no choice to spend and must not grow a flag nothing reads.
     */
    const takeCritical = async () => {
      // The choice is recorded BEFORE the status lands, so a choice that could
      // not be recorded costs nothing and the card stays live.
      if (fatigueBtn && !(await spend("critical"))) return false;
      await critActor.update({ "system.critical": true });
      critBtn?.setAttribute("disabled", "disabled");
      if (fatigueBtn) seal();
      return true;
    };
    if (spent()) {
      seal();
      const taken = message.getFlag(FLAG_SCOPE, CRAWLER_CHOICE_FLAG);
      if (taken === "fatigue") markChoiceTaken(fatigueBtn);
      else if (taken === "critical") markChoiceTaken(critBtn);
    }

    if (critBtn) {
      if (mayAnswer) {
        critBtn.onclick = async () => {
          if (spent() || choiceInFlight.has(message.id)) return;
          choiceInFlight.add(message.id);
          try {
            if (await takeCritical()) markChoiceTaken(critBtn);
          } finally {
            choiceInFlight.delete(message.id);
          }
        };
      } else {
        critBtn.style.display = "none";
      }
    }

    if (fatigueBtn) {
      if (mayAnswer) {
        fatigueBtn.onclick = async (ev) => {
          const b = ev.currentTarget;
          // ONE CHOICE AT A TIME PER CARD (review #34 finding 132). `spent()`
          // reads the flag, and the flag reaches this client only when the
          // server replies to the write below, so a double-click inside that
          // round trip passed the check twice and minted two Fatigues; a press
          // on Mark Critical Damage in the same window wrote that beside it.
          // The flag stays the enforcement across clients; this is the lock
          // within one, claimed before the first await and shared with the
          // Critical button, as the Apply-damage card claims its own.
          if (spent() || choiceInFlight.has(message.id)) return;
          choiceInFlight.add(message.id);
          try { await takeFatigueChoice(b); } finally { choiceInFlight.delete(message.id); }
        };
        const takeFatigueChoice = async (b) => {
          // SOMETHING GOES ON THE FLOOR FIRST — BUT ONLY WHEN THE CHARACTER IS
          // ALREADY OVERBURDENED (user ruling, the night of 2026-10-03, the
          // third shape of this rule in two days: every press, then "when it
          // would not fit", then this). `mustDropForFatigue` is
          // `isEncumbered()`; anyone else takes the Fatigue with no dialog, a
          // character at 9 of 10 included. Otherwise the picker asks what the
          // character puts down — WHICH item is always the player's choice,
          // never the system's, which is the line the no-automation deviation
          // draws.
          //
          // THE DIALOG ANSWERS THREE WAYS, and the old rule is REVERSED (user
          // ruling, same day). It used to be that cancelling backed out of
          // everything — nothing spent, both buttons still live. Now the Fatigue
          // is BOUGHT with an item, and declining to pay means the Critical
          // Damage stands:
          //   - an object   → the bargain is struck: drop it, then the Fatigue;
          //   - "critical"  → REFUSED by the named button, so the save stands;
          //   - null        → Escape or the window's ×: no decision at all.
          // Escape is deliberately NOT a refusal, which is what preserves the
          // accident guard the old ruling existed for: the only way to refuse is
          // to read a sentence saying what refusing costs.
          //
          // NOTHING TO PAY WITH IS A REFUSAL TOO, and `askWhatToDrop` returns
          // "critical" for it with NO DIALOG — the price is an item that frees a
          // slot, and a character with none cannot pay it. Stated because it is
          // the argument against: somebody stripped bare, often the one who has
          // been paying all fight, loses the alternative exactly when they need
          // it, with no warning at the moment of pressing. The check mark on Mark
          // Critical Damage is what makes that legible — they pressed "take a
          // Fatigue instead" and got the opposite, and the tick is the only thing
          // that says so.
          //
          // ASKED BEFORE ANY WRITE, deliberately. The drop and the Fatigue are
          // one bargain, and a Fatigue landing while the picker was still open
          // would be half of it. A character who is not overburdened is
          // answered without a dialog as "drop nothing".
          const chose = mustDropForFatigue(critActor)
            ? await askWhatToDrop(critActor, { windowId: windowIdOf(b) })
            : { id: null, place: "" };
          if (chose === null) return;
          // Re-asked: the dialog is seconds wide, and the Warden may have
          // answered the card meanwhile.
          if (spent()) { refusedBecause("answered"); return; }
          if (chose === "critical") {
            if (await takeCritical()) markChoiceTaken(critBtn);
            return;
          }
          // CLAIM FIRST, AND GIVE IT BACK IF THE DROP FAILS (review #34
          // finding 166, ruled 2026-11-01). The item used to go first and the
          // choice after, so a Mark Critical Damage landing between the two
          // took the item for nothing. THE DROP MUST STILL HAVE HAPPENED
          // (review #33): `dropItemToPile` and the broker answer truthfully,
          // and a failed drop leaves the card live and nothing taken.
          if (message.isAuthor || game.user.isGM) {
            // This client writes the choice itself: claim, drop, give back.
            await message.setFlag(FLAG_SCOPE, CRAWLER_CHOICE_FLAG, "fatigue");
            if (chose.id) {
              const dropped = await dropItemToPile(critActor, chose.id, { announce: true, place: chose.place });
              if (!dropped) {
                await message.unsetFlag(FLAG_SCOPE, CRAWLER_CHOICE_FLAG);
                ui.notifications.warn(game.i18n.localize("CAIRN.Pile.DropRefused"));
                return;
              }
            }
          } else {
            // The Warden's client writes it: ONE query claims and drops, and
            // gives the claim back on its own side if the drop fails. The
            // claim id is minted here, once per gesture, as dropItemToPile's is.
            const drop = chose.id
              ? { itemId: chose.id, place: chose.place, claimId: foundry.utils.randomID() } : null;
            if (!(await spend("fatigue", drop))) return;
          }
          // Fatigue is a COST the rules impose, never a purchase, so it lands
          // past a full pack — `ignoreCapacity` is the flag that exists for
          // exactly this. With a drop in front of it the bargain NETS TO ZERO:
          // one thing down, one Fatigue on, the same slots as before.
          //
          // `system.critical` is deliberately NOT written. Taking the Fatigue
          // INSTEAD of Critical Damage is the whole point of the choice.
          //
          // `addFatigue` is the one way Fatigue is taken, and it refuses a
          // thing, which only a crafted card could name here (the button is
          // offered to a character alone). The card is sealed below either
          // way, as before; whether a refusal should leave it live is unruled.
          await critActor.addFatigue();
          b.setAttribute("disabled", "disabled");
          seal();
          markChoiceTaken(fatigueBtn);
        };
      } else {
        fatigueBtn.style.display = "none";
      }
    }
  }
};

/**
 * Apply damage: bound for the Warden, removed from everyone else's copy.
 * cairn.js's renderChatMessageHTML hook calls it LAST. On a player's copy it
 * removes the control, so it has to come after everything that builds or reads
 * it: `offerUntargetedApply` builds one a player mustn't keep, and
 * `nameDamageTargets` reads the only copy of the target ids off it (the Alice
 * leg in dev:enc-damage catches that one moving).
 * @param {ChatMessage} message  the card; the handler stamps what it applied on it
 * @param {HTMLElement} html
 * @param {Object} data  the hook's own third argument, passed on to the handler
 * @param {Scene} [scene]  the scene the card was spoken in, as the hook
 *   resolved it (else the viewed one): the target ids are its tokens
 */
export const bindApplyDamage = (message, html, data, scene) => {
  if (game.user.isGM) {
    const btn = html.querySelector(".apply-dmg");
    // Same `scene` the hook resolved for the STR-save block, for the same reason:
    // data-targets holds token ids from the scene the roll was made on. Reading
    // the viewer's scene inside the handler meant every id missed after a scene
    // change and the button applied nothing, silently.
    // `message` rides along so the handler can stamp the outcome onto the card
    // it was clicked on, and refuse a second click by reading it back.
    if (btn)
      btn.onclick = (ev) => Damage.onClickChatMessageApplyButton(ev, html, data, scene, message);
  } else {
    // REMOVED, not hidden. The card's HTML is stored on the message and sent to
    // everyone, so this is the only place a player's copy can be trimmed — and
    // `display: none` leaves a live, clickable control one devtools toggle away.
    // The handler is only ever bound above, so a revealed button would do
    // nothing; removing it means there is nothing to reveal. The wrapper goes
    // too, or an empty `margin-left: auto` flex child stays in the row.
    html.querySelectorAll(".apply-dmg").forEach((btn) => {
      const wrapper = btn.closest(".icon-action");
      btn.remove();
      if (wrapper && !wrapper.children.length) wrapper.remove();
    });
  }
};
