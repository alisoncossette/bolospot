import { Injectable } from '@nestjs/common';
import { ApprovalPayload, ChannelAdapter, DeliveryResult } from './types';

/**
 * In-app delivery is a no-op: the GrantRequest row itself is what the
 * Bolo app reads at GET /grants/requests. We log a successful delivery
 * so audit/UI can show "delivered in-app".
 */
@Injectable()
export class InAppChannel implements ChannelAdapter {
  id = 'in_app' as const;

  async deliver(_payload: ApprovalPayload, _config: Record<string, unknown> | undefined): Promise<DeliveryResult> {
    return { channel: this.id, success: true };
  }
}
