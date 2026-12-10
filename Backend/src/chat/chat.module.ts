import { Module } from '@nestjs/common';
import { hkdfSync } from 'node:crypto';
import { env } from '../config/env';
import { EntitlementsModule } from '../entitlements/entitlements.module';
import { AesGcmIdNumberCipher } from '../kyc/id-number.cipher';
import { NotificationsModule } from '../notifications/notifications.module';
import { ChatEvents } from './chat-events';
import { BlocksController, ChatController } from './chat.controller';
import { CHAT_CIPHER, CHAT_CLOCK, CHAT_CONFIG, ChatService } from './chat.service';

/** CHAT_ENCRYPTION_KEY, or a key derived from KYC_ENCRYPTION_KEY so the two never coincide. */
export function chatKey(): Buffer {
  const configured = env.chat.encryptionKey;
  if (configured) return Buffer.from(configured, 'base64');
  return Buffer.from(hkdfSync('sha256', env.kycEncryptionKey, Buffer.alloc(0), Buffer.from('dhobi-chat-messages-v1'), 32));
}

@Module({
  imports: [EntitlementsModule, NotificationsModule],
  controllers: [ChatController, BlocksController],
  providers: [
    ChatService,
    ChatEvents,
    { provide: CHAT_CONFIG, useFactory: () => ({ requireMutualMatch: env.chat.requireMutualMatch, requirePrime: env.chat.requirePrime }) },
    { provide: CHAT_CIPHER, useFactory: () => new AesGcmIdNumberCipher(chatKey()) },
    { provide: CHAT_CLOCK, useValue: () => new Date() },
  ],
  exports: [ChatService, ChatEvents],
})
export class ChatModule {}
