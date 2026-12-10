import { AdminApiError } from './adminApiError';
import { waitMinutesText } from '../lib/passwordReset';

/**
 * Turns an error from the reopen call into a short, plain sentence. Nothing here
 * is ever a raw code, a JSON body, an HTTP status or the API's `message` field.
 * Only the reopen call uses this module; other calls are unchanged.
 */
export const GENERIC_MESSAGE = 'Something went wrong. Please try again in a moment.';

const CHOOSE_REASON = 'Choose a reason from the list and keep the notes short, then try again.';

/** One entry per code the reopen call can produce. */
export const REOPEN_ERROR_MESSAGES: Record<string, string> = {
  INVALID_STATUS_TRANSITION:
    'This profile can no longer be reopened because its status has changed.',
  INVALID_REASON_CODE: CHOOSE_REASON,
  // The backend reports an unknown reason code or over-long notes as a validation error.
  VALIDATION_ERROR: CHOOSE_REASON,
  NOT_FOUND: 'We could not find this member. Please go back to the dashboard and try again.',
  UNAUTHORIZED: 'Your session has expired. Please sign in again.',
  FORBIDDEN: 'You do not have permission to reopen profiles.',
  RATE_LIMITED: 'Too many requests. Please wait a moment and try again.',
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again in a moment.',
  NETWORK_ERROR: 'We could not reach the server. Please check your connection and try again.',
  TIMEOUT: 'That is taking too long. Please try again.',
  NON_JSON_RESPONSE: GENERIC_MESSAGE,
};

export function describeReopenError(error: unknown): string {
  if (!(error instanceof AdminApiError)) return GENERIC_MESSAGE;
  return REOPEN_ERROR_MESSAGES[error.code] ?? GENERIC_MESSAGE;
}

const CHOOSE_COOLDOWN_REASON =
  'Choose a reason from the list, check both profile IDs and keep the notes short, then try again.';

/** One entry per code the Clear cooldown call can produce. */
export const CLEAR_COOLDOWN_ERROR_MESSAGES: Record<string, string> = {
  COOLDOWN_NOT_FOUND: 'There is no active cooldown for this pair.',
  INVALID_REASON_CODE: CHOOSE_COOLDOWN_REASON,
  VALIDATION_ERROR: CHOOSE_COOLDOWN_REASON,
  UNAUTHORIZED: 'Your session has expired. Please sign in again.',
  FORBIDDEN: 'You do not have permission to clear cooldowns.',
  RATE_LIMITED: 'Too many requests. Please wait a moment and try again.',
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again in a moment.',
  NETWORK_ERROR: 'We could not reach the server. Please check your connection and try again.',
  TIMEOUT: 'That is taking too long. Please try again.',
  NON_JSON_RESPONSE: GENERIC_MESSAGE,
};

export function describeClearCooldownError(error: unknown): string {
  if (!(error instanceof AdminApiError)) return GENERIC_MESSAGE;
  return CLEAR_COOLDOWN_ERROR_MESSAGES[error.code] ?? GENERIC_MESSAGE;
}

/** Sentences of the forgot and reset password screens, also used for client-side checks. */
export const EMAIL_INVALID_MESSAGE = 'Enter a valid email address.';
export const RESET_CODE_FORMAT_MESSAGE = 'Enter the 6 digit code.';
export const NEW_PASSWORD_LENGTH_MESSAGE = 'Use 8 to 20 characters.';
export const PASSWORD_MISMATCH_MESSAGE = 'The two passwords do not match.';
export const PASSWORD_CHANGED_NOTICE = 'Your password was changed. Sign in with your new password.';
export const SENT_CODE_COPY =
  'If an account exists for that email, we have sent a 6 digit code. It is valid for 15 minutes.';

const RESET_UNAVAILABLE =
  'Password reset is not available right now. Please try again later or contact support.';

