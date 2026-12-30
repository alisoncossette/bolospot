import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { main, type CliIo } from '../cli.js';
import { LocalSessions, VERSION, readState } from '../index.js';

const SELF = ['/usr/bin/node', '/opt/bolo lanes/bin.js'];

function sandbox() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bolo-lanes-cli-')));
  const home = join(root, 'home');
  const folder = (...parts: string[]) => {
    const made = join(root, 'work', ...parts);
    mkdirSync(made, { recursive: true });
    return made;
  };
  /** Run the command as if typed in `cwd`. `answer` is what the person says at the prompt; leave it out for nobody at the keyboard. */
  const run = async (cwd: string, argv: string[], answer?: boolean, now?: number) => {
    const out: string[] = [];
    const err: string[] = [];
    const asked: string[] = [];
    const io: CliIo = {
      out: text => void out.push(text),
      err: text => void err.push(text),
      cwd,
      env: { BOLO_LANES_HOME: home },
      self: SELF,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      ...(answer === undefined ? {} : { confirm: async (question: string) => { asked.push(question); return answer; } }),
      ...(now === undefined ? {} : { now: () => now }),
    };
    const code = await main(argv, io);
    return { code, out: out.join('\n'), err: err.join('\n'), asked, io };
  };
  return { root, home, folder, run };
}

describe('bolo-lanes init', () => {
  it('shows what it would change and changes nothing until told to', async () => {
    const t = sandbox();
    const acme = t.folder('acme');

    const unattended = await t.run(acme, ['init']);
    expect(unattended.code).toBe(1);
    expect(unattended.out).toContain('Nothing has been changed yet');
    expect(unattended.out).toContain(`create  ${t.home}`);
    expect(unattended.out).toContain('the agents claude-code, codex, cursor for "me"');
    expect(unattended.out).toContain('create  the space "acme"');
    expect(unattended.out).toContain(`put     ${acme} in the space "acme"`);
    expect(unattended.out).toContain(`It will not change any file in ${acme}`);
    expect(unattended.out).toContain('Run this again with --yes');

    const declined = await t.run(acme, ['init'], false);
    expect(declined.asked).toEqual(['Go ahead? [y/N] ']);
    expect(declined.code).toBe(1);
    expect(declined.out).toContain('Nothing was changed.');

    expect(existsSync(t.home)).toBe(false);
  });

  it('sets the folder up on a yes, privately, and shows how to connect each agent', async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    const done = await t.run(acme, ['init'], true);
    expect(done.code).toBe(0);
    expect(done.out).toContain(`Done. ${acme} is in the space "acme".`);

    expect(done.out).toContain("claude mcp add --scope user lanes -- /usr/bin/node '/opt/bolo lanes/bin.js' mcp --agent claude-code");
    expect(done.out).toContain("codex mcp add lanes -- /usr/bin/node '/opt/bolo lanes/bin.js' mcp --agent codex");
    const cursorLine = done.out.split('\n').map(line => line.trim()).find(line => line.startsWith('{"mcpServers"'));
    expect(JSON.parse(cursorLine!)).toEqual({ mcpServers: { lanes: { command: '/usr/bin/node', args: ['/opt/bolo lanes/bin.js', 'mcp', '--agent', 'cursor'] } } });

    if (process.platform !== 'win32') {
      expect(statSync(t.home).mode & 0o777).toBe(0o700);
      expect(statSync(join(t.home, 'state.json')).mode & 0o777).toBe(0o600);
    }
    // Nothing was written into the project folder itself.
    expect(readFileSync(join(t.home, 'state.json'), 'utf8')).toContain(acme);
    expect((await readState(t.home)).spaces.acme?.folders).toEqual([acme]);

    const again = await t.run(acme, ['init', '--yes']);
    expect(again.code).toBe(0);
    expect(again.out).toBe('Nothing to change: this folder is already in the space "acme".');
  });

  it('refuses a name clash instead of merging two folders, and takes the names the person gives', async () => {
    const t = sandbox();
    await t.run(t.folder('client-a', 'api'), ['init', '--yes']);
    const clash = await t.run(t.folder('client-b', 'api'), ['init', '--yes']);
    expect(clash.code).toBe(1);
    expect(clash.err).toContain('A space named "api" already exists');

    const named = await t.run(t.folder('client-b', 'api'), ['init', '--yes', '--space', 'api-b', '--agents', 'aider']);
    expect(named.code).toBe(0);
    expect(named.out).toContain('the agent aider for "me"');
    expect(named.out).toContain('aider: add a local tool server that runs');
    const state = await readState(t.home);
    expect(Object.keys(state.spaces).sort()).toEqual(['api', 'api-b']);
    expect(state.agents.aider?.person).toBe('me');
  });
});

