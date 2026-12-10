import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../common/api-error';
import type { ContactKind, IneligibleReason } from './chat-rules';

/** Unknown conversation or one the caller is not part of: same body, nothing leaks. */
export const conversationNotFound = () =>
  new ApiException(HttpStatus.NOT_FOUND, 'CONVERSATION_NOT_FOUND', 'This conversation is not available.');

export const messageNotFound = () =>
  new ApiException(HttpStatus.NOT_FOUND, 'MESSAGE_NOT_FOUND', 'This message is not available.');

export const chatNotAllowed = (reason: IneligibleReason) =>
  new ApiException(HttpStatus.FORBIDDEN, 'CHAT_NOT_ALLOWED', 'You cannot chat with this member right now.', { reason });

export const conversationFrozen = () =>
  new ApiException(
    HttpStatus.CONFLICT,
    'CONVERSATION_FROZEN',
    'This conversation is paused while our team reviews a report.',
  );

export const conversationClosed = () =>
  new ApiException(HttpStatus.CONFLICT, 'CONVERSATION_CLOSED', 'This conversation has ended.');

export const contactConfirmationRequired = (kinds: ContactKind[]) =>
  new ApiException(
    HttpStatus.CONFLICT,
    'CONTACT_CONFIRMATION_REQUIRED',
    'Your message contains contact details. Confirm that you want to share them.',
    { kinds },
  );

export const messageBlocked = () =>
  new ApiException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'MESSAGE_BLOCKED',
    'This message breaks our community guidelines and was not sent.',
  );

export const invalidMessage = () =>
  new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'Request validation failed.', {
    issues: ['content must be 1 to 2000 characters'],
  });

export const chatRateLimited = (retryAfterSeconds: number) =>
  new ApiException(
    HttpStatus.TOO_MANY_REQUESTS,
    'RATE_LIMITED',
    'You are sending messages too quickly. Try again later.',
    { retryAfterSeconds },
    { 'Retry-After': String(retryAfterSeconds) },
  );

export const cannotBlockSelf = () =>
  new ApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'Request validation failed.', {
    issues: ['you cannot block yourself'],
  });
