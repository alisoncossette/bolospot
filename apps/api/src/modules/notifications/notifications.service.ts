import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ApprovalPayload,
  CHANNEL_DESCRIPTORS,
  CHANNEL_IDS,
  ChannelAdapter,
  ChannelDescriptor,
  ChannelId,
  DeliveryResult,
} from './channels/types';
import { SlackChannel } from './channels/slack.channel';
import { DiscordChannel } from './channels/discord.channel';
import { TeamsChannel } from './channels/teams.channel';
import { GoogleChatChannel } from './channels/google-chat.channel';
import { WebexChannel } from './channels/webex.channel';
import { MatrixChannel } from './channels/matrix.channel';
import { TelegramChannel } from './channels/telegram.channel';
import { WhatsAppChannel } from './channels/whatsapp.channel';
import { WebhookChannel } from './channels/webhook.channel';
import { EmailChannel } from './channels/email.channel';
import { InAppChannel } from './channels/in-app.channel';
import { IMessageChannel, SmsChannel } from './channels/stub.channel';

interface DispatchInput {
  requestId: string;
  requestorHandle: string;
  targetId: string;
  targetHandle: string;
  widget: string;
  widgetName?: string;
  scopes: string[];
  reason?: string;
  agentName?: string;
  expiresAt: Date;
  /** Requester's preferred channel — added to the fan-out if target allows it. */
  channelHint?: string | null;
}

