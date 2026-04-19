import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { EmailModule } from '../email/email.module';
import { AuthModule } from '../auth/auth.module';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { SlackChannel } from './channels/slack.channel';
import { DiscordChannel } from './channels/discord.channel';
import { TeamsChannel } from './channels/teams.channel';
import { GoogleChatChannel } from './channels/google-chat.channel';
import { WebexChannel } from './channels/webex.channel';
import { MatrixChannel } from './channels/matrix.channel';
import { TelegramChannel } from './channels/telegram.channel';
import { WhatsAppChannel } from './channels/whatsapp.channel';
import { WebhookChannel } from './channels/webhook.channel';
import { EmailChannel } from './channels/email.channel';
import { InAppChannel } from './channels/in-app.channel';
import { IMessageChannel, SmsChannel } from './channels/stub.channel';

@Module({
  imports: [PrismaModule, EmailModule, AuthModule, ApiKeysModule],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    SlackChannel,
    DiscordChannel,
    TeamsChannel,
    GoogleChatChannel,
    WebexChannel,
    MatrixChannel,
    TelegramChannel,
    WhatsAppChannel,
    WebhookChannel,
    EmailChannel,
    InAppChannel,
    IMessageChannel,
    SmsChannel,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
