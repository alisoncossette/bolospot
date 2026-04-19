import { Injectable } from '@nestjs/common';
import { ApprovalPayload, ChannelAdapter, DeliveryResult } from './types';
import { teamsCard } from './format';
import { missingConfig, postJson } from './webhook-delivery';

@Injectable()
export class TeamsChannel implements ChannelAdapter {
  id = 'teams' as const;

  async deliver(payload: ApprovalPayload, config: Record<string, unknown> | undefined): Promise<DeliveryResult> {
    const webhookUrl = typeof config?.webhookUrl === 'string' ? config.webhookUrl : undefined;
    if (!webhookUrl) return missingConfig(this.id, 'webhookUrl');
    return postJson(this.id, webhookUrl, teamsCard(payload));
  }
}
