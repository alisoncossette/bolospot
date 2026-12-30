/**
 * Lane memory: notes that keep the audience of what they came from.
 *
 * There are two surfaces, with different trust:
 *
 *   `LaneAdmin`    for setup and for connectors: who the agents are, whose
 *                  account is whose, who is in which audience, what was deleted.
 *                  Never hand this to a model.
 *   `LaneSession`  for one agent in one conversation: declare what was read,
 *                  write notes, recall notes. This is all a model should reach.
 *
 * A session remembers everything it has read. Whatever it writes afterwards
 * carries the audience of all of it, so nothing is laundered into a wider one.
 */
import { randomUUID } from 'node:crypto';
import { MemoryAudit, type AuditEvent, type AuditSink } from './audit.js';
import { LocalGrants, type GrantAuthority } from './grants.js';
import { agentId, audienceKey, connectionKey, connectorId, externalId, folderPath, grantKey, NOTE_ID, own, personId, sourceKey, spaceId } from './ids.js';
import { checkAudience, checkRead, originsOf, type DenyReason, type Facts } from './policy.js';
import { credentialKind } from './secrets.js';
import type {
  Agent, AgentId, AudienceRef, Connector, Lane, LaneState, Note, PersonId, SourceRef, SpaceId, StateStore,
} from './types.js';

const DEFAULT_MAX_AUDIENCE_AGE_MS = 15 * 60 * 1000;
const MAX_CONTENT_CHARS = 20_000;
const MAX_TOPIC_CHARS = 120;
const MAX_QUERY_CHARS = 500;
const MAX_SCOPES = 200;
const MAX_SCOPE_CHARS = 400;
const DEFAULT_RECALL_LIMIT = 10;
const MAX_RECALL_LIMIT = 50;

/** A lane rule said no. `reason` says which rule; the message is safe to show an agent. */
export class LaneDenied extends Error {
  constructor(
    readonly reason: DenyReason,
    readonly subject?: string,
  ) {
    super(`Not allowed: ${reason}`);
    this.name = 'LaneDenied';
  }
}

export interface LaneMemoryOptions {
  store: StateStore;
  /** Who decides person-to-person bolos. Defaults to bolos kept in `store`. */
  grants?: GrantAuthority;
  /** Where the record goes. Defaults to an in-memory record at `LaneMemory.audit`. */
  audit?: AuditSink;
  now?: () => number;
  /** How long a connector's member list is trusted without being confirmed again. Default 15 minutes. */
  maxAudienceAgeMs?: number;
}

export interface RecalledNote {
  id: string;
  content: string;
  topic?: string;
  owner: PersonId;
  agent: AgentId;
  createdAt: number;
  /** The space it was written in, if any. */
  space?: SpaceId;
  /** Every person whose memory fed this note. */
  origins: PersonId[];
  /** Every source that fed this note. */
  sources: SourceRef[];
}

interface Core {
  store: StateStore;
  grants: GrantAuthority;
  grantsAreLocal: boolean;
  audit: AuditSink;
  now: () => number;
  maxAudienceAgeMs: number;
}

function factsOf(state: Readonly<LaneState>, core: Core): Facts {
  return {
    now: core.now(),
    maxAudienceAgeMs: core.maxAudienceAgeMs,
    source: key => own(state.sources, key),
    audience: key => own(state.audiences, key),
    connection: (person, connector) => own(state.connections, connectionKey(connector, person)),
  };
}

function laneOf(value: Lane): Lane {
  if (typeof value !== 'object' || value === null || typeof value.read !== 'boolean' || typeof value.write !== 'boolean') {
    throw new TypeError('A lane needs read and write set to true or false');
  }
  if (value.connectors === '*') return { read: value.read, write: value.write, connectors: '*' };
  if (!Array.isArray(value.connectors)) throw new TypeError('A lane needs connectors: a list of names, or "*"');
  return { read: value.read, write: value.write, connectors: [...new Set(value.connectors.map(connectorId))] };
}

function scopesOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SCOPES) {
    throw new TypeError('A bolo needs at least one scope');
  }
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || item.length > MAX_SCOPE_CHARS) throw new TypeError('Not a valid scope');
  }
  return [...new Set(value as string[])];
}

