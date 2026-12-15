/**
 * The connection graph's shape rules — who may keep, and how many.
 *
 * These live outside `actor.js` because the document class is not where most
 * connections are made. THREE flows mint an actor with `connectedTo` already in
 * its creation data and never call `connectActor` at all: the marketplace's
 * `acquireTransport`, generation's `grantContainers`, and the socket broker that
 * runs the latter on the Warden's client for a player. A ceiling enforced only
 * in the one method all three skip is not a ceiling.
 *
 * The graph is FLAT as of 2026-08-01: every `connectedTo` points at a character.
 * That rule itself is `CairnActor#canKeepConnected` (it needs the document class
 * to state it), but it is why the counting here is simple — a keeper's subtree
 * is exactly its direct children, so there is no walk to get wrong.
 *
 * The ownership an edge hands out and a break takes back lives here too. Where
 * a player's client might be the one connecting or breaking, it goes through
 * two helpers: `ownershipFields` puts the shape (on a Warden's client) or the
 * sync flag (on a player's) into the caller's own write, and
 * `askWardenToSync` sends a player's request on once that write has landed.
 */

import { SETTINGS_NS, FLAG_SCOPE } from "./settings.js";
import { NPC_ACTOR_TYPES } from "./data-models.js";

/**
 * Whether the Connections UI renders at all. PARKED since 2026-08-09 (user
 * ruling): the internal `connections-ui-enabled` setting defaults false and no
 * UI writes it, so the tab, the npc header connection line and drag-to-connect
 * are hidden for everyone, Warden included, until the mechanic is picked back
 * up. Every gate reads THIS helper so the flag has one spelling; probes shadow
 * `game.settings.get` for the key to exercise the enabled state in-page.
 *
 * This gates the UI ONLY. The graph itself — minting flows, capacity,
 * ownership automation, migration — never consults it.
 * @returns {boolean}
 */
export const connectionsUiEnabled = () => game.settings.get(SETTINGS_NS, "connections-ui-enabled");

/**
 * How many actors one character may keep. Ten, counting EVERY role: a horse, a
 * cart and two sacks are four of the ten, not four of some per-role allowance.
 * The number exists so the Connections tab does not quietly become a second
 * inventory with no slot rule on it.
 */
export const MAX_CONNECTIONS = 10;

/**
 * The ceiling, read through a function on purpose. Every caller goes through
 * this and none reads the constant, so the day it becomes a GM setting is a
 * change to this one line and nothing else. It is deliberately NOT a setting
 * today: the user anticipated one, and a setting nobody has asked to move is a
 * setting nobody has tested.
 * @returns {number}
 */
export const maxConnections = () => MAX_CONNECTIONS;

/**
 * How many actors this one currently keeps.
 * @param {CairnActor} keeper
 * @returns {number}
 */
export const connectionCount = (keeper) => keeper?.connectedActors?.().length ?? 0;

/**
 * How much room is left. The minting flows need the NUMBER, not the boolean: a
 * background granting three containers to a keeper with room for one must grant
 * that one — refusing the lot loses two the character is entitled to, and
 * granting all three walks straight through the ceiling.
 * @param {CairnActor} keeper
 * @returns {number}
 */
export const connectionHeadroom = (keeper) => Math.max(0, maxConnections() - connectionCount(keeper));

/**
 * @param {CairnActor} keeper
 * @returns {boolean} true when one more connection would exceed the ceiling
 */
export const atConnectionLimit = (keeper) => connectionHeadroom(keeper) <= 0;

/**
 * A WORLD actor by its uuid, or null. World-only on purpose: the graph lives
 * between world actors (`CairnActor#canBeConnected`), so a compendium or token
 * uuid answers null, and this mustn't become fromUuidSync. Same answer as
 * `game.actors.find((a) => a.uuid === uuid) ?? null` (a world actor's uuid is
 * `Actor.<id>`, and game.actors is keyed by id), without the walk. Every
 * lookup of that shape in module/ goes through here.
 * @param {string} uuid
 * @returns {CairnActor|null}
 */
export const worldActorByUuid = (uuid) => {
  const id = typeof uuid === "string" ? /^Actor\.([^.]+)$/.exec(uuid)?.[1] : undefined;
  return id ? (game.actors.get(id) ?? null) : null;
};

/* -------------------------------------------------------------------------- */
/*  Ownership follows connection (2026-08-01)                                  */
/* -------------------------------------------------------------------------- */

