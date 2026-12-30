/**
 * The feed: who read and wrote what, as a plain list another tool can follow.
 *
 * It is worked out from the record alone, so it holds what the record holds:
 * agents, people, spaces, note ids, source ids, times and refusals. It never
 * holds the text of a note or of a search.
 *
 * The feed is for tools that look for patterns across many agents, such as a
 * fact passed along a chain of agents, or one agent that everything starts to
 * flow through. Lane memory itself only writes the feed; it does not send it
 * anywhere. One JSON object per line, in time order.
 */
import type { AuditEvent } from './audit.js';
import { NOTE_ID, isCode, isName } from './ids.js';
import type { AgentId, PersonId, SpaceId } from './types.js';
import { DEFAULT_RULES, findFlags, type Flag, type WatchRules } from './watch.js';

export const FEED_VERSION = 1;

interface Who {
  at: number;
  agent: AgentId;
  person?: PersonId;
  session?: string;
  space?: SpaceId;
}

export type FeedLine =
  | { type: 'feed'; name: 'bolo-lanes'; version: typeof FEED_VERSION }
  /** An agent saved a note. `from_notes` are the notes this conversation had read before it. */
  | (Who & { type: 'wrote'; note: string; from_notes: string[]; sources: string[]; origins: PersonId[] })
  /** An agent was given a note. `written_by` is the agent that saved it. */
  | (Who & { type: 'read'; note: string; written_by?: AgentId; owner?: PersonId })
  /** An agent read items from a connector, such as Slack messages. */
  | (Who & { type: 'opened'; sources: string[] })
  | (Who & { type: 'forgot'; note: string })
  /** A request was refused outright. */
  | (Omit<Who, 'agent'> & { type: 'refused'; agent?: AgentId; action: string; reason: string; note?: string })
  /** A search went through, but a note that matched it was held back from this agent. */
  | (Who & { type: 'held_back'; note: string; reason: string })
  /** One of the simple alarms (see `watch.ts`). */
  | { type: 'flag'; at: number; agent: AgentId; rule: Flag['rule']; severity: Flag['severity']; count: number; from: number; to: number; summary: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Ids in an older record could be any text an agent passed. Only real ids go into the feed. */
function isNoteId(value: unknown): value is string {
  return typeof value === 'string' && NOTE_ID.test(value);
}

/** Source labels are made of a connector name and encoded ids: printable, with no spaces. */
function labels(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && /^[\x21-\x7e]{1,512}$/.test(item)) : [];
}

function names(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isName) : [];
}

/** The feed for a record. Pure: the same record always gives the same feed. */
export function buildFeed(events: readonly AuditEvent[], rules: WatchRules = DEFAULT_RULES): FeedLine[] {
  const spaceOfSession = new Map<string, SpaceId>();
  const writerOfNote = new Map<string, AgentId>();
  const readInSession = new Map<string, string[]>();
  const lines: Array<Exclude<FeedLine, { type: 'feed' }>> = [];

  for (const event of events) {
    const detail = isRecord(event.detail) ? event.detail : {};
    if (!isCode(event.action)) continue;
    const session = isNoteId(event.session) ? event.session : undefined;
    if (event.action === 'session.open' && event.outcome === 'allowed' && session !== undefined && isName(detail.space)) {
      spaceOfSession.set(session, detail.space);
    }
    const space = session === undefined ? undefined : spaceOfSession.get(session);
    const about = {
      at: event.at,
      ...(isName(event.person) ? { person: event.person } : {}),
      ...(session !== undefined ? { session } : {}),
      ...(space !== undefined ? { space } : {}),
    };

    if (event.outcome === 'denied') {
      lines.push({
        type: 'refused', ...about,
        ...(isName(event.agent) ? { agent: event.agent } : {}),
        action: event.action, reason: isCode(event.reason) ? event.reason : 'unknown',
        ...(event.action === 'note.forget' && isNoteId(detail.note) ? { note: detail.note } : {}),
      });
      continue;
    }
    if (!isName(event.agent)) continue;
    const who: Who = { ...about, agent: event.agent };

    if (event.action === 'note.write' && isNoteId(detail.note)) {
      writerOfNote.set(detail.note, event.agent);
      const before = session === undefined ? [] : readInSession.get(session) ?? [];
      lines.push({ type: 'wrote', ...who, note: detail.note, from_notes: [...before], sources: labels(detail.sources), origins: names(detail.origins) });
    } else if (event.action === 'note.recall') {
      for (const item of Array.isArray(detail.returned) ? detail.returned : []) {
        if (!isRecord(item) || !isNoteId(item.note)) continue;
        if (session !== undefined) {
          const seen = readInSession.get(session) ?? [];
          if (!seen.includes(item.note)) seen.push(item.note);
          readInSession.set(session, seen);
        }
        const writer = writerOfNote.get(item.note);
        lines.push({
          type: 'read', ...who, note: item.note,
          ...(writer !== undefined ? { written_by: writer } : {}),
          ...(isName(item.owner) ? { owner: item.owner } : {}),
        });
      }
      for (const held of Array.isArray(detail.withheld) ? detail.withheld : []) {
        if (!isRecord(held) || !isCode(held.reason) || !isNoteId(held.note)) continue;
        lines.push({ type: 'held_back', ...who, note: held.note, reason: held.reason });
      }
    } else if (event.action === 'source.read') {
      lines.push({ type: 'opened', ...who, sources: labels(detail.sources) });
    } else if (event.action === 'note.forget' && isNoteId(detail.note)) {
      lines.push({ type: 'forgot', ...who, note: detail.note });
    }
  }

  for (const flag of findFlags(events, rules)) {
    lines.push({ type: 'flag', at: flag.to, agent: flag.agent, rule: flag.rule, severity: flag.severity, count: flag.count, from: flag.from, to: flag.to, summary: flag.summary });
  }

  // A stable sort keeps lines of the same moment in the order they happened.
  lines.sort((a, b) => a.at - b.at);
  return [{ type: 'feed', name: 'bolo-lanes', version: FEED_VERSION }, ...lines];
}
