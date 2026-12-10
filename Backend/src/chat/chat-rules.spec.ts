import {
  detectContact,
  detectPaymentSolicitation,
  failsAbuseScan,
  ineligibility,
  normaliseMessage,
  orderedPair,
  previewOf,
  type PairFacts,
} from './chat-rules';

const OK: PairFacts = { bothActive: true, bothApproved: true, blocked: false, mutualMatch: true };
const DEFAULT = { requireMutualMatch: true, requirePrime: false };

describe('ineligibility', () => {
  it('allows an approved, active, unblocked mutual match', () => {
    expect(ineligibility(OK, DEFAULT)).toBeNull();
  });

  it.each([
    [{ bothActive: false }, 'unavailable'],
    [{ blocked: true }, 'blocked'],
    [{ bothApproved: false }, 'notApproved'],
    [{ mutualMatch: false }, 'notMutualMatch'],
  ] as const)('refuses %o as %s', (change, reason) => {
    expect(ineligibility({ ...OK, ...change }, DEFAULT)).toBe(reason);
  });

  it('a block wins over everything but an inactive account', () => {
    expect(ineligibility({ ...OK, blocked: true, bothApproved: false, mutualMatch: false }, DEFAULT)).toBe('blocked');
  });

  it('mutual match is configuration (chat.requireMutualMatch)', () => {
    expect(ineligibility({ ...OK, mutualMatch: false }, { ...DEFAULT, requireMutualMatch: false })).toBeNull();
  });
});

describe('detectContact', () => {
  it.each([
    ['call me on 98765 43210', ['phone']],
    ['+91-98765-43210', ['phone']],
    ['mail me at a.b@example.com', ['email']],
    ['see https://x.example/profile', ['link']],
    ['www.example.org', ['link']],
    ['insta: myname.com and 9876543210', ['phone', 'link']],
  ])('finds contact details in %s', (text, kinds) => {
    expect(detectContact(text)).toEqual(kinds);
  });

  it.each(['Hello! I am 29 and live in Surat.', 'Met in 2019, 3 kids in family', 'see you at 10.30'])('finds none in %s', (text) => {
    expect(detectContact(text)).toEqual([]);
  });

  it('does not count an email domain as a separate link', () => {
    expect(detectContact('a@b.com')).toEqual(['email']);
  });
});

describe('failsAbuseScan', () => {
  it.each(['you BITCH', 'chutiya', 'f**k is fine but fuck is not'])('refuses %s', (text) => {
    expect(failsAbuseScan(text)).toBe(true);
  });

  it.each(['Hello', 'Scunthorpe', 'class assignment', 'bitchy'])('allows %s (whole words only)', (text) => {
    expect(failsAbuseScan(text)).toBe(false);
  });
});

describe('message helpers', () => {
  it('normalises and bounds text', () => {
    expect(normaliseMessage('  hi\r\nthere ')).toBe('hi\nthere');
    expect(normaliseMessage('   ')).toBeNull();
    expect(normaliseMessage('x'.repeat(2001))).toBeNull();
    expect(normaliseMessage('x'.repeat(2000))).toHaveLength(2000);
  });

  it('previews one line, truncated', () => {
    expect(previewOf('a\n\nb')).toBe('a b');
    expect(previewOf('x'.repeat(100))).toHaveLength(80);
  });

  it('orders the pair', () => {
    expect(orderedPair('b', 'a')).toEqual(['a', 'b']);
    expect(orderedPair('a', 'b')).toEqual(['a', 'b']);
  });
});

describe('detectPaymentSolicitation', () => {
  it.each([
    'Please send money to my cousin first',
    'transfer rs 5000 as advance',
    'pay the registration fee today',
    'my UPI id is ravi@okaxis',
    'send 500 on gpay number 9xxxx',
    'use Western Union',
    'I accept bitcoin',
    'buy a gift card and share the code',
    'send me 2000 for the bus ticket',
    'I urgently need money for the hospital bill',
    'you must pay the customs clearance fee first',
  ])('flags "%s"', (text) => {
    expect(detectPaymentSolicitation(text)).toBe(true);
  });

  it.each([
    'We are a simple family from Surat and value education.',
    'I work in a bank and enjoy cooking.',
    'Looking for a caring partner who loves travel.',
    'My father runs a payment gateway company.',
    'We never ask for money or gifts.',
    'I pay school fees for my younger brother.',
    'We will transfer to Pune in advance of the wedding.',
    'I work at a crypto exchange in Mumbai.',
    'My hobbies include collecting gift cards from travels.',
    'I send money home to my parents every month.',
    'I pay school fees for my younger brother and send money home every month.',
  ])('does not flag "%s"', (text) => {
    expect(detectPaymentSolicitation(text)).toBe(false);
  });
});

describe('payment detector: ordinary matrimony talk is not blocked', () => {
  it.each([
    'Please send me your biodata, I am 28',
    'Can you give me 2 days to think?',
    'My brother Bhim lives next to us',
    'Send me your family details when you are free, we are 4 in the family',
  ])('allows %j', (text) => {
    expect(detectPaymentSolicitation(text)).toBe(false);
  });

  it.each([
    'send me 5000 today',
    'please pay me 15,000 as advance',
    'my paytm number is the same as my phone',
    'give me money for the visa',
    'my upi id is arjun@okaxis',
  ])('still blocks %j', (text) => {
    expect(detectPaymentSolicitation(text)).toBe(true);
  });
});
