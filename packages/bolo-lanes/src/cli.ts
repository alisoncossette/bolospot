/**
 * The `bolo-lanes` command: set memory up for a folder, see what is set up,
 * narrow an agent's lane, serve an agent its memory tools, and show which
 * agents acted out of line.
 *
 * Setup always shows what it would change first and changes nothing until the
 * person says yes. It never edits a project's files or an agent's settings.
 */
import { chmodSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildFeed } from './feed.js';
import { agentId, own } from './ids.js';
import { serveStdio } from './mcp.js';
import { readRecord } from './record.js';
import {
  KNOWN_AGENTS, LocalSessions, SetupRefused, applySetup, connectSteps, defaultHome, isSetUp, nothingToDo, openHome, planSetup, readState,
  spaceOfFolder, type SetupPlan,
} from './setup.js';
import type { Lane, LaneState } from './types.js';
import { VERSION } from './version.js';
import { findFlags, type Flag } from './watch.js';

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  /** How this program was started, for the lines that connect an agent to it. */
  self: readonly string[];
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  /** Ask the person a yes-or-no question. Absent when nobody is at the keyboard. */
  confirm?: (question: string) => Promise<boolean>;
  /** The time now, in milliseconds. Only tests set it. */
  now?: () => number;
}

const DEFAULT_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

const HELP = `bolo-lanes ${VERSION}: memory for your AI agents that keeps each one in its lane

  bolo-lanes init      Set up memory for the folder you are in. Shows what it will change first.
      --space <name>   Name the space, or join an existing one. Default: the folder's name.
      --agents <a,b>   Agents to add. Default the first time: ${KNOWN_AGENTS.join(', ')}.
      --as <name>      Who you are. Default: me.
      --yes            Go ahead without asking.
  bolo-lanes status    Show what is set up and where it is kept.
  bolo-lanes connect   Show again how to connect each agent.
  bolo-lanes lane <agent> <read-write|read-only|off>
                       Change what one agent may do.
  bolo-lanes watch     Show agents that acted out of line: refused again and again, unknown names,
                       sudden bursts. It only tells you. It stops nothing.
      --days <n>       How far back to look. Default: ${DEFAULT_DAYS}.
  bolo-lanes feed      Print who read and wrote what, one line each, for a tool that looks for
                       patterns across agents. It never holds the text of a note.
      --out <file>     Write it to a file only you can open, instead of printing it.
  bolo-lanes mcp --agent <name>
                       Serve one agent its memory tools. Agents start this themselves.

  --home <folder>      Keep memory somewhere other than ~/.bolo-lanes (or set BOLO_LANES_HOME).

Everything stays on this machine. Nothing is sent anywhere.`;

const WITH_VALUE = new Set(['--space', '--agents', '--as', '--agent', '--home', '--days', '--out']);
const SWITCHES = new Set(['--yes', '-y', '--help', '-h', '--version']);

class Usage extends Error {}

function parse(argv: readonly string[]): { words: string[]; flags: Map<string, string> } {
  const words: string[] = [];
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index++) {
    const word = argv[index]!;
    if (WITH_VALUE.has(word)) {
      const value = argv[++index];
      if (value === undefined || value.startsWith('--')) throw new Usage(`${word} needs a value.`);
      flags.set(word, value);
    } else if (SWITCHES.has(word)) {
      flags.set(word === '-y' ? '--yes' : word === '-h' ? '--help' : word, 'yes');
    } else if (word.startsWith('-')) {
      throw new Usage(`Unknown option ${word}.`);
    } else {
      words.push(word);
    }
  }
  return { words, flags };
}

function laneInWords(lane: Lane): string {
  if (lane.read && lane.write) return 'may read and save notes';
  if (lane.read) return 'may read notes but not save them';
  if (lane.write) return 'may save notes but not read them';
  return 'may not use memory';
}

function describePlan(plan: SetupPlan, directory: string): string[] {
  const steps: string[] = [];
  if (!isSetUp(directory)) steps.push(`create  ${directory}  (a folder only you can open, holding the notes, the settings and the record)`);
  if (plan.newAgents.length > 0) steps.push(`add     ${plan.newAgents.length === 1 ? 'the agent' : 'the agents'} ${plan.newAgents.join(', ')} for "${plan.person}"; each may read and save notes`);
  if (plan.createSpace) steps.push(`create  the space "${plan.space}"`);
  if (plan.bindFolder) steps.push(`put     ${plan.folder} in the space "${plan.space}"`);
  return steps;
}

function connectText(self: readonly string[], agents: readonly string[]): string[] {
  const lines = ['Connect each agent once. After that it has memory in every folder you set up, and none anywhere else.', ''];
  for (const agent of agents) {
    const steps = connectSteps(self, agent);
    lines.push(`  ${steps.title}`, ...steps.lines.map(line => `    ${line}`), '');
  }
  return lines;
}

