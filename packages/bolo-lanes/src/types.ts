/** A person, named by their Bolo handle without the "@", in lower case. */
export type PersonId = string;

/** One agent of one person: "claude-code", "codex", "support-bot". */
export type AgentId = string;

/** A system that content comes from: "slack", "gmail", "drive". */
export type Connector = string;

/** A wall inside one person's memory, such as one client or one project: "acme". */
export type SpaceId = string;

/**
 * A space keeps one body of work apart from the rest. A session is opened in at
 * most one space and can read and write that space's notes only.
 */
export interface Space {
  id: SpaceId;
  owner: PersonId;
  /** Folders on this machine that belong to the space, as absolute paths. Local setup uses them; the rules never read them. */
  folders: string[];
  createdAt: number;
}

/**
 * What one agent may do. A lane can only narrow what its person can do:
 * it never lets an agent see something its person cannot.
 */
export interface Lane {
  /** May recall notes. */
  read: boolean;
  /** May write and forget notes. */
  write: boolean;
  /** Connectors whose content this agent may touch. "*" is every connector its person has connected. */
  connectors: readonly Connector[] | '*';
}

export interface Agent {
  id: AgentId;
  person: PersonId;
  lane: Lane;
}

/**
 * A person's own account in a connector, tied to their Bolo identity.
 * Membership of an audience is decided through this link and nothing else,
 * so a person with no connection can see nothing that came from that connector.
 */
export interface Connection {
  person: PersonId;
  connector: Connector;
  /** The account id the connector itself uses, such as a Slack user id. */
  account: string;
  connectedAt: number;
  revokedAt?: number;
}

/** Names a group of accounts the connector itself defines, such as a Slack channel. */
export interface AudienceRef {
  connector: Connector;
  /** The connector's own id for the group, such as a Slack channel id. */
  audience: string;
}

/** Names one item inside an audience, such as one Slack message. */
export interface SourceRef extends AudienceRef {
  /** The connector's own id for the item, such as a Slack message timestamp. */
  id: string;
}

export interface Audience {
  key: string;
  connector: Connector;
  externalId: string;
  name?: string;
  /** Connector account ids, exactly as the connector reported them at the last sync. */
  members: string[];
  /** When the connector last confirmed the whole member list. A stale list is treated as no list. */
  syncedAt: number;
  deletedAt?: number;
}

/** The identity and audience of something an agent read. The content itself is never stored here. */
export interface Source {
  key: string;
  connector: Connector;
  /** External id of the audience it lives in. */
  audience: string;
  audienceKey: string;
  externalId: string;
  createdAt: number;
  deletedAt?: number;
}

export interface Note {
  id: string;
  /** The person whose agent wrote it. */
  owner: PersonId;
  agent: AgentId;
  content: string;
  topic?: string;
  /**
   * The space it was written in. It can be read only from a session in that same
   * space, and a note with no space only from a session with none.
   */
  space?: SpaceId;
  /**
   * Every person whose memory fed this note, the owner included. A reader must be
   * each of them or hold a live grant from each of them.
   */
  origins: PersonId[];
  /** Keys of every source that fed this note. A reader must be able to see each of them now. */
  sources: string[];
  createdAt: number;
  deletedAt?: number;
  deletedBecause?: 'forgotten' | 'source_deleted' | 'audience_deleted';
}

/**
 * A bolo: one person letting one other person read a named part of their memory.
 * It covers the grantee only and cannot be passed on. See `scopes.ts` for what a scope can name.
 */
export interface Grant {
  grantor: PersonId;
  grantee: PersonId;
  scopes: string[];
  createdAt: number;
  expiresAt?: number;
  revokedAt?: number;
}

/** Everything a store holds. */
export interface LaneState {
  version: 1;
  agents: Record<string, Agent>;
  connections: Record<string, Connection>;
  audiences: Record<string, Audience>;
  sources: Record<string, Source>;
  notes: Record<string, Note>;
  grants: Record<string, Grant>;
  spaces: Record<string, Space>;
}

export function emptyState(): LaneState {
  return { version: 1, agents: {}, connections: {}, audiences: {}, sources: {}, notes: {}, grants: {}, spaces: {} };
}

/**
 * Where state lives. `update` is all-or-nothing: if `fn` throws, nothing it
 * changed is kept. `fn` must be synchronous so no other change can interleave.
 */
export interface StateStore {
  read<T>(fn: (state: Readonly<LaneState>) => T): Promise<T>;
  update<T>(fn: (state: LaneState) => T): Promise<T>;
}
