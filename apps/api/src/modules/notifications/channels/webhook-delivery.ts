import { createHmac } from 'crypto';
import { ApprovalPayload, ChannelId, DeliveryResult } from './types';

/**
 * POST a JSON body to a webhook URL. Used by Slack/Discord/Teams/Google
 * Chat/Webex/Matrix/generic-webhook channels. If `secret` is provided,
 * signs the body with HMAC-SHA256 in the X-Bolo-Signature header.
 */
export async function postJson(
  channel: ChannelId,
  url: string,
  body: unknown,
  opts: { secret?: string; extraHeaders?: Record<string, string> } = {},
): Promise<DeliveryResult> {
  try {
    const serialized = JSON.stringify(body);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...opts.extraHeaders,
    };

    if (opts.secret) {
      const sig = createHmac('sha256', opts.secret).update(serialized).digest('hex');
      headers['X-Bolo-Signature'] = `sha256=${sig}`;
    }

    const res = await fetch(url, { method: 'POST', headers, body: serialized });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { channel, success: false, error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
    }

    // Most incoming webhooks return ok/200 with no useful id. Try to read one.
    let messageId: string | undefined;
    try {
      const json = await res.clone().json();
      messageId = json?.id || json?.ts || json?.messageId;
    } catch {
      /* non-JSON response is fine */
    }

    return { channel, success: true, messageId };
  } catch (err) {
    return { channel, success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Trim a URL for logging (drop query string and most of the path).
 * Never log a full webhook URL — the path is a shared secret.
 */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}/…`;
  } catch {
    return '[invalid url]';
  }
}

export function stubResult(channel: ChannelId, reason: string): DeliveryResult {
  return { channel, success: false, skipped: true, error: reason };
}

export function notConfigured(channel: ChannelId): DeliveryResult {
  return { channel, success: false, skipped: true, error: 'channel not configured' };
}

export function missingConfig(channel: ChannelId, key: string): DeliveryResult {
  return { channel, success: false, skipped: true, error: `missing config: ${key}` };
}

export type _Payload = ApprovalPayload; // re-export narrowed alias
