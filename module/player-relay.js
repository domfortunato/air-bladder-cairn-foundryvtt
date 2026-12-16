/**
 * The player relays: what a player's client asks the Warden's client to do
 * because it may not do it itself, and the answers that come back. Five
 * socket actions, all answered by `handleRelaySocket` at the bottom of this
 * file:
 *
 *   - `generatePC`, answered with `pcGenerated`: a player's Create PC.
 *   - `importKW`, answered with `kwImported`: a player's Import from
 *     Kettlewright.
 *   - `grantActors`: the Actors a player's character generation grants. It
 *     has no answer; the actors simply appear.
 *
 * Only the receiving halves live here. The requests are sent by
 * `requestPcGeneration` and `requestGrantedActors` in character-generator.js
 * and by the relay path at the end of `importKettlewrightCharacter` in
 * kettlewright-import.js, and they stay there. Moving `requestGrantedActors`
 * here would be a cycle: this file imports character-generator.js for
 * `createCharacter`, and `grantContainers` there calls it.
 *
 * They sat in cairn.js's socket listener until 2026-12-15 and moved here as
 * they were: every guard, coercion, catch, toast and emit in its order, and
 * every emit addressed as it was. cairn.js keeps the system's one listener,
 * registered at init, and hands this file each action in RELAY_ACTIONS
 * inside a catch, once `game.ready` is set (the listener's comment says
 * why). Nothing about the request is checked on the way, so every check a
 * player's request meets is in this file, in the branch it guards.
 *
 * The GM-side broker for the Actors a PLAYER's character generation grants
 * (`handleGrantActors`) came first, on 2026-07-30, and its rules are the
 * ones the other two follow:
 *
 * `Actor.create` needs ACTOR_CREATE, which players do not have, and granting it
 * world-wide to make one background work would let players create any actor at
 * all. So the player emits and exactly one GM client writes.
 *
 * THIS IS A PRIVILEGE BOUNDARY AND IS TREATED AS ONE. Anything arriving here was
 * composed by a client we do not control: a player can emit whatever they like on
 * this socket, including a payload that is not a container at all. So the payload
 * is not trusted, it is REBUILT — only known fields are copied, the type is
 * forced, and the connection must point at an actor the SENDER can already
 * modify. Two identity rules make that check real (both learned from review #5,
 * which found the first version reading the requester out of the attacker's own
 * payload — a "guard" any player could satisfy with a GM's public user id,
 * because testUserPermission short-circuits to OWNER for any GM):
 *
 *   - WHO asked is `senderId`, the handler's second argument. Foundry's server
 *     re-emits a custom-socket event as (payload, this.user.id) with the id
 *     taken from the authenticated session — it is the one thing about the
 *     message a client cannot forge. Nothing inside `msg` names the sender.
 *   - WHAT it attaches to must be a WORLD Actor. `fromUuid` resolves more than
 *     those: an embedded Item resolves and delegates getUserLevel to its parent
 *     (so "OWNER" passes), and a compendium doc resolves too. Either would put
 *     a nonsense uuid in `connectedTo` on a document the Warden's client signed.
 */
import { SETTINGS_NS, FLAG_SCOPE } from "./settings.js";
import { createCharacter, enabledContentSources, awaitDiceAnimation, findGenerationRollMessage } from "./character-generator.js";
import { performKettlewrightImport, sanitizeKettlewrightExport, showImportSummary } from "./kettlewright-import.js";
import { deriveNpcRole, CONTAINER_LINE_ROLES } from "./data-models.js";
import { connectionHeadroom, connectedOwnershipShape } from "./connections.js";
import { partyFolderId } from "./party-pile.js";
import { relayedLabel } from "./utils.js";

/** The only roles a grant payload may claim — the container line
 *  (`CONTAINER_LINE_ROLES`), the non-keeping ones. A payload saying anything
 *  else falls back to deriving from its class/legacy fields, clamped to
 *  `container` if even that derives a keeper. */
const grantableRole = (sys) => {
  const claimed = String(sys?.role ?? "");
  if (CONTAINER_LINE_ROLES.includes(claimed)) return claimed;
  const derived = deriveNpcRole(sys ?? {});
  return CONTAINER_LINE_ROLES.includes(derived) ? derived : "container";
};

