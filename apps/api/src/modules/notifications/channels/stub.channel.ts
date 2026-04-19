import { Injectable } from '@nestjs/common';
import { ApprovalPayload, ChannelAdapter, ChannelId, DeliveryResult } from './types';
import { stubResult } from './webhook-delivery';

/**
 * Placeholder adapter for channels that require infrastructure Bolo
 * does not ship with yet (iMessage needs Photon / a Mac relay; SMS
 * needs a Twilio-style provider). Present so users can still enable
 * the channel in their preferences; delivery is skipped with an
 * explanatory result that the UI can surface.
 */
abstract class BaseStubChannel implements ChannelAdapter {
  abstract id: ChannelId;
  abstract reason: string;

  async deliver(_payload: ApprovalPayload, _config: Record<string, unknown> | undefined): Promise<DeliveryResult> {
    return stubResult(this.id, this.reason);
  }
}

@Injectable()
export class IMessageChannel extends BaseStubChannel {
  id = 'imessage' as const;
  reason = 'iMessage requires a Photon/Mac relay — not configured';
}

@Injectable()
export class SmsChannel extends BaseStubChannel {
  id = 'sms' as const;
  reason = 'SMS requires a Twilio-compatible provider — not configured';
}
