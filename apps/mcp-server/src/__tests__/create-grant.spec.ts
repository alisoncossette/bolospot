import { jest } from '@jest/globals';
import { handler, definition } from '../tools/create-grant.js';

// Handoff contract between the agent-facing tool and POST /grants/key:
// the tool tells the agent that calling it again ADDS access, it sends a body
// the API merges, and its summary reports what actually changed.

type FetchArgs = [string, { body: string }];

function mockApi(response: unknown) {
  const fetchMock = jest.fn(async () => ({
    ok: true,
    status: 201,
    json: async () => response,
    text: async () => JSON.stringify(response),
  }));
  (globalThis as any).fetch = fetchMock;
  return fetchMock;
}

const sentBody = (fetchMock: ReturnType<typeof mockApi>) =>
  JSON.parse((fetchMock.mock.calls[0] as unknown as FetchArgs)[1].body);

const summaryOf = (result: Awaited<ReturnType<typeof handler>>) =>
  JSON.parse(result.content[0].text).summary as string;

describe('create_grant tool', () => {
  it('tells the agent that a second call adds to existing access', () => {
    expect(definition.description).toMatch(/ADDED/);
    expect((definition.inputSchema.properties as any).mode.enum).toEqual(['merge', 'replace']);
  });

  it('omitting expires_in_days sends no expiresAt (so the API keeps the existing expiry)', async () => {
    const fetchMock = mockApi({
      id: 'g1', granteeHandle: '@drsmith', widget: 'calendar', scopes: ['events:read', 'events:create'],
      expiresAt: '2026-12-06T00:00:00.000Z', createdAt: '', granteeRegistered: true,
      previous: { scopes: ['events:read'], expiresAt: '2026-12-06T00:00:00.000Z', note: null },
    });

    await handler({ handle: '@drsmith', widget: 'calendar', scopes: ['events:create'] });

    const body = sentBody(fetchMock);
    expect(body).not.toHaveProperty('expiresAt');
    expect(body).not.toHaveProperty('mode'); // server default for /grants/key is merge
  });

  it('expires_in_days: 0 explicitly clears the expiry', async () => {
    const fetchMock = mockApi({ id: 'g1', granteeHandle: '@drsmith', widget: 'calendar', scopes: ['free_busy'], expiresAt: null, createdAt: '', granteeRegistered: true, previous: null });

    await handler({ handle: '@drsmith', widget: 'calendar', scopes: ['free_busy'], expires_in_days: 0 });

    expect(sentBody(fetchMock).expiresAt).toBeNull();
  });

  it('passes mode: replace through', async () => {
    const fetchMock = mockApi({ id: 'g1', granteeHandle: '@drsmith', widget: 'calendar', scopes: ['free_busy'], expiresAt: null, createdAt: '', granteeRegistered: true, previous: null });

    await handler({ handle: '@drsmith', widget: 'calendar', scopes: ['free_busy'], mode: 'replace' });

    expect(sentBody(fetchMock).mode).toBe('replace');
  });

  it('summary reports the full resulting access, not just what was asked for', async () => {
    mockApi({
      id: 'g1', granteeHandle: '@drsmith', widget: 'calendar', scopes: ['events:read', 'events:create'],
      expiresAt: '2026-12-06T00:00:00.000Z', createdAt: '', granteeRegistered: true,
      previous: { scopes: ['events:read'], expiresAt: '2026-12-06T00:00:00.000Z', note: null },
    });

    const summary = summaryOf(await handler({ handle: '@drsmith', widget: 'calendar', scopes: ['events:create'] }));

    expect(summary).toContain('added events:create');
    expect(summary).toContain('Now: events:read, events:create (expires 2026-12-06');
    expect(summary).not.toMatch(/REMOVED|expiry changed/);
  });

  it('summary flags removed scopes and expiry changes loudly', async () => {
    mockApi({
      id: 'g1', granteeHandle: '@drsmith', widget: 'calendar', scopes: ['free_busy'],
      expiresAt: null, createdAt: '', granteeRegistered: true,
      previous: { scopes: ['events:read', 'free_busy'], expiresAt: '2026-12-06T00:00:00.000Z', note: null },
    });

    const summary = summaryOf(await handler({ handle: '@drsmith', widget: 'calendar', scopes: ['free_busy'], mode: 'replace' }));

    expect(summary).toContain('REMOVED events:read');
    expect(summary).toContain('expiry changed from expires 2026-12-06T00:00:00.000Z to no expiry');
  });
});