/** Requesters with a generatePC currently running on this client. One request
 *  per player at a time: generation takes seconds, and without this a doubled
 *  click (or a hostile loop) has the Warden's client minting a PC per emit. */
const pcGenerationInFlight = new Set();

/** Requesters with an importKW currently running on this client — the same
 *  wall for the same reason. An import resolves its items one by one against
 *  the gear packs' indexes, which takes seconds (not the half-minute this
 *  note once claimed — see the broker below), so a doubled click can land
 *  inside it. */
const kwImportInFlight = new Set();

/** Requesters with a grantActors request running on this client. One at a time
 *  per sender, for the same reason pcGenerationInFlight exists: the connection
 *  ceiling is read after the handler's first await, so concurrent messages would
 *  each mint against the same headroom and blow past MAX_CONNECTIONS. */
const grantActorsInFlight = new Set();

/**
 * Mint the actors a player's background grant requested, on the active GM's
 * client. The socket handler has already confirmed this is the active GM and
 * taken the per-sender in-flight lock; this validates the request and writes.
 * @param {object} msg  the grantActors payload
 * @param {string} senderId  the server-authenticated sender (a client cannot forge it)
 */
async function handleGrantActors(msg, senderId) {
  const owner = await fromUuid(msg.ownerUuid);
  const user = game.users.get(senderId);
  if (!owner || !user) return;
  // A world Actor, not whatever else the uuid resolved to.
  if (!(owner instanceof getDocumentClass("Actor")) || owner.pack || owner.parent) {
    console.warn(`Air Bladder | refused a grant request from ${user.name}: ${msg.ownerUuid} is not a world Actor`);
    return;
  }
  // The SENDER must already own the character they are attaching to.
  if (!owner.testUserPermission(user, "OWNER")) {
    console.warn(`Air Bladder | refused a grant request from ${user.name}: not an owner of ${owner.name}`);
    return;
  }
  // ...and the target must be able to KEEP. Alice owns the mule her horse
  // grant minted (ownership is copied), so without this she could aim a
  // second request at the mule and chain-nest through the Warden's client.
  if (!owner.canKeepConnected) {
    console.warn(`Air Bladder | refused a grant request from ${user.name}: ${owner.name} cannot keep connected actors`);
    return;
  }
  // A background grants a handful; anything more is not a background. And
  // never past the connection ceiling: this handler runs on the WARDEN'S
  // client, so it is the wall — the matching clamp in grantContainers runs in
  // the player's browser, where a crafted message ignores it. Clamped rather
  // than refused so a request that is partly grantable grants that part; the
  // console names what was cut, because a wall that trims silently reads as
  // "generation lost my mule".
  const room = Math.min(8, connectionHeadroom(owner));
  const asked = Array.isArray(msg.payloads) ? msg.payloads : [];
  if (asked.length > room) {
    console.warn(`Air Bladder | grant request from ${user.name} clamped: ${owner.name} has room for ${room} of ${asked.length} (connection limit)`);
  }
  const payloads = asked.slice(0, room);
  // `img` comes off the wire into a FilePathField, which refuses an unknown
  // extension by THROWING — and createDocuments below is one batched call, so
  // a single malformed path rejected every grant in the request, not the one
  // payload carrying it. A path we cannot recognise is dropped instead, and
  // the document takes Foundry's own default art. Extension only: whether the
  // file EXISTS is the server's business, and a broken-but-plausible path
  // renders as a missing image rather than losing the actor.
  const imageOf = (v) => {
    const s = String(v ?? "");
    const ext = s.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
    return ext in CONST.IMAGE_FILE_EXTENSIONS ? s : "";
  };
  const clean = payloads.map((p) => ({
    type: "npc",                                   // forced, never taken from the wire
    name: String(p?.name ?? "").slice(0, 120),
    img: imageOf(p?.img),
    // The token's own picture, as the grant sends it (review #38), or the
    // portrait when it sends none it can use.
    prototypeToken: { texture: { src: imageOf(p?.prototypeToken?.texture?.src) || imageOf(p?.img) } },
    system: {
      connectedTo: owner.uuid,                     // forced to the verified owner
      slots: Number(p?.system?.slots) || 0,
      description: String(p?.system?.description ?? ""),
      // No `notes` here, deliberately: the grant's prose is bulleted onto the
      // KEEPER's notes, which the player writes on their own client (they own
      // their character), never onto the beast. Nothing crosses this wire for
      // it, so nothing needs whitelisting.
      // Grants mint beasts and things, never people: a role that can KEEP
      // would let a crafted message mint a keeper and chain further grants
      // through it — the same hole the canKeepConnected check above closes
      // for the TARGET, closed here for what the grant creates. Anything
      // else on the wire derives from the class, as a pre-roles payload did.
      role: grantableRole(p?.system),
      // The KIND, as grantContainers sends it (review #34 finding 62). Dropped
      // from this whitelist by ec1d17a3 while its message said the whitelist
      // was untouched, so a player's granted horse or cart arrived with a blank
      // Kind while the Warden's grant of the same beast read Horse or Cart: one
      // background, two creatures, by who clicked. A string, coerced; an
      // unknown one is a Warden-invented Kind, which the field allows.
      containerClass: String(p?.system?.containerClass ?? ""),
      cost: Number(p?.system?.cost) || 0,
      generationEnabled: false,
      ...(p?.system?.hp ? { hp: { value: Number(p.system.hp.value) || 0, max: Number(p.system.hp.max) || 0 } } : {}),
      ...(p?.system?.armorOverride != null ? { armorOverride: Number(p.system.armorOverride) || 0 } : {}),
      // The ABILITIES, same distrust as hp: numbers coerced field by field,
      // nothing else off the wire. Missing from this whitelist until
      // 2026-08-08, which the companions probe caught on its FIRST run — the
      // GM's own grant path copied the Falcon's DEX 16 while a player's
      // arrived through here as the schema's 10/10/10: the broker quietly
      // rebuilt a different creature depending on who rolled it.
      ...(p?.system?.abilities ? {
        abilities: Object.fromEntries(["STR", "DEX", "WIL"]
          .filter((k) => p.system.abilities[k])
          .map((k) => [k, {
            value: Number(p.system.abilities[k].value) || 0,
            max: Number(p.system.abilities[k].max) || 0,
          }])),
      } : {}),
    },
    // The ONE flag generation uses to find its own grants later: which roll
    // granted this. The note-id flag travelled beside it until 2026-08-16 and
    // went with the grant notes themselves; the whitelist is the wall, so a
    // retired flag must leave it rather than sit there accepting a value
    // nothing reads.
    flags: {
      [FLAG_SCOPE]: {
        grantSource: String(p?.flags?.[FLAG_SCOPE]?.grantSource ?? "background"),
      },
    },
  })).filter((p) => p.name);
  if (!clean.length) return;

  // Caught here, where the keeper is known, so the console line names it as
  // well as the player. The grantActors branch's own catch would catch it
  // too, toast included, but it only knows who asked. (This catch was first
  // written against the silence generatePC used to have, before that outer
  // catch existed: a throw out of an async socket handler nothing awaits
  // lost the whole grant with nothing on either screen.)
  try {
    const made = await getDocumentClass("Actor").createDocuments(clean);
    // The CONNECTED ownership shape, not the old wholesale copy of the
    // owner's ownership: {default: OBSERVER, the keeper's players: OWNER}.
    // This client is the active GM's, so the write cannot be refused.
    // ONE batched write (review 2026-08-04, same rule as the orphan sweep in
    // actor.js): a per-document loop that throws midway leaves grant 1
    // connected and grants 2-3 on the LIMITED default — a player staring at
    // silhouettes of half their background's animals with nothing naming
    // which. A batch lands or fails as one.
    await getDocumentClass("Actor").updateDocuments(made.map((a) => ({
      _id: a.id,
      ownership: foundry.data.operators.ForcedReplacement.create(connectedOwnershipShape(owner)),
    })));
  } catch (err) {
    console.error(`Air Bladder | grant request from ${user.name} for ${owner.name} failed:`, err);
    ui.notifications.error("CAIRN.Notify.GrantFailedFor", { format: { player: user.name } });
  }
}