/** Remove the content of every live note that came from any of these sources. */
function purgeNotesFrom(state: LaneState, sourceKeys: ReadonlySet<string>, because: Note['deletedBecause'], now: number): string[] {
  const purged: string[] = [];
  for (const note of Object.values(state.notes)) {
    if (note.deletedAt !== undefined || !note.sources.some(key => sourceKeys.has(key))) continue;
    note.content = '';
    note.deletedAt = now;
    note.deletedBecause = because;
    purged.push(note.id);
  }
  return purged;
}

export class LaneMemory {
  readonly admin: LaneAdmin;
  /** The in-memory record, when no other sink was given. */
  readonly audit: AuditSink;
  private readonly core: Core;

  constructor(options: LaneMemoryOptions) {
    const now = options.now ?? Date.now;
    const maxAudienceAgeMs = options.maxAudienceAgeMs ?? DEFAULT_MAX_AUDIENCE_AGE_MS;
    if (!(maxAudienceAgeMs >= 0)) throw new TypeError('maxAudienceAgeMs must be zero or more');
    this.audit = options.audit ?? new MemoryAudit();
    this.core = {
      store: options.store,
      grants: options.grants ?? new LocalGrants(options.store, now),
      grantsAreLocal: options.grants === undefined,
      audit: this.audit,
      now,
      maxAudienceAgeMs,
    };
    this.admin = new LaneAdmin(this.core);
  }

  /**
   * Start one conversation for one registered agent. Its labels start empty.
   * Opened in a space, it reads and writes that space's notes only; the space
   * must belong to the agent's person.
   */
  async openSession(agent: AgentId, options: { space?: SpaceId } = {}): Promise<LaneSession> {
    const id = agentId(agent);
    const space = options.space === undefined ? undefined : spaceId(options.space);
    const found = await this.core.store.read(state => ({
      agent: own(state.agents, id),
      space: space === undefined ? undefined : own(state.spaces, space),
    }));
    const refuse = async (reason: DenyReason, subject: string): Promise<never> => {
      await this.core.audit.record({
        at: this.core.now(), action: 'session.open', outcome: 'denied', agent: id, reason, subject,
        ...(found.agent ? { person: found.agent.person } : {}),
      });
      throw new LaneDenied(reason, subject);
    };
    if (!found.agent) return refuse('agent_unknown', id);
    if (space !== undefined) {
      if (!found.space) return refuse('space_unknown', space);
      if (found.space.owner !== found.agent.person) return refuse('space_not_yours', space);
    }
    const session = new LaneSession(this.core, id, found.agent.person, randomUUID(), space);
    await this.core.audit.record({
      at: this.core.now(), action: 'session.open', outcome: 'allowed', person: found.agent.person, agent: id, session: session.id,
      ...(space !== undefined ? { detail: { space } } : {}),
    });
    return session;
  }
}

/** The trusted surface. Everything here changes who may see what, so every call is recorded. */
export class LaneAdmin {
  /** @internal */
  constructor(private readonly core: Core) {}

  private async record(action: string, detail: Record<string, unknown>): Promise<void> {
    await this.core.audit.record({ at: this.core.now(), action, outcome: 'allowed', detail });
  }

  async registerAgent(input: Agent): Promise<void> {
    const agent: Agent = { id: agentId(input.id), person: personId(input.person), lane: laneOf(input.lane) };
    await this.core.store.update(state => {
      state.agents[agent.id] = agent;
    });
    await this.record('agent.register', { agent: agent.id, person: agent.person, lane: agent.lane });
  }

  async removeAgent(agent: AgentId): Promise<void> {
    const id = agentId(agent);
    await this.core.store.update(state => {
      delete state.agents[id];
    });
    await this.record('agent.remove', { agent: id });
  }

  /**
   * Tie a person's own connector account to their identity. Call this only
   * after the person has proved the account is theirs, such as by signing in to it.
   * One account belongs to one person.
   */
  async connect(input: { person: PersonId; connector: Connector; account: string }): Promise<void> {
    const person = personId(input.person);
    const connector = connectorId(input.connector);
    const account = externalId(input.account, 'account id');
    const now = this.core.now();
    await this.core.store.update(state => {
      for (const existing of Object.values(state.connections)) {
        if (existing.connector === connector && existing.account === account && existing.person !== person && existing.revokedAt === undefined) {
          throw new Error(`That ${connector} account is already connected to another person`);
        }
      }
      state.connections[connectionKey(connector, person)] = { person, connector, account, connectedAt: now };
    });
    await this.record('connection.connect', { person, connector });
  }