/** One entry per code the password reset calls can produce (fixed sentences only). */
export const PASSWORD_RESET_ERROR_MESSAGES: Record<string, string> = {
  INVALID_RESET_CODE: 'That code is not correct or has expired. Check the code or request a new one.',
  PASSWORD_UNCHANGED: 'Choose a password that is different from your current one.',
  PASSWORD_RESET_UNAVAILABLE: RESET_UNAVAILABLE,
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again in a moment.',
  NETWORK_ERROR: 'We could not reach the server. Please check your connection and try again.',
  TIMEOUT: 'That is taking too long. Please try again.',
  NON_JSON_RESPONSE: GENERIC_MESSAGE,
};

export type ResetField = 'email' | 'code' | 'newPassword';

export interface ResetErrorView {
  message: string;
  /** The field the server's issues named, if any. */
  field: ResetField | null;
}

function resetRateLimited(error: AdminApiError): string {
  return `Too many attempts. Please wait ${waitMinutesText(error.retryAfter)} before trying again.`;
}

/** Looks at the first word of each issue sentence ("newPassword must be ..."), never shows it. */
function validationView(error: AdminApiError, forgot: boolean): ResetErrorView {
  const named = (name: string) => error.issues.some((issue) => issue.trim().split(/\s+/)[0] === name);
  if (named('email')) return { message: EMAIL_INVALID_MESSAGE, field: 'email' };
  if (!forgot && named('code')) return { message: RESET_CODE_FORMAT_MESSAGE, field: 'code' };
  if (!forgot && named('newPassword')) return { message: NEW_PASSWORD_LENGTH_MESSAGE, field: 'newPassword' };
  return {
    message: forgot ? EMAIL_INVALID_MESSAGE : 'Some details look incorrect. Please check what you entered and try again.',
    field: forgot ? 'email' : null,
  };
}

function describePasswordResetError(error: unknown, forgot: boolean): ResetErrorView {
  if (!(error instanceof AdminApiError)) return { message: GENERIC_MESSAGE, field: null };
  if (error.code === 'VALIDATION_ERROR') return validationView(error, forgot);
  if (error.code === 'RATE_LIMITED') return { message: resetRateLimited(error), field: null };
  return { message: PASSWORD_RESET_ERROR_MESSAGES[error.code] ?? GENERIC_MESSAGE, field: null };
}

export function describeForgotPasswordError(error: unknown): ResetErrorView {
  return describePasswordResetError(error, true);
}

export function describeResetPasswordError(error: unknown): ResetErrorView {
  return describePasswordResetError(error, false);
}

