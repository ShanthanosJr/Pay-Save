export const APP_CONFIG = Symbol('APP_CONFIG');

export interface AppConfig {
  nodeEnv: string;
  databaseUrl: string;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  piiEncryptionKey: Buffer;
  piiHmacKey: Buffer;
  sms: SmsConfig;
  email: EmailConfig;
  /** Where the API is reachable from outside, for links in statements. */
  publicBaseUrl: string;
  devOtpEcho: boolean;
  corsOrigins: string[] | '*';
  rateLimitDisabled: boolean;
  kyc: KycConfig;
  push: PushConfig;
  observability: ObservabilityConfig;
  support: SupportConfig;
  /** Text an unpaid member when they have no phone that can receive push. */
  smsReminderFallback: boolean;
  ledgerExport: LedgerExportConfig;
  billing: BillingConfig;
}

export type BillingProvider = 'disabled' | 'payhere';

/** Pay&Save's own fees only (ADR-0005). */
export interface BillingConfig {
  provider: BillingProvider;
  payhereMode: 'sandbox' | 'live';
  payhereMerchantId: string;
  payhereMerchantSecret: string;
}

export interface LedgerExportConfig {
  /** Write-once S3 bucket for the nightly export; empty = re-walk only, nothing stored. */
  bucket: string;
  /** Empty = the SDK's default (AWS_REGION, set by ECS). */
  region: string;
}

export type PushProvider = 'console' | 'fcm';

export interface PushConfig {
  provider: PushProvider;
  /** From the Firebase service-account JSON. */
  fcmProjectId: string;
  fcmClientEmail: string;
  fcmPrivateKey: string;
}

export interface ObservabilityConfig {
  /** Empty = Sentry off. */
  sentryDsn: string;
  /** Deployment name shown in Sentry and logs, e.g. staging or production. */
  environment: string;
  /** Image tag / git sha. */
  release: string;
  /** json for CloudWatch, pretty for a terminal. */
  logFormat: 'json' | 'pretty';
}

export interface SupportConfig {
  email: string;
  /** International format without "+", e.g. 94771234567; empty hides the button. */
  whatsapp: string;
}

/**
 * fake: approves when the person matches their own record (dev and tests
 * only). disabled: identity checks are switched off and tier-gated actions
 * stay closed until a vendor is configured.
 */
export type KycProviderName = 'fake' | 'disabled';

export interface KycConfig {
  provider: KycProviderName;
}

export type SmsProvider = 'console' | 'notifylk' | 'textlk' | 'twilio';
export type EmailProvider = 'console' | 'smtp';

export interface SmsConfig {
  provider: SmsProvider;
  /** Approved alphanumeric sender (notifylk, textlk). */
  senderId: string;
  notifyLkUserId: string;
  notifyLkApiKey: string;
  textLkApiToken: string;
  twilioAccountSid: string;
  twilioAuthToken: string;
  twilioFrom: string;
}

export interface EmailConfig {
  provider: EmailProvider;
  from: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
}