async function init(flags: Map<string, string>, io: CliIo, directory: string): Promise<number> {
  const folder = realpathSync(io.cwd);
  const state = await readState(directory);
  const agents = flags.get('--agents')?.split(',').map(name => name.trim()).filter(Boolean);
  const plan = planSetup(state, {
    folder,
    ...(flags.has('--as') ? { person: flags.get('--as')! } : {}),
    ...(flags.has('--space') ? { space: flags.get('--space')! } : {}),
    ...(agents ? { agents } : {}),
  });

  if (nothingToDo(plan)) {
    const through = plan.alreadyThrough && plan.alreadyThrough !== folder ? `, through ${plan.alreadyThrough}` : '';
    io.out(`Nothing to change: this folder is already in the space "${plan.space}"${through}.`);
    return 0;
  }

  io.out('Lane memory setup. Nothing has been changed yet.\n\nThis will:');
  for (const step of describePlan(plan, directory)) io.out(`  ${step}`);
  io.out(`\nIt will not change any file in ${folder}, any of your agents' own settings, or anything online.\n`);

  if (!flags.has('--yes')) {
    if (!io.confirm) {
      io.out('Nothing was changed. Run this again with --yes to go ahead.');
      return 1;
    }
    if (!(await io.confirm('Go ahead? [y/N] '))) {
      io.out('Nothing was changed.');
      return 1;
    }
  }

  await applySetup(openHome(directory), plan);
  io.out(`Done. ${folder} is in the space "${plan.space}".`);
  if (plan.newAgents.length > 0) {
    io.out('');
    for (const line of connectText(io.self, plan.newAgents)) io.out(line);
  }
  return 0;
}