/** One entry per code the phase 2 admin screens (operations, support, taxonomy, broadcasts, security, billing) can meet. */
export const OPS_ERROR_MESSAGES: Record<string, string> = {
  VALIDATION_ERROR: 'Some of the values are not accepted. Check the fields and try again.',
  MEMBER_NOT_FOUND: 'No member has that ID.',
  CONTACT_TAKEN: 'That email or mobile number already belongs to another account.',
  EVENT_IN_PAST: 'Choose a start time in the future.',
  EVENT_NOT_FOUND: 'That event no longer exists.',
  EVENT_CAPACITY_TOO_LOW: 'More members are registered than that capacity.',
  EVENT_PARTICIPANT_NOT_FOUND: 'That member is not registered for this event.',
  UNAUTHORIZED: 'Your session has expired. Please sign in again.',
  FORBIDDEN: 'You do not have permission to do this.',
  ADMIN_NETWORK_DENIED: 'The admin panel cannot be used from this network.',
  RATE_LIMITED: 'Too many requests. Please wait a moment and try again.',
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again in a moment.',
  NETWORK_ERROR: 'We could not reach the server. Please check your connection and try again.',
  TIMEOUT: 'That is taking too long. Please try again.',
  NON_JSON_RESPONSE: GENERIC_MESSAGE,
  FLAG_NOT_FOUND: 'That flag no longer exists. Refresh the list.',
  TICKET_NOT_FOUND: 'That ticket no longer exists.',
  TICKET_CLOSED: 'This ticket is closed. Reopen it before replying.',
  TAXONOMY_EXISTS: 'That value is already in the list.',
  TAXONOMY_NOT_FOUND: 'That value no longer exists. Refresh the list.',
  BROADCAST_NO_RECIPIENTS: 'Nobody is in that audience yet, so nothing was sent.',
  BROADCAST_NOT_FOUND: 'That announcement no longer exists.',
  ALERT_NOT_FOUND: 'That alert was already acknowledged or no longer exists.',
  ENTITLEMENT_NOT_FOUND: 'That feature no longer exists. Refresh the page.',
  USER_NOT_FOUND: 'No member has that user ID.',
  PLAN_NOT_FOUND: 'That plan does not exist.',
  PRICE_NOT_FOUND: 'That price no longer exists. Refresh the page.',
  PLAN_PROTECTED: 'The free plan cannot be changed this way.',
  MEMBERSHIP_NOT_FOUND: 'That membership no longer exists.',
  NOT_A_GRANT: 'Only a membership given by an admin can be revoked here. Paid memberships are refunded instead.',
  ORDER_NOT_FOUND: 'That order no longer exists.',
  ORDER_NOT_PAID: 'Only a paid order can be refunded.',
  REFUND_EXCEEDS_PAID: 'The refund is larger than what is left to refund on this order.',
  REFUND_PENDING: 'The payment provider did not answer in time. The refund may still go through and will be applied when it confirms. Do not retry.',
  REFUND_FAILED: 'The payment provider refused the refund. Nothing was changed; try again later.',
  PAYMENTS_UNAVAILABLE: 'The payment provider is not set up, so refunds cannot be made yet.',
  REPORT_NOT_FOUND: 'That report no longer exists.',
  REPORT_ALREADY_RESOLVED: 'Someone already decided this report. Refresh the queue.',
  NOT_HIDDEN: 'This member is not hidden any more.',
  KYC_FILE_CHANGED: 'This file changed after it was checked. Ask the member to upload it again.',
  ID_VIEW_REASON_REQUIRED: 'You have opened many ID documents in the last hour. Give a reason to open this one.',
  NOT_FOUND: 'We could not find this member.',
};

export function describeOpsError(error: unknown): string {
  if (!(error instanceof AdminApiError)) return GENERIC_MESSAGE;
  return OPS_ERROR_MESSAGES[error.code] ?? GENERIC_MESSAGE;
}

/** Admin sign in. A wrong email and a wrong password read the same, so the page never says which one exists. */
export const LOGIN_ERROR_MESSAGES: Record<string, string> = {
  UNAUTHORIZED: 'The email or password is not right.',
  VALIDATION_ERROR: 'Enter your email and password.',
  RATE_LIMITED: 'Too many attempts. Please wait a few minutes and try again.',
  ADMIN_NETWORK_DENIED: 'The admin panel cannot be used from this network.',
  ADMIN_STEP_UP_INVALID: 'That code is not right. Check the email and try again.',
  ADMIN_STEP_UP_EXPIRED: 'That code has expired. Sign in again to get a new one.',
  ADMIN_STEP_UP_LOCKED: 'Too many wrong codes. Sign in again to get a new one.',
  ADMIN_STEP_UP_DELIVERY_FAILED: 'We could not send the sign-in code. Please try again shortly.',
  ADMIN_DEVICE_REQUIRED: 'Please reload the admin panel and sign in again.',
  NETWORK_ERROR: 'We could not reach the server. Please check your connection and try again.',
  TIMEOUT: 'That is taking too long. Please try again.',
};

export function describeLoginError(error: unknown): string {
  if (!(error instanceof AdminApiError)) return GENERIC_MESSAGE;
  if (error.status === 401) return LOGIN_ERROR_MESSAGES.UNAUTHORIZED;
  return LOGIN_ERROR_MESSAGES[error.code] ?? GENERIC_MESSAGE;
}
