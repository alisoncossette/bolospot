/**
 * Lane memory on one person's own machine: where it is kept, which folder
 * belongs to which space, and which agents may use it.
 *
 * The space an agent works in is decided here, from the folder it is working
 * in and what the person set up for that folder. An agent has no way to name
 * a space itself. Folders are compared by their real, full location, never by
 * their name alone, so two folders that share a name stay two spaces.
 *
 * Setup is for the person to run. Nothing here is offered to a model.
 */
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { LaneMemory, type LaneSession } from './engine.js';
import { FileAudit, FileStore } from './file-store.js';
import { agentId, folderPath, own, personId, spaceId } from './ids.js';
import { emptyState, type AgentId, type Lane, type LaneState, type PersonId, type Space, type SpaceId, type StateStore } from './types.js';

/** Agents that setup offers by default, and knows how to connect. */
export const KNOWN_AGENTS: readonly AgentId[] = ['claude-code', 'codex', 'cursor'];

/** A newly added agent may read and save notes. It gets no connector until the person gives it one. */
const NEW_AGENT_LANE: Lane = { read: true, write: true, connectors: [] };

/** The name agents know this tool server by. */
export const SERVER_NAME = 'lanes';

export interface LocalHome {
  directory: string;
  store: StateStore;
  memory: LaneMemory;
}

/** Where lane memory is kept on this machine unless the person chose somewhere else. */
export function defaultHome(env: Readonly<Record<string, string | undefined>>): string {
  const chosen = env.BOLO_LANES_HOME?.trim();
  return chosen ? resolve(chosen) : join(homedir(), '.bolo-lanes');
}

/** True once setup has been run there. Looks without creating anything. */
export function isSetUp(directory: string): boolean {
  return existsSync(join(directory, 'state.json'));
}

/** Open the memory kept in `directory`. Creates the folder, private to its owner, if it is not there yet. */
export function openHome(directory: string): LocalHome {
  const store = new FileStore(join(directory, 'state.json'));
  const memory = new LaneMemory({ store, audit: new FileAudit(join(directory, 'audit.jsonl')) });
  return { directory, store, memory };
}

/** Everything set up so far, read without creating anything on disk. */
export async function readState(directory: string): Promise<LaneState> {
  if (!isSetUp(directory)) return emptyState();
  return new FileStore(join(directory, 'state.json')).read(state => structuredClone(state) as LaneState);
}

/** A space name suggested by the folder's own name. Only a suggestion: the folder's full location is what counts. */
export function suggestSpaceName(folder: string): SpaceId {
  const name = basename(folder).toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 64);
  return name === '' ? 'space' : name;
}

export interface FolderSpace {
  space: SpaceId;
  owner: PersonId;
  /** The folder that was set up: this one, or the nearest one above it. */
  root: string;
}

/** The space a folder is in: its own, or that of the nearest folder above it that has one. */
export function spaceOfFolder(state: Readonly<LaneState>, folder: string): FolderSpace | undefined {
  const bound = new Map<string, Space>();
  for (const space of Object.values(state.spaces)) for (const item of space.folders) bound.set(item, space);
  for (let at = folder; ; at = dirname(at)) {
    const space = bound.get(at);
    if (space) return { space: space.id, owner: space.owner, root: at };
    if (dirname(at) === at) return undefined;
  }
}

/** Setup said no. The message is written for the person. */
export class SetupRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupRefused';
  }
}

export interface SetupRequest {
  /** The folder being set up, as its real full path. */
  folder: string;
  person?: string;
  space?: string;
  agents?: readonly string[];
  /** The person's home folder. Too broad to be a space. */
  userHome?: string;
}

/** What setup would change. Working this out changes nothing. */
export interface SetupPlan {
  person: PersonId;
  space: SpaceId;
  folder: string;
  createSpace: boolean;
  bindFolder: boolean;
  /** Set when the folder is already in the space, through itself or a folder above it. */
  alreadyThrough?: string;
  newAgents: AgentId[];
  existingAgents: AgentId[];
}

function real(folder: string): string | undefined {
  try {
    return realpathSync(folder);
  } catch {
    return undefined;
  }
}

export function planSetup(state: Readonly<LaneState>, request: SetupRequest): SetupPlan {
  const folder = folderPath(request.folder);
  if (dirname(folder) === folder) throw new SetupRefused('The top of the disk is too broad to be one space. Run this inside a project folder.');
  if (folder === real(request.userHome ?? homedir())) {
    throw new SetupRefused('Your home folder is too broad to be one space: everything you work on would share one memory. Run this inside a project folder.');
  }

  const people = new Set<PersonId>([
    ...Object.values(state.agents).map(agent => agent.person),
    ...Object.values(state.spaces).map(space => space.owner),
  ]);
  let person: PersonId;
  if (request.person !== undefined) person = personId(request.person);
  else if (people.size <= 1) person = [...people][0] ?? 'me';
  else throw new SetupRefused('More than one person uses this memory. Say who you are with --as <name>.');

  const requested = request.space === undefined ? undefined : spaceId(request.space);
  const current = spaceOfFolder(state, folder);
  const plan: SetupPlan = { person, space: '', folder, createSpace: false, bindFolder: false, newAgents: [], existingAgents: [] };

  if (current && (current.root === folder || requested === undefined || requested === current.space)) {
    if (requested !== undefined && requested !== current.space) {
      throw new SetupRefused(`This folder is already in the space "${current.space}". A folder belongs to one space.`);
    }
    if (current.owner !== person) throw new SetupRefused(`This folder is in the space "${current.space}", which belongs to someone else.`);
    plan.space = current.space;
    plan.alreadyThrough = current.root;
  } else {
    plan.space = requested ?? suggestSpaceName(folder);
    plan.bindFolder = true;
    const existing = own(state.spaces, plan.space);
    if (!existing) {
      plan.createSpace = true;
    } else if (existing.owner !== person) {
      throw new SetupRefused(`The space "${plan.space}" belongs to someone else.`);
    } else if (requested === undefined) {
      // Never merge two folders into one memory just because they share a name.
      const where = existing.folders.length > 0 ? `, for ${existing.folders.join(' and ')}` : '';
      throw new SetupRefused(
        `A space named "${plan.space}" already exists${where}. To keep this folder apart, choose another name with --space <name>. `
        + `To put it in that same space on purpose, add --space ${plan.space}.`,
      );
    }
  }

  const mine = Object.values(state.agents).filter(agent => agent.person === person).map(agent => agent.id).sort();
  const wanted = request.agents !== undefined ? [...new Set(request.agents.map(agentId))] : mine.length === 0 ? [...KNOWN_AGENTS] : [];
  for (const id of wanted) {
    const existing = own(state.agents, id);
    if (existing && existing.person !== person) throw new SetupRefused(`The agent name "${id}" is already used by someone else.`);
    // An agent that is already there keeps the lane it has: running setup again never widens it.
    if (!existing) plan.newAgents.push(id);
  }
  plan.existingAgents = mine;
  return plan;
}