/**
 * The five actions `handleRelaySocket` answers, and the only ones cairn.js's
 * listener hands it. `Object.freeze` on its own leaves a Set's `add`,
 * `delete` and `clear` working, because they change what the Set holds
 * rather than its properties, so those three are shadowed with `undefined`
 * first and the result frozen: calling them throws. That stops a slip, not
 * a script that means it (`Set.prototype.add.call` still reaches the
 * contents), and only code already running on this page could try; nothing
 * that arrives on the socket can. A name slipped in or out at run time would
 * quietly send a message to the wrong side of the listener.
 */
export const RELAY_ACTIONS = Object.freeze(Object.assign(
  new Set(["generatePC", "pcGenerated", "importKW", "kwImported", "grantActors"]),
  { add: undefined, delete: undefined, clear: undefined },
));

/**
 * Every relay action, dispatched from cairn.js's single listener, which hands
 * over exactly the actions in RELAY_ACTIONS and catches whatever a branch's
 * own catch doesn't. Each branch makes its own checks before it does
 * anything. Who may ask, and who an answer may come from, is decided off
 * `senderId` and the world's own state, never off the message. What a
 * REQUEST carries is coerced or rebuilt before anything uses it, except
 * grantActors' ownerUuid, which is resolved as sent and what it resolves to
 * is then checked. An ANSWER is trusted only because a GM sent it: its uuid
 * goes to fromUuid, and kwImported's report to showImportSummary, as they
 * arrive, so the GM-sender check is their whole wall:
 *
 *   - generatePC: only the active GM answers; the sender must be a known
 *     user and not a GM; the Warden's allow-player-generate switch (refused,
 *     with an answer); one request per sender at a time
 *     (pcGenerationInFlight, a second is dropped); the content source
 *     clamped to an enabled one; an empty sheet only while
 *     allow-player-randomization is on (refused, with an answer).
 *   - pcGenerated: addressed to this user, and sent by a GM.
 *   - importKW: only the active GM answers; a known user and not a GM; the
 *     allow-player-generate switch (refused, with an answer); one import per
 *     sender at a time (kwImportInFlight, answered `busy`); the export a
 *     plain object of at most 1,000,000 characters as JSON, then rebuilt by
 *     sanitizeKettlewrightExport.
 *   - kwImported: addressed to this user, and sent by a GM.
 *   - grantActors: only the active GM answers; one request per sender at a
 *     time (grantActorsInFlight, a second is dropped); then
 *     handleGrantActors checks the keeper and rebuilds every payload.
 *
 * Every answer is addressed as it was in cairn.js: pcGenerated is a bare
 * emit, which every other client hears and all but the requester's drop on
 * the userId check, and every kwImported goes to the requester alone.
 * @param {Object} msg  composed by a client we do not control
 * @param {String} senderId  the server-authenticated sender, the one field a
 *   client cannot forge
 */
