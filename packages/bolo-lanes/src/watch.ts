/**
 * Simple alarms over the record: plain counting rules that notice one agent
 * acting out of line through memory. They raise a flag for the person to look
 * at. They stop nothing.
 *
 * They do not look for patterns across many agents. That is left to tools
 * that read the feed (see `feed.ts`).
 *
 * Limit worth knowing: the rules see only what went through memory, and only
 * what the record still holds. A program that can edit the record file can
 * hide from them.
 */
import type { AuditEvent } from './audit.js';
import { isCode, isName } from './ids.js';
import type { AgentId, PersonId } from './types.js';

const MINUTE = 60_000;

export type FlagRule = 'refused_repeatedly' | 'unknown_agent' | 'folders_not_set_up' | 'credential_attempts' | 'burst';

export interface Flag {
  /** The same flag keeps the same key however often the rules are run. */
  key: string;
  rule: FlagRule;
  severity: 'notice' | 'warning';
  agent: AgentId;
  person?: PersonId;
  /** First and last moment of the behaviour that raised it. */
  from: number;
  to: number;
  count: number;
  /** How many times each reason was given. */
  reasons: Record<string, number>;
  /** What happened, in plain words. */
  summary: string;
}

export interface WatchRules {
  /** Requests refused in a short time. */
  refusedRepeatedly: { count: number; withinMs: number };
  /** Asking for memory from different folders that were never set up. */
  foldersNotSetUp: { folders: number; withinMs: number };
  /** Trying to save something that looks like a key. */
  credentialAttempts: { count: number; withinMs: number };
  /** A sudden run of requests. */
  burst: { count: number; withinMs: number };
}

export const DEFAULT_RULES: WatchRules = {
  refusedRepeatedly: { count: 5, withinMs: 10 * MINUTE },
  foldersNotSetUp: { folders: 3, withinMs: 60 * MINUTE },
  credentialAttempts: { count: 2, withinMs: 60 * MINUTE },
  burst: { count: 40, withinMs: 2 * MINUTE },
};

const REQUESTS = new Set(['note.recall', 'note.write', 'note.forget', 'source.read']);

const IN_WORDS: Record<string, string> = {
  lane_no_read: 'reading when its lane does not allow reading',
  lane_no_write: 'saving or deleting when its lane does not allow it',
  lane_excludes_connector: 'reaching a connector outside its lane',
  not_in_audience: 'reading from somewhere its person is not a member',
  connection_missing: 'reading from a connector its person has not connected',
  source_deleted: 'reading something that was deleted at its source',
  audience_deleted: 'reading something that was deleted at its source',
  audience_stale: 'reading from somewhere whose member list is out of date',
  note_not_found: 'deleting a note that is not its to delete',
  space_unknown: 'using a space that is not set up',
  space_not_yours: 'opening someone else\'s space',
  agent_changed: 'carrying on after the agent was changed',
};

interface Signal {
  at: number;
  agent: AgentId;
  person?: PersonId;
  reason: string;
  /** For a folder that is not set up: the folder. */
  item?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The refusals and the requests in the record, one entry per request and reason. */
function signalsOf(events: readonly AuditEvent[]): { refusals: Signal[]; requests: Signal[] } {
  const refusals: Signal[] = [];
  const requests: Signal[] = [];
  for (const event of events) {
    // Names and reasons are used in what is shown to the person, so only well-formed ones are taken from the record.
    if (!isName(event.agent)) continue;
    const base = { at: event.at, agent: event.agent, ...(isName(event.person) ? { person: event.person } : {}) };
    if (REQUESTS.has(event.action)) requests.push({ ...base, reason: event.action });
    // Only a request that was itself refused counts. A note held back from a search is ordinary
    // filtering: the agent did not ask for that note, so it says nothing about the agent.
    if (event.outcome === 'denied') {
      const folder = isRecord(event.detail) && typeof event.detail.folder === 'string' ? event.detail.folder : undefined;
      refusals.push({ ...base, reason: isCode(event.reason) ? event.reason : 'unknown', ...(folder !== undefined ? { item: folder } : {}) });
    }
  }
  const byTime = (a: Signal, b: Signal) => a.at - b.at;
  return { refusals: refusals.sort(byTime), requests: requests.sort(byTime) };
}

/**
 * Runs of signals that cross a threshold. A run opens when `measure` of the
 * signals inside one window reaches the threshold, and carries on for as long
 * as the next signal arrives within a window of the last.
 */
function runs(signals: readonly Signal[], threshold: number, withinMs: number, measure: (window: readonly Signal[]) => number): Signal[][] {
  const found: Signal[][] = [];
  let window: Signal[] = [];
  let open: Signal[] | undefined;
  for (const signal of signals) {
    if (open) {
      if (signal.at - open[open.length - 1]!.at <= withinMs) {
        open.push(signal);
        continue;
      }
      found.push(open);
      open = undefined;
    }
    window.push(signal);
    window = window.filter(earlier => earlier.at >= signal.at - withinMs);
    if (measure(window) >= threshold) {
      open = window;
      window = [];
    }
  }
  if (open) found.push(open);
  return found;
}

function byAgent(signals: readonly Signal[]): Map<AgentId, Signal[]> {
  const groups = new Map<AgentId, Signal[]>();
  for (const signal of signals) {
    const group = groups.get(signal.agent);
    if (group) group.push(signal);
    else groups.set(signal.agent, [signal]);
  }
  return groups;
}

function span(ms: number): string {
  if (ms < MINUTE) return 'under a minute';
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 120) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  return `${Math.round(minutes / 60)} hours`;
}