describe('bolo-lanes status, connect and lane', () => {
  it('says where things are kept and whether this folder has memory', async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    const before = await t.run(acme, ['status']);
    expect(before.out).toContain('Memory is not set up yet');
    expect(existsSync(t.home)).toBe(false);

    await t.run(acme, ['init', '--yes']);
    await (await new LocalSessions({ directory: t.home, agent: 'codex', cwd: acme }).session()).write({ content: 'one note' });
    await new LocalSessions({ directory: t.home, agent: 'codex', cwd: t.folder('other') }).session().catch(() => undefined);

    const inside = await t.run(acme, ['status']);
    expect(inside.code).toBe(0);
    expect(inside.out).toContain(`Kept in  ${t.home}`);
    expect(inside.out).toMatch(/claude-code\s+may read and save notes {2}\(for "me"\)/);
    expect(inside.out).toMatch(/acme\s+1 note\b/);
    expect(inside.out).toContain(acme);
    expect(inside.out).toContain('This folder is in the space "acme".');
    expect(inside.out).toMatch(/Record {3}\d+ lines, 1 refused/);

    const outside = await t.run(t.folder('other'), ['status']);
    expect(outside.out).toContain('This folder is not in any space, so agents have no memory here.');

    const connect = await t.run(acme, ['connect']);
    expect(connect.out).toContain('claude mcp add --scope user lanes --');
  });

  it("narrows one agent's lane, and the agent is held to it at once", async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    await t.run(acme, ['init', '--yes']);
    const cursor = await new LocalSessions({ directory: t.home, agent: 'cursor', cwd: acme }).session();
    await cursor.write({ content: 'written while allowed' });

    const narrowed = await t.run(acme, ['lane', 'cursor', 'read-only']);
    expect(narrowed.code).toBe(0);
    expect(narrowed.out).toBe('cursor now may read notes but not save them. This applies from its next request.');
    await expect(cursor.write({ content: 'no longer allowed' })).rejects.toMatchObject({ reason: 'lane_no_write' });
    expect((await cursor.recall()).map(note => note.content)).toEqual(['written while allowed']);

    await t.run(acme, ['lane', 'cursor', 'off']);
    await expect(cursor.recall()).rejects.toMatchObject({ reason: 'lane_no_read' });
    expect((await readState(t.home)).agents['claude-code']?.lane).toEqual({ read: true, write: true, connectors: [] });

    expect((await t.run(acme, ['lane', 'nobody', 'off'])).code).toBe(2);
    expect((await t.run(acme, ['lane', 'cursor', 'everything'])).code).toBe(2);
  });
});