  async disconnect(input: { person: PersonId; connector: Connector }): Promise<void> {
    const person = personId(input.person);
    const connector = connectorId(input.connector);
    const now = this.core.now();
    await this.core.store.update(state => {
      const existing = own(state.connections, connectionKey(connector, person));
      if (existing && existing.revokedAt === undefined) existing.revokedAt = now;
    });
    await this.record('connection.disconnect', { person, connector });
  }

  /** Give a bolo. It replaces any earlier bolo from the same person to the same person. */
  async grant(input: { from: PersonId; to: PersonId; scopes: readonly string[]; expiresAt?: number }): Promise<void> {
    this.assertLocalGrants();
    const grantor = personId(input.from);
    const grantee = personId(input.to);
    if (grantor === grantee) throw new TypeError('A person does not need a bolo from themselves');
    const scopes = scopesOf(input.scopes);
    if (input.expiresAt !== undefined && !Number.isFinite(input.expiresAt)) throw new TypeError('expiresAt must be a time');
    const now = this.core.now();
    await this.core.store.update(state => {
      state.grants[grantKey(grantor, grantee)] = {
        grantor, grantee, scopes, createdAt: now,
        ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      };
    });
    await this.record('grant.create', { from: grantor, to: grantee, scopes, expiresAt: input.expiresAt });
  }

  async revoke(input: { from: PersonId; to: PersonId }): Promise<void> {
    this.assertLocalGrants();
    const grantor = personId(input.from);
    const grantee = personId(input.to);
    const now = this.core.now();
    await this.core.store.update(state => {
      const grant = own(state.grants, grantKey(grantor, grantee));
      if (grant && grant.revokedAt === undefined) grant.revokedAt = now;
    });
    await this.record('grant.revoke', { from: grantor, to: grantee });
  }

  /** Create a space for a person, or confirm it is already theirs. A space never changes owner. */
  async createSpace(input: { id: SpaceId; owner: PersonId }): Promise<void> {
    const id = spaceId(input.id);
    const owner = personId(input.owner);
    const now = this.core.now();
    await this.core.store.update(state => {
      const existing = own(state.spaces, id);
      if (existing && existing.owner !== owner) throw new Error(`The space "${id}" belongs to another person`);
      if (!existing) state.spaces[id] = { id, owner, folders: [], createdAt: now };
    });
    await this.record('space.create', { space: id, owner });
  }

  /**
   * Tie a folder on this machine to a space, so an agent working there is in that
   * space. A folder belongs to one space. Pass the real path, with links resolved.
   */
  async bindFolder(input: { space: SpaceId; folder: string }): Promise<void> {
    const id = spaceId(input.space);
    const folder = folderPath(input.folder);
    await this.core.store.update(state => {
      const space = own(state.spaces, id);
      if (!space) throw new Error(`There is no space named "${id}"`);
      for (const other of Object.values(state.spaces)) {
        if (other.id !== id && other.folders.includes(folder)) throw new Error(`That folder already belongs to the space "${other.id}"`);
      }
      if (!space.folders.includes(folder)) space.folders.push(folder);
    });
    await this.record('space.bind', { space: id, folder });
  }

  async unbindFolder(folderToUnbind: string): Promise<void> {
    const folder = folderPath(folderToUnbind);
    await this.core.store.update(state => {
      for (const space of Object.values(state.spaces)) space.folders = space.folders.filter(existing => existing !== folder);
    });
    await this.record('space.unbind', { folder });
  }

  private assertLocalGrants(): void {
    if (!this.core.grantsAreLocal) throw new Error('Bolos are decided by an outside authority here; give and revoke them there');
  }

