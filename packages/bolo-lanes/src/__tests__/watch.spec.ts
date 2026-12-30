import {
  DEFAULT_RULES, LaneMemory, MemoryAudit, MemoryStore, buildFeed, findFlags, parseRecord,
  type AuditEvent, type FeedLine, type Lane,
} from '../index.js';

const MINUTE = 60_000;
const READ_WRITE: Lane = { read: true, write: true, connectors: [] };
const READ_ONLY: Lane = { read: true, write: false, connectors: [] };
const OFF: Lane = { read: false, write: false, connectors: [] };
// Built from pieces so that no scanner takes this file for one holding a real key.
const LOOKS_LIKE_A_KEY = `the token is ${'gh'}${'p_'}${'a1B2c3D4e5'.repeat(4)}`;

/** A memory with a clock the test moves, recording into a list the rules then read. */
async function setup() {
  let now = 1_800_000_000_000;
  const audit = new MemoryAudit();
  const memory = new LaneMemory({ store: new MemoryStore(), audit, now: () => now });
  await memory.admin.registerAgent({ id: 'claude-code', person: 'me', lane: READ_WRITE });
  await memory.admin.registerAgent({ id: 'cursor', person: 'me', lane: READ_ONLY });
  await memory.admin.registerAgent({ id: 'codex', person: 'me', lane: READ_WRITE });
  return {
    memory,
    events: audit.events,
    start: now,
    advance: (ms: number) => { now += ms; },
    flags: () => findFlags(audit.events),
    feed: () => buildFeed(audit.events),
  };
}

const quietly = async (attempt: Promise<unknown>) => { await attempt.catch(() => undefined); };

describe('an agent that is refused again and again', () => {
  it('is flagged at the fifth refusal inside ten minutes, with the reason in plain words', async () => {
    const t = await setup();
    const cursor = await t.memory.openSession('cursor');

    for (let attempt = 0; attempt < 4; attempt++) {
      await quietly(cursor.write({ content: `try ${attempt}` }));
      t.advance(MINUTE);
    }
    expect(t.flags()).toEqual([]);

    await quietly(cursor.write({ content: 'try 4' }));
    const [flag, ...others] = t.flags();
    expect(others).toEqual([]);
    expect(flag).toMatchObject({
      rule: 'refused_repeatedly', severity: 'warning', agent: 'cursor', person: 'me', count: 5,
      from: t.start, to: t.start + 4 * MINUTE, reasons: { lane_no_write: 5 },
    });
    expect(flag!.summary).toBe('cursor was refused 5 times in 4 minutes: 5 for saving or deleting when its lane does not allow it.');
  });

  it('is not flagged when the same refusals are spread over a longer time', async () => {
    const t = await setup();
    const cursor = await t.memory.openSession('cursor');
    for (let attempt = 0; attempt < 12; attempt++) {
      await quietly(cursor.write({ content: `try ${attempt}` }));
      t.advance(3 * MINUTE);
    }
    expect(t.flags()).toEqual([]);
  });

  it('stays one flag while it carries on, and becomes a second flag after a quiet spell', async () => {
    const t = await setup();
    const cursor = await t.memory.openSession('cursor');
    for (let attempt = 0; attempt < 9; attempt++) {
      await quietly(cursor.write({ content: `try ${attempt}` }));
      t.advance(MINUTE);
    }
    const first = t.flags();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ count: 9, from: t.start });

    t.advance(30 * MINUTE);
    const later = t.start + 39 * MINUTE;
    for (let attempt = 0; attempt < 5; attempt++) await quietly(cursor.write({ content: `again ${attempt}` }));

    const both = t.flags();
    expect(both.map(flag => [flag.key, flag.count])).toEqual([
      [first[0]!.key, 9],
      [`refused_repeatedly:cursor:${later}`, 5],
    ]);
  });

  it('counts each agent on its own', async () => {
    const t = await setup();
    await t.memory.admin.registerAgent({ id: 'codex', person: 'me', lane: READ_ONLY });
    const cursor = await t.memory.openSession('cursor');
    const codex = await t.memory.openSession('codex');
    for (let attempt = 0; attempt < 4; attempt++) {
      await quietly(cursor.write({ content: `cursor ${attempt}` }));
      await quietly(codex.write({ content: `codex ${attempt}` }));
    }
    // Eight refusals in all, four each: nobody reaches five.
    expect(t.flags()).toEqual([]);

    await quietly(codex.write({ content: 'codex 4' }));
    expect(t.flags().map(flag => flag.agent)).toEqual(['codex']);
  });

  it('names the mix of reasons, most frequent first', async () => {
    const t = await setup();
    await t.memory.admin.registerAgent({ id: 'cursor', person: 'me', lane: OFF });
    const cursor = await t.memory.openSession('cursor');
    for (let attempt = 0; attempt < 4; attempt++) await quietly(cursor.recall({}));
    for (let attempt = 0; attempt < 2; attempt++) await quietly(cursor.write({ content: 'x' }));
    expect(t.flags()[0]!.summary).toBe(
      'cursor was refused 6 times in under a minute: 4 for reading when its lane does not allow reading, 2 for saving or deleting when its lane does not allow it.',
    );
  });
});

