import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { ApiException } from '../../common/api-error';
import { evaluateAgeGate, type AgeMinimums } from '../../profiles/age-gate';
import { transitionKycStatus } from '../../kyc/kyc.domain';
import { KYC_MAX_FILE_BYTES, KYC_URL_TTL_SECONDS, type KycStatus } from '../../kyc/kyc.types';
import { transitionProfileStatus } from '../../profiles/profile-status';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
} from '../../storage/object-storage';
import { validateReasonCode } from './reason-codes';
import {
  REVIEW_CLOCK,
  REVIEW_REPOSITORY,
  type ReviewRepository,
  type ReviewState,
} from './review.repository';
import { readSla } from './sla';
import {
  REVIEW_NOTES_MAX,
  type AuditContext,
  type BusinessHoursConfig,
  type QueueItem,
  type ReviewDecision,
  type ReviewSection,
  type ReviewSubject,
  type ReviewTransition,
} from './review.types';

export const REVIEW_BUSINESS_HOURS = Symbol('REVIEW_BUSINESS_HOURS');
export const REVIEW_AGE_MINIMUMS = Symbol('REVIEW_AGE_MINIMUMS');
export const REVIEW_ID_VIEW_POLICY = Symbol('REVIEW_ID_VIEW_POLICY');

/**
 * SEC-17 bulk ID views: past `perHour` views by one admin in the last hour, each further view needs a written
 * reason (kept in the audit row) and `onBeyondLimit` counts it as a security signal, which raises an alert.
 */
export interface IdViewPolicy {
  perHour: number;
  onBeyondLimit(): Promise<void>;
}

const HOUR_MS = 60 * 60 * 1000;
export const ID_VIEW_REASON_MIN = 5;
export const ID_VIEW_REASON_MAX = 300;

export interface DecisionRequest {
  reasonCode?: string;
  notes?: string;
  sections?: ReviewSection[];
}

/** Every decision is a profile event; `reopen` is the only one without a KYC event. */
const EVENT_BY_DECISION = {
  approve: 'approve',
  reject: 'reject',
  requestChanges: 'requestChanges',
  reopen: 'reopen',
} as const;

const MESSAGE_BY_DECISION = {
  approve: 'Profile approved successfully.',
  reject: 'Profile rejected successfully.',
  requestChanges: 'Changes requested successfully.',
  reopen: 'Profile reopened for changes.',
} as const;

@Injectable()
export class AdminReviewService {
  constructor(
    @Inject(REVIEW_REPOSITORY) private readonly repository: ReviewRepository,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(REVIEW_CLOCK) private readonly clock: () => Date,
    @Inject(REVIEW_BUSINESS_HOURS) private readonly hours: BusinessHoursConfig,
    @Inject(REVIEW_AGE_MINIMUMS) private readonly minimums: AgeMinimums,
    @Optional() @Inject(REVIEW_ID_VIEW_POLICY) private readonly idViews?: IdViewPolicy,
  ) {}

  async listQueue(): Promise<{ total: number; profiles: QueueItem[] }> {
    const now = this.clock();
    const rows = await this.repository.listAwaitingReview();
    const profiles = rows
      .slice()
      .sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime())
      .map((row) => ({
        userId: row.userId,
        profileUid: row.profileUid,
        name: row.name,
        submittedAt: row.submittedAt.toISOString(),
        ...readSla(row.submittedAt, now, this.hours),
      }));

