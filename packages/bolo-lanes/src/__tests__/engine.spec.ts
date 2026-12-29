import {
  LaneDenied, LaneMemory, MemoryAudit, MemoryStore, scope,
  type AuditEvent, type AuditSink, type Lane,
} from '../index.js';

const DEAL_ROOM = { connector: 'slack', audience: 'C-DEAL' };
const RANDOM = { connector: 'slack', audience: 'C-RANDOM' };
const DEAL_MESSAGE = { ...DEAL_ROOM, id: '1700000000.000200' };
const RANDOM_MESSAGE = { ...RANDOM, id: '1700000000.000300' };
const EVERYTHING: Lane = { read: true, write: true, connectors: '*' };
const MINUTE = 60_000;

function setup(sink?: AuditSink) {
  let now = 1_700_000_000_000;
  const store = new MemoryStore();
  const audit = new MemoryAudit();
  const memory = new LaneMemory({ store, audit: sink ?? audit, now: () => now });
  return {
    memory,
    admin: memory.admin,
    store,
    audit,
    advance: (ms: number) => { now += ms; },
    /** A fresh conversation for that person's agent, then one recall. */
    recall: async (agent: string, query?: string) => (await memory.openSession(agent)).recall(query === undefined ? {} : { query }),
    lastRecall: (): AuditEvent | undefined => audit.events.filter(event => event.action === 'note.recall').at(-1),
    noteCount: () => store.read(state => Object.values(state.notes).filter(note => note.deletedAt === undefined).length),
  };
}

/** Each person gets one agent with no lane limits and their own Slack account connected. */
async function join(admin: LaneMemory['admin'], ...names: string[]) {
  for (const name of names) {
    await admin.registerAgent({ id: `${name}-agent`, person: name, lane: EVERYTHING });
    await admin.connect({ person: name, connector: 'slack', account: `U-${name.toUpperCase()}` });
  }
}

const contents = (notes: Array<{ content: string }>) => notes.map(note => note.content);

