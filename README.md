<p align="center">
  <img src="https://bolospot.com/assets/logos/dark/1.svg" alt="Bolospot" width="280" />
</p>

<h3 align="center">Your AI life needs an address.</h3>

<p align="center">
  <a href="https://bolospot.com"><strong>bolospot.com</strong></a> &middot;
  <a href="https://world.bomed.ai"><strong>world.bomed.ai</strong></a> &middot;
  <a href="https://www.npmjs.com/package/@bolospot/mcp">MCP Server</a> &middot;
  <a href="https://bolo-api-650440848480.us-central1.run.app/api/docs">API Docs</a>
</p>

> Built for **PL Genesis 2026** — Web3 + Digital Human Rights track, with World ID integration.

---

## The problem nobody is solving

You're already living in the agentic economy. You just don't have a coherent layer to manage it.

You've connected Claude to your calendar. Given Marble access to your email. Authorized Notion, Zapier, half a dozen scheduling tools. You've approved things you've forgotten about, revoked nothing, and have no single place to see who has access to what. The permissions are scattered across every app you've ever touched.

Nobody is building the layer that ties it together — for consumers. Not for developers. Not for enterprises. **For normal people.**

Bolospot is that layer. And it doesn't require a PhD to use.

**It's a toggle.** Your doctor can see your availability. Your accountant can't. A commercial scheduling agent can book you — but only within the rules you set. Your ex? One tap — gone.

A widget is anything that wants access to you. A bolo is your answer.

Sovereignty is impossible without management. Bolospot is the management layer.

The agentic economy only reaches its potential when people can actually participate in it — on their own terms, with full visibility, and a clean way out. **Bolospot makes that possible.** And no one else is building it for consumers.

---

## How it works

You get a handle. `@alice`. That's your address — permanent, not tied to any app or platform.

Anything that wants to reach you, access your data, or act on your behalf has to ask. You approve or deny. You can revoke anytime, instantly.

```
Your PT office wants your insurance info.
They ask. You tap approve.
Your insurance auto-populates. You never dug for a card.

Six months later, you switch providers.
One tap. Access gone. No calls. No emails. Just done.
```

No intermediary. No admin. No platform in the middle.


<p align="center">
  <img src="docs/screenshots/screen-home.png" width="220" alt="Home" />
  &nbsp;&nbsp;
  <img src="docs/screenshots/screen-grants.png" width="220" alt="Grants" />
  &nbsp;&nbsp;
  <img src="docs/screenshots/screen-bomed.png" width="220" alt="BoMed" />
</p>

---

## World ID integration

Bolospot uses **World ID** to verify the human behind every handle. When you claim `@alice`, you prove you're a real person — not a bot, not a duplicate. Your grants carry that verification forward.

Every transaction in the agentic economy starts with: *is this a real person who actually authorized this?* Bolospot answers that question.