export async function handleRelaySocket(msg, senderId) {
  // A permission-less player's Generate PC. The payload carries NOTHING and
  // nothing in it is read: who gets the character is senderId, the one fact
  // a client cannot forge. The requester is stamped OWNER in the CREATE
  // data (createActorWithCharacter threads it through), so a background's
  // granted mule derives its ownership from a keeper that already names
  // them. GM senders are refused — they hold the direct button, and a
  // request claiming to be one could only be console-crafted.
  if (msg?.action === "generatePC") {
    if (game.users.activeGM !== game.user) return;
    const user = game.users.get(senderId);
    if (!user || user.isGM) return;
    // The Warden's allow-player-generate switch, enforced where it is real:
    // hiding the button is the affordance, but this broker is what actually
    // mints for a player, so a crafted (or merely stale) client emitting
    // past the hidden button must be refused HERE, on the answering GM
    // client — the one place a player's request cannot script around.
    if (!game.settings.get(SETTINGS_NS, "allow-player-generate")) {
      ui.notifications.info("CAIRN.Notify.PcGenRefusedFor", { format: { player: user.name } });
      game.socket.emit(`system.${game.system.id}`, {
        action: "pcGenerated", userId: senderId, uuid: null, refused: true,
      });
      return;
    }
    if (pcGenerationInFlight.has(senderId)) return;
    pcGenerationInFlight.add(senderId);
    try {
      // Everything below is inside a try that CATCHES, not merely a finally.
      // It was a bare try/finally, so a throw anywhere in generation — a pack
      // that would not open, a background whose grant failed — released the
      // in-flight lock and then propagated out of an async socket handler,
      // where nothing awaits it. No emit was ever sent, so the player sat on
      // "rolling your character…" for the rest of the session with no way to
      // ask again: the lock was clear, but they had no reason to press
      // anything. The comment below already called that outcome unacceptable
      // for the null case; a throw is the same outcome by a worse route.
      // The wire names a content source (the player answered the picker on
      // their own client — a prompt HERE would hang their request on this
      // screen's modal), but the wire is not trusted: anything not currently
      // enabled clamps to the only enabled source, or to 2e when everything
      // is off (nothing then to choose between). A source is
      // always passed, so generateCharacter never prompts on this client.
      const enabled = enabledContentSources().map((s) => s.key);
      const source = enabled.includes(msg.source) ? msg.source : (enabled[0] ?? "2e");
      // The empty-sheet choice the player made on their own client. Coerced
      // rather than passed through: the wire is not trusted, and anything
      // other than a literal true means roll.
      //
      // AND ONLY WHERE THE PLAYER COULD FILL IT IN (review #27). The box
      // is withheld on the clicking client from a player whose sheet would
      // render no pickers (`blankIsFillableBy`: a character, and only
      // while allow-player-randomization is on), but that is the
      // affordance half, and this broker is the enforcement half — the
      // one place a crafted or stale client cannot script around, as the
      // allow-player-generate refusal above already says. A character is
      // the only kind this relay mints, so the test is that one switch.
      //
      // A BLANK IT CANNOT HONOUR IS REFUSED WHOLE (review #34 finding 246,
      // ruled 2026-11-01). It used to be rolled into a character instead —
      // one she never asked for, from a stale dialog opened while the
      // switch was on and answered after the Warden turned it off — and
      // the answer echoed the request, so her sheet opened over the
      // still-rolling dice and nothing told her. Now nothing is made, and
      // `blankRefused` tells her why so she can choose again.
      const blank = msg.blank === true
        && game.settings.get(SETTINGS_NS, "allow-player-randomization") === true;
      if (msg.blank === true && !blank) {
        game.socket.emit(`system.${game.system.id}`, {
          action: "pcGenerated", userId: senderId, uuid: null, blankRefused: true,
        });
        return;
      }
      const actor = await createCharacter({
        source,
        // THE PARTY FOLDER, which only `createActorInteractive` applied until
        // review #33 — and a player's own Create PC never reaches that
        // wrapper, because players lack ACTOR_CREATE and always come through
        // this relay. So the commonest character in any world, a player's
        // own, landed at the root of the directory while the Warden's test
        // characters filed themselves. This runs on the GM's client, which
        // may make the folder.
        folder: await partyFolderId(),
        blank,
        // An empty sheet's name in the REQUESTER's language (review #34
        // finding 244); off the wire, this client composes its own.
        blankName: relayedLabel(msg.blankName),
        ownership: { [senderId]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER },
        // The generation chat card is headed by the ROLLER's name, and the
        // roller is the PLAYER who asked -- this branch runs on the Warden's
        // client, so leaving it to default would head every character a player
        // rolled with the Warden's name instead.
        roller: user,
        // No sheet opens on THIS client, so a dice wait here buys nothing and
        // only delays the answer — before 2026-09-02 the Warden's client sat
        // out its own full animation before emitting, and the player then
        // waited out theirs: the animation paid twice, in series, on a click
        // whose actual generation takes about a second. The player's client
        // gives the dice their two seconds (the pcGenerated handler below).
        waitForDice: false,
      });
      // A NULL ACTOR IS A FAILURE (review #34 finding 178). This said "the
      // Warden dismissed the content-source picker", but the relay always
      // passes a source, so no picker opens and nothing here can be
      // cancelled: a null is an empty pool or a create that wrote nothing.
      // It was answered as neither refused nor failed, so her client said
      // the Warden had cancelled it and the Warden was told nothing. It is
      // answered as the throw below is, on both screens.
      if (!actor) {
        ui.notifications.error("CAIRN.Notify.PcGenFailedFor", { format: { player: user.name } });
        game.socket.emit(`system.${game.system.id}`, {
          action: "pcGenerated", userId: senderId, uuid: null, failed: true,
        });
        return;
      }
      ui.notifications.info("CAIRN.Notify.PcGeneratedFor", { format: {
        name: actor.name, player: user.name,
      } });
      game.socket.emit(`system.${game.system.id}`, {
        // WHETHER A CARD WAS POSTED travels BACK (review #26; review #34
        // finding 220), or the asking client polls ten times at 150ms for a
        // message that can never arrive: ~1.5s of dead wait between the
        // toast and their own sheet opening. None is posted for an empty
        // sheet, which rolled nothing, nor with "Show character generation
        // dice rolls" off (postGenerationRolls). What THIS client made: a
        // blank the randomization switch refuses never gets this far.
        action: "pcGenerated", userId: senderId, uuid: actor.uuid,
        noCard: blank || !game.settings.get(SETTINGS_NS, "show-generation-rolls"),
      });
    } catch (err) {
      console.error(`Air Bladder | generatePC failed for ${user.name}:`, err);
      ui.notifications.error("CAIRN.Notify.PcGenFailedFor", { format: { player: user.name } });
      // `failed`: the player is told to ask again.
      game.socket.emit(`system.${game.system.id}`, {
        action: "pcGenerated", userId: senderId, uuid: null, failed: true,
      });
    } finally {
      pcGenerationInFlight.delete(senderId);
    }
    return;
  }
  // The answer to a generatePC, addressed by userId. Only a GM client ever
  // sends one — an emit from anyone else is a player trying to pop windows
  // on another player's screen, and is dropped on the sender check.
  if (msg?.action === "pcGenerated") {
    if (msg.userId !== game.user.id) return;
    if (!game.users.get(senderId)?.isGM) return;
    if (!msg.uuid) {
      // Three answers, each its own reason. There is no "cancelled": the
      // relay always names a source, so nothing on it can be (finding 178).
      ui.notifications.warn(game.i18n.localize(msg.refused
        ? "CAIRN.Notify.PcGenDisabled" // the Warden's switch is off
        : msg.blankRefused
          ? "CAIRN.Notify.PcGenBlankRefused" // an empty sheet, with the tools off (finding 246)
          : "CAIRN.Notify.PcGenFailed"));
      return;
    }
    // The custom emit can outrun the document broadcast that carries the
    // actor itself — poll briefly rather than racing it.
    for (let i = 0; i < 20; i++) {
      const actor = await fromUuid(msg.uuid);
      if (actor) {
        // Give the dice their two seconds before the sheet covers them — the
        // same glimpse the local paths get from postGenerationRolls, except
        // that here the card was posted by the WARDEN's client and this one
        // only received the broadcast, so there is no message id to hand
        // over: find it by actor.
        // Poll briefly, because the custom emit can outrun the chat broadcast
        // exactly as it can outrun the actor's (that is why this loop exists).
        // Skipped when the broker posted no card (`noCard`: an empty sheet,
        // or the rolls card switched off). Coerced the same way the request
        // was: only a literal true skips the wait, so a malformed answer
        // still waits rather than opening the sheet over an animation.
        if (msg.noCard !== true) {
          for (let j = 0; j < 10; j++) {
            const rollMessage = findGenerationRollMessage(actor);
            if (rollMessage) { await awaitDiceAnimation(rollMessage.id); break; }
            await new Promise((r) => setTimeout(r, 150));
          }
        }
        actor.sheet?.render(true);
        return;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    return;
  }
  // A permission-less player's Import from Kettlewright — the generatePC
  // shape with one necessary difference: the payload CARRIES the parsed
  // export, because the file lives on the player's machine. It is treated
  // as inert data only: this client runs the same performKettlewrightImport
  // the direct path runs, so a crafted payload can produce nothing a GM's
  // own import of that JSON could not. WHO gets the character is senderId,
  // the one fact a client cannot forge; the requester is stamped OWNER in
  // the CREATE data. GM senders are refused — they hold the direct button.
  if (msg?.action === "importKW") {
    if (game.users.activeGM !== game.user) return;
    const user = game.users.get(senderId);
    if (!user || user.isGM) return;
    // The Warden's switch, enforced where it is real: hiding the button is
    // the affordance, this broker is the wall a crafted (or merely stale)
    // client cannot script around. The refusal ANSWERS — a player must
    // never be left waiting on a request that was silently dropped.
    if (!game.settings.get(SETTINGS_NS, "allow-player-generate")) {
      ui.notifications.info("CAIRN.KWImport.RefusedFor", { format: { player: user.name } });
      game.socket.emit(`system.${game.system.id}`, {
        action: "kwImported", userId: senderId, uuid: null, refused: "disabled",
      }, { recipients: [senderId] });
      return;
    }
    // Every answer below is addressed {recipients: [senderId]} — it carries
    // the requester's own import (the report most of all) and a bare emit
    // is a broadcast to every client. And every toast that interpolates a
    // value uses the key + {format} form, which escapes each value: a
    // pre-formatted message goes through cleanHTML whole, so a name like
    // "Kaid <the Unlucky>" — read verbatim from a hand-editable file —
    // would truncate the Warden's only oversight notice.
    if (kwImportInFlight.has(senderId)) {
      // Answered, not dropped: an import takes long enough to double-click
      // (seconds, not the half-minute this comment used to claim — that
      // figure described the pre-2026-07-27 resolver and was stale when
      // written), so a second click is likelier innocent than hostile, and
      // a player whose second click vanishes cannot tell it from a hang.
      game.socket.emit(`system.${game.system.id}`, {
        action: "kwImported", userId: senderId, uuid: null, refused: "busy",
      }, { recipients: [senderId] });
      return;
    }
    kwImportInFlight.add(senderId);
    try {
      // The clicking client already shape-checked, but this side re-checks
      // everything a crafted emit could skip: a size cap a real export (a
      // few KB) sits far under, then the grantActors doctrine — the wire's
      // payload is not trusted, it is REBUILT field by field with every
      // scalar coerced (sanitizeKettlewrightExport). The refusal is
      // answered AND logged: the player's failure toast points at this
      // console, so this console must have something to say.
      const raw = msg.json;
      const json = (raw && typeof raw === "object" && !Array.isArray(raw)
        && JSON.stringify(raw).length <= 1_000_000)
        ? sanitizeKettlewrightExport(raw) : null;
      if (!json) {
        console.warn(`Air Bladder | refused a Kettlewright import from ${user.name}: not a plausible character export`);
        game.socket.emit(`system.${game.system.id}`, {
          action: "kwImported", userId: senderId, uuid: null, failed: true,
        }, { recipients: [senderId] });
        return;
      }
      const outcome = await performKettlewrightImport(json, {
        ownership: { [senderId]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER },
        // The requester's own language for what lands in their character
        // (review #34 finding 244); anything else on the wire, this
        // client composes its own.
        labels: {
          defaultName: relayedLabel(msg.labels?.defaultName),
          traitsLabel: relayedLabel(msg.labels?.traitsLabel),
        },
      });
      if (!outcome.actor) {
        // create() resolved undefined: a validation error core caught and
        // logged on THIS client, so this screen gets the pointer to it.
        ui.notifications.error("CAIRN.KWImport.ImportFailedFor", { format: { player: user.name } });
        game.socket.emit(`system.${game.system.id}`, {
          action: "kwImported", userId: senderId, uuid: null, failed: true,
        }, { recipients: [senderId] });
        return;
      }
      // The Warden is told: a player import lands a full inventory and a
      // statline read verbatim from a file the Warden never saw, so it
      // must never be invisible on this screen.
      ui.notifications.info("CAIRN.KWImport.ImportedFor", {
        format: { player: user.name, name: outcome.actor.name },
      });
      game.socket.emit(`system.${game.system.id}`, {
        action: "kwImported", userId: senderId, uuid: outcome.actor.uuid, report: outcome.report,
      }, { recipients: [senderId] });
    } catch (err) {
      // Caught, answered, and released — the generatePC lesson. A throw that
      // got past this would still be logged by the listener's catch in
      // cairn.js, but nothing would answer the player and no toast would show
      // on either screen, so they'd sit waiting on an import that had died.
      console.error(`Air Bladder | importKW failed for ${user.name}:`, err);
      ui.notifications.error("CAIRN.KWImport.ImportFailedFor", { format: { player: user.name } });
      game.socket.emit(`system.${game.system.id}`, {
        action: "kwImported", userId: senderId, uuid: null, failed: true,
      }, { recipients: [senderId] });
    } finally {
      kwImportInFlight.delete(senderId);
    }
    return;
  }
  // The answer to an importKW, addressed by userId — the pcGenerated shape,
  // plus the report, so the summary renders on the screen of the player who
  // imported rather than the Warden's.
  if (msg?.action === "kwImported") {
    if (msg.userId !== game.user.id) return;
    if (!game.users.get(senderId)?.isGM) return;
    // Caught like its three siblings. A throw here — fromUuid on a mangled
    // uuid, the summary dialog — would otherwise reach the listener's catch
    // in cairn.js, which logs it only as a failed relay socket; this line
    // says it was the answer that failed. (It was written when the branch
    // sat in the listener with nothing around it, and a throw escaped as an
    // anonymous unhandled rejection.)
    try {
      if (!msg.uuid) {
        if (msg.refused === "disabled") {
          ui.notifications.warn("CAIRN.KWImport.NotAllowed", { localize: true });
        } else if (msg.refused === "busy") {
          ui.notifications.warn("CAIRN.KWImport.Busy", { localize: true });
        } else {
          ui.notifications.warn("CAIRN.KWImport.ImportFailed", { localize: true });
        }
        return;
      }
      // The custom emit can outrun the document broadcast — poll, don't race.
      for (let i = 0; i < 20; i++) {
        const actor = await fromUuid(msg.uuid);
        if (actor) {
          actor.sheet?.render(true);
          // The summary AFTER the render call: showImportSummary's own
          // bringToFront dance already handles the sheet racing it.
          if (msg.report) await showImportSummary(actor, msg.report);
          return;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
    } catch (err) {
      console.error("Air Bladder | kwImported answer failed:", err);
    }
    return;
  }
  if (msg?.action !== "grantActors") return;
  // Exactly ONE client acts, or every logged-in GM mints its own copy.
  if (game.users.activeGM !== game.user) return;
  // One grant request per sender at a time — the same synchronous wall
  // pcGenerationInFlight puts on generatePC, and for the same reason: the
  // connection ceiling (connectionHeadroom) is read only AFTER handleGrantActors'
  // first await, so without this N concurrent messages from one sender each read
  // the same headroom and mint past MAX_CONNECTIONS. The flag serializes them;
  // the finally releases it however handleGrantActors exits, so a throw cannot
  // wedge a sender out of ever granting again.
  if (grantActorsInFlight.has(senderId)) return;
  grantActorsInFlight.add(senderId);
  try {
    await handleGrantActors(msg, senderId);
  } catch (err) {
    // handleGrantActors catches its own CREATION phase, but its validation
    // phase — fromUuid THROWS on a malformed ownerUuid — ran bare, and a
    // throw there escaped this async handler anonymously: the player's
    // whole grant lost with nothing on either screen, the exact silence
    // the inner catch was built to prevent (review #17).
    const player = game.users.get(senderId)?.name ?? senderId;
    console.error(`Air Bladder | grant request from ${player} failed:`, err);
    ui.notifications.error("CAIRN.Notify.GrantFailedFor", { format: { player } });
  } finally {
    grantActorsInFlight.delete(senderId);
  }
}