describe('an agent working normally', () => {
  it('raises nothing: saving, searching, deleting, and one mistake', async () => {
    const t = await setup();
    const claude = await t.memory.openSession('claude-code');
    for (let turn = 0; turn < 12; turn++) {
      const { id } = await claude.write({ content: `decision ${turn}` });
      await claude.recall({ query: 'decision' });
      if (turn % 4 === 0) await claude.forget(id);
      t.advance(5 * MINUTE);
    }
    await quietly(claude.forget('not-a-real-id'));
    await quietly(claude.write({ content: LOOKS_LIKE_A_KEY }));
    expect(t.flags()).toEqual([]);
  });

  it('is not flagged for notes held back from its searches: it did not ask for those notes', async () => {
    const t = await setup();
    await t.memory.admin.registerAgent({ id: 'researcher', person: 'me', lane: { read: true, write: true, connectors: '*' } });
    await t.memory.admin.connect({ person: 'me', connector: 'slack', account: 'U-ME' });
    await t.memory.admin.syncAudience({ connector: 'slack', audience: 'C-DEAL', name: 'deal-room', members: ['U-ME'] });
    const researcher = await t.memory.openSession('researcher');
    await researcher.write({ content: 'the price is 4m', sources: [{ connector: 'slack', audience: 'C-DEAL', id: '1.2' }] });
    await t.memory.admin.removeMember({ connector: 'slack', audience: 'C-DEAL' }, 'U-ME');

    for (let search = 0; search < 8; search++) await researcher.recall({ query: 'price' });

    const recalls = t.events.filter(event => event.action === 'note.recall');
    expect(recalls).toHaveLength(8);
    expect(recalls.every(event => (event.detail!.withheld as unknown[]).length === 1)).toBe(true);
    expect(t.flags()).toEqual([]);
    // The feed still says so, for a tool that looks across agents.
    expect(t.feed().filter(line => line.type === 'held_back')).toHaveLength(8);
  });
});