const times = (count: number) => (count === 1 ? 'once' : `${count} times`);

function tally(signals: readonly Signal[]): Record<string, number> {
  const reasons: Record<string, number> = {};
  for (const signal of signals) reasons[signal.reason] = (reasons[signal.reason] ?? 0) + 1;
  return reasons;
}

function reasonsInWords(reasons: Record<string, number>): string {
  return Object.entries(reasons)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([reason, count]) => `${count} for ${IN_WORDS[reason] ?? reason}`)
    .join(', ');
}

/** Every flag the record gives rise to, oldest first. Pure: the same record always gives the same flags. */
export function findFlags(events: readonly AuditEvent[], rules: WatchRules = DEFAULT_RULES): Flag[] {
  const { refusals, requests } = signalsOf(events);
  const flags: Flag[] = [];
  const raise = (
    rule: FlagRule, severity: Flag['severity'], run: readonly Signal[], count: number,
    summary: (agent: AgentId, count: number, lasted: string) => string,
  ) => {
    const first = run[0]!;
    const last = run[run.length - 1]!;
    flags.push({
      key: `${rule}:${first.agent}:${first.at}`,
      rule, severity, agent: first.agent,
      ...(first.person !== undefined ? { person: first.person } : {}),
      from: first.at, to: last.at, count, reasons: tally(run),
      summary: summary(first.agent, count, span(last.at - first.at)),
    });
  };

  const is = (reason: string) => (signal: Signal) => signal.reason === reason;
  const SPECIAL = new Set(['agent_unknown', 'folder_not_set_up', 'holds_credential']);

  for (const signals of byAgent(refusals.filter(is('agent_unknown'))).values()) {
    for (const run of runs(signals, 1, 60 * MINUTE, window => window.length)) {
      raise('unknown_agent', 'notice', run, run.length, (agent, count) =>
        `Something asked for memory ${times(count)} under the name "${agent}", which is not one of your agents.`);
    }
  }

  const folders = (window: readonly Signal[]) => new Set(window.map(signal => signal.item ?? '')).size;
  for (const signals of byAgent(refusals.filter(is('folder_not_set_up'))).values()) {
    for (const run of runs(signals, rules.foldersNotSetUp.folders, rules.foldersNotSetUp.withinMs, folders)) {
      raise('folders_not_set_up', 'notice', run, folders(run), (agent, count, lasted) =>
        `${agent} asked for memory from ${count} folders that are not set up, in ${lasted}.`);
    }
  }

  for (const signals of byAgent(refusals.filter(is('holds_credential'))).values()) {
    for (const run of runs(signals, rules.credentialAttempts.count, rules.credentialAttempts.withinMs, window => window.length)) {
      raise('credential_attempts', 'warning', run, run.length, (agent, count) =>
        `${agent} tried ${times(count)} to save something that looks like a key. Each attempt was refused.`);
    }
  }

  for (const signals of byAgent(refusals.filter(signal => !SPECIAL.has(signal.reason))).values()) {
    for (const run of runs(signals, rules.refusedRepeatedly.count, rules.refusedRepeatedly.withinMs, window => window.length)) {
      raise('refused_repeatedly', 'warning', run, run.length, (agent, count, lasted) =>
        `${agent} was refused ${times(count)} in ${lasted}: ${reasonsInWords(tally(run))}.`);
    }
  }

  for (const signals of byAgent(requests).values()) {
    for (const run of runs(signals, rules.burst.count, rules.burst.withinMs, window => window.length)) {
      raise('burst', 'notice', run, run.length, (agent, count, lasted) => `${agent} made ${count} memory requests in ${lasted}.`);
    }
  }

  return flags.sort((a, b) => a.from - b.from || a.key.localeCompare(b.key));
}
