/**
 * State and audit record kept in files on this machine, readable by the owner
 * only. Nothing here opens a network connection.
 *
 * Limit worth knowing: any program running as the same operating-system user
 * can open these files directly. The lane rules bind agents that reach memory
 * through this library; they cannot bind a program that goes around it.
 */
import {
  appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { AuditEvent, AuditSink } from './audit.js';
import { emptyState, type LaneState, type StateStore } from './types.js';

const OWNER_ONLY_FILE = 0o600;
const OWNER_ONLY_DIRECTORY = 0o700;
const LOCK_WAIT_MS = 5_000;
/** A lock older than this was left by a process that died while holding it. */
const LOCK_STALE_MS = 30_000;
const LOCK_RETRY_MS = 15;

const RECORDS = ['agents', 'connections', 'audiences', 'sources', 'notes', 'grants'] as const;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Refuse a file that other users of this machine can read or write. */
function assertOwnerOnly(file: string): void {
  if (process.platform === 'win32') return;
  const mode = statSync(file).mode & 0o777;
  if ((mode & 0o077) !== 0) {
    throw new Error(`Refusing to use ${file}: other users of this machine can open it (mode ${mode.toString(8)}). Run: chmod 600 "${file}"`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class FileStore implements StateStore {
  constructor(private readonly file: string) {
    mkdirSync(dirname(file), { recursive: true, mode: OWNER_ONLY_DIRECTORY });
  }

  async read<T>(fn: (state: Readonly<LaneState>) => T): Promise<T> {
    // No lock: a save replaces the file in one rename, so a reader sees the old state or the new, never half of one.
    return fn(this.load());
  }

  async update<T>(fn: (state: LaneState) => T): Promise<T> {
    const release = this.lock();
    try {
      const state = this.load();
      const result = fn(state);
      this.save(state);
      return result;
    } finally {
      release();
    }
  }

  private load(): LaneState {
    if (!existsSync(this.file)) return emptyState();
    assertOwnerOnly(this.file);
    const parsed: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
    if (!isRecord(parsed) || parsed.version !== 1 || !RECORDS.every(name => isRecord(parsed[name]))) {
      throw new Error(`${this.file} is not a lane store this version can read`);
    }
    if (parsed.spaces === undefined) parsed.spaces = {};
    else if (!isRecord(parsed.spaces)) throw new Error(`${this.file} is not a lane store this version can read`);
    return parsed as unknown as LaneState;
  }

  private save(state: LaneState): void {
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    const descriptor = openSync(temporary, 'wx', OWNER_ONLY_FILE);
    try {
      writeSync(descriptor, JSON.stringify(state));
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporary, this.file);
  }

  /** One writer at a time across every process that shares the file. */
  private lock(): () => void {
    const lockFile = `${this.file}.lock`;
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        closeSync(openSync(lockFile, 'wx', OWNER_ONLY_FILE));
        return () => rmSync(lockFile, { force: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      try {
        if (Date.now() - statSync(lockFile).mtimeMs > LOCK_STALE_MS) {
          rmSync(lockFile, { force: true });
          continue;
        }
      } catch {
        continue; // The holder released it between the two calls.
      }
      if (Date.now() > deadline) throw new Error(`${this.file} is locked by another process`);
      sleepSync(LOCK_RETRY_MS);
    }
  }
}

/** Appends the audit record to a file, one JSON object per line. */
export class FileAudit implements AuditSink {
  constructor(private readonly file: string) {
    mkdirSync(dirname(file), { recursive: true, mode: OWNER_ONLY_DIRECTORY });
  }

  record(event: AuditEvent): void {
    if (existsSync(this.file)) assertOwnerOnly(this.file);
    appendFileSync(this.file, `${JSON.stringify(event)}\n`, { mode: OWNER_ONLY_FILE });
  }
}
