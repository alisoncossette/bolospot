import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  KNOWN_AGENTS, LaneDenied, LocalSessions, NotReady, SetupRefused, applySetup, openHome, planSetup, readState, spaceOfFolder,
  type SetupRequest,
} from '../index.js';

const NO_HOME = '/nonexistent-home-folder';

/** A fresh sandbox: `home` is where memory is kept, `work` holds project folders. */
function sandbox() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bolo-lanes-setup-')));
  const folder = (...parts: string[]) => {
    const made = join(root, 'work', ...parts);
    mkdirSync(made, { recursive: true });
    return made;
  };
  const home = join(root, 'home');
  const plan = async (target: string, extra: Partial<SetupRequest> = {}) => planSetup(await readState(home), { folder: target, userHome: NO_HOME, ...extra });
  const setUp = async (target: string, extra: Partial<SetupRequest> = {}) => {
    const made = await plan(target, extra);
    await applySetup(openHome(home), made);
    return made;
  };
  const sessions = (agent: string, cwd: string) => new LocalSessions({ directory: home, agent, cwd });
  return { root, home, folder, plan, setUp, sessions };
}

describe('setting up a folder', () => {
  it('works out what it would change without creating anything', async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    expect(await t.plan(acme)).toEqual({
      person: 'me', space: 'acme', folder: acme, createSpace: true, bindFolder: true, newAgents: [...KNOWN_AGENTS], existingAgents: [],
    });
    expect(existsSync(t.home)).toBe(false);
  });

  it("adds the person's agents with no connectors and puts the folder in its own space", async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    await t.setUp(acme);
    const state = await readState(t.home);
    expect(Object.keys(state.agents).sort()).toEqual(['claude-code', 'codex', 'cursor']);
    expect(state.agents['claude-code']).toEqual({ id: 'claude-code', person: 'me', lane: { read: true, write: true, connectors: [] } });
    expect(state.spaces.acme).toMatchObject({ id: 'acme', owner: 'me', folders: [acme] });
    expect((await t.plan(acme)).newAgents).toEqual([]);
  });

  it('never merges two folders because they share a name', async () => {
    const t = sandbox();
    const first = t.folder('client-a', 'api');
    const second = t.folder('client-b', 'api');
    await t.setUp(first);

    await expect(t.plan(second)).rejects.toThrow(SetupRefused);
    await expect(t.plan(second)).rejects.toThrow('already exists');

    await t.setUp(second, { space: 'api-b' });
    const state = await readState(t.home);
    expect(spaceOfFolder(state, first)?.space).toBe('api');
    expect(spaceOfFolder(state, second)?.space).toBe('api-b');
  });

  it('lets the person put a second folder in an existing space on purpose', async () => {
    const t = sandbox();
    const api = t.folder('acme-api');
    const web = t.folder('acme-web');
    await t.setUp(api, { space: 'acme' });
    expect(await t.setUp(web, { space: 'acme' })).toMatchObject({ createSpace: false, bindFolder: true });
    expect((await readState(t.home)).spaces.acme?.folders).toEqual([api, web]);
  });

  it('treats a folder inside a set-up folder as the same space, unless it is given its own', async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    const inner = t.folder('acme', 'vendor', 'tool');
    await t.setUp(acme);

    expect(await t.plan(inner)).toMatchObject({ space: 'acme', alreadyThrough: acme, createSpace: false, bindFolder: false });
    await t.setUp(inner, { space: 'tool' });
    const state = await readState(t.home);
    expect(spaceOfFolder(state, join(inner, 'src'))).toEqual({ space: 'tool', owner: 'me', root: inner });
    expect(spaceOfFolder(state, join(acme, 'src'))).toEqual({ space: 'acme', owner: 'me', root: acme });
    expect(spaceOfFolder(state, t.folder('elsewhere'))).toBeUndefined();
  });

  it('refuses to move a folder that is already in a space', async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    await t.setUp(acme);
    await expect(t.plan(acme, { space: 'other' })).rejects.toThrow('belongs to one space');
  });

  it('refuses folders that are too broad to be one space', async () => {
    const t = sandbox();
    const home = t.folder('me');
    await expect(t.plan(home, { userHome: home })).rejects.toThrow('too broad');
    await expect(t.plan(realpathSync('/'))).rejects.toThrow('too broad');
  });

  it('never widens a lane the person narrowed when it is run again', async () => {
    const t = sandbox();
    await t.setUp(t.folder('acme'));
    await openHome(t.home).memory.admin.registerAgent({ id: 'cursor', person: 'me', lane: { read: true, write: false, connectors: [] } });

    const again = await t.setUp(t.folder('beta'), { agents: ['cursor', 'claude-code', 'aider'] });
    expect(again.newAgents).toEqual(['aider']);
    const state = await readState(t.home);
    expect(state.agents.cursor?.lane).toEqual({ read: true, write: false, connectors: [] });
    expect(Object.keys(state.agents).sort()).toEqual(['aider', 'claude-code', 'codex', 'cursor']);
  });

  it("asks who is asking when more than one person's memory is kept here, and keeps their things apart", async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    await t.setUp(acme);
    await openHome(t.home).memory.admin.registerAgent({ id: 'bob-agent', person: 'bob', lane: { read: true, write: true, connectors: [] } });

    await expect(t.plan(t.folder('beta'))).rejects.toThrow('--as');
    await expect(t.plan(acme, { person: 'bob' })).rejects.toThrow('belongs to someone else');
    await expect(t.plan(t.folder('gamma'), { person: 'bob', agents: ['codex'] })).rejects.toThrow('already used by someone else');
    expect(await t.plan(t.folder('beta'), { person: 'bob' })).toMatchObject({ person: 'bob', space: 'beta', newAgents: [], existingAgents: ['bob-agent'] });
  });
});