export function nothingToDo(plan: SetupPlan): boolean {
  return !plan.createSpace && !plan.bindFolder && plan.newAgents.length === 0;
}

export async function applySetup(home: LocalHome, plan: SetupPlan): Promise<void> {
  for (const id of plan.newAgents) {
    const alreadyThere = await home.store.read(state => own(state.agents, id) !== undefined);
    if (!alreadyThere) await home.memory.admin.registerAgent({ id, person: plan.person, lane: NEW_AGENT_LANE });
  }
  if (plan.createSpace || plan.bindFolder) await home.memory.admin.createSpace({ id: plan.space, owner: plan.person });
  if (plan.bindFolder) await home.memory.admin.bindFolder({ space: plan.space, folder: plan.folder });
}

function shellWord(word: string): string {
  return /^[A-Za-z0-9_/.:=@%+,-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * How the person connects one agent to this program, once. `self` is how this
 * program is started. The agent is named in the line, so it cannot pick another.
 */
export function connectSteps(self: readonly string[], agent: AgentId): { title: string; lines: string[] } {
  const command = [...self, 'mcp', '--agent', agent];
  const line = command.map(shellWord).join(' ');
  if (agent === 'claude-code') return { title: 'Claude Code: run this once', lines: [`claude mcp add --scope user ${SERVER_NAME} -- ${line}`] };
  if (agent === 'codex') return { title: 'Codex: run this once', lines: [`codex mcp add ${SERVER_NAME} -- ${line}`] };
  if (agent === 'cursor') {
    const entry = { mcpServers: { [SERVER_NAME]: { command: command[0], args: command.slice(1) } } };
    return { title: 'Cursor: add this to ~/.cursor/mcp.json', lines: [JSON.stringify(entry)] };
  }
  return { title: `${agent}: add a local tool server that runs`, lines: [line] };
}

/** Memory cannot be used here yet. The message is safe to show an agent, and says what the person can do. */
export class NotReady extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotReady';
  }
}

const PERSON_SETS_UP = 'Setup is for the person to run in their own terminal: tell them, and do not run it yourself.';

/**
 * Sessions for one agent started on this machine. The space comes from the
 * folders the agent is working in, checked again on every call, so a folder
 * that is taken out of a space stops working at once.
 */
export class LocalSessions {
  private home?: LocalHome;
  private current?: { session: LaneSession; space: SpaceId };
  private readonly refusalsRecorded = new Set<string>();

  constructor(private readonly options: { directory: string; agent: AgentId; cwd: string }) {}

  /**
   * @param roots the folders the agent's app says are open. Without them, the folder the agent was started in.
   */
  async session(roots?: readonly string[]): Promise<LaneSession> {
    const { directory, agent, cwd } = this.options;
    if (!isSetUp(directory)) throw new NotReady(`Memory is not set up on this machine. The person can run \`bolo-lanes init\` in this folder. ${PERSON_SETS_UP}`);
    this.home ??= openHome(directory);
    const home = this.home;

    const folders = (roots && roots.length > 0 ? roots : [cwd]).map(folder => real(folder) ?? folder);
    const found = await home.store.read(state => folders.map(folder => spaceOfFolder(state, folder)));
    const spaces = new Set<SpaceId>();
    for (const [index, folder] of folders.entries()) {
      const place = found[index];
      if (!place) {
        if (!this.refusalsRecorded.has(folder)) {
          this.refusalsRecorded.add(folder);
          await home.memory.audit.record({ at: Date.now(), action: 'session.open', outcome: 'denied', agent, reason: 'folder_not_set_up', detail: { folder } });
        }
        throw new NotReady(`Memory is not set up for this folder (${folder}). The person can run \`bolo-lanes init\` there. ${PERSON_SETS_UP}`);
      }
      spaces.add(place.space);
    }
    if (spaces.size > 1) {
      throw new NotReady(`The folders open here belong to more than one space (${[...spaces].sort().join(', ')}). Memory works in one space at a time: open them separately.`);
    }
    const space = [...spaces][0]!;

    if (this.current) {
      if (this.current.space !== space) {
        throw new NotReady('This folder was moved to another space while the agent was running. Start the agent again to use memory.');
      }
      return this.current.session;
    }
    const session = await home.memory.openSession(agent, { space });
    this.current = { session, space };
    return session;
  }
}
