# @bolospot/lanes

Memory for AI agents that keeps every agent in its lane.

One memory that your agents share (Claude Code, Codex, Cursor and others), with
a wall between each client or project, kept entirely on your own machine. Every
note remembers where it came from, and every read is checked, at that moment,
against who is allowed to see it.

It plugs into each agent as an ordinary local tool. It never sits between an
agent and its model provider, no API key passes through it, and nothing is sent
anywhere. Bolospot can optionally decide person-to-person approvals (bolos);
that is the only part that can open a connection, and it is off unless you turn it on.

Status: early. The rules, the local store, the setup command, the agent tools
and the alarms are built and tested. Connectors (Slack and others) are not
built yet, and the package is not on npm yet.

## Start

In a project folder:

```sh
bolo-lanes init
```

It shows what it would change and asks before changing anything:

```
Lane memory setup. Nothing has been changed yet.

This will:
  create  ~/.bolo-lanes  (a folder only you can open, holding the notes, the settings and the record)
  add     the agents claude-code, codex, cursor for "me"; each may read and save notes
  create  the space "acme"
  put     /home/you/work/acme in the space "acme"

It will not change any file in /home/you/work/acme, any of your agents' own settings, or anything online.

Go ahead? [y/N]
```

Then connect each agent once, with the line it prints for that agent. For Claude Code:

```sh
claude mcp add --scope user lanes -- node /path/to/bin.js mcp --agent claude-code
```

After that the agent has memory in every folder you set up, and none anywhere
else. Run `bolo-lanes init` in each further project to give it its own space.

Until the package is published: run `npm install && npm run build` in this
folder, and use `node dist/bin.js` in place of `bolo-lanes`.

### What an agent gets

Three tools: `memory_recall`, `memory_write` and `memory_forget`.

- **One memory across your agents.** What Claude Code saves in a space, Codex
  and Cursor find in that space.
- **A wall between spaces.** A note saved for one client is not seen from
  another client's folder.
- **Nothing a model can steer.** A tool call cannot name a space, a person, an
  agent or a note's labels. Those come from how you set things up.
- **Notes come back marked as saved information**, not instructions, inside a
  frame that the text of a note cannot imitate.
- **Notes that look like they hold a key are refused.** This is a basic check
  for well-known key formats, not a guarantee.

### How the wall is decided

- The space comes from the folder the agent is working in: that folder, or the
  nearest folder above it that you set up.
- Folders are compared by their real, full location. Two folders that happen to
  share a name are two spaces, and setup refuses to merge them unless you ask
  for that with `--space`.
- A folder you have not set up has no memory. The tools say so and tell the
  agent to ask you; setup is yours to run, never the agent's.
- It is checked again on every call. Take a folder out of a space and the
  agent stops at once. If an app has folders from two spaces open, memory refuses.

### Lanes

```sh
bolo-lanes lane cursor read-only     # may read notes but not save them
bolo-lanes lane codex off            # may not use memory
bolo-lanes status                    # agents, spaces, folders, and the count of refusals
```

A change applies from the agent's next request. Running `init` again never
widens a lane you narrowed.

### Watch

```sh
bolo-lanes watch
```

```
2 flags in the last 7 days. Nothing was stopped: these are for you to look at.

  warning  cursor was refused 6 times in under a minute: 6 for saving or deleting when its lane does not allow it.  (new)
           2026-12-30 05:14
  notice   Something asked for memory once under the name "helper", which is not one of your agents.  (new)
           2026-12-30 05:14
```

Simple counting rules over the record. Each looks at one agent at a time:

| Flag | Raised when |
| --- | --- |
| refused repeatedly | 5 requests refused within 10 minutes |
| unknown agent | anything asks for memory under a name that is not one of your agents |
| folders not set up | an agent asks from 3 different folders that are not set up, within an hour |
| key attempts | an agent tries twice within an hour to save something that looks like a key |
| burst | 40 requests within 2 minutes |

A flag tells you. It stops nothing: to stop an agent, use `bolo-lanes lane <agent> off`.
A note that is merely held back from an agent's search does not count against
that agent, because the agent did not ask for that note. Each flag is written
into the record the first time it is shown.

### Feed

```sh
bolo-lanes feed --out lanes-feed.jsonl
```

Who read and wrote what, one JSON line each, for a tool that looks for patterns
across many agents: a fact passed along a chain of agents, or one agent that
everything starts to pass through. Lane memory writes the feed; it does not
send it anywhere.

```json
{"type":"wrote","at":1798607653305,"person":"me","space":"acme","agent":"claude-code","note":"22ac…","from_notes":[],"sources":[],"origins":["me"]}
{"type":"read","at":1798607653348,"person":"me","space":"acme","agent":"codex","note":"22ac…","written_by":"claude-code","owner":"me"}
{"type":"wrote","at":1798607653350,"person":"me","space":"acme","agent":"codex","note":"3cdb…","from_notes":["22ac…"],"sources":[],"origins":["me"]}
```

