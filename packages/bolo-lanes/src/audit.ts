import type { AgentId, PersonId } from './types.js';

/** One line of the record. It never carries note content or search text. */
export interface AuditEvent {
  at: number;
  action: string;
  outcome: 'allowed' | 'denied';
  person?: PersonId;
  agent?: AgentId;
  session?: string;
  reason?: string;
  subject?: string;
  detail?: Record<string, unknown>;
}

/**
 * Where the record goes. If `record` throws, the operation it describes fails
 * too: nothing is read across a lane without a line saying so.
 */
export interface AuditSink {
  record(event: AuditEvent): void | Promise<void>;
}

/** Keeps the record in memory. For tests and for callers that forward it themselves. */
export class MemoryAudit implements AuditSink {
  readonly events: AuditEvent[] = [];

  record(event: AuditEvent): void {
    this.events.push(event);
  }
}
