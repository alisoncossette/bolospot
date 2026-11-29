import { apiCall, cleanHandle } from '../api-client.js';
import type { ToolDefinition, ToolHandler } from '../types.js';

export const definition: ToolDefinition = {
  name: 'create_grant',
  description:
    'Grant a @handle or email address access to one of your permission categories. ' +
    'If they already have access to that category, the scopes you pass are ADDED to what they have, ' +
    'and the existing expiry and note are kept unless you pass new ones. ' +
    'To set exactly these scopes (removing any others), pass mode "replace". ' +
    'If you provide an email for someone not on Bolo, a pending invite is created and they get a notification. ' +
    'When they sign up, the grant activates automatically. Use list_widgets to see available categories and scopes.',
  inputSchema: {
    type: 'object',
    properties: {
      handle: {
        type: 'string',
        description: 'The @handle to grant access to (e.g., "@sarah"). Provide this or email.',
      },
      email: {
        type: 'string',
        description: 'Email address to grant access to (e.g., "sarah@example.com"). Creates a pending invite if not on Bolo. Provide this or handle.',
      },
      widget: {
        type: 'string',
        description: 'The widget/category slug (e.g., "calendar", "relay")',
      },
      scopes: {
        type: 'array',
        items: { type: 'string' },
        description: 'Permission scopes to grant (e.g., ["read", "book"])',
      },
      note: {
        type: 'string',
        description: 'Optional note about why this grant was created',
      },
      expires_in_days: {
        type: 'number',
        description:
          'Number of days from now until this grant expires. Omit to keep the current expiry ' +
          '(or no expiry for a new grant). Pass 0 to remove an existing expiry.',
      },
      mode: {
        type: 'string',
        enum: ['merge', 'replace'],
        description:
          '"merge" (default): add these scopes to any existing grant. ' +
          '"replace": the grant will have exactly these scopes; others are removed.',
      },
    },
    required: ['widget', 'scopes'],
  },
};

interface GrantResponse {
  id: string;
  granteeHandle: string | null;
  granteeEmail?: string;
  widget: string;
  scopes: string[];
  expiresAt: string | null;
  createdAt: string;
  granteeRegistered: boolean;
  pendingInvite?: boolean;
  /** The live grant before this call, or null if there was none. */
  previous?: { scopes: string[]; expiresAt: string | null; note: string | null } | null;
}

function describeExpiry(expiresAt: string | null | undefined): string {
  return expiresAt ? `expires ${expiresAt}` : 'no expiry';
}

export const handler: ToolHandler = async (args) => {
  const handle = args.handle ? cleanHandle(args.handle as string) : undefined;
  const email = args.email as string | undefined;
  const scopes = args.scopes as string[];
  const widget = args.widget as string;

  if (!handle && !email) {
    return {
      content: [{
        type: 'text',
        text: 'Error: Either "handle" or "email" is required.',
      }],
      isError: true,
    };
  }

  const body: Record<string, unknown> = { widget, scopes };

  if (handle) body.granteeHandle = handle;
  if (email) body.granteeEmail = email;
  if (args.note) body.note = args.note;

  if (args.mode === 'replace' || args.mode === 'merge') body.mode = args.mode;

  if (args.expires_in_days !== undefined) {
    const days = args.expires_in_days as number;
    body.expiresAt = days > 0 ? new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString() : null;
  }

  const data = await apiCall<GrantResponse>('/grants/key', {
    method: 'POST',
    body,
  });

  const target = data.granteeHandle || data.granteeEmail || email || handle;
  const now = `${data.scopes.join(', ')} (${describeExpiry(data.expiresAt)})`;
  let summary: string;

  // Report what actually changed, not what was asked for, so the agent can tell the user.
  if (data.previous) {
    const prev = data.previous;
    const removed = prev.scopes.filter((s) => !data.scopes.includes(s));
    const added = data.scopes.filter((s) => !prev.scopes.includes(s));
    const parts = [
      added.length ? `added ${added.join(', ')}` : 'no new scopes',
      removed.length ? `REMOVED ${removed.join(', ')}` : null,
      prev.expiresAt !== data.expiresAt
        ? `expiry changed from ${describeExpiry(prev.expiresAt)} to ${describeExpiry(data.expiresAt)}`
        : null,
    ].filter(Boolean);
    summary = `Updated ${target}'s existing ${widget} access: ${parts.join('; ')}. Now: ${now}.`;
  } else if (data.pendingInvite) {
    summary = `Created pending invite for ${target} → ${widget}: ${now}. They'll receive an email and the grant activates when they sign up.`;
  } else {
    summary = `Granted ${target} access to ${widget}: ${now}.`;
  }

  return {
    content: [{
      type: 'text',
      text: JSON.stringify({ ...data, summary }, null, 2),
    }],
  };
};