describe('a fact from a private Slack channel', () => {
  it('reaches only people who are in the channel, connected and approved, and goes when the message goes', async () => {
    const t = setup();
    await join(t.admin, 'alice', 'bob');
    await t.admin.syncAudience({ ...DEAL_ROOM, name: 'deal-room', members: ['U-ALICE'] });

    const alice = await t.memory.openSession('alice-agent');
    await alice.noteRead(DEAL_MESSAGE);
    await alice.write({ content: 'Acme renewal: the price floor is 40k' });
    await t.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.audience(DEAL_ROOM)] });

    // Bob has Alice's bolo but is not in the channel: refused, and the refusal is on record.
    expect(await t.recall('bob-agent', 'acme')).toEqual([]);
    expect(t.lastRecall()?.detail?.withheld).toEqual([expect.objectContaining({ reason: 'not_in_audience' })]);

    // Bob is added to the channel: it works, and the note says where it came from.
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE', 'U-BOB'] });
    const seen = await t.recall('bob-agent', 'acme');
    expect(contents(seen)).toEqual(['Acme renewal: the price floor is 40k']);
    expect(seen[0]?.sources).toEqual([DEAL_MESSAGE]);
    expect(seen[0]?.origins).toEqual(['alice']);

    // Bob is removed from the channel: it stops on the next read.
    await t.admin.removeMember(DEAL_ROOM, 'U-BOB');
    expect(await t.recall('bob-agent', 'acme')).toEqual([]);

    // The message is deleted in Slack: the note's content goes for everyone, its author included.
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE', 'U-BOB'] });
    expect(await t.admin.deleteSource(DEAL_MESSAGE)).toEqual({ notesPurged: 1 });
    expect(await t.recall('bob-agent')).toEqual([]);
    expect(await t.recall('alice-agent')).toEqual([]);
    expect(await t.store.read(state => Object.values(state.notes).map(note => note.content))).toEqual(['']);
  });

  it('is not shown to a channel member the owner has not approved, and nothing hints that it exists', async () => {
    const t = setup();
    await join(t.admin, 'alice', 'bob');
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE', 'U-BOB'] });
    await (await t.memory.openSession('alice-agent')).write({ content: 'floor is 40k', sources: [DEAL_MESSAGE] });

    const result = await t.recall('bob-agent', 'floor');
    expect(result).toEqual([]);
    expect(Object.keys(result)).toEqual([]);
  });

  it('is not shown to someone whose own Slack account is not connected', async () => {
    const t = setup();
    await join(t.admin, 'alice');
    await t.admin.registerAgent({ id: 'bob-agent', person: 'bob', lane: EVERYTHING });
    // Bob's Slack account is in the channel, but Bob never tied it to his identity.
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE', 'U-BOB'] });
    await (await t.memory.openSession('alice-agent')).write({ content: 'floor is 40k', sources: [DEAL_MESSAGE] });
    await t.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.allNotes] });

    expect(await t.recall('bob-agent')).toEqual([]);
    expect(t.lastRecall()?.detail?.withheld).toEqual([expect.objectContaining({ reason: 'connection_missing' })]);

    await t.admin.connect({ person: 'bob', connector: 'slack', account: 'U-BOB' });
    expect(contents(await t.recall('bob-agent'))).toEqual(['floor is 40k']);

    await t.admin.disconnect({ person: 'bob', connector: 'slack' });
    expect(await t.recall('bob-agent')).toEqual([]);
  });

  it('is lost to its own author once the author leaves the channel', async () => {
    const t = setup();
    await join(t.admin, 'alice');
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE'] });
    await (await t.memory.openSession('alice-agent')).write({ content: 'floor is 40k', sources: [DEAL_MESSAGE] });
    expect(contents(await t.recall('alice-agent'))).toEqual(['floor is 40k']);

    await t.admin.removeMember(DEAL_ROOM, 'U-ALICE');
    expect(await t.recall('alice-agent')).toEqual([]);
  });

  it('is withheld from everyone when the member list has not been confirmed recently', async () => {
    const t = setup();
    await join(t.admin, 'alice');
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE'] });
    await (await t.memory.openSession('alice-agent')).write({ content: 'floor is 40k', sources: [DEAL_MESSAGE] });

    t.advance(16 * MINUTE);
    expect(await t.recall('alice-agent')).toEqual([]);
    expect(t.lastRecall()?.detail?.withheld).toEqual([expect.objectContaining({ reason: 'audience_stale' })]);

    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE'] });
    expect(contents(await t.recall('alice-agent'))).toEqual(['floor is 40k']);
  });
});

