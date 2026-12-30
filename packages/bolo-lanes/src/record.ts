/**
 * Reading the record back. The record is one JSON object per line, written by
 * `FileAudit`. A line that cannot be read is counted, never skipped silently:
 * a damaged record is itself worth knowing about.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { AuditEvent } from './audit.js';

export interface RecordRead {
  events: AuditEvent[];
  /** Lines that are not a record line this version understands. */
  unreadable: number;
}

function isEvent(value: unknown): value is AuditEvent {
  if (typeof value !== 'object' || value === null) return false;
  const event = value as Record<string, unknown>;
  return typeof event.at === 'number' && typeof event.action === 'string' && (event.outcome === 'allowed' || event.outcome === 'denied');
}

export function parseRecord(text: string): RecordRead {
  const events: AuditEvent[] = [];
  let unreadable = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isEvent(parsed)) events.push(parsed);
      else unreadable++;
    } catch {
      unreadable++;
    }
  }
  return { events, unreadable };
}

export function readRecord(file: string): RecordRead {
  return existsSync(file) ? parseRecord(readFileSync(file, 'utf8')) : { events: [], unreadable: 0 };
}