const recordFile = (directory: string) => join(directory, 'audit.jsonl');

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** A moment in the person's own time zone, to the minute. */
function when(at: number): string {
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

function daysBack(flags: Map<string, string>): number {
  const given = flags.get('--days');
  if (given === undefined) return DEFAULT_DAYS;
  const days = Number(given);
  if (!/^\d{1,4}$/.test(given) || days < 1) throw new Usage('--days needs a whole number of days, 1 or more.');
  return days;
}

/**
 * Show the flags the record gives rise to. Each flag is written into the record
 * the first time it is shown, so the record also says what was noticed and when.
 */
async function watch(flags: Map<string, string>, io: CliIo, directory: string): Promise<number> {
  if (!isSetUp(directory)) {
    io.out('Memory is not set up yet, so there is nothing to watch. Run `bolo-lanes init` inside a project folder.');
    return 0;
  }
  const days = daysBack(flags);
  const now = (io.now ?? Date.now)();
  const record = readRecord(recordFile(directory));
  const seen = new Set<string>();
  for (const event of record.events) {
    if (event.action === 'watch.flag' && typeof event.detail?.key === 'string') seen.add(event.detail.key);
  }
  // Flags are worked out over the whole record, so a flag is the same flag whenever it is looked at.
  const all = findFlags(record.events);
  const recent = all.filter(flag => flag.to >= now - days * DAY);
  const fresh = all.filter(flag => !seen.has(flag.key));

  if (fresh.length > 0) {
    const home = openHome(directory);
    for (const flag of fresh) {
      await home.memory.audit.record({
        at: now, action: 'watch.flag', outcome: 'allowed', agent: flag.agent,
        ...(flag.person !== undefined ? { person: flag.person } : {}),
        detail: { key: flag.key, rule: flag.rule, severity: flag.severity, count: flag.count, from: flag.from, to: flag.to },
      });
    }
  }

  const window = `the last ${plural(days, 'day')}`;
  if (recent.length === 0) {
    io.out(`No flags in ${window}. ${plural(record.events.length, 'line')} of the record looked at.`);
  } else {
    io.out(`${plural(recent.length, 'flag')} in ${window}. Nothing was stopped: these are for you to look at.\n`);
    for (const flag of recent) {
      const tag = seen.has(flag.key) ? '' : '  (new)';
      io.out(`  ${flag.severity.padEnd(8)} ${flag.summary}${tag}`);
      io.out(`  ${''.padEnd(8)} ${when(flag.from) === when(flag.to) ? when(flag.from) : `${when(flag.from)} to ${when(flag.to)}`}`);
    }
    const agents = [...new Set(recent.map(flag => flag.agent))].sort();
    io.out(`\nTo stop an agent using memory:  bolo-lanes lane ${agents.length === 1 ? agents[0] : '<agent>'} off`);
  }
  if (record.unreadable > 0) {
    io.out(`\n${plural(record.unreadable, 'line')} of the record could not be read. The record may have been damaged or changed by hand.`);
  }
  io.out('\nThis sees only what went through memory. It does not see what an agent does elsewhere on this machine.');
  return 0;
}

function feed(flags: Map<string, string>, io: CliIo, directory: string): number {
  if (!isSetUp(directory)) throw new Usage('Memory is not set up yet. Run `bolo-lanes init` first.');
  const lines = buildFeed(readRecord(recordFile(directory)).events).map(line => JSON.stringify(line));
  const out = flags.get('--out');
  if (out === undefined) {
    for (const line of lines) io.out(line);
    return 0;
  }
  const file = resolve(io.cwd, out);
  writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  io.out(`Wrote ${plural(lines.length, 'line')} to ${file}.`);
  io.out('It names your agents and spaces and says who read and wrote which note, by id. It never holds the text of a note.');
  return 0;
}

function flagsInWords(found: readonly Flag[]): string {
  return found.length === 0 ? 'no flags' : `${plural(found.length, 'flag')} (see \`bolo-lanes watch\`)`;
}

function status(state: LaneState, io: CliIo, directory: string): number {
  if (!isSetUp(directory)) {
    io.out(`Memory is not set up yet. Run \`bolo-lanes init\` inside a project folder.\nIt would be kept in ${directory}.`);
    return 0;
  }
  io.out(`Kept in  ${directory}  (only you can open it; nothing leaves this machine)\n`);
  const agents = Object.values(state.agents).sort((a, b) => a.id.localeCompare(b.id));
  io.out('Agents');
  for (const agent of agents) io.out(`  ${agent.id.padEnd(14)} ${laneInWords(agent.lane)}  (for "${agent.person}")`);
  if (agents.length === 0) io.out('  none');

  io.out('\nSpaces');
  const spaces = Object.values(state.spaces).sort((a, b) => a.id.localeCompare(b.id));
  for (const space of spaces) {
    const notes = Object.values(state.notes).filter(note => note.space === space.id && note.deletedAt === undefined).length;
    io.out(`  ${space.id.padEnd(14)} ${notes} ${notes === 1 ? 'note' : 'notes'}`);
    for (const folder of space.folders) io.out(`  ${''.padEnd(14)} ${folder}`);
  }
  if (spaces.length === 0) io.out('  none');

  let here: string | undefined;
  try {
    here = realpathSync(io.cwd);
  } catch {
    here = undefined;
  }
  const place = here === undefined ? undefined : spaceOfFolder(state, here);
  io.out(place ? `\nThis folder is in the space "${place.space}".` : '\nThis folder is not in any space, so agents have no memory here.');

  const record = readRecord(recordFile(directory));
  const refused = record.events.filter(event => event.outcome === 'denied').length;
  const since = (io.now ?? Date.now)() - DEFAULT_DAYS * DAY;
  const recent = findFlags(record.events).filter(flag => flag.to >= since);
  io.out(`\nRecord   ${plural(record.events.length + record.unreadable, 'line')}, ${refused} refused  (${recordFile(directory)})`);
  io.out(`Watch    ${flagsInWords(recent)} in the last ${DEFAULT_DAYS} days`);
  return 0;
}

const LANES: Record<string, { read: boolean; write: boolean }> = {
  'read-write': { read: true, write: true },
  'read-only': { read: true, write: false },
  off: { read: false, write: false },
};

async function lane(words: readonly string[], io: CliIo, directory: string): Promise<number> {
  const [name, wanted] = words;
  const choice = wanted === undefined ? undefined : own(LANES, wanted);
  if (name === undefined || !choice) throw new Usage('Use: bolo-lanes lane <agent> <read-write|read-only|off>');
  if (!isSetUp(directory)) throw new Usage('Memory is not set up yet. Run `bolo-lanes init` first.');
  const id = agentId(name);
  const home = openHome(directory);
  const agent = await home.store.read(state => own(state.agents, id));
  if (!agent) throw new Usage(`There is no agent named "${id}". See \`bolo-lanes status\`.`);
  const next: Lane = { ...choice, connectors: agent.lane.connectors };
  await home.memory.admin.registerAgent({ id, person: agent.person, lane: next });
  io.out(`${id} now ${laneInWords(next)}. This applies from its next request.`);
  return 0;
}

export async function main(argv: readonly string[], io: CliIo): Promise<number> {
  try {
    const { words, flags } = parse(argv);
    const [command, ...rest] = words;
    if (flags.has('--version')) {
      io.out(VERSION);
      return 0;
    }
    if (command === undefined || command === 'help' || flags.has('--help')) {
      io.out(HELP);
      return 0;
    }
    const directory = flags.get('--home') ?? defaultHome(io.env);

    switch (command) {
      case 'init':
        return await init(flags, io, directory);
      case 'status':
        return status(await readState(directory), io, directory);
      case 'connect': {
        const state = await readState(directory);
        const agents = Object.keys(state.agents).sort();
        for (const line of connectText(io.self, agents.length > 0 ? agents : KNOWN_AGENTS)) io.out(line);
        return 0;
      }
      case 'lane':
        return await lane(rest, io, directory);
      case 'watch':
        return await watch(flags, io, directory);
      case 'feed':
        return feed(flags, io, directory);
      case 'mcp': {
        const agent = flags.get('--agent');
        if (agent === undefined) throw new Usage('Use: bolo-lanes mcp --agent <name>');
        const sessions = new LocalSessions({ directory, agent: agentId(agent), cwd: io.cwd });
        await serveStdio({ version: VERSION, session: roots => sessions.session(roots) }, io.stdin, io.stdout);
        return 0;
      }
      default:
        throw new Usage(`Unknown command "${command}". Run \`bolo-lanes help\`.`);
    }
  } catch (error) {
    if (error instanceof Usage || error instanceof SetupRefused || error instanceof TypeError) {
      io.err(error.message);
      return error instanceof Usage ? 2 : 1;
    }
    io.err(`bolo-lanes could not finish: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
