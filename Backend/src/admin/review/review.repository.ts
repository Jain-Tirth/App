import type {
  ProfileAccountStatus,
  ProfileReviewStatus,
} from '../../profiles/profile-status';
import type {
  AuditContext,
  DecisionInput,
  DecisionOutcome,
  QueueRow,
  ReviewSubject,
  ReviewTransition,
} from './review.types';

export const REVIEW_REPOSITORY = Symbol('REVIEW_REPOSITORY');
export const REVIEW_CLOCK = Symbol('REVIEW_CLOCK');

export interface DocumentViewEntry {
  adminId: string;
  targetId: string;
  audit: AuditContext;
  now: Date;
  /** Required once the admin is past the hourly limit (SEC-17); kept in the audit row. */
  reason?: string;
}

/** The member state a decision is made against, read under the row lock. */
export interface ReviewState {
  accountStatus: ProfileAccountStatus;
  profileReviewStatus: ProfileReviewStatus;
  kycStatus: string | null;
  hasPhoto: boolean;
  hasIdDocument: boolean;
}

/**
 * Persistence port for manual KYC review. `applyDecision` locks the member row,
 * calls `decide` with the locked state and, when it returns, applies the status
 * change and writes the one audit row in the same transaction. When `decide`
 * throws, nothing is written.
 */
export interface ReviewRepository {
  /** Members whose photo and ID are both attached and whose case needs review. */
  listAwaitingReview(): Promise<QueueRow[]>;
  findSubject(userId: string): Promise<ReviewSubject | null>;
  recordDocumentView(entry: DocumentViewEntry): Promise<void>;
  /** ID-document views by one admin since a time (SEC-17 bulk-view limit). */
  countDocumentViews(adminId: string, since: Date): Promise<number>;
  /**
   * Count and record in one step per admin, so parallel requests cannot all pass the limit together.
   * 'needsReason': the admin is at the limit and gave no reason (nothing recorded). 'beyondLimit': recorded, past the limit.
   */
  recordDocumentViewWithinLimit(entry: DocumentViewEntry, since: Date, perHour: number): Promise<'ok' | 'beyondLimit' | 'needsReason'>;
  applyDecision(
    input: DecisionInput,
    decide: (state: ReviewState) => ReviewTransition,
  ): Promise<DecisionOutcome>;
}
