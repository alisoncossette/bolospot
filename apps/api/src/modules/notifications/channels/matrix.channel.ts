import { Injectable } from '@nestjs/common';
import { ApprovalPayload, ChannelAdapter, DeliveryResult } from './types';
import { plainTextCard } from './format';
import { missingConfig, postJson } from './webhook-delivery';

@Injectable()
export class MatrixChannel implements ChannelAdapter {
  id = 'matrix' as const;

  async deliver(payload: ApprovalPayload, config: Record<string, unknown> | undefined): Promise<DeliveryResult> {
    const homeserver = typeof config?.homeserver === 'string' ? config.homeserver.replace(/\/$/, '') : undefined;
    const accessToken = typeof config?.accessToken === 'string' ? config.accessToken : undefined;
    const roomId = typeof config?.roomId === 'string' ? config.roomId : undefined;

    if (!homeserver) return missingConfig(this.id, 'homeserver');
    if (!accessToken) return missingConfig(this.id, 'accessToken');
    if (!roomId) return missingConfig(this.id, 'roomId');

    const txnId = `bolo-${payload.requestId}`;
    const url = `${homeserver}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${encodeURIComponent(txnId)}`;
    const body = {
      msgtype: 'm.text',
      body: plainTextCard(payload),
    };

    return postJson(this.id, url, body, { extraHeaders: { Authorization: `Bearer ${accessToken}` } });
  }
}