  /**
   * Record a connector's own, complete member list for one audience, replacing
   * the one before. For connectors only: this is what decides who can see what.
   */
  async syncAudience(input: AudienceRef & { name?: string; members: readonly string[] }): Promise<void> {
    const key = audienceKey(input);
    const connector = connectorId(input.connector);
    if (!Array.isArray(input.members)) throw new TypeError('members must be a list of account ids');
    const members = [...new Set(input.members.map(member => externalId(member, 'account id')))];
    const name = input.name === undefined ? undefined : String(input.name).slice(0, MAX_TOPIC_CHARS);
    const now = this.core.now();
    await this.core.store.update(state => {
      state.audiences[key] = {
        key, connector, externalId: input.audience, members, syncedAt: now,
        ...(name !== undefined ? { name } : {}),
      };
    });
    await this.record('audience.sync', { audience: key, members: members.length });
  }

  /** One account left or was removed. Takes effect on the next read. */
  async removeMember(ref: AudienceRef, account: string): Promise<void> {
    const key = audienceKey(ref);
    const member = externalId(account, 'account id');
    await this.core.store.update(state => {
      const audience = own(state.audiences, key);
      if (audience) audience.members = audience.members.filter(existing => existing !== member);
    });
    await this.record('audience.member_remove', { audience: key });
  }

  /** One account joined. Does not count as confirming the rest of the list. */
  async addMember(ref: AudienceRef, account: string): Promise<void> {
    const key = audienceKey(ref);
    const member = externalId(account, 'account id');
    await this.core.store.update(state => {
      const audience = own(state.audiences, key);
      if (!audience || audience.deletedAt !== undefined) throw new Error('Sync the audience before adding a member to it');
      if (!audience.members.includes(member)) audience.members.push(member);
    });
    await this.record('audience.member_add', { audience: key });
  }

  /** The item was deleted where it lived. Every note that came from it loses its content. */
  async deleteSource(ref: SourceRef): Promise<{ notesPurged: number }> {
    const key = sourceKey(ref);
    const now = this.core.now();
    const purged = await this.core.store.update(state => {
      const existing = own(state.sources, key);
      if (existing) {
        existing.deletedAt ??= now;
      } else {
        // Remember the deletion even if nobody had read the item, so it cannot be registered later.
        state.sources[key] = {
          key, connector: connectorId(ref.connector), audience: ref.audience, audienceKey: audienceKey(ref),
          externalId: ref.id, createdAt: now, deletedAt: now,
        };
      }
      return purgeNotesFrom(state, new Set([key]), 'source_deleted', now);
    });
    await this.record('source.delete', { source: key, notesPurged: purged });
    return { notesPurged: purged.length };
  }

  /** The whole audience was deleted where it lived, such as a channel. */
  async deleteAudience(ref: AudienceRef): Promise<{ notesPurged: number }> {
    const key = audienceKey(ref);
    const now = this.core.now();
    const purged = await this.core.store.update(state => {
      const audience = own(state.audiences, key);
      if (audience) {
        audience.deletedAt ??= now;
        audience.members = [];
      } else {
        state.audiences[key] = { key, connector: connectorId(ref.connector), externalId: ref.audience, members: [], syncedAt: now, deletedAt: now };
      }
      const sources = new Set<string>();
      for (const source of Object.values(state.sources)) {
        if (source.audienceKey !== key) continue;
        source.deletedAt ??= now;
        sources.add(source.key);
      }
      return purgeNotesFrom(state, sources, 'audience_deleted', now);
    });
    await this.record('audience.delete', { audience: key, notesPurged: purged });
    return { notesPurged: purged.length };
  }
}

/** One agent in one conversation. Safe to put behind tools a model can call. */
export class LaneSession {
  private readonly sources = new Set<string>();
  private readonly origins = new Set<PersonId>();

  /** @internal */
  constructor(
    private readonly core: Core,
    readonly agent: AgentId,
    readonly person: PersonId,
    readonly id: string,
    /** The space this conversation is in, fixed when it was opened. */
    readonly space?: SpaceId,
  ) {}

  /** The audience everything this session writes will carry. */
  labels(): { sources: string[]; origins: PersonId[] } {
    return { sources: [...this.sources].sort(), origins: [...this.origins].sort() };
  }