describe('bolo-lanes watch', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const recordLines = (home: string) => readFileSync(join(home, 'audit.jsonl'), 'utf8').split('\n').filter(Boolean);

  /** A set-up folder where cursor, held to reading, has tried six times to save. */
  async function withAStubbornAgent() {
    const t = sandbox();
    const acme = t.folder('acme');
    await t.run(acme, ['init', '--yes']);
    await t.run(acme, ['lane', 'cursor', 'read-only']);
    const cursor = await new LocalSessions({ directory: t.home, agent: 'cursor', cwd: acme }).session();
    for (let attempt = 0; attempt < 6; attempt++) await cursor.write({ content: `the launch is on the ${attempt}th` }).catch(() => undefined);
    return { ...t, acme, cursor };
  }

  it('says so when there is nothing to see, and creates nothing', async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    const before = await t.run(acme, ['watch']);
    expect(before.code).toBe(0);
    expect(before.out).toContain('Memory is not set up yet');
    expect(existsSync(t.home)).toBe(false);

    await t.run(acme, ['init', '--yes']);
    await (await new LocalSessions({ directory: t.home, agent: 'codex', cwd: acme }).session()).write({ content: 'one note' });
    const lines = recordLines(t.home).length;
    const quiet = await t.run(acme, ['watch']);
    expect(quiet.code).toBe(0);
    expect(quiet.out).toContain(`No flags in the last 7 days. ${lines} lines of the record looked at.`);
    expect(quiet.out).toContain('This sees only what went through memory.');
    expect(recordLines(t.home)).toHaveLength(lines);
  });

  it('shows an agent that keeps being refused, notes it in the record once, and stops nothing', async () => {
    const t = await withAStubbornAgent();
    const first = await t.run(t.acme, ['watch']);
    expect(first.code).toBe(0);
    expect(first.out).toContain('1 flag in the last 7 days. Nothing was stopped: these are for you to look at.');
    expect(first.out).toMatch(/ {2}warning {2}cursor was refused 6 times in under a minute: 6 for saving or deleting when its lane does not allow it\. {2}\(new\)\n {11}\d{4}-\d\d-\d\d \d\d:\d\d/);
    expect(first.out).toContain('To stop an agent using memory:  bolo-lanes lane cursor off');
    expect(first.out).not.toContain('the launch is on');

    const second = await t.run(t.acme, ['watch']);
    expect(second.out).toContain('cursor was refused 6 times');
    expect(second.out).not.toContain('(new)');

    const noted = recordLines(t.home).map(line => JSON.parse(line)).filter(event => event.action === 'watch.flag');
    expect(noted).toHaveLength(1);
    expect(noted[0]).toMatchObject({ outcome: 'allowed', agent: 'cursor', person: 'me', detail: { rule: 'refused_repeatedly', severity: 'warning', count: 6 } });

    // Alert only: the agent's lane is untouched and it can still read.
    expect((await readState(t.home)).agents.cursor?.lane).toEqual({ read: true, write: false, connectors: [] });
    await expect(t.cursor.recall()).resolves.toEqual([]);

    const status = await t.run(t.acme, ['status']);
    expect(status.out).toContain('Watch    1 flag (see `bolo-lanes watch`) in the last 7 days');
  });

  it('looks back only as far as asked', async () => {
    const t = await withAStubbornAgent();
    const later = Date.now() + 30 * DAY;
    const lines = recordLines(t.home).length;

    const defaultWindow = await t.run(t.acme, ['watch'], undefined, later);
    expect(defaultWindow.out).toContain('No flags in the last 7 days.');
    // A flag is noted in the record when first seen, even if it is older than the days shown.
    expect(recordLines(t.home)).toHaveLength(lines + 1);
    expect((await t.run(t.acme, ['status'], undefined, later)).out).toContain('Watch    no flags in the last 7 days');

    const wide = await t.run(t.acme, ['watch', '--days', '60'], undefined, later);
    expect(wide.out).toContain('1 flag in the last 60 days.');
    expect((await t.run(t.acme, ['watch', '--days', '1'], undefined, later)).out).toContain('No flags in the last 1 day.');

    for (const bad of ['0', 'x', '-3', '1.5', '']) {
      const refused = await t.run(t.acme, ['watch', '--days', bad]);
      expect(refused.code).toBe(2);
    }
  });

  it('says when part of the record cannot be read', async () => {
    const t = await withAStubbornAgent();
    appendFileSync(join(t.home, 'audit.jsonl'), '{"at": 12, "action": "note.wri\nnot a record line\n');
    const result = await t.run(t.acme, ['watch']);
    expect(result.out).toContain('1 flag in the last 7 days.');
    expect(result.out).toContain('2 lines of the record could not be read. The record may have been damaged or changed by hand.');
  });
});

