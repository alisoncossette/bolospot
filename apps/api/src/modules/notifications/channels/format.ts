import { ApprovalPayload } from './types';

/** Plain-text approval message used as a fallback across channels. */
export function plainTextCard(p: ApprovalPayload): string {
  const scopes = p.scopes.join(', ');
  const from = p.agentName ? `${p.agentName} (@${p.requestorHandle})` : `@${p.requestorHandle}`;
  return [
    `${from} is requesting access to your ${p.widgetName || p.widget}.`,
    `Scopes: ${scopes}`,
    p.reason ? `Reason: ${p.reason}` : undefined,
    `Approve: ${p.approveUrl}`,
    `Decline: ${p.declineUrl}`,
    `Review: ${p.reviewUrl}`,
    `Expires: ${p.expiresAt.toISOString()}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** Slack block-kit payload. Also works for Mattermost / Rocket.Chat clones. */
export function slackBlocks(p: ApprovalPayload) {
  const from = p.agentName ? `*${p.agentName}* (@${p.requestorHandle})` : `@${p.requestorHandle}`;
  return {
    text: `${from} requests access to your ${p.widgetName || p.widget}`,
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `${from} is requesting access to your *${p.widgetName || p.widget}*.\n*Scopes:* ${p.scopes.join(', ')}${p.reason ? `\n*Reason:* ${p.reason}` : ''}`,
        },
      },
      {
        type: 'actions',
        elements: [
          { type: 'button', text: { type: 'plain_text', text: 'Approve' }, style: 'primary', url: p.approveUrl },
          { type: 'button', text: { type: 'plain_text', text: 'Decline' }, style: 'danger', url: p.declineUrl },
          { type: 'button', text: { type: 'plain_text', text: 'Review in Bolo' }, url: p.reviewUrl },
        ],
      },
    ],
  };
}

/** Discord embed + button-style links (Discord webhooks don't support buttons). */
export function discordEmbed(p: ApprovalPayload) {
  const from = p.agentName ? `${p.agentName} (@${p.requestorHandle})` : `@${p.requestorHandle}`;
  return {
    content: `${from} requests access to your ${p.widgetName || p.widget}`,
    embeds: [
      {
        title: `Access request: ${p.widgetName || p.widget}`,
        description: `**Scopes:** ${p.scopes.join(', ')}${p.reason ? `\n**Reason:** ${p.reason}` : ''}\n\n[Approve](${p.approveUrl}) · [Decline](${p.declineUrl}) · [Review](${p.reviewUrl})`,
        color: 0x0ea5e9,
        footer: { text: `Expires ${p.expiresAt.toISOString()}` },
      },
    ],
  };
}

/** Microsoft Teams adaptive-card-in-message-card format. */
export function teamsCard(p: ApprovalPayload) {
  const from = p.agentName ? `${p.agentName} (@${p.requestorHandle})` : `@${p.requestorHandle}`;
  return {
    '@type': 'MessageCard',
    '@context': 'https://schema.org/extensions',
    summary: `Access request from ${from}`,
    themeColor: '0EA5E9',
    title: `${from} requests access`,
    sections: [
      {
        activityTitle: p.widgetName || p.widget,
        facts: [
          { name: 'Scopes', value: p.scopes.join(', ') },
          { name: 'Reason', value: p.reason || '—' },
          { name: 'Expires', value: p.expiresAt.toISOString() },
        ],
      },
    ],
    potentialAction: [
      { '@type': 'OpenUri', name: 'Approve', targets: [{ os: 'default', uri: p.approveUrl }] },
      { '@type': 'OpenUri', name: 'Decline', targets: [{ os: 'default', uri: p.declineUrl }] },
      { '@type': 'OpenUri', name: 'Review in Bolo', targets: [{ os: 'default', uri: p.reviewUrl }] },
    ],
  };
}

/** Google Chat card v2. */
export function googleChatCard(p: ApprovalPayload) {
  const from = p.agentName ? `${p.agentName} (@${p.requestorHandle})` : `@${p.requestorHandle}`;
  return {
    cardsV2: [
      {
        cardId: p.requestId,
        card: {
          header: { title: `${from} requests access`, subtitle: p.widgetName || p.widget },
          sections: [
            {
              widgets: [
                { textParagraph: { text: `<b>Scopes:</b> ${p.scopes.join(', ')}` } },
                p.reason ? { textParagraph: { text: `<b>Reason:</b> ${p.reason}` } } : undefined,
                {
                  buttonList: {
                    buttons: [
                      { text: 'Approve', onClick: { openLink: { url: p.approveUrl } } },
                      { text: 'Decline', onClick: { openLink: { url: p.declineUrl } } },
                      { text: 'Review', onClick: { openLink: { url: p.reviewUrl } } },
                    ],
                  },
                },
              ].filter(Boolean),
            },
          ],
        },
      },
    ],
  };
}

/** Generic JSON payload for `webhook` and stub channels — keep stable. */
export function genericPayload(p: ApprovalPayload) {
  return {
    type: 'bolo.access_request',
    requestId: p.requestId,
    requestorHandle: p.requestorHandle,
    targetHandle: p.targetHandle,
    widget: p.widget,
    widgetName: p.widgetName,
    scopes: p.scopes,
    reason: p.reason,
    agentName: p.agentName,
    expiresAt: p.expiresAt.toISOString(),
    actions: {
      approveUrl: p.approveUrl,
      declineUrl: p.declineUrl,
      reviewUrl: p.reviewUrl,
    },
  };
}