/*
 * Connection drives OWNERSHIP now. Connected -> the keeper's players own the
 * child and the table may look at it; broken or unconnected -> a stranger's
 * silhouette. TRANSITIONS ONLY: these shapes are applied when an edge is made
 * or broken (and once by the migration), never by a re-enforcement sweep — a
 * Warden's manual grant after the fact is theirs to make and ours to leave
 * alone. Monsters are excluded EVERYWHERE: role monster never joins the graph
 * and its ownership is never touched by any of this.
 *
 * Both shapes are applied with foundry.data.operators.ForcedReplacement — the
 * v14 spelling; the "==ownership" key prefix is deprecated legacy syntax that
 * logs a compatibility warning (common/utils/helpers.mjs:463-466) — because a
 * plain object update MERGES by key and the whole point is that stale entries
 * actually go.
 *
 * Only a GM client may apply them: the server refuses any non-GM update that
 * touches `default` or another user's entry (sanitizeDocumentOwnershipField).
 * A player's connect/break instead folds `flags.air-bladder.
 * ownershipSyncPending: true` into their own write and emits `ownershipSync`
 * on the system socket; the active GM's client recomputes the shape FROM
 * DOCUMENT STATE. The flag is the authorization — only the child's owners can
 * set it — so nothing in the message is trusted. That fork, the shape or the
 * flag and then the message, is spelled once, in `ownershipFields` and
 * `askWardenToSync` below.
 */

/** The flag a player's connect/break sets to request the GM-side ownership
 *  write. Scope is the SYSTEM ID (Foundry validates flag scopes against real
 *  package ids), key exported so probes and the sweep read one spelling. */
export const OWNERSHIP_SYNC_FLAG = "ownershipSyncPending";

/**
 * The shape a CONNECTED child wears: the world may look (OBSERVER), the
 * keeper's players own it. Explicit non-GM OWNER entries on the keeper are
 * copied; GM users are skipped as noise (isGM short-circuits to OWNER on
 * everything anyway); sub-OWNER entries on the keeper do NOT propagate — a
 * Warden letting Bob watch Alice's sheet was not granting Bob her mule. A
 * keeper whose own `default` is raised contributes nothing extra by design:
 * only explicit entries name the players whose character this is.
 * @param {CairnActor} keeper  a character
 * @returns {Object<string, number>}
 */
export const connectedOwnershipShape = (keeper) => {
  const L = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  const shape = { default: L.OBSERVER };
  for (const [id, level] of Object.entries(keeper?.ownership ?? {})) {
    if (id === "default") continue;
    const user = game.users.get(id);
    if (!user || user.isGM) continue;
    if (level >= L.OWNER) shape[id] = L.OWNER;
  }
  return shape;
};

/**
 * The shape a BROKEN (or never-connected) child wears: a loot pile is a
 * stranger until someone finds it, so `default` drops to LIMITED and every
 * explicit OWNER entry is stripped — the shape alone cannot tell who the edge
 * gave Owner to, so the automatic paths amend it with `keepOthersOwners`, and
 * only a Warden's own deliberate break takes it whole. Sub-OWNER explicit entries
 * survive — those are the Warden's own grants, not this automation's, and
 * stripping them would be exactly the fight the transitions-only rule
 * forbids. The consequence is deliberate and release-notes-worthy: a player
 * who breaks a connection loses OWNER on the child and cannot reconnect it
 * alone.
 * @param {CairnActor} child
 * @returns {Object<string, number>}
 */
export const brokenOwnershipShape = (child) => {
  const L = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  const shape = { default: L.LIMITED };
  for (const [id, level] of Object.entries(child?.ownership ?? {})) {
    if (id === "default") continue;
    const user = game.users.get(id);
    if (!user || user.isGM) continue;
    if (level >= L.OWNER) continue;
    shape[id] = level;
  }
  return shape;
};

/**
 * The users a connection to `keeper` hands Owner to: exactly the ids
 * `connectedOwnershipShape(keeper)` names, so "what the edge gave" and "what
 * an automatic rewrite may take back" are one reading, not two.
 * @param {CairnActor|null} keeper
 * @returns {Set<string>}
 */
export const ownersGivenBy = (keeper) =>
  new Set(keeper ? Object.keys(connectedOwnershipShape(keeper)).filter((id) => id !== "default") : []);

