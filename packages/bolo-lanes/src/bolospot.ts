/**
 * Optional: let Bolospot decide person-to-person bolos instead of keeping them
 * locally. This is the only file in the package that opens a network
 * connection, and nothing imports it unless you do.
 *
 * It asks Bolospot, with this person's own API key, what each other person has
 * shared with them under the `memory` category. Notes and audit records never
 * leave this machine: the request carries only the other person's handle.
 */
import type { GrantAuthority } from './grants.js';
import { personId } from './ids.js';
import type { PersonId } from './types.js';

const DEFAULT_BASE_URL = 'https://api.bolospot.com';
const DEFAULT_CATEGORY = 'memory';
const DEFAULT_TIMEOUT_MS = 5_000;

export interface BolospotGrantsOptions {
  /** The handle of the person this machine acts for. Bolos are looked up for this person only. */
  reader: PersonId;
  /** That person's Bolospot API key. */
  apiKey: string;
  baseUrl?: string;
  /** The Bolospot permission category that holds memory bolos. */
  category?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

interface AccessAnswer {
  exists?: unknown;
  widgets?: unknown;
}

export class BolospotGrants implements GrantAuthority {
  private readonly reader: PersonId;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly category: string;
  private readonly timeoutMs: number;
  private readonly fetch: typeof fetch;

  constructor(options: BolospotGrantsOptions) {
    this.reader = personId(options.reader);
    if (typeof options.apiKey !== 'string' || options.apiKey === '') throw new TypeError('A Bolospot API key is needed');
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    if (!/^https:\/\//.test(this.baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(this.baseUrl)) {
      throw new TypeError('The Bolospot address must use https');
    }
    this.category = options.category ?? DEFAULT_CATEGORY;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  async scopesFor(reader: PersonId, origins: readonly PersonId[]): Promise<Map<PersonId, readonly string[]>> {
    const live = new Map<PersonId, readonly string[]>();
    // The key proves one identity. Asked about anyone else, the answer is "nothing".
    if (reader !== this.reader) return live;
    await Promise.all(origins.map(async origin => {
      const scopes = await this.scopesFrom(origin);
      if (scopes) live.set(origin, scopes);
    }));
    return live;
  }

  /** The scopes `origin` shares with the reader, or undefined on no bolo or on any failure. */
  private async scopesFrom(origin: PersonId): Promise<string[] | undefined> {
    try {
      const response = await this.fetch(`${this.baseUrl}/api/@${encodeURIComponent(personId(origin))}/access/key`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
      if (!response.ok) return undefined;
      const answer = await response.json() as AccessAnswer;
      if (answer.exists !== true || !Array.isArray(answer.widgets)) return undefined;
      for (const entry of answer.widgets as Array<Record<string, unknown>>) {
        if (entry?.widget !== this.category || entry.status !== 'granted' || !Array.isArray(entry.scopes)) continue;
        const scopes = entry.scopes.filter((scope): scope is string => typeof scope === 'string');
        return scopes.length > 0 ? scopes : undefined;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }
}
