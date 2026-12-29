import { grantKey, own } from './ids.js';
import type { PersonId, StateStore } from './types.js';

/**
 * Who decides what one person lets another read of their memory.
 *
 * Asked on every read, never cached, so a revoked bolo stops working at once.
 * An implementation must fail closed: an origin it cannot confirm is left out.
 */
export interface GrantAuthority {
  /**
   * For each of `origins` that has a live bolo for `reader`, the scopes of that
   * bolo. An origin with no live bolo has no entry.
   */
  scopesFor(reader: PersonId, origins: readonly PersonId[]): Promise<Map<PersonId, readonly string[]>>;
}

/** Bolos kept in the same store as the notes, for running with no outside service. */
export class LocalGrants implements GrantAuthority {
  constructor(
    private readonly store: StateStore,
    private readonly now: () => number,
  ) {}

  async scopesFor(reader: PersonId, origins: readonly PersonId[]): Promise<Map<PersonId, readonly string[]>> {
    const now = this.now();
    return this.store.read(state => {
      const live = new Map<PersonId, readonly string[]>();
      for (const origin of origins) {
        const grant = own(state.grants, grantKey(origin, reader));
        if (!grant || grant.revokedAt !== undefined) continue;
        if (grant.expiresAt !== undefined && !(grant.expiresAt > now)) continue;
        live.set(origin, [...grant.scopes]);
      }
      return live;
    });
  }
}
