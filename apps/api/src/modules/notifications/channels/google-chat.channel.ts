import { Injectable } from '@nestjs/common';
import { ApprovalPayload, ChannelAdapter, DeliveryResult } from './types';
import { googleChatCard } from './format';
import { missingConfig, postJson } from './webhook-delivery';

@Injectable()
export class GoogleChatChannel implements ChannelAdapter {
  id = 'google_chat' as const;

  async deliver(payload: ApprovalPayload, config: Record<string, unknown> | undefined): Promise<DeliveryResult> {
    const webhookUrl = typeof config?.webhookUrl === 'string' ? config.webhookUrl : undefined;
    if (!webhookUrl) return missingConfig(this.id, 'webhookUrl');
    return postJson(this.id, webhookUrl, googleChatCard(payload));
  }
}