describe('a bolo names exactly what is shared', () => {
  it('for one channel does not open another channel or the owner\'s own notes', async () => {
    const t = setup();
    await join(t.admin, 'alice', 'bob');
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE', 'U-BOB'] });
    await t.admin.syncAudience({ ...RANDOM, members: ['U-ALICE', 'U-BOB'] });
    await (await t.memory.openSession('alice-agent')).write({ content: 'from the deal room', sources: [DEAL_MESSAGE] });
    await (await t.memory.openSession('alice-agent')).write({ content: 'from random', sources: [RANDOM_MESSAGE] });
    await (await t.memory.openSession('alice-agent')).write({ content: 'my own thought' });

    await t.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.audience(DEAL_ROOM)] });
    expect(contents(await t.recall('bob-agent'))).toEqual(['from the deal room']);

    await t.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.ownNotes] });
    expect(contents(await t.recall('bob-agent'))).toEqual(['my own thought']);

    await t.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.connector('slack')] });
    expect(contents(await t.recall('bob-agent')).sort()).toEqual(['from random', 'from the deal room']);
  });

  it('stops at once when it is revoked or runs out', async () => {
    const t = setup();
    await join(t.admin, 'alice', 'bob');
    await (await t.memory.openSession('alice-agent')).write({ content: 'my own thought' });

    await t.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.ownNotes], expiresAt: 1_700_000_000_000 + 10 * MINUTE });
    expect(contents(await t.recall('bob-agent'))).toEqual(['my own thought']);
    t.advance(11 * MINUTE);
    expect(await t.recall('bob-agent')).toEqual([]);

    await t.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.ownNotes] });
    expect(contents(await t.recall('bob-agent'))).toEqual(['my own thought']);
    await t.admin.revoke({ from: 'alice', to: 'bob' });
    expect(await t.recall('bob-agent')).toEqual([]);
  });

  it('cannot be passed on: what Bob derives from Alice\'s memory still needs Alice\'s bolo', async () => {
    const t = setup();
    await join(t.admin, 'alice', 'bob', 'carol');
    await (await t.memory.openSession('alice-agent')).write({ content: 'alice: the launch moves to May' });
    await t.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.ownNotes] });

    const bob = await t.memory.openSession('bob-agent');
    expect(contents(await bob.recall({ query: 'launch' }))).toEqual(['alice: the launch moves to May']);
    await bob.write({ content: 'bob: plan around a May launch' });
    expect(bob.labels().origins).toEqual(['alice']);

    // Bob shares everything of his with Carol. His derived note does not travel: Alice never approved Carol.
    await t.admin.grant({ from: 'bob', to: 'carol', scopes: [scope.allNotes] });
    expect(await t.recall('carol-agent', 'may')).toEqual([]);

    // Once Alice approves Carol herself, it does.
    await t.admin.grant({ from: 'alice', to: 'carol', scopes: [scope.ownNotes] });
    expect(contents(await t.recall('carol-agent', 'plan'))).toEqual(['bob: plan around a May launch']);

    // And when Alice takes back Bob's bolo, Bob loses his own derived note too.
    await t.admin.revoke({ from: 'alice', to: 'bob' });
    expect(await t.recall('bob-agent', 'may')).toEqual([]);
  });
});

describe('what an agent writes carries what it has read', () => {
  it('so a summary written without naming its source is still held to that source', async () => {
    const t = setup();
    await join(t.admin, 'alice', 'bob', 'carol');
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE', 'U-BOB'] });
    await (await t.memory.openSession('alice-agent')).write({ content: 'floor is 40k', sources: [DEAL_MESSAGE] });
    await t.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.allNotes] });
    await t.admin.grant({ from: 'alice', to: 'carol', scopes: [scope.allNotes] });
    await t.admin.grant({ from: 'bob', to: 'carol', scopes: [scope.allNotes] });

    const bob = await t.memory.openSession('bob-agent');
    await bob.recall({ query: 'floor' });
    await bob.write({ content: 'reminder to self: never quote Acme under forty thousand' });

    // Carol has both bolos but is not in the channel.
    expect(await t.recall('carol-agent')).toEqual([]);

    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE', 'U-BOB', 'U-CAROL'] });
    expect((await t.recall('carol-agent')).length).toBe(2);
  });

  it('while a new conversation starts with nothing attached', async () => {
    const t = setup();
    await join(t.admin, 'alice', 'bob', 'carol');
    await (await t.memory.openSession('alice-agent')).write({ content: 'alice private' });
    await t.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.ownNotes] });
    await t.admin.grant({ from: 'bob', to: 'carol', scopes: [scope.ownNotes] });

    const first = await t.memory.openSession('bob-agent');
    await first.recall();
    expect(first.labels().origins).toEqual(['alice']);

    const second = await t.memory.openSession('bob-agent');
    expect(second.labels()).toEqual({ sources: [], origins: [] });
    await second.write({ content: 'bob lunch order' });
    expect(contents(await t.recall('carol-agent'))).toEqual(['bob lunch order']);
  });

  it('and a source the writer cannot see cannot be attached at all', async () => {
    const t = setup();
    await join(t.admin, 'alice', 'bob');
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE'] });

    const bob = await t.memory.openSession('bob-agent');
    await expect(bob.noteRead(DEAL_MESSAGE)).rejects.toMatchObject({ reason: 'not_in_audience' });
    await expect(bob.write({ content: 'guess', sources: [DEAL_MESSAGE] })).rejects.toBeInstanceOf(LaneDenied);
    await expect(bob.noteRead({ connector: 'slack', audience: 'C-NEVER-SYNCED', id: '1' })).rejects.toMatchObject({ reason: 'audience_unknown' });
    expect(await t.noteCount()).toBe(0);
    expect(t.audit.events.filter(event => event.outcome === 'denied').length).toBe(3);
  });
});