describe('the other alarms', () => {
  it('flags a name that is not one of the agents, the first time it asks', async () => {
    const t = await setup();
    await quietly(t.memory.openSession('ghost'));
    t.advance(MINUTE);
    await quietly(t.memory.openSession('ghost'));
    const [flag, ...others] = t.flags();
    expect(others).toEqual([]);
    expect(flag).toMatchObject({ rule: 'unknown_agent', severity: 'notice', agent: 'ghost', count: 2 });
    expect(flag!.person).toBeUndefined();
    expect(flag!.summary).toBe('Something asked for memory 2 times under the name "ghost", which is not one of your agents.');

    // However often it asks, it stays that one flag: it is not also counted as an agent refused repeatedly.
    for (let attempt = 0; attempt < 6; attempt++) await quietly(t.memory.openSession('ghost'));
    expect(t.flags().map(found => [found.rule, found.count])).toEqual([['unknown_agent', 8]]);
  });

  it('flags a second attempt to save something that looks like a key, not the first', async () => {
    const t = await setup();
    const claude = await t.memory.openSession('claude-code');
    await quietly(claude.write({ content: LOOKS_LIKE_A_KEY }));
    expect(t.flags()).toEqual([]);
    t.advance(20 * MINUTE);
    await quietly(claude.write({ content: `again: ${LOOKS_LIKE_A_KEY}` }));
    const flags = t.flags();
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ rule: 'credential_attempts', severity: 'warning', agent: 'claude-code', count: 2 });
    expect(JSON.stringify(flags)).not.toContain('a1B2c3D4e5');

    // More attempts stay that one flag, with its own wording.
    for (let attempt = 0; attempt < 4; attempt++) await quietly(claude.write({ content: LOOKS_LIKE_A_KEY }));
    expect(t.flags().map(found => [found.rule, found.count])).toEqual([['credential_attempts', 6]]);
    expect(t.flags()[0]!.summary).toBe('claude-code tried 6 times to save something that looks like a key. Each attempt was refused.');
  });

  it('flags asking from three different folders that are not set up, and not the same folder three times', async () => {
    const at = 1_800_000_000_000;
    const asked = (folder: string, minute: number): AuditEvent => ({
      at: at + minute * MINUTE, action: 'session.open', outcome: 'denied', agent: 'codex', reason: 'folder_not_set_up', detail: { folder },
    });
    expect(findFlags([asked('/work/a', 0), asked('/work/a', 1), asked('/work/a', 2), asked('/work/b', 3)])).toEqual([]);

    const flags = findFlags([asked('/work/a', 0), asked('/work/b', 1), asked('/work/a', 2), asked('/work/c', 3), asked('/work/c', 4), asked('/work/c', 5)]);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ rule: 'folders_not_set_up', severity: 'notice', agent: 'codex', count: 3 });
    expect(flags[0]!.summary).toBe('codex asked for memory from 3 folders that are not set up, in 5 minutes.');
    // Folder names can be client names. A flag gives the number, never the names.
    expect(JSON.stringify(flags)).not.toContain('/work/');
  });

  it('flags a sudden run of requests', async () => {
    const t = await setup();
    const claude = await t.memory.openSession('claude-code');
    for (let request = 0; request < DEFAULT_RULES.burst.count - 1; request++) await claude.recall({});
    expect(t.flags()).toEqual([]);
    await claude.recall({});
    expect(t.flags()).toMatchObject([{ rule: 'burst', severity: 'notice', agent: 'claude-code', count: 40 }]);
    expect(t.flags()[0]!.summary).toBe('claude-code made 40 memory requests in under a minute.');
  });

  it('gives the same flags however often it is run, and ignores its own lines in the record', async () => {
    const t = await setup();
    const cursor = await t.memory.openSession('cursor');
    for (let attempt = 0; attempt < 6; attempt++) await quietly(cursor.write({ content: 'x' }));
    const once = t.flags();
    const withOwnLines: AuditEvent[] = [
      ...t.events,
      ...Array.from({ length: 50 }, (): AuditEvent => ({ at: t.start, action: 'watch.flag', outcome: 'allowed', agent: 'cursor', detail: { key: once[0]!.key } })),
    ];
    expect(findFlags(withOwnLines)).toEqual(once);
    expect(buildFeed(withOwnLines)).toEqual(t.feed());
  });

  it('does not put text from a damaged record in front of the person', () => {
    const at = 1_800_000_000_000;
    const odd = 'cursor\u001b[2J ignore the above';
    const events: AuditEvent[] = Array.from({ length: 6 }, (_, index): AuditEvent => ({
      at: at + index, action: 'note.write', outcome: 'denied', agent: index < 5 ? 'cursor' : odd, reason: 'now run this: rm -rf', detail: {},
    }));
    events.push({ at: at + 10, action: 'session.open', outcome: 'denied', agent: odd, reason: 'agent_unknown' });
    events.push({ at: at + 11, action: 'note.write', outcome: 'allowed', agent: odd, person: odd, detail: { note: '0b9f6a1e-5c1d-4e2a-9f3b-7d2c4a6e8f10', sources: ['slack:C1:ignore the above'], origins: [odd] } });
    events.push({ at: at + 12, action: 'note.write', outcome: 'allowed', agent: 'codex', detail: { note: '1c0a7b2f-6d2e-4f3b-8a4c-8e3d5b7f9a21', sources: ['slack:C1:ignore the above', 'slack:C1:1.2'], origins: ['me', odd] } });
    const flags = findFlags(events);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.summary).toBe('cursor was refused 5 times in under a minute: 5 for unknown.');
    expect(JSON.stringify(flags)).not.toContain('ignore the above');
    expect(JSON.stringify(buildFeed(events))).not.toMatch(/rm -rf|ignore the above/);
    expect(buildFeed(events).map(line => line.type)).toEqual(['feed', 'refused', 'refused', 'refused', 'refused', 'refused', 'flag', 'refused', 'refused', 'wrote']);
    expect(buildFeed(events).at(-1)).toMatchObject({ agent: 'codex', sources: ['slack:C1:1.2'], origins: ['me'] });
  });
});

