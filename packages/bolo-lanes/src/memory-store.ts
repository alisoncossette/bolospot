import { emptyState, type LaneState, type StateStore } from './types.js';

/** Keeps state in this process only. For tests, and for callers that persist it themselves. */
export class MemoryStore implements StateStore {
  private state: LaneState = emptyState();

  async read<T>(fn: (state: Readonly<LaneState>) => T): Promise<T> {
    return fn(this.state);
  }

  async update<T>(fn: (state: LaneState) => T): Promise<T> {
    // Work on a copy and swap it in only if `fn` returns, so a refusal half-way leaves nothing behind.
    const draft = structuredClone(this.state);
    const result = fn(draft);
    this.state = draft;
    return result;
  }
}
