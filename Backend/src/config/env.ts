import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

/**
 * The only environments the API may run in. `NODE_ENV` is never defaulted in
 * code: it is supplied by the runtime (deployment, container, CI) or, locally,
 * declared by `.env` itself.
 */
const nodeEnvSchema = z.enum(['development', 'staging', 'production']);

export type NodeEnv = z.infer<typeof nodeEnvSchema>;

/** Exactly one env file per environment. Nothing is merged or layered. */
const envFileByNodeEnv: Record<NodeEnv, string> = {
  development: '.env',
  staging: '.env.staging',
  production: '.env.production',
};

// `NODE_ENV` decides which file to read, so it must be known before the
// environment-specific file is loaded. A deployment sets it in the process
// environment; on a developer machine it is declared by `.env`.
if (!process.env.NODE_ENV) {
  loadDotenv({ path: resolve(process.cwd(), envFileByNodeEnv.development), quiet: true });
}

const parsedNodeEnv = nodeEnvSchema.safeParse(process.env.NODE_ENV);

if (!parsedNodeEnv.success) {
  throw new Error(
    `Invalid NODE_ENV "${process.env.NODE_ENV ?? ''}". ` +
      `Expected one of: ${nodeEnvSchema.options.join(', ')}.`,
  );
}

export const nodeEnv: NodeEnv = parsedNodeEnv.data;

/** The env file that matches `NODE_ENV`, e.g. `.env.production`. */
export const envFile = envFileByNodeEnv[nodeEnv];

export const envFilePath = resolve(process.cwd(), envFile);

// `dotenv` never overrides a variable that is already set, so an explicit
// `DATABASE_URL=... npm run start` or the test harness still wins.
loadDotenv({ path: envFilePath, quiet: true });

export const isProduction = nodeEnv === 'production';

/** Treats an empty value the same as an absent one. */
const optionalString = (fallback: string) =>
  z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().default(fallback),
  );

const optionalPort = (fallback: number) =>
  z.preprocess(
    (value) =>
      value === undefined ||
      (typeof value === 'string' && value.trim() === '')
        ? fallback
        : value,
    z.coerce.number().int().positive(),
  );

/**
 * A minimum age in whole years. The policy default is stated by the spec; no
 * deployment may configure a minimum below the legal age of 18.
 */
const minimumAge = (fallback: number) =>
  z.preprocess(
    (value) =>
      value === undefined ||
      (typeof value === 'string' && value.trim() === '')
        ? fallback
        : value,
    z.coerce.number().int().min(18),
  );

/**
 * The full environment contract. Every variable the API reads is declared here,
 * once, with its type, requiredness and default.
 */
const kycEncryptionKey = z
  .string()
  .min(1)
  .refine((value) => Buffer.from(value, 'base64').length === 32, {
    message: 'must be 32 bytes encoded as base64',
  });

const optionalPositiveInt = (fallback: number) =>
  z.preprocess(
    (value) =>
      value === undefined ||
      (typeof value === 'string' && value.trim() === '')
        ? fallback
        : value,
    z.coerce.number().int().positive(),
  );

/** A positive integer, or `null` when unset or empty (meaning "no limit"). */
const optionalLimit = z.preprocess(
  (value) =>
    value === undefined || (typeof value === 'string' && value.trim() === '')
      ? null
      : value,
  z.union([z.null(), z.coerce.number().int().positive()]),
);

/** `HH:MM` on a 24-hour clock, converted to minutes after midnight. */
const clockMinutes = (fallback: string) =>
  optionalString(fallback)
    .refine((value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value), {
      message: 'must be HH:MM on a 24-hour clock',
    })
    .transform((value) => {
      const [hours, minutes] = value.split(':').map(Number);

      return hours * 60 + minutes;
    });

