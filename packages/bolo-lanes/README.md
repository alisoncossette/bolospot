# @bolospot/lanes

Memory for AI agents that keeps every agent in its lane.

Every note remembers where it came from. Every read is checked, at that moment,
against who is allowed to see those sources. What an agent writes carries the
audience of everything it has read, so nothing is passed along to someone who
could not have seen the original.

It runs entirely on your own machine with no network connection. Bolospot can
optionally decide the person-to-person approvals (bolos); nothing else ever
leaves the machine.

Status: early. The rules and the local store are built and tested. Connectors
(Slack and others) and the tools that expose this to agents are not built yet.

## The rules

A person, through one of their agents, can read a note only when **all** of
these hold right now:

1. **The agent's lane allows it.** Each agent is registered with what it may do
   and which connectors it may touch. A lane can only narrow what its person can do.
2. **The person can see every source the note came from.** Their own account in
   that connector is tied to their identity, the connector has confirmed the
   member list recently, and their account is on it.
3. **Every person whose memory fed the note has approved them.** A bolo names
   exactly what is shared: one channel, one connector, own notes, or everything.
4. **Nothing it came from has been deleted.** When a message or channel is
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
  written before anything is handed back.

## Use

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
  directly. Keeping agents apart on one machine needs a separate service or
  separate user accounts.
- **Reads have to be declared.** If an agent reads Slack through some other tool
  and never calls `noteRead`, its notes are not labelled. The fix is to put the
  read itself behind this library, which is the connector work still to come.
- **It cannot make a model forget.** Within one conversation, a model can repeat
  what it has already read. The rules decide what enters a conversation and what
  leaves it as a note.
- **Membership is only as fresh as the connector's last sync.** A list that has
  not been confirmed within 15 minutes (configurable) is treated as no list.
- **Search is plain word matching** for now.

## Tests

```sh
npm install
npm test
```

The suite includes a check that no file except the optional Bolospot one can
open a network connection or start a program, and that the package has no
run-time dependencies.

## License

MIT
