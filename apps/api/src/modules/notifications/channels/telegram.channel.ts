import { Injectable } from '@nestjs/common';
import { ApprovalPayload, ChannelAdapter, DeliveryResult } from './types';
import { plainTextCard } from './format';
import { missingConfig, postJson } from './webhook-delivery';

@Injectable()
export class TelegramChannel implements ChannelAdapter {
  id = 'telegram' as const;

  async deliver(payload: ApprovalPayload, config: Record<string, unknown> | undefined): Promise<DeliveryResult> {
    const botToken = typeof config?.botToken === 'string' ? config.botToken : undefined;
    const chatId = typeof config?.chatId === 'string' || typeof config?.chatId === 'number' ? config.chatId : undefined;

    if (!botToken) return missingConfig(this.id, 'botToken');
    if (chatId === undefined) return missingConfig(this.id, 'chatId');

    const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const body = {
      chat_id: chatId,
      text: plainTextCard(payload),
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          [
            { text: 'Approve', url: payload.approveUrl },
            { text: 'Decline', url: payload.declineUrl },
          ],
          [{ text: 'Review in Bolo', url: payload.reviewUrl }],
        ],
      },
    };
    return postJson(this.id, url, body);
  }
}