/**
 * An AUTOMATIC ownership rewrite takes Owner only from the users the
 * connection gave it to — never from anyone else, and it never lowers a
 * `default` of OWNER (review #34 findings 107 and 121, ruled 2026-11-01).
 * Amends `shape` in place and returns it: every non-GM user who owns `child`
 * NOW (by `testUserPermission`, so an Owner through `default` counts — review
 * #12's raw-map walk missed those, F107) and is not in `gaveIt` keeps OWNER,
 * and a `default` already at OWNER stays.
 *
 * Four automatic rewrites go through here: a player-requested connect and
 * break (`syncPendingOwnership`), the re-owning of whatever named a deleted
 * actor (`CairnActor._onDeleteOperation`), and a re-roll's orphans on a
 * Warden's client (`orphanContainers` in character-generator.js). Each reads the
 * player-writable `connectedTo`, which is why none of them may strip a
 * bystander. A Warden's own deliberate connect or break writes its shape
 * directly and is not amended — that is the Warden deciding, not the
 * automation.
 * @param {Object<string, number>} shape  a connected or broken shape
 * @param {CairnActor} child
 * @param {Set<string>} gaveIt  user ids the connection granted Owner to
 * @returns {Object<string, number>}
 */
export const keepOthersOwners = (shape, child, gaveIt) => {
  const L = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  if ((child?.ownership?.default ?? L.NONE) >= L.OWNER) shape.default = child.ownership.default;
  for (const user of game.users) {
    if (user.isGM || gaveIt.has(user.id)) continue;
    if (child?.testUserPermission(user, "OWNER")) shape[user.id] = L.OWNER;
  }
  return shape;
};

/**
 * The ownership fields a connect or break adds to its own write. On a GM
 * client that's the shape itself, as a ForcedReplacement; on anyone else's
 * it's the sync flag, which asks the active GM's client to work the shape out
 * from the document instead (`syncPendingOwnership`). "GM" is `User#isGM`,
 * Assistant and above (common/documents/user.mjs:124-125), the same test the
 * server's `sanitizeDocumentOwnershipField` makes before it lets an ownership
 * write through (dist/database/sanitization.mjs).
 *
 * The shape comes in as a function, called only on a GM client, and is
 * written exactly as it comes back. Which shape it is stays the caller's
 * decision: connected for a connect, broken whole for a Warden's own unlink or
 * detach, broken with `keepOthersOwners` for a re-roll's orphans. So does
 * whether a child takes part at all (three callers skip a monster before
 * calling either helper) and which write the fields ride in.
 *
 * Six connects and breaks go through here, the ones a player's client can make
 * too: `connectActor`, `unlinkOwnedContainer`, the sheet's dangling detach,
 * `grantContainers`, `orphanContainers` and the till's `acquireTransport`.
 * The ones only a GM's client ever runs (`handleGrantActors` in
 * player-relay.js, `CairnActor._onDeleteOperation`, the `flattenConnections`
 * migration and `syncPendingOwnership` below) write `ownership` themselves.
 * @param {() => Object<string, number>} shapeFn
 * @returns {Object}  `{ownership}` on a GM client, `{"flags.air-bladder.ownershipSyncPending": true}` otherwise
 */
export const ownershipFields = (shapeFn) => (game.user.isGM
  ? { ownership: foundry.data.operators.ForcedReplacement.create(shapeFn()) }
  : { [`flags.${FLAG_SCOPE}.${OWNERSHIP_SYNC_FLAG}`]: true });

/**
 * The second half of `ownershipFields` on a player's client: tell the active
 * GM's client which children just raised the flag, one `ownershipSync`
 * message each. Call it once the write that raised the flag has landed. The
 * GM's client reads the flag off the document, so a message that beats the
 * write finds nothing to do, and the flag then waits for the next GM load's
 * sweep. On a GM client it sends nothing, because the shape is already
 * written. It reads the role again here, after the write, so a player
 * promoted to Assistant while that write was in flight sends nothing either:
 * their flag waits for the active GM's next load, and the promotion logs them
 * out anyway (client/documents/user.mjs, `_onUpdate`). A GM demoted mid-write
 * sends a message for a child with no flag, which `syncPendingOwnership`
 * ignores.
 * @param {Iterable<CairnActor>} children
 */
export const askWardenToSync = (children) => {
  if (game.user.isGM) return;
  for (const child of children) {
    game.socket.emit(`system.${game.system.id}`, { action: "ownershipSync", childUuid: child.uuid });
  }
};

