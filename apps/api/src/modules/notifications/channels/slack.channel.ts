import { Injectable } from '@nestjs/common';
import { ApprovalPayload, ChannelAdapter, DeliveryResult } from './types';
import { slackBlocks } from './format';
import { missingConfig, postJson } from './webhook-delivery';

@Injectable()
export class SlackChannel implements ChannelAdapter {
  id = 'slack' as const;

  async deliver(payload: ApprovalPayload, config: Record<string, unknown> | undefined): Promise<DeliveryResult> {
    const webhookUrl = typeof config?.webhookUrl === 'string' ? config.webhookUrl : undefined;
    if (!webhookUrl) return missingConfig(this.id, 'webhookUrl');
    return postJson(this.id, webhookUrl, slackBlocks(payload));
  }
}
