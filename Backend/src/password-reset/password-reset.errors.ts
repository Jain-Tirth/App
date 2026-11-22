import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../common/api-error';

export const passwordResetUnavailable = () =>
  new ApiException(
    HttpStatus.SERVICE_UNAVAILABLE,
    'PASSWORD_RESET_UNAVAILABLE',
    'Password reset is not available right now. Try again later.',
  );

/** One body for a wrong, expired, used or unknown code, whatever the cause. */
export const invalidResetCode = () =>
  new ApiException(
    HttpStatus.BAD_REQUEST,
    'INVALID_RESET_CODE',
    'The reset code is not valid. Request a new one.',
  );

export const passwordUnchanged = () =>
  new ApiException(
    HttpStatus.BAD_REQUEST,
    'PASSWORD_UNCHANGED',
    'The new password must be different from the current one.',
  );

export const resetRateLimited = (retryAfterSeconds: number) =>
  new ApiException(
    HttpStatus.TOO_MANY_REQUESTS,
    'RATE_LIMITED',
    'Too many password reset requests. Try again later.',
    { retryAfterSeconds },
    { 'Retry-After': String(retryAfterSeconds) },
  );
