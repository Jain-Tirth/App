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

const envSchema = z
  .object({
  NODE_ENV: nodeEnvSchema,
  PORT: optionalPort(3000),
  DATABASE_URL: z.string().min(1),
  AGE_MIN_MALE: minimumAge(21),
  AGE_MIN_FEMALE: minimumAge(18),
  REDIS_URL: optionalString('redis://localhost:6379'),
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
  FCM_PROJECT_ID: optionalString(''),
  FCM_CLIENT_EMAIL: optionalString(''),
  FCM_PRIVATE_KEY: optionalString(''),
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
  get fcm() {
    const parsed = loadEnv();

    return {
      projectId: parsed.FCM_PROJECT_ID,
      clientEmail: parsed.FCM_CLIENT_EMAIL,
      privateKey: parsed.FCM_PRIVATE_KEY,
    };
  },
} as const;