/**
 * Apply the ownership a child's CURRENT document state calls for, iff it
 * carries the sync flag. GM CLIENT ONLY (the server refuses everyone else).
 *
 * Trusts nothing but the document: the flag is the authorization (settable
 * only by the child's owners), `connectedTo` decides which shape, and the
 * flag is cleared in the same update — with ForcedDeletion, core's own
 * unsetFlag spelling (common/abstract/document.mjs:997-1003), so no residue
 * key survives to make a later reader wonder. Wrong type or a monster just
 * loses the flag: their ownership is not this automation's to touch.
 *
 * `requester` re-checks the BOTH-ENDS rule on this side of the wire. The
 * client refuses a connect unless you own both actors, but that rule lives
 * entirely in the client and `system.*` has no server wall — so a crafted
 * client can point its own npc's `connectedTo` at a stranger's PC, raise the
 * flag, and have the Warden's client sign the ownership shape for it. The
 * result is a nuisance rather than an escalation (it burns one of the victim's
 * connection slots and hands them an actor they did not ask for), but the
 * sender id is authenticated by the server and was simply unused.
 *
 * On a refusal the flag is CLEARED so a refused request cannot lurk for a
 * later pass. The ready-time catch-up sweep passes `_stats.lastModifiedBy` as
 * the requester — server-stamped, so a client cannot sign as someone else —
 * which holds the OFFLINE route (set the flag, never emit, wait for the next
 * GM load) to the same both-ends check as the live relay. Until review #9 the
 * sweep passed NO requester and this comment claimed the opposite of the code
 * beneath it: the check was decorative for exactly that route. A GM edit that
 * postdates the player's flag can still launder the id — accepted; the harm
 * stays nuisance-grade (above) and the common shape is closed. The refusal
 * does NOT undo the `connectedTo` write — the graph is client-writable by
 * design, and unpicking someone's link is a bigger decision than declining to
 * sign for it.
 *
 * @param {CairnActor} child  a WORLD actor (callers verify)
 * @param {{requester?: User|null}} [opts]  set by the socket relay AND the catch-up sweep
 */
export const syncPendingOwnership = async (child, { requester = null } = {}) => {
  if (child.getFlag("air-bladder", OWNERSHIP_SYNC_FLAG) === undefined) return;
  const ops = foundry.data.operators;
  if (requester) {
    const owns = (doc) => !!doc?.testUserPermission(requester, "OWNER");
    const other = worldActorByUuid(child.system?.connectedTo);
    if (!owns(child) || (other && !owns(other))) {
      console.warn(`Air Bladder | refusing an ownership sync for ${child.name}: `
        + `${requester.name} does not own both ends`);
      await child.update({ [`flags.air-bladder.${OWNERSHIP_SYNC_FLAG}`]: new ops.ForcedDeletion() });
      return;
    }
  }
  const changes = {
    [`flags.air-bladder.${OWNERSHIP_SYNC_FLAG}`]: new ops.ForcedDeletion(),
  };
  if (NPC_ACTOR_TYPES.includes(child.type) && child.npcRole !== "monster") {
    const keeper = worldActorByUuid(child.system?.connectedTo);
    // Both branches take Owner only from those the edge gave it to
    // (`keepOthersOwners`, review #34 findings 107 and 121). A CONNECT used to
    // replace every other owner, so `myPc.connectActor(partyHireling)` left the
    // requester its only owner; now the keeper's owners and the requester join
    // and nobody leaves. A BREAK finds `connectedTo` already empty — the
    // both-ends check above reduces to "owns the child", and no keeper is left
    // to read — so only the requester gave anything up: the breaker still
    // loses Owner and `default` still drops to LIMITED (a real break's
    // loot-pile-is-a-stranger rule), but a co-owner, a Warden's manual grant
    // and everyone who owns through `default: OWNER` keep theirs. Review #12
    // kept the explicit co-owners and walked the raw map, which missed the
    // last (F107). The GM-side direct break paths call brokenOwnershipShape
    // themselves, not through here, and are unaffected.
    const gaveIt = new Set(requester ? [requester.id] : []);
    let shape;
    if (keeper?.type === "character") {
      for (const id of ownersGivenBy(keeper)) gaveIt.add(id);
      shape = keepOthersOwners(connectedOwnershipShape(keeper), child, gaveIt);
    } else {
      shape = keepOthersOwners(brokenOwnershipShape(child), child, gaveIt);
    }
    changes.ownership = ops.ForcedReplacement.create(shape);
  }
  await child.update(changes);
};