    return { total: profiles.length, profiles };
  }

  async getWorkspace(userId: string) {
    const subject = await this.requireSubmission(userId);
    const photo = subject.photo as NonNullable<ReviewSubject['photo']>;
    const idDocument = subject.idDocument as NonNullable<ReviewSubject['idDocument']>;
    await this.assertFileUnchanged(photo);
    await this.assertFileUnchanged(idDocument);
    const photoUrl = await this.storage.createReadUrl({
      key: photo.storageKey,
      expiresInSeconds: KYC_URL_TTL_SECONDS,
    });
    const { age, ageCheck } = this.checkAge(subject);

    return {
      userId: subject.userId,
      profileUid: subject.profileUid,
      name: subject.name,
      dateOfBirth: subject.dateOfBirth,
      age,
      ageCheck,
      accountStatus: subject.accountStatus,
      kycStatus: subject.kycStatus,
      submittedAt: subject.submittedAt?.toISOString() ?? null,
      documentType: subject.documentType,
      idNumberMasked: subject.idNumberLast4 ? `****${subject.idNumberLast4}` : null,
      photo: {
        url: photoUrl.url,
        expiresAt: photoUrl.expiresAt.toISOString(),
        contentType: photo.contentType,
      },
      idDocument: {
        href: `/api/v1/admin/profiles/${subject.userId}/id-document`,
        contentType: idDocument.contentType,
      },
    };
  }

  /**
   * The member's upload link stays usable for a few minutes, so a file could be replaced after it was checked.
   * Before a reviewer is shown it, the stored bytes are compared with the checksum recorded at the check.
   */
  private async assertFileUnchanged(media: { storageKey: string; checksum?: string | null }): Promise<void> {
    if (!media.checksum) return;
    const stored = await this.storage.inspect(media.storageKey, KYC_MAX_FILE_BYTES + 1);
    // A missing file is not a swap (the signed link would simply fail to open); different bytes under the same key are.
    if (stored && stored.sha256Hex !== media.checksum.toLowerCase()) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'KYC_FILE_CHANGED',
        'This file changed after it was checked. Ask the member to upload it again.',
      );
    }
  }

  /** Every call that hands out the ID image is audited before the URL is returned. */
  async openIdDocument(userId: string, adminId: string, audit: AuditContext, reason?: string) {
    const subject = await this.requireSubmission(userId);
    const idDocument = subject.idDocument as NonNullable<ReviewSubject['idDocument']>;
    await this.assertFileUnchanged(idDocument);
    const now = this.clock();
    const why = reason?.trim() ? reason.trim().slice(0, ID_VIEW_REASON_MAX) : undefined;

    const entry = { adminId, targetId: userId, audit, now, ...(why && why.length >= ID_VIEW_REASON_MIN ? { reason: why } : {}) };
    if (this.idViews) {
      // Counting and recording happen together, so parallel requests cannot all slip under the limit.
      const outcome = await this.repository.recordDocumentViewWithinLimit(entry, new Date(now.getTime() - HOUR_MS), this.idViews.perHour);
      if (outcome === 'needsReason') {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'ID_VIEW_REASON_REQUIRED',
          'You have opened many ID documents in the last hour. Give a reason to open another.',
          { limit: this.idViews.perHour },
        );
      }
      if (outcome === 'beyondLimit') await this.idViews.onBeyondLimit();
    } else {
      await this.repository.recordDocumentView({ ...entry, ...(why ? { reason: why } : {}) });
    }

    const signed = await this.storage.createReadUrl({
      key: idDocument.storageKey,
      expiresInSeconds: KYC_URL_TTL_SECONDS,
    });

    return {
      url: signed.url,
      expiresAt: signed.expiresAt.toISOString(),
      contentType: idDocument.contentType,
    };
  }

  async decide(
    decision: ReviewDecision,
    userId: string,
    adminId: string,
    request: DecisionRequest,
    audit: AuditContext,
  ) {
    const reasonCode = validateReasonCode(decision, request.reasonCode);
    const notes = this.normaliseNotes(decision, request.notes);
    const sections = this.normaliseSections(decision, request.sections);

    let profileBefore = '';
    let profileAfter = '';
    const outcome = await this.repository.applyDecision(
      {
        userId,
        adminId,
        decision,
        reasonCode,
        notes,
        sections,
        audit,
        now: this.clock(),
      },
      (state) => {
        const transition = this.transitionFor(decision, state);
        profileBefore = state.profileReviewStatus;
        profileAfter = transition.profileReviewStatus;
        return transition;
      },
    );

    if (outcome.kind === 'notFound') {
      throw this.notFound();
    }

    // Reopen is a profile-status operation: it reports profile review statuses.
    // The other decisions keep reporting the KYC transition (story 4 contract).
    const isReopen = decision === 'reopen';

    return {
      message: MESSAGE_BY_DECISION[decision],
      userId,
      decision,
      reasonCode,
      status: profileAfter,
      statusBefore: isReopen ? profileBefore : outcome.statusBefore,
      statusAfter: isReopen ? profileAfter : outcome.statusAfter,
    };
  }

  /** The member must be pending with both files attached and the case in review. */
  private transitionFor(
    decision: ReviewDecision,
    state: ReviewState,
  ): ReviewTransition {
    const next = transitionProfileStatus(
      state.profileReviewStatus,
      EVENT_BY_DECISION[decision],
      state.accountStatus,
    );

    if (!next.ok || state.accountStatus === 'blocked') {
      throw this.invalidTransition(state);
    }

    const kycStatus = (state.kycStatus ?? 'notStarted') as KycStatus;

    if (decision === 'reopen') {
      // The member may already have restarted verification; the KYC case stays as it is.
      return {
        kycStatus,
        accountStatus: next.accountStatus,
        profileReviewStatus: next.status,
      };
    }

    if (!state.hasPhoto || !state.hasIdDocument) {
      throw this.invalidTransition(state);
    }

    return {
      kycStatus: transitionKycStatus(kycStatus, decision),
      accountStatus: next.accountStatus,
      profileReviewStatus: next.status,
    };
  }

  private invalidTransition(state: ReviewState): ApiException {
    return new ApiException(
      HttpStatus.CONFLICT,
      'INVALID_STATUS_TRANSITION',
      'This profile is not awaiting review.',
      {
        status: state.profileReviewStatus,
        accountStatus: state.accountStatus,
        kycStatus: state.kycStatus,
      },
    );
  }

  private normaliseNotes(
    decision: ReviewDecision,
    value: string | undefined,
  ): string | null {
    const trimmed = value?.trim() ?? '';

    if (trimmed.length > REVIEW_NOTES_MAX) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Request validation failed.',
        { issues: [`notes must be at most ${REVIEW_NOTES_MAX} characters`] },
      );
    }

    if (decision === 'requestChanges' && trimmed.length === 0) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Request validation failed.',
        { issues: ['notes must be 1 to 500 characters'] },
      );
    }

    return trimmed.length > 0 ? trimmed : null;
  }

  private normaliseSections(
    decision: ReviewDecision,
    value: ReviewSection[] | undefined,
  ): ReviewSection[] {
    if (decision !== 'requestChanges') {
      return [];
    }

    if (!value || value.length === 0) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Request validation failed.',
        { issues: ['sections must contain at least one section'] },
      );
    }

    return [...new Set(value)];
  }

  private checkAge(subject: ReviewSubject): {
    age: number | null;
    ageCheck: 'pass' | 'fail';
  } {
    if (!subject.gender || !subject.dateOfBirth) {
      return { age: null, ageCheck: 'fail' };
    }

    const now = this.clock();
    const measured = evaluateAgeGate(subject.gender, subject.dateOfBirth, now, {
      male: 0,
      female: 0,
    });
    const gate = evaluateAgeGate(
      subject.gender,
      subject.dateOfBirth,
      now,
      this.minimums,
    );

    return {
      age: measured.ok ? measured.age : null,
      ageCheck: gate.ok ? 'pass' : 'fail',
    };
  }

  private async requireSubmission(userId: string): Promise<ReviewSubject> {
    const subject = await this.repository.findSubject(userId);

    if (!subject || !subject.photo || !subject.idDocument) {
      throw this.notFound();
    }

    return subject;
  }

  private notFound(): ApiException {
    return new ApiException(
      HttpStatus.NOT_FOUND,
      'NOT_FOUND',
      'No submission was found for this member.',
    );
  }
}
