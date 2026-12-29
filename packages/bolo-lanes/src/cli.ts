/**
 * The `bolo-lanes` command: set memory up for a folder, see what is set up,
 * narrow an agent's lane, and serve an agent its memory tools.
 *
 * Setup always shows what it would change first and changes nothing until the
 * person says yes. It never edits a project's files or an agent's settings.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { agentId, own } from './ids.js';
import { serveStdio } from './mcp.js';
import {
  KNOWN_AGENTS, LocalSessions, SetupRefused, applySetup, connectSteps, defaultHome, isSetUp, nothingToDo, openHome, planSetup, readState,
  spaceOfFolder, type SetupPlan,
} from './setup.js';
import type { Lane, LaneState } from './types.js';
import { VERSION } from './version.js';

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
}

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
  bolo-lanes mcp --agent <name>
                       Serve one agent its memory tools. Agents start this themselves.

  --home <folder>      Keep memory somewhere other than ~/.bolo-lanes (or set BOLO_LANES_HOME).

Everything stays on this machine. Nothing is sent anywhere.`;

const WITH_VALUE = new Set(['--space', '--agents', '--as', '--agent', '--home']);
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

function countRefusals(directory: string): { lines: number; refused: number } {
  const file = join(directory, 'audit.jsonl');
  if (!existsSync(file)) return { lines: 0, refused: 0 };
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  return { lines: lines.length, refused: lines.filter(line => line.includes('"outcome":"denied"')).length };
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

  const record = countRefusals(directory);
  io.out(`\nRecord   ${record.lines} ${record.lines === 1 ? 'line' : 'lines'}, ${record.refused} refused  (${join(directory, 'audit.jsonl')})`);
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
