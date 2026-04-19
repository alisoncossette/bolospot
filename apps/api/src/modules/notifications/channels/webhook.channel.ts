import { Injectable } from '@nestjs/common';
import { ApprovalPayload, ChannelAdapter, DeliveryResult } from './types';
import { genericPayload } from './format';
import { missingConfig, postJson } from './webhook-delivery';

/**
 * Generic webhook: POST the canonical Bolo payload to a user-supplied
 * URL. Optional `secret` enables HMAC-SHA256 signing for verification.
 */
@Injectable()
export class WebhookChannel implements ChannelAdapter {
  id = 'webhook' as const;

  async deliver(payload: ApprovalPayload, config: Record<string, unknown> | undefined): Promise<DeliveryResult> {
    const url = typeof config?.url === 'string' ? config.url : undefined;
    const secret = typeof config?.secret === 'string' ? config.secret : undefined;
    if (!url) return missingConfig(this.id, 'url');
    return postJson(this.id, url, genericPayload(payload), { secret });
  }
}