const CONFIGURABLE_CHANNELS: ChannelId[] = CHANNEL_IDS.filter((c) => c !== 'in_app' && c !== 'email');

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly adapters: Record<ChannelId, ChannelAdapter>;
  private readonly appUrl: string;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    slack: SlackChannel,
    discord: DiscordChannel,
    teams: TeamsChannel,
    googleChat: GoogleChatChannel,
    webex: WebexChannel,
    matrix: MatrixChannel,
    telegram: TelegramChannel,
    whatsapp: WhatsAppChannel,
    webhook: WebhookChannel,
    email: EmailChannel,
    inApp: InAppChannel,
    imessage: IMessageChannel,
    sms: SmsChannel,
  ) {
    this.appUrl = this.config.get<string>('APP_URL') || 'https://bolospot.com';
    this.adapters = {
      in_app: inApp,
      email,
      slack,
      discord,
      teams,
      google_chat: googleChat,
      matrix,
      webex,
      telegram,
      whatsapp,
      webhook,
      imessage,
      sms,
    };
  }

  /** Channel catalog — safe to return publicly. No user config leaked. */
  listChannels(): ChannelDescriptor[] {
    return CHANNEL_DESCRIPTORS;
  }

  /** Returns channel IDs that match the supplied hint, if valid. */
  validateChannelIds(ids: unknown): ChannelId[] {
    if (!Array.isArray(ids)) return [];
    const valid = new Set<ChannelId>(CHANNEL_IDS);
    const seen = new Set<ChannelId>();
    const out: ChannelId[] = [];
    for (const raw of ids) {
      if (typeof raw !== 'string') continue;
      const id = raw.toLowerCase() as ChannelId;
      if (valid.has(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  /**
   * Read the user's approval-channel preferences.
   * `in_app` is always returned as enabled. Secrets in the per-channel
   * config are NOT returned — only the set of configured keys.
   */
  async getUserPreferences(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { approvalChannels: true, approvalChannelConfig: true },
    });
    const enabled = new Set<ChannelId>(['in_app']);
    for (const id of this.validateChannelIds(user?.approvalChannels)) enabled.add(id);

    const raw = (user?.approvalChannelConfig as Record<string, Record<string, unknown>> | null) || {};
    const configured: Record<string, string[]> = {};
    for (const channel of CONFIGURABLE_CHANNELS) {
      const cfg = raw[channel];
      if (cfg && typeof cfg === 'object') {
        configured[channel] = Object.keys(cfg);
      }
    }

    return {
      channels: Array.from(enabled),
      configured,
      available: CHANNEL_DESCRIPTORS,
    };
  }

  /**
   * Update the user's enabled channels. Does NOT touch config (use
   * updateUserChannelConfig for that). Validates the incoming ids.
   */
  async setUserChannels(userId: string, channels: string[]) {
    const cleaned = this.validateChannelIds(channels);
    // Always include in_app so the user never locks themselves out.
    if (!cleaned.includes('in_app')) cleaned.unshift('in_app');

    await this.prisma.user.update({
      where: { id: userId },
      data: { approvalChannels: cleaned },
    });
    return { channels: cleaned };
  }

  /**
   * Merge per-channel config. `config` is keyed by channel id. Passing
   * an empty object for a channel clears its config. Unknown keys are
   * dropped for safety.
   */
  async updateUserChannelConfig(userId: string, patch: Record<string, Record<string, unknown> | null>) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { approvalChannelConfig: true },
    });
    const current = (user?.approvalChannelConfig as Record<string, Record<string, unknown>> | null) || {};
    const next: Record<string, Record<string, unknown>> = { ...current };

    for (const channel of CONFIGURABLE_CHANNELS) {
      if (!(channel in patch)) continue;
      const value = patch[channel];
      if (value === null) {
        delete next[channel];
        continue;
      }
      if (!value || typeof value !== 'object') continue;
      const allowed = CHANNEL_DESCRIPTORS.find((d) => d.id === channel)?.configKeys || [];
      const cleaned: Record<string, unknown> = {};
      for (const key of allowed) {
        if (key in value) cleaned[key] = value[key];
      }
      next[channel] = cleaned;
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: { approvalChannelConfig: next as object },
    });
    return this.getUserPreferences(userId);
  }

  /**
   * Deliver an approval dialog to every channel the target has enabled.
   * Safe to call fire-and-forget; writes per-channel results back onto
   * the GrantRequest row. Never throws — delivery failures are logged.
   */
  async dispatchApproval(input: DispatchInput): Promise<DeliveryResult[]> {
    const target = await this.prisma.user.findUnique({
      where: { id: input.targetId },
      select: { email: true, approvalChannels: true, approvalChannelConfig: true },
    });

    const enabled = new Set<ChannelId>(['in_app']);
    for (const id of this.validateChannelIds(target?.approvalChannels)) enabled.add(id);

    // Honor the requester's hint only if the target has pre-authorized it.
    const hint = typeof input.channelHint === 'string' ? (input.channelHint.toLowerCase() as ChannelId) : null;
    if (hint && !enabled.has(hint)) {
      this.logger.debug(`Channel hint '${hint}' dropped — not enabled by @${input.targetHandle}`);
    }

    const rawConfig = (target?.approvalChannelConfig as Record<string, Record<string, unknown>> | null) || {};
    const payload: ApprovalPayload = {
      requestId: input.requestId,
      requestorHandle: input.requestorHandle,
      targetHandle: input.targetHandle,
      widget: input.widget,
      widgetName: input.widgetName,
      scopes: input.scopes,
      reason: input.reason,
      agentName: input.agentName,
      expiresAt: input.expiresAt,
      approveUrl: `${this.appUrl}/r/${input.requestId}?a=approve`,
      declineUrl: `${this.appUrl}/r/${input.requestId}?a=decline`,
      reviewUrl: `${this.appUrl}/dashboard/requests/${input.requestId}`,
    };

    const jobs: Promise<DeliveryResult>[] = [];
    for (const id of enabled) {
      const adapter = this.adapters[id];
      if (!adapter) continue;

      let config: Record<string, unknown> | undefined = rawConfig[id];
      // Email channel auto-uses the user's account email if no override.
      if (id === 'email' && target?.email && !config?.to) {
        config = { ...(config || {}), to: target.email };
      }
      jobs.push(
        adapter.deliver(payload, config).catch((err) => ({
          channel: id,
          success: false,
          error: err instanceof Error ? err.message : String(err),
        })),
      );
    }

    const results = await Promise.all(jobs);

    // Persist delivery results for audit / retry UX. Fire-and-forget.
    this.prisma.grantRequest
      .update({
        where: { id: input.requestId },
        data: { deliveryResults: { at: new Date().toISOString(), results } as object },
      })
      .catch((err) => this.logger.error(`Failed to persist delivery results: ${err.message}`));

    const summary = results
      .map((r) => `${r.channel}=${r.success ? 'ok' : r.skipped ? 'skip' : 'fail'}`)
      .join(' ');
    this.logger.log(`Approval dispatched for ${input.requestId} → ${summary}`);

    return results;
  }
}
