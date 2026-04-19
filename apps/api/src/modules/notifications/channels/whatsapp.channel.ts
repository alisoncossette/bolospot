import { Injectable } from '@nestjs/common';
import { ApprovalPayload, ChannelAdapter, DeliveryResult } from './types';
import { plainTextCard } from './format';
import { missingConfig, postJson } from './webhook-delivery';

/**
 * WhatsApp Cloud API text-message delivery. Interactive CTA buttons
 * require a pre-approved message template; we fall back to a plain text
 * body with the approve/decline URLs inline. Users can upgrade to a
 * template-based card by extending this adapter.
 */
@Injectable()
export class WhatsAppChannel implements ChannelAdapter {
  id = 'whatsapp' as const;

  async deliver(payload: ApprovalPayload, config: Record<string, unknown> | undefined): Promise<DeliveryResult> {
    const phoneNumberId = typeof config?.phoneNumberId === 'string' ? config.phoneNumberId : undefined;
    const accessToken = typeof config?.accessToken === 'string' ? config.accessToken : undefined;
    const to = typeof config?.to === 'string' ? config.to : undefined;

    if (!phoneNumberId) return missingConfig(this.id, 'phoneNumberId');
    if (!accessToken) return missingConfig(this.id, 'accessToken');
    if (!to) return missingConfig(this.id, 'to');

    const url = `https://graph.facebook.com/v19.0/${phoneNumberId}/messages`;
    const body = {
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { preview_url: true, body: plainTextCard(payload) },
    };
    return postJson(this.id, url, body, { extraHeaders: { Authorization: `Bearer ${accessToken}` } });
  }
}