describe('an agent stays in its lane', () => {
  it('cannot touch a connector outside it, even though its person can', async () => {
    const t = setup();
    await t.admin.registerAgent({ id: 'alice-claude', person: 'alice', lane: EVERYTHING });
    await t.admin.registerAgent({ id: 'alice-codex', person: 'alice', lane: { read: true, write: true, connectors: [] } });
    await t.admin.connect({ person: 'alice', connector: 'slack', account: 'U-ALICE' });
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE'] });

    const claude = await t.memory.openSession('alice-claude');
    await claude.write({ content: 'from slack', sources: [DEAL_MESSAGE] });
    await (await t.memory.openSession('alice-claude')).write({ content: 'own note' });

    const codex = await t.memory.openSession('alice-codex');
    await expect(codex.noteRead(DEAL_MESSAGE)).rejects.toMatchObject({ reason: 'lane_excludes_connector' });
    expect(contents(await codex.recall())).toEqual(['own note']);
    expect(contents(await t.recall('alice-claude')).sort()).toEqual(['from slack', 'own note']);
  });

  it('cannot read without read, or write without write', async () => {
    const t = setup();
    await t.admin.registerAgent({ id: 'writer', person: 'alice', lane: { read: false, write: true, connectors: '*' } });
    await t.admin.registerAgent({ id: 'reader', person: 'alice', lane: { read: true, write: false, connectors: '*' } });

    const writer = await t.memory.openSession('writer');
    const { id } = await writer.write({ content: 'note' });
    await expect(writer.recall()).rejects.toMatchObject({ reason: 'lane_no_read' });

    const reader = await t.memory.openSession('reader');
    expect(contents(await reader.recall())).toEqual(['note']);
    await expect(reader.write({ content: 'nope' })).rejects.toMatchObject({ reason: 'lane_no_write' });
    await expect(reader.forget(id)).rejects.toMatchObject({ reason: 'lane_no_write' });
    expect(await t.noteCount()).toBe(1);
  });

  it('stops working the moment it is removed, and an unknown agent never starts', async () => {
    const t = setup();
    await join(t.admin, 'alice');
    const session = await t.memory.openSession('alice-agent');
    await t.admin.removeAgent('alice-agent');
    await expect(session.recall()).rejects.toMatchObject({ reason: 'agent_unknown' });
    await expect(session.write({ content: 'x' })).rejects.toMatchObject({ reason: 'agent_unknown' });
    await expect(t.memory.openSession('nobody')).rejects.toMatchObject({ reason: 'agent_unknown' });
    // A name that exists on every JavaScript object is still not an agent.
    await expect(t.memory.openSession('constructor')).rejects.toMatchObject({ reason: 'agent_unknown' });
  });

  it('cannot keep a session after being re-registered to another person', async () => {
    const t = setup();
    await join(t.admin, 'alice');
    const session = await t.memory.openSession('alice-agent');
    await t.admin.registerAgent({ id: 'alice-agent', person: 'mallory', lane: EVERYTHING });
    await expect(session.recall()).rejects.toMatchObject({ reason: 'agent_changed' });
  });
});

