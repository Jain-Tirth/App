import type { NotificationCode } from './notification-catalogue';
import { describeFields, type TrackedProfileField } from './notifications.types';

/**
 * Template values and the deep link. Spec/06 section 6.5: never contact
 * details, ID numbers, document data or profile field values; `url` is an
 * /app/... path.
 */
export interface NotificationData {
  url: string;
  [name: string]: string | string[];
}

export interface EmitInput {
  code: NotificationCode;
  recipientId: string;
  data: NotificationData;
  /** One in-app row per (recipientId, idempotencyKey). */
  idempotencyKey: string;
}

/**
 * The one place each wired domain event becomes an EmitInput, so the payload
 * scan test covers exactly what production emits.
 */
export const notificationEvents = {
  profileSubmitted(userId: string, submittedAt: Date): EmitInput {
    return {
      code: 'profile.submitted',
      recipientId: userId,
      data: { url: '/app' },
      idempotencyKey: `profile.submitted:${submittedAt.toISOString()}`,
    };
  },

  profileDecision(
    code: 'profile.approved' | 'profile.needs_changes' | 'profile.rejected',
    userId: string,
    decidedAt: Date,
  ): EmitInput {
    return {
      code,
      recipientId: userId,
      data: { url: '/app' },
      idempotencyKey: `${code}:${decidedAt.toISOString()}`,
    };
  },

  interestReceived(receiverId: string, interestId: string): EmitInput {
    return {
      code: 'interest.received',
      recipientId: receiverId,
      data: { url: '/app/interests?tab=received', interestId },
      idempotencyKey: `interest.received:${interestId}`,
    };
  },

  interestAnswered(
    code: 'interest.accepted' | 'interest.declined',
    senderId: string,
    interestId: string,
  ): EmitInput {
    return {
      code,
      recipientId: senderId,
      data: { url: '/app/interests?tab=sent', interestId },
      idempotencyKey: `${code}:${interestId}`,
    };
  },

  /** Generic text only; the message content never goes into a notification (spec/06 7.5). */
  newMessage(recipientId: string, conversationId: string, messageId: string): EmitInput {
    return {
      code: 'message.new',
      recipientId,
      data: { url: `/app/chat/${conversationId}`, conversationId },
      idempotencyKey: `message.new:${messageId}`,
    };
  },

  /** A payment settled: the plan is active (also the renewal confirmation). */
  membershipActivated(userId: string, orderId: string, planName: string, endsAt: Date): EmitInput {
    return {
      code: 'membership.renewed',
      recipientId: userId,
      data: { url: '/app/billing', planName, endDate: endsAt.toISOString().slice(0, 10) },
      idempotencyKey: `membership.renewed:${orderId}`,
    };
  },

  /** `stage` is 3d, 1d or expired; one notification per stage per membership. */
  membershipExpiring(userId: string, membershipId: string, stage: '3d' | '1d' | 'expired', planName: string, endsAt: Date): EmitInput {
    const when = { '3d': 'ends in 3 days', '1d': 'ends tomorrow', expired: 'has ended' }[stage];
    return {
      code: 'membership.expiring',
      recipientId: userId,
      data: { url: '/app/billing', planName, endDate: endsAt.toISOString().slice(0, 10), when },
      idempotencyKey: `membership.expiring:${membershipId}:${stage}`,
    };
  },

  paymentFailed(userId: string, providerPaymentId: string): EmitInput {
    return {
      code: 'payment.failed',
      recipientId: userId,
      data: { url: '/app/billing' },
      idempotencyKey: `payment.failed:${providerPaymentId}`,
    };
  },

  refundIssued(userId: string, refundId: string, amountLabel: string): EmitInput {
    return {
      code: 'membership.refunded',
      recipientId: userId,
      data: { url: '/app/billing', amount: amountLabel },
      idempotencyKey: `membership.refunded:${refundId}`,
    };
  },

  supportReply(userId: string, ticketId: string, messageId: string, subject: string): EmitInput {
    return {
      code: 'support.reply',
      recipientId: userId,
      data: { url: `/app/support/${ticketId}`, subject },
      idempotencyKey: `support.reply:${messageId}`,
    };
  },

  /** `broadcastId` is in the data so the delivery dashboard can count what happened to each announcement. */
  broadcast(userId: string, broadcastId: string, title: string, message: string): EmitInput {
    return {
      code: 'system.broadcast',
      recipientId: userId,
      data: { url: '/app', title, message, broadcastId },
      idempotencyKey: `system.broadcast:${broadcastId}`,
    };
  },

  mutualMatch(recipientId: string, interestId: string): EmitInput {
    return {
      code: 'match.mutual',
      recipientId,
      data: { url: '/app/interests?tab=accepted', interestId },
      idempotencyKey: `match.mutual:${interestId}`,
    };
  },

  deletionScheduled(userId: string, requestedAt: Date, purgeAt: Date): EmitInput {
    return {
      code: 'account.deletion_scheduled',
      recipientId: userId,
      data: { url: '/app/settings', purgeDate: purgeAt.toISOString().slice(0, 10) },
      idempotencyKey: `account.deletion_scheduled:${requestedAt.toISOString()}`,
    };
  },

  /** Field names only, never the old or new values. */
  profileUpdated(
    recipientId: string,
    subject: { profileRef: string; fields: readonly TrackedProfileField[] },
    changedAt: Date,
  ): EmitInput {
    return {
      code: 'profile.updated',
      recipientId,
      data: {
        url: `/app/profile/${subject.profileRef}`,
        profileRef: subject.profileRef,
        fields: [...subject.fields],
        changed: describeFields(subject.fields).toLowerCase(),
      },
      idempotencyKey: `profile.updated:${subject.profileRef}:${changedAt.toISOString()}`,
    };
  },
};