/** Comma-separated ISO weekdays, Monday = 1 ... Sunday = 7. */
const isoWeekdays = (fallback: string) =>
  optionalString(fallback)
    .transform((value) => value.split(',').map((item) => Number(item.trim())))
    .refine(
      (days) =>
        days.length > 0 &&
        days.every((day) => Number.isInteger(day) && day >= 1 && day <= 7),
      { message: 'must be a comma-separated list of weekdays 1 (Mon) to 7 (Sun)' },
    );

const timeZoneName = (fallback: string) =>
  optionalString(fallback).refine(
    (value) => {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: value });
        return true;
      } catch {
        return false;
      }
    },
    { message: 'must be a valid IANA time zone' },
  );

const optionalBoolean = (fallback: boolean) =>
  z.preprocess(
    (value) =>
      value === undefined || (typeof value === 'string' && value.trim() === '')
        ? String(fallback)
        : value,
    z.enum(['true', 'false']).transform((value) => value === 'true'),
  );

const optionalEncryptionKey = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z
    .string()
    .refine((value) => Buffer.from(value, 'base64').length === 32, {
      message: 'must be 32 bytes encoded as base64',
    })
    .optional(),
);

const envSchema = z
  .object({
  NODE_ENV: nodeEnvSchema,
  PORT: optionalPort(3000),
  DATABASE_URL: z.string().min(1),
  AGE_MIN_MALE: minimumAge(21),
  AGE_MIN_FEMALE: minimumAge(18),
  REDIS_URL: optionalString('redis://localhost:6379'),
  // Realtime across several API instances: Redis presence and the Socket.io Redis adapter (decision D3). Off = one instance.
  REALTIME_REDIS: optionalBoolean(false),
  JWT_SECRET: z.string().min(1),
  JWT_EXPIRES_IN: optionalString('7d'),
  JWT_REFRESH_SECRET: z.string().min(1),
  JWT_REFRESH_EXPIRES_IN: optionalString('30d'),
  ADMIN_JWT_SECRET: z.string().min(1),
  ADMIN_JWT_EXPIRES_IN: optionalString('12h'),
  ADMIN_EMAIL: optionalString(''),
  ADMIN_PASSWORD: optionalString(''),
  ADMIN_NAME: optionalString('Admin User'),
  AWS_ACCESS_KEY_ID: optionalString(''),
  AWS_SECRET_ACCESS_KEY: optionalString(''),
  AWS_REGION: optionalString('ap-south-1'),
  AWS_S3_BUCKET_PHOTOS: optionalString(''),
  AWS_S3_BUCKET_DOCUMENTS: optionalString(''),
  S3_ENDPOINT: optionalString(''),
  STORAGE_PROVIDER: z.enum(['s3', 'fake']),
  KYC_ENCRYPTION_KEY: kycEncryptionKey,
  DAILY_RECOMMENDATIONS: optionalPositiveInt(9),
  INTEREST_RESEND_COOLDOWN_DAYS: optionalPositiveInt(30),
  INTEREST_DAILY_SEND_LIMIT: optionalLimit,
  SHORTLIST_MAX_LISTS: optionalLimit,
  SHORTLIST_MAX_PROFILES: optionalLimit,
  ACCOUNT_DELETION_COOLING_OFF_DAYS: optionalPositiveInt(30),
  ACCOUNT_EXPORT_LINK_HOURS: optionalPositiveInt(24),
  ACCOUNT_STEP_UP_MAX_FAILURES: optionalPositiveInt(5),
  ACCOUNT_STEP_UP_WINDOW_MINUTES: optionalPositiveInt(15),
  PASSWORD_RESET_CODE_MINUTES: optionalPositiveInt(15),
  PASSWORD_RESET_MAX_ATTEMPTS: optionalPositiveInt(5),
  PASSWORD_RESET_REQUESTS_PER_EMAIL_PER_HOUR: optionalPositiveInt(5),
  PASSWORD_RESET_REQUESTS_PER_IP_PER_HOUR: optionalPositiveInt(20),
  REVIEW_SLA_HOURS: optionalPositiveInt(48),
  REVIEW_BUSINESS_DAYS: isoWeekdays('1,2,3,4,5'),
  REVIEW_BUSINESS_START: clockMinutes('09:00'),
  REVIEW_BUSINESS_END: clockMinutes('18:00'),
  REVIEW_TIMEZONE: timeZoneName('Asia/Kolkata'),
  MAIL_PROVIDER: z.enum(['resend', 'smtp', 'dev']).default('dev'),
  RESEND_API_KEY: optionalString(''),
  // SMTP (for example Gmail: smtp.gmail.com, 465, the account address and a Google App Password).
  SMTP_HOST: optionalString('smtp.gmail.com'),
  SMTP_PORT: optionalPositiveInt(465),
  SMTP_USER: optionalString(''),
  SMTP_PASSWORD: optionalString(''),
  MAIL_FROM: optionalString(''),
  APP_PUBLIC_URL: optionalString(''),
  // Video calls and live events (phase 3). Empty AGORA_* keeps the dev token provider, which carries no real media.
  AGORA_APP_ID: optionalString(''),
  AGORA_APP_CERTIFICATE: optionalString(''),
  VIDEO_TOKEN_TTL_SECONDS: optionalPositiveInt(900),
  PROFILE_REMINDER_AFTER_DAYS: optionalPositiveInt(2),
  PROFILE_REMINDER_EVERY_DAYS: optionalPositiveInt(7),
  PROFILE_REMINDER_MAX_COUNT: optionalPositiveInt(3),
  FCM_PROJECT_ID: optionalString(''),
  FCM_CLIENT_EMAIL: optionalString(''),
  FCM_PRIVATE_KEY: optionalString(''),
  PUSH_PROVIDER: z.enum(['webpush', 'dev', 'none']).default('dev'),
  VAPID_PUBLIC_KEY: optionalString(''),
  VAPID_PRIVATE_KEY: optionalString(''),
  VAPID_SUBJECT: optionalString(''),
  /** Push to the phone app through Firebase Cloud Messaging (also reaches iOS via the APNs key in the Firebase project). */
  NATIVE_PUSH_PROVIDER: z.enum(['fcm', 'none']).default('none'),
  SMS_PROVIDER: z.enum(['dev', 'none']).default('dev'),
  PAYMENT_PROVIDER: z.enum(['razorpay', 'fake', 'none']).default('fake'),
  RAZORPAY_KEY_ID: optionalString(''),
  RAZORPAY_KEY_SECRET: optionalString(''),
  RAZORPAY_WEBHOOK_SECRET: optionalString(''),
  /** Shared secret RevenueCat sends in the Authorization header of its webhook. Empty: store purchases are switched off (404). */
  REVENUECAT_WEBHOOK_SECRET: optionalString(''),
  SECURITY_ALERT_EMAIL: optionalString(''),
  /** Comma-separated IPs and IPv4 CIDRs that may use the admin API. Empty = no restriction. */
  ADMIN_IP_ALLOWLIST: optionalString(''),
  /** How many reverse proxies sit in front of the API; 0 = none, the socket address is the client. */
  TRUST_PROXY_HOPS: z.preprocess((v) => (v === undefined || (typeof v === 'string' && v.trim() === '') ? 0 : v), z.coerce.number().int().min(0).max(5)),
  /** Comma-separated browser origins (UserWeb, AdminPanel) allowed to call the API cross-origin in production. Empty = same origin only. */
  CORS_ALLOWED_ORIGINS: optionalString(''),
  /** Comma-separated browser origins allowed to open the real-time socket in production. */
  REALTIME_ALLOWED_ORIGINS: optionalString(''),
  /** SEC-17: ID-document views one admin may open in an hour before each further view needs a written reason and raises an alert. */
  /** SEC-35: distinct members reporting one member within the window before the profile is hidden pending review. */
  REPORT_AUTO_HIDE_THRESHOLD: z.preprocess((v) => (v === undefined || (typeof v === 'string' && v.trim() === '') ? 3 : v), z.coerce.number().int().min(2).max(100)),
  REPORT_AUTO_HIDE_WINDOW_DAYS: z.preprocess((v) => (v === undefined || (typeof v === 'string' && v.trim() === '') ? 30 : v), z.coerce.number().int().min(1).max(365)),
  ADMIN_ID_VIEWS_PER_HOUR: z.preprocess((v) => (v === undefined || (typeof v === 'string' && v.trim() === '') ? 20 : v), z.coerce.number().int().min(1).max(1000)),
  CHAT_REQUIRE_MUTUAL_MATCH: optionalBoolean(true),
  CHAT_REQUIRE_PRIME: optionalBoolean(false),
  CHAT_ENCRYPTION_KEY: optionalEncryptionKey,
  })
  .superRefine((value, context) => {
    if (value.REVIEW_BUSINESS_START >= value.REVIEW_BUSINESS_END) {
      context.addIssue({
        code: 'custom',
        path: ['REVIEW_BUSINESS_END'],
        message: 'must be later than REVIEW_BUSINESS_START',
      });
    }

    if (value.STORAGE_PROVIDER === 'fake' && isProduction) {
      context.addIssue({
        code: 'custom',
        path: ['STORAGE_PROVIDER'],
        message: 'the fake provider is not allowed in production',
      });
    }

    // Members must actually receive OTP and reminder emails in production.
    if (value.MAIL_PROVIDER === 'dev' && isProduction) {
      context.addIssue({
        code: 'custom',
        path: ['MAIL_PROVIDER'],
        message: 'the dev mail sender is not allowed in production',
      });
    }

    // Dev push and SMS senders deliver nothing; production must choose a real provider or none.
    for (const name of ['PUSH_PROVIDER', 'SMS_PROVIDER'] as const) {
      if (value[name] === 'dev' && isProduction) {
        context.addIssue({
          code: 'custom',
          path: [name],
          message: 'the dev sender is not allowed in production',
        });
      }
    }

    // Three different, long signing secrets in production. If two were equal, a token signed for one purpose
    // (for example a member access token) would pass the check for another (the admin guard).
    if (isProduction) {
      const secrets = { JWT_SECRET: value.JWT_SECRET, JWT_REFRESH_SECRET: value.JWT_REFRESH_SECRET, ADMIN_JWT_SECRET: value.ADMIN_JWT_SECRET };
      for (const [name, secret] of Object.entries(secrets)) {
        if (secret.length < 32) {
          context.addIssue({ code: 'custom', path: [name], message: 'must be at least 32 characters in production' });
        }
      }
      if (new Set(Object.values(secrets)).size !== 3) {
        context.addIssue({ code: 'custom', path: ['JWT_SECRET'], message: 'JWT_SECRET, JWT_REFRESH_SECRET and ADMIN_JWT_SECRET must all be different in production' });
      }
    }

    if (value.PAYMENT_PROVIDER === 'fake' && nodeEnv !== 'development') {
      context.addIssue({
        code: 'custom',
        path: ['PAYMENT_PROVIDER'],
        message: 'the fake payment provider is only for local development; staging and production must set PAYMENT_PROVIDER to razorpay (test keys on staging) or none',
      });
    }

    if (value.PAYMENT_PROVIDER === 'razorpay') {
      for (const name of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'] as const) {
        if (value[name] === '') {
          context.addIssue({
            code: 'custom',
            path: [name],
            message: 'is required when PAYMENT_PROVIDER is razorpay',
          });
        }
      }
    }

    if (value.NATIVE_PUSH_PROVIDER === 'fcm') {
      for (const name of ['FCM_PROJECT_ID', 'FCM_CLIENT_EMAIL', 'FCM_PRIVATE_KEY'] as const) {
        if (value[name] === '') {
          context.addIssue({ code: 'custom', path: [name], message: 'is required when NATIVE_PUSH_PROVIDER is fcm' });
        }
      }
    }

    if (value.PUSH_PROVIDER === 'webpush') {
      for (const name of ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'] as const) {
        if (value[name] === '') {
          context.addIssue({
            code: 'custom',
            path: [name],
            message: 'is required when PUSH_PROVIDER is webpush',
          });
        }
      }
    }

    if (value.MAIL_PROVIDER === 'resend') {
      for (const name of ['RESEND_API_KEY', 'MAIL_FROM', 'APP_PUBLIC_URL'] as const) {
        if (value[name] === '') {
          context.addIssue({
            code: 'custom',
            path: [name],
            message: 'is required when MAIL_PROVIDER is resend',
          });
        }
      }
    }

    if (value.MAIL_PROVIDER === 'smtp') {
      for (const name of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM', 'APP_PUBLIC_URL'] as const) {
        if (value[name] === '') {
          context.addIssue({
            code: 'custom',
            path: [name],
            message: 'is required when MAIL_PROVIDER is smtp',
          });
        }
      }
    }

    if (value.STORAGE_PROVIDER === 's3') {
      for (const name of [
        'AWS_ACCESS_KEY_ID',
        'AWS_SECRET_ACCESS_KEY',
        'AWS_S3_BUCKET_DOCUMENTS',
      ] as const) {
        if (value[name] === '') {
          context.addIssue({
            code: 'custom',
            path: [name],
            message: 'is required when STORAGE_PROVIDER is s3',
          });
        }
      }
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | undefined;

/**
 * Validates the process environment with zod and caches the result.
 *
 * Validation is lazy so that importing this module (for `envFilePath`, or from a
 * unit test that never touches configuration) does not require a populated env
 * file; `validateEnv()` calls it eagerly at bootstrap so a misconfigured
 * deployment fails before the HTTP server starts.
 */
export function loadEnv(): AppEnv {
  if (cachedEnv) {
    return cachedEnv;
  }

  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');

    throw new Error(
      `Invalid environment for NODE_ENV=${nodeEnv} (loaded ${envFilePath}):\n${issues}`,
    );
  }

  cachedEnv = result.data;

  return cachedEnv;
}

/**
 * Fails fast at bootstrap when the environment does not satisfy `envSchema`.
 * Call this from `main.ts` before the Nest application is created.
 */
export function validateEnv(): void {
  loadEnv();
}

/**
 * Typed view of the environment. Values are resolved from the validated schema
 * on first access, so a missing or malformed variable throws with the variable
 * name instead of silently becoming `undefined`.
 */
export const env = {
  get nodeEnv(): NodeEnv {
    return nodeEnv;
  },
  get isProduction(): boolean {
    return isProduction;
  },
  /** Staging and production: reachable by other people, so browser origins are restricted. Only local development is open. */
  get isDeployed(): boolean {
    return nodeEnv !== 'development';
  },
  get envFile(): string {
    return envFile;
  },
  get port(): number {
    return loadEnv().PORT;
  },
  get databaseUrl(): string {
    return loadEnv().DATABASE_URL;
  },
  get redisUrl(): string {
    return loadEnv().REDIS_URL;
  },
  get realtimeRedis(): boolean {
    return loadEnv().REALTIME_REDIS;
  },
  get ageMinimums() {
    const parsed = loadEnv();

    return { male: parsed.AGE_MIN_MALE, female: parsed.AGE_MIN_FEMALE };
  },
  get jwt() {
    const parsed = loadEnv();

    return {
      secret: parsed.JWT_SECRET,
      expiresIn: parsed.JWT_EXPIRES_IN,
      refreshSecret: parsed.JWT_REFRESH_SECRET,
      refreshExpiresIn: parsed.JWT_REFRESH_EXPIRES_IN,
    };
  },
  get admin() {
    const parsed = loadEnv();

    return {
      jwtSecret: parsed.ADMIN_JWT_SECRET,
      jwtExpiresIn: parsed.ADMIN_JWT_EXPIRES_IN,
      email: parsed.ADMIN_EMAIL,
      password: parsed.ADMIN_PASSWORD,
      name: parsed.ADMIN_NAME,
    };
  },
  get aws() {
    const parsed = loadEnv();

    return {
      accessKeyId: parsed.AWS_ACCESS_KEY_ID,
      secretAccessKey: parsed.AWS_SECRET_ACCESS_KEY,
      region: parsed.AWS_REGION,
      photosBucket: parsed.AWS_S3_BUCKET_PHOTOS,
      documentsBucket: parsed.AWS_S3_BUCKET_DOCUMENTS,
    };
  },
  get storage() {
    const parsed = loadEnv();

    return {
      provider: parsed.STORAGE_PROVIDER,
      accessKeyId: parsed.AWS_ACCESS_KEY_ID,
      secretAccessKey: parsed.AWS_SECRET_ACCESS_KEY,
      region: parsed.AWS_REGION,
      bucket: parsed.AWS_S3_BUCKET_DOCUMENTS,
      endpoint: parsed.S3_ENDPOINT,
    };
  },
  get kycEncryptionKey(): Buffer {
    return Buffer.from(loadEnv().KYC_ENCRYPTION_KEY, 'base64');
  },
  get dailyRecommendations(): number {
    return loadEnv().DAILY_RECOMMENDATIONS;
  },
  get interests() {
    const parsed = loadEnv();

    return {
      resendCooldownDays: parsed.INTEREST_RESEND_COOLDOWN_DAYS,
      dailySendLimit: parsed.INTEREST_DAILY_SEND_LIMIT,
    };
  },
  get shortlists() {
    const parsed = loadEnv();

    return {
      maxLists: parsed.SHORTLIST_MAX_LISTS,
      maxProfiles: parsed.SHORTLIST_MAX_PROFILES,
    };
  },
  get account() {
    const parsed = loadEnv();

    return {
      deletionCoolingOffDays: parsed.ACCOUNT_DELETION_COOLING_OFF_DAYS,
      exportLinkHours: parsed.ACCOUNT_EXPORT_LINK_HOURS,
      stepUpMaxFailures: parsed.ACCOUNT_STEP_UP_MAX_FAILURES,
      stepUpWindowMinutes: parsed.ACCOUNT_STEP_UP_WINDOW_MINUTES,
    };
  },
  get passwordReset() {
    const parsed = loadEnv();

    return {
      codeMinutes: parsed.PASSWORD_RESET_CODE_MINUTES,
      maxAttempts: parsed.PASSWORD_RESET_MAX_ATTEMPTS,
      requestsPerEmailPerHour: parsed.PASSWORD_RESET_REQUESTS_PER_EMAIL_PER_HOUR,
      requestsPerIpPerHour: parsed.PASSWORD_RESET_REQUESTS_PER_IP_PER_HOUR,
    };
  },
  get review() {
    const parsed = loadEnv();

    return {
      slaHours: parsed.REVIEW_SLA_HOURS,
      days: parsed.REVIEW_BUSINESS_DAYS,
      startMinute: parsed.REVIEW_BUSINESS_START,
      endMinute: parsed.REVIEW_BUSINESS_END,
      timeZone: parsed.REVIEW_TIMEZONE,
    };
  },
  get video() {
    const parsed = loadEnv();
    const live = parsed.AGORA_APP_ID !== '' && parsed.AGORA_APP_CERTIFICATE !== '';
    return { provider: live ? ('agora' as const) : ('dev' as const), appId: parsed.AGORA_APP_ID, appCertificate: parsed.AGORA_APP_CERTIFICATE, tokenTtlSeconds: parsed.VIDEO_TOKEN_TTL_SECONDS };
  },
  get mail() {
    const parsed = loadEnv();

    // Safety net: a run against a "_test" database never sends real email, whatever MAIL_PROVIDER says, so test traffic
    // cannot reach real mail servers (fake addresses bounce and count against the provider's daily limit).
    const databaseName = (parsed.DATABASE_URL ?? '').split('?')[0].split('/').pop() ?? '';
    const onTestDatabase = !isProduction && databaseName.endsWith('_test');

    return {
      provider: onTestDatabase ? ('dev' as const) : parsed.MAIL_PROVIDER,
      resendApiKey: parsed.RESEND_API_KEY,
      smtp: { host: parsed.SMTP_HOST, port: parsed.SMTP_PORT, user: parsed.SMTP_USER, password: parsed.SMTP_PASSWORD },
      from: parsed.MAIL_FROM,
      appPublicUrl: parsed.APP_PUBLIC_URL,
    };
  },
  get profileReminder() {
    const parsed = loadEnv();

    return {
      afterDays: parsed.PROFILE_REMINDER_AFTER_DAYS,
      everyDays: parsed.PROFILE_REMINDER_EVERY_DAYS,
      maxCount: parsed.PROFILE_REMINDER_MAX_COUNT,
    };
  },
  get push() {
    const parsed = loadEnv();

    return {
      provider: parsed.PUSH_PROVIDER,
      vapidPublicKey: parsed.VAPID_PUBLIC_KEY,
      vapidPrivateKey: parsed.VAPID_PRIVATE_KEY,
      vapidSubject: parsed.VAPID_SUBJECT,
    };
  },
  get nativePush() {
    const parsed = loadEnv();

    return { provider: parsed.NATIVE_PUSH_PROVIDER };
  },
  get chat() {
    const parsed = loadEnv();

    return {
      requireMutualMatch: parsed.CHAT_REQUIRE_MUTUAL_MATCH,
      requirePrime: parsed.CHAT_REQUIRE_PRIME,
      /** Base64 32 bytes; when unset the chat key is derived from KYC_ENCRYPTION_KEY. */
      encryptionKey: parsed.CHAT_ENCRYPTION_KEY ?? null,
    };
  },
  get payments() {
    const parsed = loadEnv();

    return {
      provider: parsed.PAYMENT_PROVIDER,
      keyId: parsed.RAZORPAY_KEY_ID,
      keySecret: parsed.RAZORPAY_KEY_SECRET,
      webhookSecret: parsed.RAZORPAY_WEBHOOK_SECRET,
      revenueCatWebhookSecret: parsed.REVENUECAT_WEBHOOK_SECRET,
    };
  },
  get security() {
    const parsed = loadEnv();
    const list = (text: string) => text.split(',').map((item) => item.trim()).filter((item) => item !== '');

    return {
      alertEmail: parsed.SECURITY_ALERT_EMAIL,
      adminIpAllowlist: list(parsed.ADMIN_IP_ALLOWLIST),
      trustProxyHops: parsed.TRUST_PROXY_HOPS,
      realtimeAllowedOrigins: list(parsed.REALTIME_ALLOWED_ORIGINS),
      corsAllowedOrigins: list(parsed.CORS_ALLOWED_ORIGINS),
      adminIdViewsPerHour: parsed.ADMIN_ID_VIEWS_PER_HOUR,
      reportAutoHide: { threshold: parsed.REPORT_AUTO_HIDE_THRESHOLD, windowDays: parsed.REPORT_AUTO_HIDE_WINDOW_DAYS },
    };
  },
  get sms() {
    const parsed = loadEnv();

    return { provider: parsed.SMS_PROVIDER };
  },
  get fcm() {
    const parsed = loadEnv();

    return {
      projectId: parsed.FCM_PROJECT_ID,
      clientEmail: parsed.FCM_CLIENT_EMAIL,
      privateKey: parsed.FCM_PRIVATE_KEY,
    };
  },
} as const;
