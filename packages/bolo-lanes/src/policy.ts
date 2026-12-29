/**
 * The lane rules, as pure functions over facts. Nothing here reads a clock, a
 * disk or a network: every fact is passed in, so each rule can be tested alone
 * and reused by any store.
 *
 * Every function answers "no" unless every condition is shown to hold.
 */
import { scopesCover } from './scopes.js';
import type { Audience, Connection, Connector, Lane, Note, PersonId, Source, SpaceId } from './types.js';

export type DenyReason =
  | 'agent_unknown'
  | 'agent_changed'
  | 'lane_no_read'
  | 'lane_no_write'
  | 'lane_excludes_connector'
  | 'note_not_found'
  | 'note_deleted'
  | 'no_grant_from_origin'
  | 'grant_does_not_cover'
  | 'source_unknown'
  | 'source_deleted'
  | 'audience_unknown'
  | 'audience_deleted'
  | 'audience_stale'
  | 'connection_missing'
  | 'not_in_audience'
  | 'space_unknown'
  | 'space_not_yours'
  | 'outside_space'
  | 'holds_credential';

export interface Decision {
  allowed: boolean;
  reason?: DenyReason;
  /** What the reason is about: a source key, an audience key, a person or a connector. */
  subject?: string;
}

/** The facts a decision is made on, all as of one moment. */
export interface Facts {
  now: number;
  /** A member list older than this is treated as unknown. */
  maxAudienceAgeMs: number;
  source(key: string): Source | undefined;
  audience(key: string): Audience | undefined;
  /** The person's live account in that connector, if they have connected one. */
  connection(person: PersonId, connector: Connector): Connection | undefined;
}

const ALLOWED: Decision = Object.freeze({ allowed: true });

export function deny(reason: DenyReason, subject?: string): Decision {
  return subject === undefined ? { allowed: false, reason } : { allowed: false, reason, subject };
}

export function laneCovers(lane: Lane, connector: Connector): boolean {
  return lane.connectors === '*' || lane.connectors.includes(connector);
}

/**
 * May this person, through this agent, see what lives in this audience right now?
 * All of: the agent's lane covers the connector, the person has their own account
 * connected, the connector confirmed the member list recently, and that account is on it.
 */
export function checkAudience(person: PersonId, lane: Lane, audienceKey: string, facts: Facts): Decision {
  const audience = facts.audience(audienceKey);
  if (!audience) return deny('audience_unknown', audienceKey);
  if (audience.deletedAt !== undefined) return deny('audience_deleted', audienceKey);
  if (!laneCovers(lane, audience.connector)) return deny('lane_excludes_connector', audience.connector);
  const connection = facts.connection(person, audience.connector);
  if (!connection || connection.revokedAt !== undefined) return deny('connection_missing', audience.connector);
  const age = facts.now - audience.syncedAt;
  if (!(age <= facts.maxAudienceAgeMs)) return deny('audience_stale', audienceKey);
  if (!audience.members.includes(connection.account)) return deny('not_in_audience', audienceKey);
  return ALLOWED;
}

export function checkSource(person: PersonId, lane: Lane, sourceKey: string, facts: Facts): Decision {
  const source = facts.source(sourceKey);
  if (!source) return deny('source_unknown', sourceKey);
  if (source.deletedAt !== undefined) return deny('source_deleted', sourceKey);
  return checkAudience(person, lane, source.audienceKey, facts);
}

/**
 * May this person, through this agent, read this note right now?
 *
 * The most restrictive answer wins. The reader must clear every person whose
 * memory fed the note (be that person, or hold a live bolo from them that covers
 * this note) and every source that fed it. The author gets no exception: an
 * author who has left a channel can no longer read notes that came from it.
 * The note must also be in the space the reader is working in.
 *
 * @param bolos for each person who has a live bolo for the reader, its scopes
 */
export function checkRead(
  reader: { person: PersonId; lane: Lane; space?: SpaceId },
  note: Note,
  bolos: ReadonlyMap<PersonId, readonly string[]>,
  facts: Facts,
): Decision {
  if (!reader.lane.read) return deny('lane_no_read');
  if (note.space !== reader.space) return deny('outside_space', note.id);
  if (note.deletedAt !== undefined) return deny('note_deleted', note.id);
  for (const origin of originsOf(note)) {
    if (origin === reader.person) continue;
    const scopes = bolos.get(origin);
    if (!scopes) return deny('no_grant_from_origin', origin);
    if (!scopesCover(scopes, note, facts.source)) return deny('grant_does_not_cover', origin);
  }
  for (const key of note.sources) {
    const decision = checkSource(reader.person, reader.lane, key, facts);
    if (!decision.allowed) return decision;
  }
  return ALLOWED;
}

/** The note's origins, with the owner always among them even if a stored record left them out. */
export function originsOf(note: Note): PersonId[] {
  return note.origins.includes(note.owner) ? note.origins : [note.owner, ...note.origins];
}