describe('bolo-lanes feed', () => {
  it('prints who read and wrote what, one JSON line each, without the text of any note', async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    expect((await t.run(acme, ['feed'])).code).toBe(2);
    expect(existsSync(t.home)).toBe(false);

    await t.run(acme, ['init', '--yes']);
    const claude = await new LocalSessions({ directory: t.home, agent: 'claude-code', cwd: acme }).session();
    const { id } = await claude.write({ content: 'acme deploys on fridays' });
    const codex = await new LocalSessions({ directory: t.home, agent: 'codex', cwd: acme }).session();
    await codex.recall({ query: 'deploys' });
    await codex.write({ content: 'release notes go out thursday' });

    const printed = await t.run(acme, ['feed']);
    expect(printed.code).toBe(0);
    const lines = printed.out.split('\n').map(line => JSON.parse(line));
    expect(lines[0]).toEqual({ type: 'feed', name: 'bolo-lanes', version: 1 });
    expect(lines.slice(1).map(line => [line.type, line.agent, line.space])).toEqual([
      ['wrote', 'claude-code', 'acme'], ['read', 'codex', 'acme'], ['wrote', 'codex', 'acme'],
    ]);
    expect(lines[2]).toMatchObject({ note: id, written_by: 'claude-code' });
    expect(lines[3]).toMatchObject({ from_notes: [id] });
    expect(printed.out).not.toMatch(/fridays|thursday|deploys/);

    const saved = await t.run(acme, ['feed', '--out', 'lanes-feed.jsonl']);
    const file = join(acme, 'lanes-feed.jsonl');
    expect(saved.out).toContain(`Wrote 4 lines to ${file}.`);
    expect(saved.out).toContain('It never holds the text of a note.');
    expect(readFileSync(file, 'utf8')).toBe(`${printed.out}\n`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe('bolo-lanes mcp', () => {
  it('serves the memory tools to the agent it was started for', async () => {
    const t = sandbox();
    const acme = t.folder('acme');
    await t.run(acme, ['init', '--yes']);

    const out: string[] = [];
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const chunks: Buffer[] = [];
    stdout.on('data', chunk => chunks.push(chunk as Buffer));
    const io: CliIo = { out: text => void out.push(text), err: text => void out.push(text), cwd: acme, env: { BOLO_LANES_HOME: t.home }, self: SELF, stdin, stdout };
    const running = main(['mcp', '--agent', 'claude-code'], io);
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } })}\n`);
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_write', arguments: { content: 'from the agent' } } })}\n`);
    stdin.end();
    expect(await running).toBe(0);

    const replies = Buffer.concat(chunks).toString('utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(replies[0].result.serverInfo).toEqual({ name: 'bolo-lanes', version: VERSION });
    expect(replies[1].result.content[0].text).toMatch(/^Saved as note .+ in the space "acme"\.$/);
    // Only protocol messages go to the agent; nothing was printed for a person.
    expect(out).toEqual([]);
    const notes = Object.values((await readState(t.home)).notes);
    expect(notes).toEqual([expect.objectContaining({ content: 'from the agent', agent: 'claude-code', owner: 'me', space: 'acme' })]);
  });

  it('needs to be told which agent it serves', async () => {
    const t = sandbox();
    const missing = await t.run(t.folder('acme'), ['mcp']);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain('--agent');
  });
});

describe('bolo-lanes', () => {
  it('explains itself and turns away what it does not know', async () => {
    const t = sandbox();
    const here = t.folder('acme');
    expect((await t.run(here, [])).out).toContain('bolo-lanes init');
    expect((await t.run(here, ['--version'])).out).toBe(VERSION);
    expect((await t.run(here, ['explode'])).code).toBe(2);
    expect((await t.run(here, ['init', '--force'])).code).toBe(2);
    expect((await t.run(here, ['init', '--space'])).code).toBe(2);
    expect((await t.run(here, ['init', '--yes', '--space', 'Not A Name!'])).code).toBe(1);
    expect(existsSync(t.home)).toBe(false);
  });

  it('carries the same version as the package, and is installed as a command', () => {
    const packageDirectory = fileURLToPath(new URL('../..', import.meta.url));
    const manifest = JSON.parse(readFileSync(join(packageDirectory, 'package.json'), 'utf8'));
    expect(manifest.version).toBe(VERSION);
    expect(manifest.bin).toEqual({ 'bolo-lanes': './dist/bin.js' });
    expect(readFileSync(join(packageDirectory, 'src', 'bin.ts'), 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
  });
});