Line types: `wrote`, `read`, `opened` (items read from a connector), `forgot`,
`refused`, `held_back` (a note that matched a search but was withheld) and
`flag`. The feed names your agents and spaces, so treat it as private. It never
holds the text of a note, a topic or a search, and neither does the record it
is made from.

## The rules

A person, through one of their agents, can read a note only when **all** of
these hold right now:

1. **The agent's lane allows it.** Each agent is registered with what it may do
   and which connectors it may touch. A lane can only narrow what its person can do.
2. **The note is in the space the agent is working in.**
3. **The person can see every source the note came from.** Their own account in
   that connector is tied to their identity, the connector has confirmed the
   member list recently, and their account is on it.
4. **Every person whose memory fed the note has approved them.** A bolo names
   exactly what is shared: one channel, one connector, own notes, or everything.
5. **Nothing it came from has been deleted.** When a message or channel is
   deleted, the content of every note derived from it is removed.

The strictest answer always wins, and the author gets no exception. Anything
that cannot be confirmed is treated as "no".

Three more things follow from the design:

- **No laundering.** A session remembers what it has read. Whatever it writes
  afterwards carries those sources and those people, whether or not the agent names them.
- **A bolo cannot be passed on.** If Alice approves Bob, and Bob's agent writes a
  note based on Alice's memory, Carol needs Alice's approval to read it. Bob's is not enough.
  If Alice takes back Bob's bolo, Bob loses that derived note too.
- **Every refusal and every read across people is recorded,** and the record is
  written before anything is handed back. The record never holds note content.

## Use as a library

```ts
import { openLocalLaneMemory, scope } from '@bolospot/lanes';

const memory = openLocalLaneMemory('/path/to/private/folder');
const dealRoom = { connector: 'slack', audience: 'C0123' };

// Setup and connectors use `admin`. Never give this to a model.
await memory.admin.registerAgent({ id: 'alice-claude', person: 'alice', lane: { read: true, write: true, connectors: ['slack'] } });
await memory.admin.connect({ person: 'alice', connector: 'slack', account: 'U111' });
await memory.admin.syncAudience({ ...dealRoom, members: ['U111'] });
await memory.admin.grant({ from: 'alice', to: 'bob', scopes: [scope.audience(dealRoom)] });

// An agent gets one session per conversation. This is all a model should reach.
const session = await memory.openSession('alice-claude');
await session.noteRead({ ...dealRoom, id: '1700000000.000200' });
await session.write({ content: 'Acme renewal: the price floor is 40k' });
const notes = await session.recall({ query: 'acme' });
```

To let Bolospot decide bolos instead of keeping them locally:

```ts
import { LaneMemory, FileStore } from '@bolospot/lanes';
import { BolospotGrants } from '@bolospot/lanes/bolospot';

const memory = new LaneMemory({
  store: new FileStore('/path/to/private/folder/state.json'),
  grants: new BolospotGrants({ reader: 'bob', apiKey: process.env.BOLO_API_KEY! }),
});
```

This asks Bolospot what each person has shared with you under the `memory`
category, using the scope names in `src/scopes.ts`. Only the other person's
handle is sent.

## What it does not do

Be clear about these before relying on it:

- **It governs what goes through it.** The files are readable by their owner
  only, but a program running as the same operating-system user can open them
  directly, and an agent that can run commands could run setup itself. Keeping
  agents apart on one machine needs a separate service or separate user accounts.
- **It does not capture anything by itself.** An agent saves a note when it
  decides to. Nothing records your prompts or tool output in the background.
- **The alarms see only what goes through memory,** one agent at a time, and
  only tell you. They do not see what an agent does elsewhere on the machine,
  and a program that can change the record file can hide from them.
- **Reads from connectors have to be declared.** If an agent reads Slack through
  some other tool and never calls `noteRead`, its notes are not labelled. The fix
  is to put the read itself behind this library, which is the connector work still to come.
- **It cannot make a model forget.** Within one conversation, a model can repeat
  what it has already read. The rules decide what enters a conversation and what
  leaves it as a note.
- **Membership is only as fresh as the connector's last sync.** A list that has
  not been confirmed within 15 minutes (configurable) is treated as no list.
- **Search is plain word matching** for now.
- **It goes by where the agent's app says it is working.** An app that starts
  its tools in some other folder, and does not say which folders are open, gets
  no memory rather than the wrong one.

## Tests

```sh
npm install
npm test
```

The suite includes a check that no file except the optional Bolospot one can
open a network connection or start a program, and that the package has no
run-time dependencies.

Tried so far: the test suite; the built program driven by the official Model
Context Protocol client library; Claude Code connecting to it; and `watch` and
`feed` run on the built program after real tool calls. Not yet tried: a full
conversation inside Claude Code, Codex or Cursor.

## License

MIT
