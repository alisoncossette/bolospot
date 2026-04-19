import { Injectable } from '@nestjs/common';
import { EmailService, escapeHtml } from '../../email/email.service';
import { ApprovalPayload, ChannelAdapter, DeliveryResult } from './types';

/**
 * Email delivery for approval dialogs. Uses the existing Resend-backed
 * EmailService. Sent to the target user's email on file (the dispatcher
 * supplies it via `config.to`) or to an override address if configured.
 */
@Injectable()
export class EmailChannel implements ChannelAdapter {
  id = 'email' as const;

  constructor(private email: EmailService) {}

  async deliver(payload: ApprovalPayload, config: Record<string, unknown> | undefined): Promise<DeliveryResult> {
    const to = typeof config?.to === 'string' ? config.to : undefined;
    if (!to) return { channel: this.id, success: false, skipped: true, error: 'no email address for user' };

    const from = payload.agentName ? `${payload.agentName} (@${payload.requestorHandle})` : `@${payload.requestorHandle}`;
    const subject = `${from} is requesting access to your ${payload.widgetName || payload.widget}`;
    const html = this.template(payload);

    const result = await this.email.sendEmail({ to, subject, html });
    return {
      channel: this.id,
      success: result.success,
      error: result.error,
      messageId: result.messageId,
    };
  }

  private template(p: ApprovalPayload): string {
    const from = p.agentName
      ? `${escapeHtml(p.agentName)} (@${escapeHtml(p.requestorHandle)})`
      : `@${escapeHtml(p.requestorHandle)}`;
    const widget = escapeHtml(p.widgetName || p.widget);
    const scopes = p.scopes.map((s) => escapeHtml(s)).join(', ');
    const reason = p.reason ? escapeHtml(p.reason) : '';

    return `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #0369a1 0%, #0ea5e9 100%); padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
    <h1 style="color: white; margin: 0; font-size: 22px;">Access Request</h1>
  </div>
  <div style="background: #ffffff; padding: 28px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 12px 12px;">
    <p style="font-size: 16px;"><strong>${from}</strong> is requesting access to your <strong>${widget}</strong>.</p>
    <div style="background: #f9fafb; padding: 16px; border-radius: 8px; margin: 16px 0;">
      <p style="margin: 4px 0;"><strong>Scopes:</strong> ${scopes}</p>
      ${reason ? `<p style="margin: 4px 0;"><strong>Reason:</strong> ${reason}</p>` : ''}
    </div>
    <div style="text-align: center; margin: 24px 0;">
      <a href="${p.approveUrl}" style="display: inline-block; background: #10b981; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: 600; margin: 4px;">Approve</a>
      <a href="${p.declineUrl}" style="display: inline-block; background: #ef4444; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: 600; margin: 4px;">Decline</a>
    </div>
    <p style="font-size: 13px; color: #6b7280; text-align: center;">
      <a href="${p.reviewUrl}" style="color: #0ea5e9;">Review in Bolo</a> · expires ${p.expiresAt.toISOString()}
    </p>
  </div>
</body>
</html>
`;
  }
}
