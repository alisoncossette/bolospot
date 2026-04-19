/**
 * Approval delivery channels.
 *
 * When a third party requests access to a @handle, the approval dialog
 * is delivered to every channel the target user has opted into. "in_app"
 * is always available (the request appears in GET /grants/requests).
 *
 * Mirrors the set surfaced by Vercel Chat SDK / NanoClaw partnerships
 * plus the generic `webhook` catch-all so any app can integrate.
 */
export type ChannelId =
  | 'in_app'
  | 'email'
  | 'slack'
  | 'discord'
  | 'teams'
  | 'telegram'
  | 'whatsapp'
  | 'google_chat'
  | 'matrix'
  | 'webex'
  | 'imessage'
  | 'sms'
  | 'webhook';

export const CHANNEL_IDS: ChannelId[] = [
  'in_app',
  'email',
  'slack',
  'discord',
  'teams',
  'telegram',
  'whatsapp',
  'google_chat',
  'matrix',
  'webex',
  'imessage',
  'sms',
  'webhook',
];

/** Human-facing metadata for a channel. Returned by GET /channels. */
export interface ChannelDescriptor {
  id: ChannelId;
  label: string;
  /** Whether deliveries through this channel are implemented today. */
  implemented: boolean;
  /** Config keys the user must supply (webhook URL, chat ID, etc). */
  configKeys: string[];
}

export const CHANNEL_DESCRIPTORS: ChannelDescriptor[] = [
  { id: 'in_app', label: 'Bolo app', implemented: true, configKeys: [] },
  { id: 'email', label: 'Email', implemented: true, configKeys: [] },
  { id: 'slack', label: 'Slack', implemented: true, configKeys: ['webhookUrl'] },
  { id: 'discord', label: 'Discord', implemented: true, configKeys: ['webhookUrl'] },
  { id: 'teams', label: 'Microsoft Teams', implemented: true, configKeys: ['webhookUrl'] },
  { id: 'telegram', label: 'Telegram', implemented: true, configKeys: ['botToken', 'chatId'] },
  { id: 'whatsapp', label: 'WhatsApp', implemented: true, configKeys: ['phoneNumberId', 'accessToken', 'to'] },
  { id: 'google_chat', label: 'Google Chat', implemented: true, configKeys: ['webhookUrl'] },
  { id: 'matrix', label: 'Matrix', implemented: true, configKeys: ['homeserver', 'accessToken', 'roomId'] },
  { id: 'webex', label: 'Webex', implemented: true, configKeys: ['webhookUrl'] },
  { id: 'imessage', label: 'iMessage', implemented: false, configKeys: ['photonEndpoint'] },
  { id: 'sms', label: 'SMS', implemented: false, configKeys: ['to'] },
  { id: 'webhook', label: 'Generic webhook', implemented: true, configKeys: ['url'] },
];

export interface ApprovalPayload {
  requestId: string;
  requestorHandle: string;
  targetHandle: string;
  widget: string;
  widgetName?: string;
  scopes: string[];
  reason?: string;
  agentName?: string;
  expiresAt: Date;
  approveUrl: string;
  declineUrl: string;
  reviewUrl: string;
}

export interface DeliveryResult {
  channel: ChannelId;
  success: boolean;
  error?: string;
  messageId?: string;
  skipped?: boolean;
}

export interface ChannelAdapter {
  id: ChannelId;
  /**
   * Deliver an approval card/message to the channel.
   * `config` is the per-channel slice of User.approvalChannelConfig.
   */
  deliver(payload: ApprovalPayload, config: Record<string, unknown> | undefined): Promise<DeliveryResult>;
}
