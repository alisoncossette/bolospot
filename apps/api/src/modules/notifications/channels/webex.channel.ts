import { Injectable } from '@nestjs/common';
import { ApprovalPayload, ChannelAdapter, DeliveryResult } from './types';
import { plainTextCard } from './format';
import { missingConfig, postJson } from './webhook-delivery';

@Injectable()
export class WebexChannel implements ChannelAdapter {
  id = 'webex' as const;

  async deliver(payload: ApprovalPayload, config: Record<string, unknown> | undefined): Promise<DeliveryResult> {
    const webhookUrl = typeof config?.webhookUrl === 'string' ? config.webhookUrl : undefined;
    if (!webhookUrl) return missingConfig(this.id, 'webhookUrl');
    // Webex Incoming Webhooks accept a markdown body.
    return postJson(this.id, webhookUrl, { markdown: plainTextCard(payload) });
  }
}
