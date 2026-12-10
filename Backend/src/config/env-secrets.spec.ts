type EnvModule = typeof import('./env');

const KEYS = ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'ADMIN_JWT_SECRET', 'STORAGE_PROVIDER', 'MAIL_PROVIDER', 'PAYMENT_PROVIDER', 'PUSH_PROVIDER', 'SMS_PROVIDER', 'NATIVE_PUSH_PROVIDER', 'FCM_PROJECT_ID', 'FCM_CLIENT_EMAIL', 'FCM_PRIVATE_KEY'];
const LONG_A = 'a'.repeat(40);
const LONG_B = 'b'.repeat(40);
const LONG_C = 'c'.repeat(40);

/** Loads env.ts as production with the given secrets; other required settings come from the local .env or are set here. */
const saved = { ...process.env };

function productionEnv(secrets: Record<string, string>, nodeEnv: 'production' | 'staging' = 'production'): EnvModule {
  jest.resetModules();
  process.env.NODE_ENV = nodeEnv;
  Object.assign(process.env, {
    DATABASE_URL: 'postgres://example/db',
    KYC_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    STORAGE_PROVIDER: 's3',
    S3_BUCKET: 'bucket',
    S3_REGION: 'ap-south-1',
    AWS_ACCESS_KEY_ID: 'key',
    AWS_SECRET_ACCESS_KEY: 'secret',
    MAIL_PROVIDER: 'smtp',
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '465',
    SMTP_USER: 'user',
    SMTP_PASSWORD: 'password',
    SMTP_FROM: 'noreply@example.com',
    PAYMENT_PROVIDER: 'none',
    PUSH_PROVIDER: 'none',
    SMS_PROVIDER: 'none',
    ...secrets,
  });
  return require('./env') as EnvModule;
}

describe('signing secrets in production', () => {
  // validateEnv() reads process.env when it is called, so the environment is restored after each test, not before.
  afterEach(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    for (const key of KEYS) if (saved[key] === undefined) delete process.env[key];
  });

  it('accepts three different secrets of 32 characters or more', () => {
    const { validateEnv } = productionEnv({ JWT_SECRET: LONG_A, JWT_REFRESH_SECRET: LONG_B, ADMIN_JWT_SECRET: LONG_C });
    expect(() => validateEnv()).not.toThrow(/JWT/);
  });

  it('refuses the fake payment provider on staging too (a public staging must not sell for free)', () => {
    const secrets = { JWT_SECRET: LONG_A, JWT_REFRESH_SECRET: LONG_B, ADMIN_JWT_SECRET: LONG_C };
    const { validateEnv } = productionEnv({ ...secrets, PAYMENT_PROVIDER: 'fake' }, 'staging');
    expect(() => validateEnv()).toThrow(/fake payment provider/);
    const ok = productionEnv({ ...secrets, PAYMENT_PROVIDER: 'none' }, 'staging');
    expect(() => ok.validateEnv()).not.toThrow(/payment provider/);
  });

  it('needs the Firebase credentials when phone push is switched on', () => {
    const secrets = { JWT_SECRET: LONG_A, JWT_REFRESH_SECRET: LONG_B, ADMIN_JWT_SECRET: LONG_C };
    const missing = productionEnv({ ...secrets, NATIVE_PUSH_PROVIDER: 'fcm', FCM_PROJECT_ID: '', FCM_CLIENT_EMAIL: '', FCM_PRIVATE_KEY: '' });
    expect(() => missing.validateEnv()).toThrow(/FCM_PROJECT_ID.*required when NATIVE_PUSH_PROVIDER is fcm/s);
    const complete = productionEnv({ ...secrets, NATIVE_PUSH_PROVIDER: 'fcm', FCM_PROJECT_ID: 'p', FCM_CLIENT_EMAIL: 'e@p.iam.gserviceaccount.com', FCM_PRIVATE_KEY: 'k' });
    expect(() => complete.validateEnv()).not.toThrow(/NATIVE_PUSH_PROVIDER/);
  });

  it('refuses short secrets', () => {
    const { validateEnv } = productionEnv({ JWT_SECRET: 'short', JWT_REFRESH_SECRET: LONG_B, ADMIN_JWT_SECRET: LONG_C });
    expect(() => validateEnv()).toThrow(/JWT_SECRET.*at least 32/s);
  });

  it('refuses two equal secrets (a member token must never pass the admin check)', () => {
    const { validateEnv } = productionEnv({ JWT_SECRET: LONG_A, JWT_REFRESH_SECRET: LONG_B, ADMIN_JWT_SECRET: LONG_A });
    expect(() => validateEnv()).toThrow(/must all be different/);
  });
});