  /**
   * Declare that this conversation has read these items. From now on, what the
   * session writes carries their audience. Allowed only for items the person can
   * see right now through this agent.
   */
  async noteRead(refs: SourceRef | readonly SourceRef[]): Promise<void> {
    const list: readonly SourceRef[] = Array.isArray(refs) ? refs : [refs as SourceRef];
    const items = list.map(ref => ({
      key: sourceKey(ref),
      audienceKey: audienceKey(ref),
      connector: connectorId(ref.connector),
      audience: ref.audience,
      externalId: ref.id,
    }));
    await this.guarded('source.read', { sources: items.map(item => item.key) }, () =>
      this.core.store.update(state => {
        const agent = this.currentAgent(state);
        const facts = factsOf(state, this.core);
        for (const item of items) {
          if (own(state.sources, item.key)?.deletedAt !== undefined) throw new LaneDenied('source_deleted', item.key);
          const decision = checkAudience(this.person, agent.lane, item.audienceKey, facts);
          if (!decision.allowed) throw new LaneDenied(decision.reason!, decision.subject);
        }
        for (const item of items) {
          if (!own(state.sources, item.key)) state.sources[item.key] = { ...item, createdAt: facts.now };
        }
      }),
    );
    for (const item of items) this.sources.add(item.key);
  }

  /**
   * Save a note. It carries every source and every person's memory this session
   * has read, plus any sources named here. The caller cannot leave a label off.
   */
  async write(input: { content: string; topic?: string; sources?: readonly SourceRef[] }): Promise<{ id: string }> {
    if (typeof input.content !== 'string' || input.content.trim() === '' || input.content.length > MAX_CONTENT_CHARS) {
      throw new TypeError(`A note needs between 1 and ${MAX_CONTENT_CHARS} characters`);
    }
    if (input.topic !== undefined && (typeof input.topic !== 'string' || input.topic.length > MAX_TOPIC_CHARS)) {
      throw new TypeError(`A topic is at most ${MAX_TOPIC_CHARS} characters`);
    }
    const credential = credentialKind(`${input.content}\n${input.topic ?? ''}`);
    if (credential !== undefined) {
      const denial = new LaneDenied('holds_credential', credential);
      await this.recordDenial('note.write', denial, {});
      throw denial;
    }
    if (input.sources?.length) await this.noteRead(input.sources);
    const note: Note = {
      id: randomUUID(),
      owner: this.person,
      agent: this.agent,
      content: input.content,
      origins: [this.person, ...[...this.origins].filter(origin => origin !== this.person).sort()],
      sources: [...this.sources].sort(),
      createdAt: this.core.now(),
      ...(input.topic ? { topic: input.topic } : {}),
      ...(this.space !== undefined ? { space: this.space } : {}),
    };
    await this.guarded('note.write', { note: note.id, origins: note.origins, sources: note.sources }, () =>
      this.core.store.update(state => {
        if (!this.currentAgent(state).lane.write) throw new LaneDenied('lane_no_write');
        state.notes[note.id] = note;
      }),
    );
    return { id: note.id };
  }

