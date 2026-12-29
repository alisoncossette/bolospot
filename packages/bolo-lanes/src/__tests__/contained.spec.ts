import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileStore, openLocalLaneMemory, scope, type Lane } from '../index.js';

const EVERYTHING: Lane = { read: true, write: true, connectors: '*' };
const SOURCE_DIRECTORY = fileURLToPath(new URL('..', import.meta.url));
const PACKAGE_DIRECTORY = fileURLToPath(new URL('../..', import.meta.url));
const posix = process.platform === 'win32' ? it.skip : it;

const freshDirectory = () => mkdtempSync(join(tmpdir(), 'bolo-lanes-'));
const modeOf = (file: string) => statSync(file).mode & 0o777;

describe('running with no outside service', () => {
  it('keeps notes, bolos and the record in one folder and finds them again in a new process', async () => {
    const directory = join(freshDirectory(), 'lanes');
    const first = openLocalLaneMemory(directory);
    await first.admin.registerAgent({ id: 'alice-agent', person: 'alice', lane: EVERYTHING });
    await first.admin.registerAgent({ id: 'bob-agent', person: 'bob', lane: EVERYTHING });
    await (await first.openSession('alice-agent')).write({ content: 'kept on disk' });
    await first.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.ownNotes] });

    const second = openLocalLaneMemory(directory);
    const seen = await (await second.openSession('bob-agent')).recall();
    expect(seen.map(note => note.content)).toEqual(['kept on disk']);

    const record = readFileSync(join(directory, 'audit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(record.some(event => event.action === 'note.recall' && event.person === 'bob')).toBe(true);
    expect(readdirSync(directory).sort()).toEqual(['audit.jsonl', 'state.json']);
  });

  posix('creates files only their owner can open', async () => {
    const directory = join(freshDirectory(), 'lanes');
    const memory = openLocalLaneMemory(directory);
    await memory.admin.registerAgent({ id: 'alice-agent', person: 'alice', lane: EVERYTHING });
    expect(modeOf(directory)).toBe(0o700);
    expect(modeOf(join(directory, 'state.json'))).toBe(0o600);
    expect(modeOf(join(directory, 'audit.jsonl'))).toBe(0o600);
  });

  posix('refuses a store that other users of the machine can open', async () => {
    const directory = join(freshDirectory(), 'lanes');
    const memory = openLocalLaneMemory(directory);
    await memory.admin.registerAgent({ id: 'alice-agent', person: 'alice', lane: EVERYTHING });
    chmodSync(join(directory, 'state.json'), 0o644);
    await expect(memory.openSession('alice-agent')).rejects.toThrow('other users of this machine');
  });

  it('refuses a store it cannot read, instead of starting empty', async () => {
    const file = join(freshDirectory(), 'state.json');
    writeFileSync(file, '{"version":2}', { mode: 0o600 });
    await expect(new FileStore(file).read(state => state)).rejects.toThrow('not a lane store');
    writeFileSync(file, 'not json', { mode: 0o600 });
    await expect(new FileStore(file).read(state => state)).rejects.toThrow();
  });

  it('still reads a store written before spaces existed', async () => {
    const file = join(freshDirectory(), 'state.json');
    writeFileSync(file, JSON.stringify({ version: 1, agents: {}, connections: {}, audiences: {}, sources: {}, notes: {}, grants: {} }), { mode: 0o600 });
    expect(await new FileStore(file).read(state => state.spaces)).toEqual({});
    writeFileSync(file, JSON.stringify({ version: 1, agents: {}, connections: {}, audiences: {}, sources: {}, notes: {}, grants: {}, spaces: [] }), { mode: 0o600 });
    await expect(new FileStore(file).read(state => state)).rejects.toThrow('not a lane store');
  });

  it('keeps nothing from a change that was refused half-way, and leaves no lock behind', async () => {
    const file = join(freshDirectory(), 'state.json');
    const store = new FileStore(file);
    await store.update(state => {
      state.agents.kept = { id: 'kept', person: 'alice', lane: EVERYTHING };
    });
    await expect(store.update(state => {
      state.agents.dropped = { id: 'dropped', person: 'alice', lane: EVERYTHING };
      throw new Error('refused');
    })).rejects.toThrow('refused');
    expect(await store.read(state => Object.keys(state.agents))).toEqual(['kept']);
    expect(existsSync(`${file}.lock`)).toBe(false);
    expect(readdirSync(join(file, '..'))).toEqual(['state.json']);
  });
});

describe('the package itself', () => {
  const sourceFiles = readdirSync(SOURCE_DIRECTORY).filter(name => name.endsWith('.ts'));

  it('opens no network connection and starts no program, outside the one optional Bolospot file', () => {
    const forbidden = [
      /\bfetch\b/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bEventSource\b/,
      /['"](?:node:)?(?:http|https|http2|net|tls|dgram|dns|child_process|worker_threads|cluster)['"]/,
      /\bimport\s*\(/, /\brequire\s*\(/, /\beval\s*\(/, /\bnew\s+Function\b/,
    ];
    expect(sourceFiles).toContain('bolospot.ts');
    for (const name of sourceFiles.filter(file => file !== 'bolospot.ts')) {
      const text = readFileSync(join(SOURCE_DIRECTORY, name), 'utf8');
      for (const pattern of forbidden) {
        expect({ file: name, pattern: String(pattern), found: pattern.test(text) }).toEqual({ file: name, pattern: String(pattern), found: false });
      }
    }
  });

  it('does not load the Bolospot file unless asked to', () => {
    for (const name of sourceFiles.filter(file => file !== 'bolospot.ts')) {
      expect(readFileSync(join(SOURCE_DIRECTORY, name), 'utf8')).not.toMatch(/from\s+['"]\.\/bolospot/);
    }
  });

  it('depends on no other package at run time', () => {
    const manifest = JSON.parse(readFileSync(join(PACKAGE_DIRECTORY, 'package.json'), 'utf8'));
    expect(manifest.dependencies ?? {}).toEqual({});
    expect(manifest.peerDependencies ?? {}).toEqual({});
    expect(manifest.scripts.postinstall).toBeUndefined();
    expect(manifest.scripts.install).toBeUndefined();
  });
});