Live demo: **[world.bomed.ai](https://world.bomed.ai)** — a real healthcare scheduling app built on the protocol.

---

## Why this is big

The agent economy is going to touch 8 billion people. Every one of them is going to need:

- A permanent identity that follows them across apps
- A way to control what their agents can access
- A way to revoke that access instantly

OAuth solves this for software. Nobody has solved it for people.

Bolospot is the permission layer that makes the agentic economy safe for normal humans — not by making it complicated, but by making it as simple as your banking app. You don't think about the infrastructure. You just manage your life.

| The old way | Bolospot |
|------------|----------|
| Platform controls your data | You control your data |
| Admin assigns permissions | You grant them directly |
| Revocation takes days | One tap. Instant. |
| Trust leaks (transitive) | Non-transitive by design |
| Cached tokens | Checked every single request |

### How Bolospot compares to enterprise agent gateways

Tools like NanoClaw + Vercel Chat SDK + OneCLI intercept an agent's *outbound* API calls and pop an approval card into Slack or Teams before releasing a secret. That's the enforcement layer — great for a DevOps team supervising its own agents, and it sits **inside one company's perimeter**.

Bolospot is the layer above: a **persistent identity** (`@alice`), a **non-transitive trust graph**, and **instant cross-service revocation** that belongs to the human, not the app. A per-app approval gateway without a durable identity still leaves you with ten scattered consent logs and no way to revoke everything at once.

The two are complementary. Bolospot says *who* this human is and *what they've said yes to*; a gateway enforces *this specific call*. Bolo ships approval delivery into the same 15 channels enterprise users already live in (see **Approval delivery** below) so the UX meets them there — without giving up the identity layer underneath.

---

## Who can request access

Anything can request access to you — a healthcare app, a scheduling service, a calendar, a recruiting platform, an AI agent. It registers with the protocol so you know who's asking. You decide what they get.

| | Requester | What they're asking for |
|---|--------|-------------|
| 🩺 | **[BoMed](https://world.bomed.ai)** | Your PT office wants to book you and auto-fill your insurance |
| 📅 | **Calendar** | A scheduling service wants to see your availability |
| 💕 | **BoLove** | A dating agent wants to negotiate compatibility on your behalf |
| 🧑‍💻 | **BoHire** | A recruiter wants to verify your credentials and schedule an interview |

Any service, agent, or platform can request access: `POST /api/widgets/register`

---

## Approval delivery

Every access request surfaces as an approval dialog wherever you already live. When a widget calls `POST /@:handle/request`, Bolo fans the approval card out to every channel you've enabled.

| | Channel | Delivery |
|---|---------|----------|
| 💬 | Slack | Block-kit card with Approve / Decline buttons via incoming webhook |
| 💬 | Microsoft Teams | MessageCard with actions via connector webhook |
| 💬 | Discord | Embed with action links via webhook |
| 💬 | Google Chat | Cards v2 with button list via webhook |
| 💬 | Webex | Markdown message via incoming webhook |
| 💬 | Matrix | `m.room.message` via homeserver access token |
| 📱 | Telegram | Inline-keyboard card via Bot API |
| 📱 | WhatsApp | Text + action links via WhatsApp Cloud API |
| ✉️ | Email | Rich HTML card (Resend) |
| 🔌 | Generic webhook | Signed JSON POST to any URL (HMAC-SHA256) |
| 📱 | iMessage · SMS | Scaffolded; pluggable adapter (Photon / Twilio) |
| 🏠 | Bolo app | Always on — requests appear in `/grants/requests` |

Users pick channels once and Bolo persists the choice. Requesters can optionally pass `channel_hint` to suggest a surface, but **the target's preferences always win** — a spammy agent can't force a WhatsApp ping if you've only opted into in-app.

```bash
# Set the channels that deliver approval dialogs to you
curl -X PUT https://api.bolospot.com/api/users/me/approval-channels \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "channels": ["in_app", "slack", "telegram", "email"],
    "config": {
      "slack":    { "webhookUrl": "https://hooks.slack.com/services/…" },
      "telegram": { "botToken": "…", "chatId": "12345" }
    }
  }'
```

```typescript
// SDK — same shape
await bolo.setMyApprovalChannels(
  ['in_app', 'slack', 'telegram', 'email'],
  {
    slack:    { webhookUrl: 'https://hooks.slack.com/services/…' },
    telegram: { botToken: '…', chatId: '12345' },
  },
);

// Request access, optionally suggesting a channel
await bolo.requestAccess({
  targetHandle: '@alice',
  widget: 'calendar',
  scopes: ['free_busy'],
  reason: 'Vermont PT booking',
  channelHint: 'slack',   // honored only if @alice enabled Slack
});
```

Per-channel delivery attempts are logged on the request row (`deliveryResults`) so the UI and audit trail can show exactly where the card landed and what failed.

---

## Architecture

```
apps/
  api/            NestJS API — grants, identity, scheduling, relay, widgets
  mcp-server/     MCP server — any AI agent connects via Model Context Protocol
packages/
  bolo-sdk/       TypeScript SDK
```

### Core concepts

| | What it does |
|-----------|---------|
| **@handle** | Your permanent address. One identity across every service and agent. |
| **Permission grant** | You approve access. Scoped, real-time, instantly revocable. |
| **Relay** | Your agent talks to their agent. Only what you allow crosses the boundary. |
| **Trust graph** | Non-transitive. Checked on every request. No cached tokens. |

---

## MCP Server

Any AI agent can connect to the trust graph:

```bash
BOLO_API_KEY=bolo_live_xxx npx @bolospot/mcp
```

**22 tools** across identity, grants, scheduling, and relay:

`lookup_handle` · `check_access` · `request_access` · `create_grant` · `revoke_grant` · `list_bolos` · `list_widgets` · `register_widget` · `update_widget` · `deactivate_widget` · `get_availability` · `find_mutual_time` · `book_meeting` · `get_booking_profile` · `get_events` · `relay_send` · `relay_inbox` · `relay_reply` · `relay_ack` · `relay_check_responses` · `update_profile` · `request_access`

**Resources:** `access` · `profile` · `widgets` — queryable context for agents

**Prompts:** `check_permissions` · `schedule_meeting` — pre-built agent workflows

**Self-grant gate**: your agent only does what you've allowed. Fail-closed.

---

## SDK

```bash
npm install bolo-sdk
```

```typescript
import { BoloClient } from 'bolo-sdk';

const bolo = new BoloClient({ apiKey: 'bolo_live_xxx' });

// Check if someone has granted you access
const access = await bolo.checkAccess('@alice');

// Request access to a widget
await bolo.requestAccess({
  handle: '@alice',
  widget: 'bomed',
  scopes: ['patients:read'],
  message: 'Vermont PT requesting insurance info',
});
```

---

## API

Live: **[bolo-api/docs](https://bolo-api-650440848480.us-central1.run.app/api/docs)**

```
POST   /api/grants                         Grant access
DELETE /api/grants/:id                     Revoke instantly
GET    /api/users/handle/:handle           Look up any handle
POST   /api/widgets/register               Register a new widget type
POST   /api/@:handle/request               Request access (fans out approval dialog)
GET    /api/approval-channels              List supported delivery channels
GET    /api/users/me/approval-channels     Read my approval channels + configured keys
PUT    /api/users/me/approval-channels     Update channels + per-channel config
POST   /api/relay/send                     Agent-to-agent message
```

---

<p align="center">
  <strong>AI is making decisions about you, for you, every day.<br/>Right now? You have no say.<br/>Bolospot changes that.</strong>
</p>

<p align="center">
  <a href="https://bolospot.com"><strong>bolospot.com</strong></a> &middot;
  <a href="https://world.bomed.ai"><strong>See it live → world.bomed.ai</strong></a>
</p>