  /**
   * Find notes this person may read right now through this agent. A note that is
   * withheld is simply absent: the result does not say whether anything was held back.
   * Reading a note adds its audience to this session's labels.
   */
  async recall(input: { query?: string; topic?: string; limit?: number } = {}): Promise<RecalledNote[]> {
    if (input.query !== undefined && (typeof input.query !== 'string' || input.query.length > MAX_QUERY_CHARS)) {
      throw new TypeError(`A query is at most ${MAX_QUERY_CHARS} characters`);
    }
    const words = (input.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const limit = Math.min(MAX_RECALL_LIMIT, Math.max(1, Math.floor(input.limit ?? DEFAULT_RECALL_LIMIT) || DEFAULT_RECALL_LIMIT));

    try {
      const snapshot = await this.core.store.read(state => {
        const agent = this.currentAgent(state);
        if (!agent.lane.read) throw new LaneDenied('lane_no_read');
        const candidates = Object.values(state.notes)
          .filter(note => note.deletedAt === undefined)
          .filter(note => input.topic === undefined || note.topic === input.topic)
          .filter(note => {
            const text = note.content.toLowerCase();
            return words.every(word => text.includes(word));
          })
          .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
        return { lane: agent.lane, candidates, facts: factsOf(state, this.core) };
      });

      const others = new Set<PersonId>();
      for (const note of snapshot.candidates) for (const origin of originsOf(note)) if (origin !== this.person) others.add(origin);
      const bolos = others.size > 0 ? await this.core.grants.scopesFor(this.person, [...others]) : new Map<PersonId, readonly string[]>();

      const allowed: Note[] = [];
      const withheld: Array<{ note: string; reason: string; subject?: string }> = [];
      for (const note of snapshot.candidates) {
        if (allowed.length >= limit) break;
        const decision = checkRead({ person: this.person, lane: snapshot.lane, space: this.space }, note, bolos, snapshot.facts);
        if (decision.allowed) allowed.push(note);
        // A note in another space, or from someone who has given this person no bolo, was never in reach; it is not worth a line each.
        else if (decision.reason !== 'no_grant_from_origin' && decision.reason !== 'outside_space') withheld.push({ note: note.id, reason: decision.reason!, ...(decision.subject ? { subject: decision.subject } : {}) });
      }

      // The record is written before anything is handed back. If it cannot be written, nothing is returned.
      await this.core.audit.record({
        at: this.core.now(), action: 'note.recall', outcome: 'allowed', person: this.person, agent: this.agent, session: this.id,
        detail: { returned: allowed.map(note => ({ note: note.id, owner: note.owner })), withheld },
      });

      for (const note of allowed) {
        for (const key of note.sources) this.sources.add(key);
        for (const origin of originsOf(note)) if (origin !== this.person) this.origins.add(origin);
      }
      return allowed.map(note => ({
        id: note.id,
        content: note.content,
        owner: note.owner,
        agent: note.agent,
        createdAt: note.createdAt,
        origins: [...originsOf(note)],
        sources: note.sources.flatMap(key => {
          const source = snapshot.facts.source(key);
          return source ? [{ connector: source.connector, audience: source.audience, id: source.externalId }] : [];
        }),
        ...(note.topic ? { topic: note.topic } : {}),
        ...(note.space !== undefined ? { space: note.space } : {}),
      }));
    } catch (error) {
      if (error instanceof LaneDenied) await this.recordDenial('note.recall', error, {});
      throw error;
    }
  }

  /** Delete one of this person's own notes. Any other note answers "not found". */
  async forget(noteId: string): Promise<void> {
    // The id comes from the agent and could be any text. Only something shaped like an id goes into the record.
    const shaped = typeof noteId === 'string' && NOTE_ID.test(noteId);
    await this.guarded('note.forget', shaped ? { note: noteId } : {}, () =>
      this.core.store.update(state => {
        if (!this.currentAgent(state).lane.write) throw new LaneDenied('lane_no_write');
        const note = shaped ? own(state.notes, noteId) : undefined;
        if (!note || note.deletedAt !== undefined || note.owner !== this.person || note.space !== this.space) throw new LaneDenied('note_not_found');
        note.content = '';
        note.deletedAt = this.core.now();
        note.deletedBecause = 'forgotten';
      }),
    );
  }

  /** The agent as registered now. A removed agent, one moved to another person, or a space that is gone stops the session at once. */
  private currentAgent(state: Readonly<LaneState>): Agent {
    const agent = own(state.agents, this.agent);
    if (!agent) throw new LaneDenied('agent_unknown', this.agent);
    if (agent.person !== this.person) throw new LaneDenied('agent_changed', this.agent);
    if (this.space !== undefined) {
      const space = own(state.spaces, this.space);
      if (!space) throw new LaneDenied('space_unknown', this.space);
      if (space.owner !== this.person) throw new LaneDenied('space_not_yours', this.space);
    }
    return agent;
  }

  private async guarded<T>(action: string, detail: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
    let result: T;
    try {
      result = await run();
    } catch (error) {
      if (error instanceof LaneDenied) await this.recordDenial(action, error, detail);
      throw error;
    }
    await this.core.audit.record({ at: this.core.now(), action, outcome: 'allowed', person: this.person, agent: this.agent, session: this.id, detail });
    return result;
  }

  private async recordDenial(action: string, denial: LaneDenied, detail: Record<string, unknown>): Promise<void> {
    const event: AuditEvent = {
      at: this.core.now(), action, outcome: 'denied', person: this.person, agent: this.agent, session: this.id,
      reason: denial.reason, detail,
      ...(denial.subject !== undefined ? { subject: denial.subject } : {}),
    };
    await this.core.audit.record(event);
  }
}