describe('deleting', () => {
  it('a channel removes the content of every note that came from it', async () => {
    const t = setup();
    await join(t.admin, 'alice');
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE'] });
    const alice = await t.memory.openSession('alice-agent');
    await alice.write({ content: 'one', sources: [DEAL_MESSAGE] });
    await alice.write({ content: 'two', sources: [{ ...DEAL_ROOM, id: 'another' }] });
    await (await t.memory.openSession('alice-agent')).write({ content: 'unrelated' });

    expect(await t.admin.deleteAudience(DEAL_ROOM)).toEqual({ notesPurged: 2 });
    expect(contents(await t.recall('alice-agent'))).toEqual(['unrelated']);
    // Bringing the channel back does not bring the notes back.
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE'] });
    expect(contents(await t.recall('alice-agent'))).toEqual(['unrelated']);
  });

  it('a message nobody had read yet still blocks it from being attached later', async () => {
    const t = setup();
    await join(t.admin, 'alice');
    await t.admin.syncAudience({ ...DEAL_ROOM, members: ['U-ALICE'] });
    await t.admin.deleteSource(DEAL_MESSAGE);
    await expect((await t.memory.openSession('alice-agent')).noteRead(DEAL_MESSAGE)).rejects.toMatchObject({ reason: 'source_deleted' });
  });

  it('a note is for its owner only, and anyone else is told it does not exist', async () => {
    const t = setup();
    await join(t.admin, 'alice', 'bob');
    const alice = await t.memory.openSession('alice-agent');
    const { id } = await alice.write({ content: 'mine' });
    await t.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.allNotes] });

    const bob = await t.memory.openSession('bob-agent');
    await expect(bob.forget(id)).rejects.toMatchObject({ reason: 'note_not_found' });
    await expect(bob.forget('no-such-note')).rejects.toMatchObject({ reason: 'note_not_found' });
    await alice.forget(id);
    expect(await t.recall('alice-agent')).toEqual([]);
    await expect(alice.forget(id)).rejects.toMatchObject({ reason: 'note_not_found' });
  });
});

describe('the record', () => {
  const failingSinks: Array<[string, AuditSink]> = [
    ['at once', { record(event) { if (event.action === 'note.recall') throw new Error('disk full'); } }],
    ['a moment later', { async record(event) { await Promise.resolve(); if (event.action === 'note.recall') throw new Error('disk full'); } }],
  ];

  it.each(failingSinks)('must be written before anything is returned (the record fails %s)', async (_when, failing) => {
    const t = setup(failing);
    await join(t.admin, 'alice');
    const alice = await t.memory.openSession('alice-agent');
    await alice.write({ content: 'mine' });
    await expect(alice.recall()).rejects.toThrow('disk full');
    expect(alice.labels()).toEqual({ sources: [], origins: [] });
  });

  it('never holds note content or search text', async () => {
    const t = setup();
    await join(t.admin, 'alice');
    const alice = await t.memory.openSession('alice-agent');
    await alice.write({ content: 'the secret ingredient is cardamom' });
    await alice.recall({ query: 'cardamom' });
    expect(JSON.stringify(t.audit.events)).not.toContain('cardamom');
  });
});

