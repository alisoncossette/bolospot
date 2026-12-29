import { join } from 'node:path';
import { LaneMemory, type LaneMemoryOptions } from './engine.js';
import { FileAudit, FileStore } from './file-store.js';

/**
 * Lane memory kept entirely in one folder on this machine: `state.json` and
 * `audit.jsonl`, readable by the owner only. No network connection is made.
 */
export function openLocalLaneMemory(
  directory: string,
  options: Omit<LaneMemoryOptions, 'store' | 'audit'> = {},
): LaneMemory {
  return new LaneMemory({
    ...options,
    store: new FileStore(join(directory, 'state.json')),
    audit: new FileAudit(join(directory, 'audit.jsonl')),
  });
}
