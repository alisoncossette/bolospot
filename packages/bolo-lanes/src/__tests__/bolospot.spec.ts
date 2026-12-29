import { BolospotGrants } from '../bolospot.js';
import { LaneMemory, MemoryStore, scope, type Lane } from '../index.js';

const EVERYTHING: Lane = { read: true, write: true, connectors: '*' };

interface Call { url: string; init: RequestInit | undefined }

/** A stand-in for Bolospot's "what has @handle shared with me" answer. */
function fakeBolospot(answers: Record<string, unknown>) {
  const calls: Call[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const handle = decodeURIComponent(url.match(/\/api\/@([^/]+)\/access\/key$/)?.[1] ?? '');
    const answer = answers[handle];
    if (answer === 'network-error') throw new Error('offline');
    if (answer === undefined) return new Response('forbidden', { status: 403 });
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const granted = (scopes: string[]) => ({
  handle: '@alice', exists: true,
  widgets: [
    { widget: 'calendar', status: 'granted', scopes: ['free_busy'] },
    { widget: 'memory', status: 'granted', scopes },
  ],
});

describe('letting Bolospot decide bolos', () => {
  it('passes through the scopes a person has granted under the memory category', async () => {
    const { fetch, calls } = fakeBolospot({ alice: granted(['notes:read:own']) });
    const grants = new BolospotGrants({ reader: 'bob', apiKey: 'bolo_live_test', fetch });

    expect(await grants.scopesFor('bob', ['alice'])).toEqual(new Map([['alice', ['notes:read:own']]]));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://api.bolospot.com/api/@alice/access/key');
    expect(calls[0]?.init?.headers).toEqual({ Authorization: 'Bearer bolo_live_test' });
    expect(calls[0]?.init?.body).toBeUndefined();
  });

  it('answers "nothing" whenever it cannot confirm a bolo', async () => {
    const { fetch } = fakeBolospot({
      noaccess: { exists: true, widgets: [{ widget: 'memory', status: 'no_access', scopes: [] }] },
      othercategory: { exists: true, widgets: [{ widget: 'calendar', status: 'granted', scopes: ['*'] }] },
      unclaimed: { exists: false },
      malformed: { exists: true, widgets: 'yes' },
      emptyscopes: granted([]),
      offline: 'network-error',
    });
    const grants = new BolospotGrants({ reader: 'bob', apiKey: 'k', fetch });
    const origins = ['noaccess', 'othercategory', 'unclaimed', 'malformed', 'emptyscopes', 'offline', 'refused'];
    expect(await grants.scopesFor('bob', origins)).toEqual(new Map());
  });

  it('answers only for the person whose key it holds, without asking Bolospot about anyone else', async () => {
    const { fetch, calls } = fakeBolospot({ alice: granted(['*']) });
    const grants = new BolospotGrants({ reader: 'bob', apiKey: 'k', fetch });
    expect(await grants.scopesFor('carol', ['alice'])).toEqual(new Map());
    expect(calls).toHaveLength(0);
  });

  it('refuses to send the key over an unencrypted connection', () => {
    expect(() => new BolospotGrants({ reader: 'bob', apiKey: 'k', baseUrl: 'http://api.example.com' })).toThrow('https');
    expect(() => new BolospotGrants({ reader: 'bob', apiKey: 'k', baseUrl: 'http://localhost:3001' })).not.toThrow();
  });

  it('decides reads in lane memory, and bolos are then managed in Bolospot only', async () => {
    const { fetch } = fakeBolospot({ alice: granted([scope.ownNotes]) });
    const memory = new LaneMemory({
      store: new MemoryStore(),
      grants: new BolospotGrants({ reader: 'bob', apiKey: 'k', fetch }),
    });
    await memory.admin.registerAgent({ id: 'alice-agent', person: 'alice', lane: EVERYTHING });
    await memory.admin.registerAgent({ id: 'bob-agent', person: 'bob', lane: EVERYTHING });
    await (await memory.openSession('alice-agent')).write({ content: 'shared through bolospot' });

    const seen = await (await memory.openSession('bob-agent')).recall();
    expect(seen.map(note => note.content)).toEqual(['shared through bolospot']);
    await expect(memory.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.allNotes] })).rejects.toThrow('outside authority');
  });
});
