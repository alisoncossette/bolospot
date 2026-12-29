import { checkRead, scope, type Audience, type Connection, type Facts, type Lane, type Note, type Source } from '../index.js';

const NOW = 1_700_000_000_000;
const EVERYTHING: Lane = { read: true, write: true, connectors: '*' };
const AUDIENCE_KEY = 'slack:C-DEAL';
const SOURCE_KEY = 'slack:C-DEAL:1';

function world(changes: { source?: Partial<Source> | null; audience?: Partial<Audience> | null; connection?: Partial<Connection> | null } = {}): Facts {
  const source: Source | undefined = changes.source === null ? undefined : {
    key: SOURCE_KEY, connector: 'slack', audience: 'C-DEAL', audienceKey: AUDIENCE_KEY, externalId: '1', createdAt: NOW, ...changes.source,
  };
  const audience: Audience | undefined = changes.audience === null ? undefined : {
    key: AUDIENCE_KEY, connector: 'slack', externalId: 'C-DEAL', members: ['U-BOB'], syncedAt: NOW, ...changes.audience,
  };
  const connection: Connection | undefined = changes.connection === null ? undefined : {
    person: 'bob', connector: 'slack', account: 'U-BOB', connectedAt: NOW, ...changes.connection,
  };
  return {
    now: NOW,
    maxAudienceAgeMs: 60_000,
    source: key => (key === SOURCE_KEY ? source : undefined),
    audience: key => (key === AUDIENCE_KEY ? audience : undefined),
    connection: (person, connector) => (person === 'bob' && connector === 'slack' ? connection : undefined),
  };
}

const note = (changes: Partial<Note> = {}): Note => ({
  id: 'n1', owner: 'alice', agent: 'alice-agent', content: 'floor is 40k', origins: ['alice'], sources: [SOURCE_KEY], createdAt: NOW, ...changes,
});

const bob = { person: 'bob', lane: EVERYTHING };
type Bolos = ReadonlyMap<string, readonly string[]>;
const fromAlice: Bolos = new Map([['alice', [scope.allNotes]]]);
const reasonFor = (facts: Facts, n: Note = note(), bolos: Bolos = fromAlice) => checkRead(bob, n, bolos, facts).reason;

describe('reading a note', () => {
  it('is allowed when every condition holds', () => {
    expect(checkRead(bob, note(), fromAlice, world())).toEqual({ allowed: true });
  });

  it('is refused from any space but the one the note was written in', () => {
    const inAcme = note({ space: 'acme' });
    expect(checkRead({ ...bob, space: 'acme' }, inAcme, fromAlice, world())).toEqual({ allowed: true });
    expect(checkRead({ ...bob, space: 'beta' }, inAcme, fromAlice, world())).toEqual({ allowed: false, reason: 'outside_space', subject: 'n1' });
    expect(checkRead(bob, inAcme, fromAlice, world()).reason).toBe('outside_space');
    expect(checkRead({ ...bob, space: 'acme' }, note(), fromAlice, world()).reason).toBe('outside_space');
  });

  // Each of these is a second line of defence: the engine removes such notes, and the rule refuses them anyway.
  it('is refused when a source is gone, even if the note itself was left behind', () => {
    expect(reasonFor(world({ source: { deletedAt: NOW } }))).toBe('source_deleted');
    expect(reasonFor(world({ source: null }))).toBe('source_unknown');
  });

  it('is refused when the audience is gone, unknown, stale, or does not list the reader', () => {
    expect(reasonFor(world({ audience: { deletedAt: NOW } }))).toBe('audience_deleted');
    expect(reasonFor(world({ audience: null }))).toBe('audience_unknown');
    expect(reasonFor(world({ audience: { syncedAt: NOW - 60_001 } }))).toBe('audience_stale');
    expect(reasonFor(world({ audience: { syncedAt: Number.NaN } }))).toBe('audience_stale');
    expect(reasonFor(world({ audience: { members: ['U-ALICE'] } }))).toBe('not_in_audience');
  });

  it('is refused when the reader has no live connected account', () => {
    expect(reasonFor(world({ connection: null }))).toBe('connection_missing');
    expect(reasonFor(world({ connection: { revokedAt: NOW } }))).toBe('connection_missing');
  });

  it('is refused when the note is deleted or the lane has no read', () => {
    expect(reasonFor(world(), note({ deletedAt: NOW }))).toBe('note_deleted');
    expect(checkRead({ person: 'bob', lane: { ...EVERYTHING, read: false } }, note(), fromAlice, world()).reason).toBe('lane_no_read');
    expect(checkRead({ person: 'bob', lane: { ...EVERYTHING, connectors: ['gmail'] } }, note(), fromAlice, world()).reason).toBe('lane_excludes_connector');
  });

  it('needs a bolo from every person whose memory fed the note, the owner always among them', () => {
    expect(reasonFor(world(), note(), new Map())).toBe('no_grant_from_origin');
    // A stored record that left its owner out of `origins` is still held to the owner.
    expect(reasonFor(world(), note({ origins: [] }), new Map())).toBe('no_grant_from_origin');
    expect(reasonFor(world(), note({ origins: ['alice', 'carol'] }))).toBe('no_grant_from_origin');
    expect(reasonFor(world(), note(), new Map([['alice', [scope.ownNotes]]]))).toBe('grant_does_not_cover');
    expect(reasonFor(world({ source: null }), note(), new Map([['alice', [scope.connector('slack')]]]))).toBe('grant_does_not_cover');
  });
});
