import { Body, Controller, Get, Put, UseGuards, Request, ForbiddenException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiBody, ApiSecurity } from '@nestjs/swagger';
import { NotificationsService } from './notifications.service';
import { SessionAuthGuard } from '../auth/guards/session-auth.guard';
import { ApiKeyGuard } from '../api-keys/api-key.guard';
import { ApiKeyThrottleGuard, RateLimit } from '../api-keys/api-key-throttle.guard';

@ApiTags('notifications')
@Controller()
export class NotificationsController {
  constructor(private notifications: NotificationsService) {}

  @Get('approval-channels')
  @ApiOperation({
    summary: 'List approval channels',
    description: 'All channels Bolo can deliver approval dialogs to, with required config keys.',
  })
  listChannels() {
    return { channels: this.notifications.listChannels() };
  }

  @Get('users/me/approval-channels')
  @UseGuards(SessionAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get my approval channels',
    description: 'Which messaging surfaces deliver approval dialogs to me. Secrets are not returned.',
  })
  async getMine(@Request() req: any) {
    return this.notifications.getUserPreferences(req.user.id);
  }

  @Put('users/me/approval-channels')
  @UseGuards(SessionAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update my approval channels',
    description: 'Set the list of channels and (optionally) per-channel config in one call.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        channels: {
          type: 'array',
          items: { type: 'string' },
          example: ['in_app', 'slack', 'email'],
        },
        config: {
          type: 'object',
          example: {
            slack: { webhookUrl: 'https://hooks.slack.com/services/…' },
            telegram: { botToken: '…', chatId: '12345' },
          },
        },
      },
    },
  })
  async updateMine(
    @Request() req: any,
    @Body() body: { channels?: string[]; config?: Record<string, Record<string, unknown> | null> },
  ) {
    if (Array.isArray(body.channels)) {
      await this.notifications.setUserChannels(req.user.id, body.channels);
    }
    if (body.config && typeof body.config === 'object') {
      await this.notifications.updateUserChannelConfig(req.user.id, body.config);
    }
    return this.notifications.getUserPreferences(req.user.id);
  }

  @Get('users/me/approval-channels/key')
  @UseGuards(ApiKeyGuard, ApiKeyThrottleGuard)
  @RateLimit(60, 60)
  @ApiSecurity('api-key')
  @ApiOperation({
    summary: 'Get my approval channels (API key)',
    description: 'Identity from the API key. Secrets are not returned.',
  })
  async getMineByKey(@Request() req: any) {
    if (!req.apiKeyUser?.id) {
      throw new ForbiddenException('API key must belong to a registered user');
    }
    return this.notifications.getUserPreferences(req.apiKeyUser.id);
  }
}