describe('an agent started on this machine', () => {
  it('has no memory until the person sets it up, and creates nothing by asking', async () => {
    const t = sandbox();
    await expect(t.sessions('claude-code', t.folder('acme')).session()).rejects.toThrow(NotReady);
    await expect(t.sessions('claude-code', t.folder('acme')).session()).rejects.toThrow('do not run it yourself');
    expect(existsSync(t.home)).toBe(false);
  });

  it('has memory in a set-up folder and below it, and nowhere else', async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    await t.setUp(acme);

    expect((await t.sessions('claude-code', t.folder('acme', 'src', 'deep')).session()).space).toBe('acme');

    const outside = t.sessions('claude-code', t.folder('unrelated'));
    await expect(outside.session()).rejects.toThrow('not set up for this folder');
    await expect(outside.session()).rejects.toThrow(NotReady);
    const refusals = readFileSync(join(t.home, 'audit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(event => event.reason === 'folder_not_set_up');
    expect(refusals).toEqual([expect.objectContaining({ action: 'session.open', outcome: 'denied', agent: 'claude-code' })]);
  });

  it('is placed by where the folder really is, not by its name or a link to it', async () => {
    const t = sandbox();
    const acme = t.folder('client', 'acme');
    await t.setUp(acme);

    const link = join(t.root, 'shortcut');
    symlinkSync(acme, link);
    expect((await t.sessions('claude-code', link).session()).space).toBe('acme');

    // Another folder that happens to be called "acme" is not Acme.
    await expect(t.sessions('claude-code', t.folder('downloads', 'acme')).session()).rejects.toThrow('not set up for this folder');
  });

  it("shares notes with the person's other agents in the same space, and with no agent in another", async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    const beta = t.folder('beta');
    await t.setUp(acme);
    await t.setUp(beta);

    await (await t.sessions('claude-code', acme).session()).write({ content: 'Acme ships on Fridays' });
    expect((await (await t.sessions('codex', acme).session()).recall()).map(note => note.content)).toEqual(['Acme ships on Fridays']);
    expect(await (await t.sessions('codex', beta).session()).recall()).toEqual([]);
    expect(await (await t.sessions('claude-code', beta).session()).recall()).toEqual([]);
  });

  it("goes by the folders the agent's app says are open, and refuses a mix of spaces", async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    const beta = t.folder('beta');
    const unrelated = t.folder('unrelated');
    await t.setUp(acme);
    await t.setUp(beta);

    expect((await t.sessions('claude-code', unrelated).session([acme])).space).toBe('acme');
    expect((await t.sessions('claude-code', unrelated).session([acme, join(acme, 'src')])).space).toBe('acme');
    await expect(t.sessions('claude-code', acme).session([acme, beta])).rejects.toThrow('more than one space (acme, beta)');
    await expect(t.sessions('claude-code', acme).session([acme, unrelated])).rejects.toThrow('not set up for this folder');
    // An app that offers no folders falls back to where the agent was started.
    expect((await t.sessions('claude-code', beta).session([])).space).toBe('beta');
  });

  it('stops as soon as its folder is taken out of the space, or moved to another', async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    await t.setUp(acme);
    await t.setUp(t.folder('beta'));
    const sessions = t.sessions('claude-code', acme);
    const first = await sessions.session();
    expect(await sessions.session()).toBe(first);

    const admin = openHome(t.home).memory.admin;
    await admin.unbindFolder(acme);
    await expect(sessions.session()).rejects.toThrow('not set up for this folder');
    await admin.bindFolder({ space: 'beta', folder: acme });
    await expect(sessions.session()).rejects.toThrow('moved to another space');
  });

  it('gets nothing if the person never added that agent', async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    await t.setUp(acme);
    const attempt = t.sessions('stranger', acme).session();
    await expect(attempt).rejects.toBeInstanceOf(LaneDenied);
    await expect(attempt).rejects.toMatchObject({ reason: 'agent_unknown' });
  });
});
