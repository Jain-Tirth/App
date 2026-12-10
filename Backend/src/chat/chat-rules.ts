/**
 * Pure chat rules (spec/06 section 7): eligibility, contact-info detection,
 * the abuse scan and the rate-limit policy. No I/O here.
 */

export const MAX_MESSAGE_LENGTH = 2000;

/** spec/06 7.4. */
export const CHAT_RATE_POLICY = {
  perMinute: 30,
  perHour: 200,
  newConversationsPerDay: 60,
} as const;

export interface ChatConfig {
  requireMutualMatch: boolean;
  requirePrime: boolean;
}

export type IneligibleReason = 'unavailable' | 'notApproved' | 'blocked' | 'notMutualMatch';

export interface PairFacts {
  /** Both accounts active, not pending deletion. */
  bothActive: boolean;
  bothApproved: boolean;
  blocked: boolean;
  /** An accepted interest exists in either direction. */
  mutualMatch: boolean;
}

/** The first rule that stops chat between the pair, or null when they may chat. */
export function ineligibility(facts: PairFacts, config: ChatConfig): IneligibleReason | null {
  if (!facts.bothActive) return 'unavailable';
  if (facts.blocked) return 'blocked';
  if (!facts.bothApproved) return 'notApproved';
  if (config.requireMutualMatch && !facts.mutualMatch) return 'notMutualMatch';
  return null;
}

export type ContactKind = 'phone' | 'email' | 'link';

const PHONE = /(?:\+?\d[\s\-().]{0,2}){10,}/;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const LINK = /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|in|net|org|me|io|co|app|info)\b/i;

const PAYMENT = new RegExp(
  [
    // a request aimed at the reader: "send me 5000", "pay us the advance"
    String.raw`\b(?:send|transfer|pay|deposit|lend|give)\s+(?:me|us)\b[^.\n]{0,30}(?:\bmoney\b|\brs\b|\brupees\b|\bamount\b|\bfees?\b|\badvance\b|\d[\d,]{3,})`,
    // "send money", "transfer rs 5000", "deposit the amount"; not a statement about oneself ("I send money home")
    String.raw`(?<!\b(?:i|we|they|and)\s+(?:also\s+|regularly\s+)?)\b(?:send|transfer|deposit)\s+(?:the\s+|some\s+)?(?:money|rupees|amount|advance|rs\.?\s?\d)`,
    // typical scam fees
    String.raw`\bpay\s+(?:the\s+|a\s+)?(?:registration|processing|visa|customs|clearance|security)\s+(?:clearance\s+)?(?:fees?|charges?|deposit)`,
    String.raw`\b(?:urgently\s+)?need\s+(?:some\s+)?money\b`,
    String.raw`\b(?:western union|moneygram)\b`,
    String.raw`\b(?:pay|send|transfer|accept|deposit)\b[^.\n]{0,20}\b(?:bitcoin|crypto|usdt|gift ?cards?)\b`,
    String.raw`\bgift ?cards?\b[^.\n]{0,30}\bcodes?\b`,
    // "my upi id", "gpay number", "paytm at"
    String.raw`\b(?:upi|gpay|google ?pay|phone ?pe|paytm|bhim ?upi)\b[^.\n]{0,30}\b(?:id|number|no\.?)\b`,
    // a UPI address such as name@okaxis
    String.raw`[a-z0-9._-]{2,}@(?:ok(?:axis|hdfcbank|icici|sbi)|ybl|ibl|axl|paytm|upi|apl)\b`,
  ].join('|'),
  'i',
);

/** A request for money or a payment handle: never allowed in a bio or message (SEC-35 scam control). */
export function detectPaymentSolicitation(text: string): boolean {
  return PAYMENT.test(text.normalize('NFKC'));
}

/** Contact details in a message: the sender must confirm before it is sent (spec/06 7.4). */
export function detectContact(text: string): ContactKind[] {
  const kinds: ContactKind[] = [];
  if (PHONE.test(text)) kinds.push('phone');
  if (EMAIL.test(text)) kinds.push('email');
  if (LINK.test(text.replace(EMAIL, ' '))) kinds.push('link');
  return kinds;
}

/**
 * The launch abuse list: whole-word, case-insensitive. Moderation tooling
 * (story 10) is where it becomes editable.
 */
export const BLOCKED_TERMS: readonly string[] = [
  'fuck',
  'fucking',
  'bitch',
  'bastard',
  'slut',
  'whore',
  'chutiya',
  'madarchod',
  'bhenchod',
  'behenchod',
  'randi',
  'harami',
];

const BLOCKED = new RegExp(`(?:^|[^\\p{L}])(?:${BLOCKED_TERMS.join('|')})(?=$|[^\\p{L}])`, 'iu');

/** True when the text must be refused and never stored. */
export function failsAbuseScan(text: string): boolean {
  return BLOCKED.test(text.normalize('NFKC'));
}

/** Trims, normalises line endings and refuses empty or oversized text. */
export function normaliseMessage(text: string): string | null {
  const value = text.replace(/\r\n?/g, '\n').trim();
  if (value.length === 0 || value.length > MAX_MESSAGE_LENGTH) return null;
  return value;
}

/** A one-line preview for the inbox. */
export function previewOf(text: string, max = 80): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** The ordered pair stored in Conversations (user1Id < user2Id). */
export function orderedPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

/** Report reason priority (spec/06 10.2). */
export const REPORT_PRIORITY = {
  fakeProfile: 'high',
  harassment: 'high',
  inappropriatePhoto: 'high',
  spam: 'medium',
  underage: 'critical',
  scam: 'high',
  other: 'medium',
} as const;
export type ReportReason = keyof typeof REPORT_PRIORITY;
export const REPORT_REASONS = Object.keys(REPORT_PRIORITY) as ReportReason[];