describe('inputs', () => {
  it('refuses names that could collide with object internals', async () => {
    const t = setup();
    await expect(t.admin.registerAgent({ id: '__proto__', person: 'alice', lane: EVERYTHING })).rejects.toBeInstanceOf(TypeError);
    await expect(t.admin.registerAgent({ id: 'a', person: '__proto__', lane: EVERYTHING })).rejects.toBeInstanceOf(TypeError);
    await expect(t.admin.syncAudience({ connector: '__proto__', audience: 'x', members: [] })).rejects.toBeInstanceOf(TypeError);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('refuses a second person claiming the same connector account', async () => {
    const t = setup();
    await t.admin.connect({ person: 'alice', connector: 'slack', account: 'U-1' });
    await expect(t.admin.connect({ person: 'mallory', connector: 'slack', account: 'U-1' })).rejects.toThrow('already connected');
  });

  it('refuses a bolo with no scopes, or to oneself', async () => {
    const t = setup();
    await expect(t.admin.grant({ from: 'alice', to: 'bob', scopes: [] })).rejects.toBeInstanceOf(TypeError);
    await expect(t.admin.grant({ from: 'alice', to: '@Alice', scopes: [scope.allNotes] })).rejects.toBeInstanceOf(TypeError);
  });

  it('returns the newest notes first and no more than asked', async () => {
    const t = setup();
    await join(t.admin, 'alice');
    const alice = await t.memory.openSession('alice-agent');
    for (const text of ['first', 'second', 'third']) {
      await alice.write({ content: `note ${text}`, topic: text === 'second' ? 'b' : 'a' });
      t.advance(1000);
    }
    expect(contents(await alice.recall({ limit: 2 }))).toEqual(['note third', 'note second']);
    expect(contents(await alice.recall({ topic: 'a' }))).toEqual(['note third', 'note first']);
    expect(contents(await alice.recall({ query: 'NOTE fir' }))).toEqual(['note first']);
  });
});

describe("spaces: walls inside one person's memory", () => {
  async function twoClients() {
    const t = setup();
    await join(t.admin, 'alice');
    await t.admin.registerAgent({ id: 'alice-codex', person: 'alice', lane: EVERYTHING });
    await t.admin.createSpace({ id: 'acme', owner: 'alice' });
    await t.admin.createSpace({ id: 'beta', owner: 'alice' });
    return t;
  }

  it("shares a note between one person's agents inside a space, and with no other space", async () => {
    const t = await twoClients();
    const inAcme = await t.memory.openSession('alice-agent', { space: 'acme' });
    await inAcme.write({ content: 'Acme deploys on Fridays' });

    const otherAgent = await t.memory.openSession('alice-codex', { space: 'acme' });
    const seen = await otherAgent.recall();
    expect(contents(seen)).toEqual(['Acme deploys on Fridays']);
    expect(seen[0]?.space).toBe('acme');

    expect(await (await t.memory.openSession('alice-agent', { space: 'beta' })).recall()).toEqual([]);
    // Another space is simply out of reach. It is not a refusal worth a line each.
    expect(t.lastRecall()?.detail?.withheld).toEqual([]);
    expect(await (await t.memory.openSession('alice-agent')).recall()).toEqual([]);
  });

  it('keeps a note written outside any space out of every space', async () => {
    const t = await twoClients();
    await (await t.memory.openSession('alice-agent')).write({ content: 'written nowhere in particular' });
    expect(await (await t.memory.openSession('alice-agent', { space: 'acme' })).recall()).toEqual([]);
    expect(contents(await (await t.memory.openSession('alice-agent')).recall())).toEqual(['written nowhere in particular']);
  });

  it('cannot delete a note from another space', async () => {
    const t = await twoClients();
    const { id } = await (await t.memory.openSession('alice-agent', { space: 'acme' })).write({ content: 'stays' });
    const inBeta = await t.memory.openSession('alice-agent', { space: 'beta' });
    await expect(inBeta.forget(id)).rejects.toMatchObject({ reason: 'note_not_found' });
    expect(await t.noteCount()).toBe(1);
  });

  it('opens only in a space that exists and belongs to that person', async () => {
    const t = await twoClients();
    await join(t.admin, 'bob');
    await expect(t.memory.openSession('bob-agent', { space: 'acme' })).rejects.toMatchObject({ reason: 'space_not_yours' });
    await expect(t.memory.openSession('alice-agent', { space: 'nowhere' })).rejects.toMatchObject({ reason: 'space_unknown' });
    expect(t.audit.events.filter(event => event.action === 'session.open' && event.outcome === 'denied').map(event => event.reason))
      .toEqual(['space_not_yours', 'space_unknown']);
    await expect(t.admin.createSpace({ id: 'acme', owner: 'bob' })).rejects.toThrow('another person');
  });

  it('stops a session whose space is gone', async () => {
    const t = await twoClients();
    const session = await t.memory.openSession('alice-agent', { space: 'acme' });
    await session.write({ content: 'before' });
    await t.store.update(state => {
      delete state.spaces.acme;
    });
    await expect(session.recall()).rejects.toMatchObject({ reason: 'space_unknown' });
    await expect(session.write({ content: 'after' })).rejects.toMatchObject({ reason: 'space_unknown' });
    expect(await t.noteCount()).toBe(1);
  });

  it('gives a folder to one space only, by its full path', async () => {
    const t = await twoClients();
    await t.admin.bindFolder({ space: 'acme', folder: '/work/acme' });
    await t.admin.bindFolder({ space: 'acme', folder: '/work/acme' });
    await expect(t.admin.bindFolder({ space: 'beta', folder: '/work/acme' })).rejects.toThrow('already belongs to the space "acme"');
    await expect(t.admin.bindFolder({ space: 'acme', folder: 'acme' })).rejects.toBeInstanceOf(TypeError);
    await expect(t.admin.bindFolder({ space: 'nowhere', folder: '/work/x' })).rejects.toThrow('no space named');
    expect(await t.store.read(state => state.spaces.acme?.folders)).toEqual(['/work/acme']);
    await t.admin.unbindFolder('/work/acme');
    expect(await t.store.read(state => state.spaces.acme?.folders)).toEqual([]);
  });
});

describe('a note that looks like it holds a credential', () => {
  // Built from pieces so that no scanner mistakes these made-up samples for real keys.
  const samples: Array<[string, string]> = [
    ['a private key', '-----BEGIN RSA PRIVATE ' + 'KEY-----'],
    ['an AWS access key', 'AKIA' + 'ABCDEFGHIJKLMNOP'],
    ['a GitHub token', 'gh' + 'p_' + 'a1'.repeat(18)],
    ['an API key', 'sk' + '-proj-' + 'a1B2'.repeat(10)],
    ['an API key', 'sk' + '-ant-api03-' + 'a1B2'.repeat(3) + '-' + 'c3D4'.repeat(8)],
    ['a Slack token', 'xo' + 'xb-' + '1234567890-abcdefghij'],
    ['a Stripe key', 'sk' + '_live_' + 'a1B2'.repeat(6)],
    ['a Google API key', 'AI' + 'za' + 'a1B2c'.repeat(7)],
    ['a signed sign-in token', ['eyJ' + 'a1B2'.repeat(4), 'eyJ' + 'c3D4'.repeat(4), 'e5F6'.repeat(4)].join('.')],
    ['a password inside a web address', 'postgres://app:' + 'hunter2pass' + '@db.internal/main'],
  ];

  it.each(samples)('is refused, and recorded without the secret: %s', async (kind, secret) => {
    const t = setup();
    await join(t.admin, 'alice');
    const alice = await t.memory.openSession('alice-agent');
    await expect(alice.write({ content: `the deploy key is ${secret} for now` })).rejects.toMatchObject({ reason: 'holds_credential', subject: kind });
    expect(await t.noteCount()).toBe(0);
    expect(t.audit.events.at(-1)).toMatchObject({ action: 'note.write', outcome: 'denied', reason: 'holds_credential' });
    expect(JSON.stringify(t.audit.events)).not.toContain(secret);
  });

  it('lets ordinary notes about keys and addresses through', async () => {
    const t = setup();
    await join(t.admin, 'alice');
    const alice = await t.memory.openSession('alice-agent');
    await alice.write({ content: 'The API key lives in the password manager under "deploy". Rotate it with scripts/rotate.sh.' });
    await alice.write({ content: 'Docs: https://example.com/a:b@c and the dev server is http://localhost:3000/' });
    await alice.write({ content: 'We use sk-learn-compatible-estimators-and-pipelines for the ranking task-management job.' });
    expect(await t.noteCount()).toBe(3);
  });
});