const SMS_REQUIRED: Record<SmsProvider, string[]> = {
  console: [],
  notifylk: ['NOTIFYLK_USER_ID', 'NOTIFYLK_API_KEY', 'SMS_SENDER_ID'],
  textlk: ['TEXTLK_API_TOKEN', 'SMS_SENDER_ID'],
  twilio: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'],
};

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env): AppConfig {
  const errors: string[] = [];
  const nodeEnv = env.NODE_ENV || 'development';
  const isProd = nodeEnv === 'production';

  const required = (name: string): string => {
    const v = env[name];
    if (!v) errors.push(`${name} is required`);
    return v ?? '';
  };
  const secret = (name: string): string => {
    const v = required(name);
    if (v && v.length < 32)
      errors.push(`${name} must be at least 32 characters`);
    return v;
  };
  const bool = (name: string): boolean => {
    const v = env[name];
    if (v === undefined || v === '') return false;
    if (v !== 'true' && v !== 'false')
      errors.push(`${name} must be true or false`);
    return v === 'true';
  };
  const key = (name: string): Buffer => {
    const v = required(name);
    const buf = Buffer.from(v, 'base64');
    if (v && buf.length !== 32)
      errors.push(`${name} must be 32 bytes, base64-encoded`);
    return buf;
  };

  const databaseUrl = required('DATABASE_URL');
  const jwtAccessSecret = secret('JWT_ACCESS_SECRET');
  const jwtRefreshSecret = secret('JWT_REFRESH_SECRET');
  if (jwtAccessSecret && jwtAccessSecret === jwtRefreshSecret) {
    errors.push('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must differ');
  }
  const piiEncryptionKey = key('PII_ENCRYPTION_KEY');
  const piiHmacKey = key('PII_HMAC_KEY');

  // OTP_DELIVERY=console is the pre-gateway name; SMS_PROVIDER wins.
  const smsProvider = (env.SMS_PROVIDER ||
    env.OTP_DELIVERY ||
    'console') as SmsProvider;
  if (!(smsProvider in SMS_REQUIRED))
    errors.push('SMS_PROVIDER must be console, notifylk, textlk or twilio');
  else SMS_REQUIRED[smsProvider].forEach(required);
  const emailProvider = (env.EMAIL_PROVIDER || 'console') as EmailProvider;
  if (emailProvider !== 'console' && emailProvider !== 'smtp')
    errors.push('EMAIL_PROVIDER must be console or smtp');
  if (emailProvider === 'smtp') ['SMTP_HOST', 'EMAIL_FROM'].forEach(required);
  const smtpPort = Number(env.SMTP_PORT || 587);
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535)
    errors.push('SMTP_PORT must be a port number');
  // Gateways' shared demo senders deliver a canned text instead of ours.
  if (isProd && /demo/i.test(env.SMS_SENDER_ID ?? ''))
    errors.push('SMS_SENDER_ID must be your own approved sender id');
  // Codes that only reach a server log are not verification.
  if (isProd && smsProvider === 'console')
    errors.push('SMS_PROVIDER must be a real gateway when NODE_ENV=production');
  if (isProd && emailProvider === 'console')
    errors.push('EMAIL_PROVIDER must be smtp when NODE_ENV=production');
  const publicBaseUrl = (
    env.PUBLIC_BASE_URL || `http://localhost:${env.PORT || 3000}`
  ).replace(/\/+$/, '');
  if (isProd && !publicBaseUrl.startsWith('https://'))
    errors.push('PUBLIC_BASE_URL must be https in production');

  const devOtpEcho = bool('DEV_OTP_ECHO');
  const rateLimitDisabled = bool('RATE_LIMIT_DISABLED');
  if (isProd && devOtpEcho)
    errors.push('DEV_OTP_ECHO must not be true when NODE_ENV=production');
  if (isProd && rateLimitDisabled)
    errors.push(
      'RATE_LIMIT_DISABLED must not be true when NODE_ENV=production',
    );

  let corsOrigins: string[] | '*';
  if (env.CORS_ORIGINS) {
    corsOrigins =
      env.CORS_ORIGINS === '*'
        ? '*'
        : env.CORS_ORIGINS.split(',')
            .map((s) => s.trim())
            .filter(Boolean);
    if (isProd && corsOrigins === '*')
      errors.push('CORS_ORIGINS must not be * in production');
  } else {
    corsOrigins = isProd ? [] : '*';
  }

  const kycProvider = (env.KYC_PROVIDER ||
    (isProd ? 'disabled' : 'fake')) as KycProviderName;
  if (kycProvider !== 'fake' && kycProvider !== 'disabled')
    errors.push('KYC_PROVIDER must be fake or disabled');
  if (isProd && kycProvider === 'fake')
    errors.push('KYC_PROVIDER must not be fake when NODE_ENV=production');

  // Push: FCM service account, given either as one base64 JSON or as fields.
  const pushProvider = (env.PUSH_PROVIDER || 'console') as PushProvider;
  if (pushProvider !== 'console' && pushProvider !== 'fcm')
    errors.push('PUSH_PROVIDER must be console or fcm');
  let fcm = {
    project_id: env.FCM_PROJECT_ID ?? '',
    client_email: env.FCM_CLIENT_EMAIL ?? '',
    private_key: (env.FCM_PRIVATE_KEY ?? '').replace(/\\n/g, '\n'),
  };
  if (env.FCM_SERVICE_ACCOUNT_BASE64) {
    try {
      fcm = JSON.parse(
        Buffer.from(env.FCM_SERVICE_ACCOUNT_BASE64, 'base64').toString('utf8'),
      ) as typeof fcm;
    } catch {
      errors.push(
        'FCM_SERVICE_ACCOUNT_BASE64 must be a base64 service-account JSON',
      );
    }
  }
  if (
    pushProvider === 'fcm' &&
    (!fcm.project_id || !fcm.client_email || !fcm.private_key)
  )
    errors.push(
      'PUSH_PROVIDER=fcm needs FCM_SERVICE_ACCOUNT_BASE64 or FCM_PROJECT_ID, FCM_CLIENT_EMAIL and FCM_PRIVATE_KEY',
    );
  if (isProd && pushProvider === 'console')
    errors.push('PUSH_PROVIDER must be fcm when NODE_ENV=production');

  const logFormat = (env.LOG_FORMAT || (isProd ? 'json' : 'pretty')) as
    'json' | 'pretty';
  if (logFormat !== 'json' && logFormat !== 'pretty')
    errors.push('LOG_FORMAT must be json or pretty');
  const whatsapp = (env.SUPPORT_WHATSAPP ?? '').replace(/[^\d]/g, '');
  const smsReminderFallback =
    env.SMS_REMINDER_FALLBACK === undefined || env.SMS_REMINDER_FALLBACK === ''
      ? true
      : bool('SMS_REMINDER_FALLBACK');

  const ledgerExportBucket = (env.LEDGER_EXPORT_BUCKET ?? '').trim();
  // The ledger must leave the database every night (CNFR-02).
  if (isProd && !ledgerExportBucket)
    errors.push('LEDGER_EXPORT_BUCKET is required when NODE_ENV=production');

  const billingProvider = (env.BILLING_PROVIDER ||
    'disabled') as BillingProvider;
  if (billingProvider !== 'disabled' && billingProvider !== 'payhere')
    errors.push('BILLING_PROVIDER must be disabled or payhere');
  const payhereMode = (env.PAYHERE_MODE || 'sandbox') as 'sandbox' | 'live';
  if (payhereMode !== 'sandbox' && payhereMode !== 'live')
    errors.push('PAYHERE_MODE must be sandbox or live');
  const payhereMerchantId = (env.PAYHERE_MERCHANT_ID ?? '').trim();
  const payhereMerchantSecret = (env.PAYHERE_MERCHANT_SECRET ?? '').trim();
  if (
    billingProvider === 'payhere' &&
    (!payhereMerchantId || !payhereMerchantSecret)
  )
    errors.push(
      'BILLING_PROVIDER=payhere needs PAYHERE_MERCHANT_ID and PAYHERE_MERCHANT_SECRET',
    );
  if (payhereMode === 'live' && !isProd)
    errors.push('PAYHERE_MODE=live only when NODE_ENV=production');

  if (errors.length > 0)
    throw new Error(`Invalid configuration: ${errors.join('; ')}`);

  return {
    nodeEnv,
    databaseUrl,
    jwtAccessSecret,
    jwtRefreshSecret,
    piiEncryptionKey,
    piiHmacKey,
    sms: {
      provider: smsProvider,
      senderId: env.SMS_SENDER_ID ?? '',
      notifyLkUserId: env.NOTIFYLK_USER_ID ?? '',
      notifyLkApiKey: env.NOTIFYLK_API_KEY ?? '',
      textLkApiToken: env.TEXTLK_API_TOKEN ?? '',
      twilioAccountSid: env.TWILIO_ACCOUNT_SID ?? '',
      twilioAuthToken: env.TWILIO_AUTH_TOKEN ?? '',
      twilioFrom: env.TWILIO_FROM ?? '',
    },
    email: {
      provider: emailProvider,
      from: env.EMAIL_FROM ?? 'Pay&Save <no-reply@localhost>',
      smtpHost: env.SMTP_HOST ?? '',
      smtpPort,
      smtpSecure: env.SMTP_SECURE
        ? env.SMTP_SECURE === 'true'
        : smtpPort === 465,
      smtpUser: env.SMTP_USER ?? '',
      smtpPass: env.SMTP_PASS ?? '',
    },
    publicBaseUrl,
    devOtpEcho,
    corsOrigins,
    rateLimitDisabled,
    kyc: { provider: kycProvider },
    push: {
      provider: pushProvider,
      fcmProjectId: fcm.project_id,
      fcmClientEmail: fcm.client_email,
      fcmPrivateKey: fcm.private_key,
    },
    observability: {
      sentryDsn: env.SENTRY_DSN ?? '',
      environment: env.APP_ENV || nodeEnv,
      release: env.APP_RELEASE ?? 'dev',
      logFormat,
    },
    support: {
      email: env.SUPPORT_EMAIL ?? '',
      whatsapp,
    },
    smsReminderFallback,
    billing: {
      provider: billingProvider,
      payhereMode,
      payhereMerchantId,
      payhereMerchantSecret,
    },
    ledgerExport: {
      bucket: ledgerExportBucket,
      region: env.LEDGER_EXPORT_REGION ?? '',
    },
  };
}