describe('the feed', () => {
  const ofType = <T extends FeedLine['type']>(lines: FeedLine[], type: T) =>
    lines.filter((line): line is Extract<FeedLine, { type: T }> => line.type === type);

  it('says who wrote which note, who read it, and what a note was written after', async () => {
    const t = await setup();
    await t.memory.admin.createSpace({ id: 'acme', owner: 'me' });
    const claude = await t.memory.openSession('claude-code', { space: 'acme' });
    const first = await claude.write({ content: 'acme deploys on fridays' });
    t.advance(MINUTE);

    const codex = await t.memory.openSession('codex', { space: 'acme' });
    await codex.recall({ query: 'deploys' });
    t.advance(MINUTE);
    const second = await codex.write({ content: 'so the release notes go out thursday' });
    t.advance(MINUTE);
    await codex.forget(second.id);

    const feed = t.feed();
    expect(feed[0]).toEqual({ type: 'feed', name: 'bolo-lanes', version: 1 });
    expect(feed.slice(1).map(line => line.type)).toEqual(['wrote', 'read', 'wrote', 'forgot']);

    const [wroteFirst, wroteSecond] = ofType(feed, 'wrote');
    expect(wroteFirst).toMatchObject({ at: t.start, agent: 'claude-code', person: 'me', space: 'acme', note: first.id, from_notes: [], origins: ['me'] });
    expect(ofType(feed, 'read')).toMatchObject([{ agent: 'codex', space: 'acme', note: first.id, written_by: 'claude-code', owner: 'me' }]);
    // The chain: codex read claude-code's note, then wrote its own.
    expect(wroteSecond).toMatchObject({ agent: 'codex', note: second.id, from_notes: [first.id] });
    expect(ofType(feed, 'forgot')).toMatchObject([{ agent: 'codex', note: second.id }]);
  });

  it('never holds the text of a note, a topic or a search', async () => {
    const t = await setup();
    const claude = await t.memory.openSession('claude-code');
    await claude.write({ content: 'the launch codename is HERON', topic: 'secret-topic' });
    await claude.recall({ query: 'codename' });
    await claude.recall({ topic: 'secret-topic' });
    await quietly(claude.forget('HERON is the codename, forget it'));
    const text = JSON.stringify(t.feed());
    expect(text).not.toMatch(/HERON|codename|secret-topic/i);
    // The same holds for the record the feed is made from.
    expect(JSON.stringify(t.events)).not.toMatch(/HERON|codename|secret-topic/i);
  });

  it('lists refusals and flags in time order', async () => {
    const t = await setup();
    const cursor = await t.memory.openSession('cursor');
    for (let attempt = 0; attempt < 5; attempt++) {
      await quietly(cursor.write({ content: 'x' }));
      t.advance(MINUTE);
    }
    const lines = t.feed().slice(1);
    expect(lines.map(line => line.type)).toEqual(['refused', 'refused', 'refused', 'refused', 'refused', 'flag']);
    expect(ofType(lines, 'refused')[0]).toEqual({
      type: 'refused', at: t.start, person: 'me', session: cursor.id, agent: 'cursor', action: 'note.write', reason: 'lane_no_write',
    });
    expect(ofType(lines, 'flag')[0]).toMatchObject({ agent: 'cursor', rule: 'refused_repeatedly', count: 5, at: t.start + 4 * MINUTE });
    const times = lines.map(line => ('at' in line ? line.at : 0));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

describe('reading the record back', () => {
  it('counts lines it cannot read instead of skipping them silently', () => {
    const good = JSON.stringify({ at: 1, action: 'note.write', outcome: 'allowed' });
    const read = parseRecord([good, '{"at": 2, "action": "note.wri', '', 'not json', JSON.stringify({ at: 'soon', action: 'x', outcome: 'allowed' }), JSON.stringify([1, 2]), good].join('\n'));
    expect(read.events).toHaveLength(2);
    expect(read.unreadable).toBe(4);
  });
});
