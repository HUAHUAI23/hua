import { createEnv } from '@t3-oss/env-core'
import { z } from 'zod'
import { parseBrowserAllowedOrigins } from '@mina/contracts/modules/admin'
import { DEFAULT_CHAT_RUN_TIMEOUT_MS, DEFAULT_USER_MODEL_CONCURRENCY } from '@mina/contracts/schemas/model-call'

import { DEFAULT_DATABASE_URL } from './defaults'
import './load-env'

const DEFAULT_ALLOWED_ORIGIN = 'http://localhost:3000'
const DEFAULT_AI_PROVIDER_NAME = 'mina-ai'
const DEFAULT_AI_TIMEOUT_MS = 120_000
const DEFAULT_API_PORT = 3001
const DEFAULT_SCHEDULER_CRON = '*/5 * * * * *'
const DEFAULT_S3_REGION = 'us-east-1'
const DEFAULT_STORAGE_ROOT_PREFIX = 'users'
const DEFAULT_MEDIA_UPLOAD_MAX_BYTES = 100 * 1024 * 1024
const DEFAULT_TASK_MAX_RUNNING_SECONDS = 21_600
const DEFAULT_PROVIDER_REQUEST_TIMEOUT_SECONDS = 180
const DEFAULT_TASK_POLL_BATCH_SIZE = 32
const DEFAULT_TASK_POLL_DEFAULT_INTERVAL_SECONDS = 10
const DEFAULT_TASK_POLL_LEASE_SECONDS = 30
const DEFAULT_TASK_POLL_MAX_INTERVAL_SECONDS = 120
const DEFAULT_TASK_PROVIDER_ERROR_MAX_RETRIES = 8
const DEFAULT_PROVIDER_MEDIA_URL_EXPIRES_SECONDS = 14_400
const DEFAULT_AUTH_LOCKOUT_DURATION_MINUTES = 15
const DEFAULT_AUTH_LOCKOUT_THRESHOLD = 3
const DEFAULT_AUTH_LOCKOUT_WINDOW_MINUTES = 15
const DEFAULT_REGISTRATION_IP_BLOCK_MINUTES = 1440
const DEFAULT_REGISTRATION_IP_LIMIT = 3
const DEFAULT_REGISTRATION_IP_WINDOW_MINUTES = 60
const DEFAULT_TRUSTED_PROXY_HOPS = 1

const booleanEnvSchema = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true')

const optionalNonEmptyStringSchema = z.string().trim().min(1).optional()

const env = createEnv({
  server: {
    MINA_ALLOWED_ORIGIN: z.string().trim().min(1).default(DEFAULT_ALLOWED_ORIGIN),
    MINA_BYOK_ENABLED: booleanEnvSchema,
    MINA_KNOWLEDGE_RUNTIME_ENABLED: booleanEnvSchema,
    MINA_KNOWLEDGE_DAILY_BUDGET_USD: z.coerce.number().finite().positive().max(100000).default(25),
    MINA_KNOWLEDGE_JOB_BUDGET_USD: z.coerce.number().finite().positive().max(10000).default(5),
    MINA_AI_API_KEY: optionalNonEmptyStringSchema,
    MINA_AI_BASE_URL: z.url().optional(),
    MINA_AI_MODEL: optionalNonEmptyStringSchema,
    MINA_AI_PROVIDER_NAME: z.string().trim().min(1).default(DEFAULT_AI_PROVIDER_NAME),
    MINA_AI_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_AI_TIMEOUT_MS),
    MINA_AGENT_EXECUTION_ROLLOUT: optionalNonEmptyStringSchema,
    MINA_AGENT_WATCH_ROLLOUT: optionalNonEmptyStringSchema,
    MINA_AI_QUALITY_REVIEW_ENABLED: booleanEnvSchema.prefault('true'),
    MINA_CHAT_RUN_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_CHAT_RUN_TIMEOUT_MS),
    MINA_CHAT_MAX_CONCURRENT_RUNS: z.coerce.number().int().min(1).max(1024).default(48),
    MINA_AI_ADMISSION_CONCURRENCY: z.coerce.number().int().min(1).max(1024).default(16),
    MINA_AI_ADMISSION_MAX_WAITING: z.coerce.number().int().min(0).max(10_000).default(256),
    MINA_AI_USER_ADMISSION_CONCURRENCY: z.coerce.number().int().min(1).max(256).default(DEFAULT_USER_MODEL_CONCURRENCY),
    MINA_AI_USER_ADMISSION_MAX_WAITING: z.coerce.number().int().min(0).max(10_000).default(64),
    MINA_SCRIPT_AI_FAST_MODEL: optionalNonEmptyStringSchema,
    MINA_SCRIPT_AI_JUDGE_MODEL: optionalNonEmptyStringSchema,
    MINA_SCRIPT_AI_MAIN_MODEL: optionalNonEmptyStringSchema,
    MINA_SCRIPT_AI_STRUCTURED_OUTPUT_MODE: z.enum(['text', 'json', 'schema']).default('text'),
    MINA_API_PORT: z.coerce.number().int().positive().default(DEFAULT_API_PORT),
    MINA_SHUTDOWN_GRACE_SECONDS: z.coerce.number().int().positive().default(30),
    MINA_AUTH_PASSWORD_LOGIN_ENABLED: booleanEnvSchema.prefault('true'),
    MINA_AUTH_PASSWORD_REGISTRATION_ENABLED: booleanEnvSchema.prefault('true'),
    MINA_AUTH_SMS_LOGIN_ENABLED: booleanEnvSchema,
    MINA_AUTH_SMS_REGISTRATION_ENABLED: booleanEnvSchema,
    MINA_SMS_CODE_SECRET: z.string().min(32).optional(),
    MINA_SMS_CODE_TTL_SECONDS: z.coerce.number().int().min(60).max(600).default(300),
    MINA_SMS_RESEND_SECONDS: z.coerce.number().int().min(60).max(600).default(60),
    MINA_SMS_CODE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
    MINA_SMS_PHONE_HOURLY_LIMIT: z.coerce.number().int().min(1).max(100).default(5),
    MINA_SMS_PHONE_DAILY_LIMIT: z.coerce.number().int().min(1).max(1000).default(10),
    MINA_SMS_IP_HOURLY_LIMIT: z.coerce.number().int().min(1).max(1000).default(20),
    MINA_SMS_IP_DAILY_LIMIT: z.coerce.number().int().min(1).max(10000).default(100),
    MINA_SMS_GLOBAL_DAILY_LIMIT: z.coerce.number().int().positive().max(1000000).default(1000),
    MINA_SMS_CAPTCHA_ENABLED: booleanEnvSchema,
    MINA_AUTH_CAPTCHA_PROVIDER: z.enum(['off', 'altcha', 'aliyun']).optional(),
    ALIYUN_SMS_ACCESS_KEY_ID: optionalNonEmptyStringSchema,
    ALIYUN_SMS_ACCESS_KEY_SECRET: optionalNonEmptyStringSchema,
    ALIYUN_SMS_SIGN_NAME: optionalNonEmptyStringSchema,
    ALIYUN_SMS_TEMPLATE_CODE: optionalNonEmptyStringSchema,
    ALIYUN_CAPTCHA_ACCESS_KEY_ID: optionalNonEmptyStringSchema,
    ALIYUN_CAPTCHA_ACCESS_KEY_SECRET: optionalNonEmptyStringSchema,
    ALIYUN_CAPTCHA_SCENE_ID: optionalNonEmptyStringSchema,
    ALIYUN_CAPTCHA_PREFIX: optionalNonEmptyStringSchema,
    ALIYUN_CAPTCHA_REGION: z.enum(['cn', 'sgp']).default('cn'),
    MINA_AUTH_LOCKOUT_DURATION_MINUTES: z.coerce
      .number()
      .int()
      .nonnegative()
      .default(DEFAULT_AUTH_LOCKOUT_DURATION_MINUTES),
    MINA_AUTH_LOCKOUT_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    MINA_AUTH_LOCKOUT_THRESHOLD: z.coerce.number().int().positive().default(DEFAULT_AUTH_LOCKOUT_THRESHOLD),
    MINA_AUTH_LOCKOUT_WINDOW_MINUTES: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_AUTH_LOCKOUT_WINDOW_MINUTES),
    MINA_DATABASE_URL: z.url().default(DEFAULT_DATABASE_URL),
    MINA_DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(500).default(10),
    MINA_REDIS_URL: optionalNonEmptyStringSchema,
    MINA_REDIS_PREFIX: z.string().trim().min(1).default('mina'),
    MINA_LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    MINA_MEDIA_UPLOAD_MAX_BYTES: z.coerce.number().int().positive().default(DEFAULT_MEDIA_UPLOAD_MAX_BYTES),
    /** Reference videos (docs/design/agent-plaza/11) go straight to storage and may be larger than other uploads. */
    MINA_REFERENCE_VIDEO_MAX_BYTES: z.coerce.number().int().positive().default(1024 * 1024 * 1024),
    /**
     * Where video work (final cuts, reference analysis) writes its files. Unset, it is the container's own
     * layer and limited to 64 MiB, since platforms evict pods that outgrow it; point it at a mounted volume.
     */
    MINA_SCRATCH_DIR: optionalNonEmptyStringSchema,
    /** Bytes (in MiB) local work may hold at once in the scratch directory; unset on a volume means its free space. */
    MINA_SCRATCH_LIMIT_MB: z.coerce.number().int().positive().optional(),
    MINA_PROVIDER_MEDIA_URL_EXPIRES_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_PROVIDER_MEDIA_URL_EXPIRES_SECONDS),
    MINA_REGISTRATION_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    MINA_REGISTRATION_IP_BLOCK_MINUTES: z.coerce
      .number()
      .int()
      .nonnegative()
      .default(DEFAULT_REGISTRATION_IP_BLOCK_MINUTES),
    MINA_REGISTRATION_IP_LIMIT: z.coerce.number().int().positive().default(DEFAULT_REGISTRATION_IP_LIMIT),
    MINA_REGISTRATION_IP_WINDOW_MINUTES: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_REGISTRATION_IP_WINDOW_MINUTES),
    MINA_S3_ACCESS_KEY_ID: optionalNonEmptyStringSchema,
    MINA_S3_BUCKET: optionalNonEmptyStringSchema,
    MINA_S3_ENDPOINT: z.url().optional(),
    MINA_S3_FORCE_PATH_STYLE: booleanEnvSchema,
    MINA_S3_INTERNAL_ENDPOINT: z.url().optional(),
    MINA_S3_PUBLIC_BASE_URL: z.url().optional(),
    MINA_S3_REGION: z.string().trim().min(1).default(DEFAULT_S3_REGION),
    MINA_S3_SECRET_ACCESS_KEY: optionalNonEmptyStringSchema,
    MINA_SCHEDULER_CRON: z.string().trim().min(1).default(DEFAULT_SCHEDULER_CRON),
    MINA_SCHEDULER_ENABLED: booleanEnvSchema,
    MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION: optionalNonEmptyStringSchema,
    MINA_SECRET_ENCRYPTION_KEYS: optionalNonEmptyStringSchema,
    MINA_STORAGE_DRIVER: z.literal('s3').default('s3'),
    MINA_SYSTEM_CREDENTIALS_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    MINA_STORAGE_ROOT_PREFIX: z.string().trim().min(1).default(DEFAULT_STORAGE_ROOT_PREFIX),
    MINA_PROVIDER_REQUEST_TIMEOUT_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_PROVIDER_REQUEST_TIMEOUT_SECONDS),
    MINA_TASK_MAX_RUNNING_SECONDS: z.coerce.number().int().positive().default(DEFAULT_TASK_MAX_RUNNING_SECONDS),
    MINA_TASK_POLL_BATCH_SIZE: z.coerce.number().int().positive().default(DEFAULT_TASK_POLL_BATCH_SIZE),
    MINA_TASK_START_CONCURRENCY: z.coerce.number().int().min(1).max(128).default(16),
    MINA_TASK_POLL_CONCURRENCY: z.coerce.number().int().min(1).max(128).default(32),
    MINA_TASK_START_ON_CREATE: booleanEnvSchema.prefault('true'),
    MINA_TASK_EXECUTION_TIMEOUT_SECONDS: z.coerce.number().int().positive().optional(),
    MINA_TASK_CANCEL_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(5),
    MINA_TASK_POLL_DEFAULT_INTERVAL_SECONDS: z.coerce
      .number()
      .int()
      .nonnegative()
      .default(DEFAULT_TASK_POLL_DEFAULT_INTERVAL_SECONDS),
    MINA_TASK_POLL_LEASE_SECONDS: z.coerce.number().int().positive().default(DEFAULT_TASK_POLL_LEASE_SECONDS),
    MINA_TASK_POLL_MAX_INTERVAL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(DEFAULT_TASK_POLL_MAX_INTERVAL_SECONDS),
    MINA_TASK_PROVIDER_ERROR_MAX_RETRIES: z.coerce
      .number()
      .int()
      .nonnegative()
      .default(DEFAULT_TASK_PROVIDER_ERROR_MAX_RETRIES),
    MINA_TRUST_PROXY_HEADERS: booleanEnvSchema,
    MINA_TRUSTED_PROXY_HOPS: z.coerce.number().int().positive().default(DEFAULT_TRUSTED_PROXY_HOPS),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
})

const hasSecretEncryptionCurrentVersion = Boolean(env.MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION)
const hasSecretEncryptionKeys = Boolean(env.MINA_SECRET_ENCRYPTION_KEYS)
if (hasSecretEncryptionCurrentVersion !== hasSecretEncryptionKeys) {
  throw new Error('MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION and MINA_SECRET_ENCRYPTION_KEYS must be configured together.')
}
if (env.MINA_BYOK_ENABLED && !hasSecretEncryptionKeys) {
  throw new Error('BYOK requires MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION and MINA_SECRET_ENCRYPTION_KEYS.')
}

if (!env.MINA_AUTH_PASSWORD_LOGIN_ENABLED && !env.MINA_AUTH_SMS_LOGIN_ENABLED) {
  throw new Error('At least one login method must be enabled.')
}
if (env.MINA_REGISTRATION_ENABLED && env.MINA_AUTH_PASSWORD_REGISTRATION_ENABLED && !env.MINA_AUTH_PASSWORD_LOGIN_ENABLED) {
  throw new Error('Password registration requires password login. Disable password registration for SMS-only access.')
}
if (env.MINA_REGISTRATION_ENABLED && env.MINA_AUTH_SMS_REGISTRATION_ENABLED && !env.MINA_AUTH_SMS_LOGIN_ENABLED) {
  throw new Error('SMS registration requires SMS login.')
}
if (env.MINA_AUTH_SMS_LOGIN_ENABLED || env.MINA_AUTH_SMS_REGISTRATION_ENABLED) {
  if (!env.ALIYUN_SMS_ACCESS_KEY_ID || !env.ALIYUN_SMS_ACCESS_KEY_SECRET || !env.ALIYUN_SMS_SIGN_NAME || !env.ALIYUN_SMS_TEMPLATE_CODE || !env.MINA_SMS_CODE_SECRET) {
    throw new Error('SMS authentication requires ALIYUN_SMS_ACCESS_KEY_ID, ALIYUN_SMS_ACCESS_KEY_SECRET, ALIYUN_SMS_SIGN_NAME, ALIYUN_SMS_TEMPLATE_CODE and MINA_SMS_CODE_SECRET.')
  }
}

const captchaProvider = env.MINA_AUTH_CAPTCHA_PROVIDER ?? (env.MINA_SMS_CAPTCHA_ENABLED ? 'aliyun' : env.MINA_AUTH_SMS_LOGIN_ENABLED || env.MINA_AUTH_SMS_REGISTRATION_ENABLED ? 'altcha' : 'off')
if (captchaProvider === 'altcha' && !env.MINA_SMS_CODE_SECRET) throw new Error('ALTCHA requires MINA_SMS_CODE_SECRET.')
if (captchaProvider === 'aliyun' && (!env.ALIYUN_CAPTCHA_ACCESS_KEY_ID || !env.ALIYUN_CAPTCHA_ACCESS_KEY_SECRET || !env.ALIYUN_CAPTCHA_SCENE_ID || !env.ALIYUN_CAPTCHA_PREFIX)) throw new Error('Aliyun CAPTCHA credentials and scene configuration are required.')

export const apiEnv = {
  captchaProvider,
  aliyunCaptchaPublicConfig: env.ALIYUN_CAPTCHA_SCENE_ID && env.ALIYUN_CAPTCHA_PREFIX ? { provider: 'aliyun' as const, sceneId: env.ALIYUN_CAPTCHA_SCENE_ID, prefix: env.ALIYUN_CAPTCHA_PREFIX, region: env.ALIYUN_CAPTCHA_REGION } : undefined,
  allowedOrigins: parseBrowserAllowedOrigins(env.MINA_ALLOWED_ORIGIN),
  authConfig: {
    registrationEnabled: env.MINA_REGISTRATION_ENABLED,
    passwordLoginEnabled: env.MINA_AUTH_PASSWORD_LOGIN_ENABLED,
    passwordRegistrationEnabled: env.MINA_AUTH_PASSWORD_REGISTRATION_ENABLED,
    smsLoginEnabled: env.MINA_AUTH_SMS_LOGIN_ENABLED,
    smsRegistrationEnabled: env.MINA_AUTH_SMS_REGISTRATION_ENABLED,
    ...(env.MINA_SMS_CAPTCHA_ENABLED ? { smsCaptcha: {
      provider: 'aliyun' as const,
      sceneId: env.ALIYUN_CAPTCHA_SCENE_ID!, prefix: env.ALIYUN_CAPTCHA_PREFIX!, region: env.ALIYUN_CAPTCHA_REGION,
    } } : {}),
  },
  sms: {
    enabled: env.MINA_AUTH_SMS_LOGIN_ENABLED || env.MINA_AUTH_SMS_REGISTRATION_ENABLED,
    accessKeyId: env.ALIYUN_SMS_ACCESS_KEY_ID,
    accessKeySecret: env.ALIYUN_SMS_ACCESS_KEY_SECRET,
    signName: env.ALIYUN_SMS_SIGN_NAME,
    templateCode: env.ALIYUN_SMS_TEMPLATE_CODE,
    secret: env.MINA_SMS_CODE_SECRET,
    ttlSeconds: env.MINA_SMS_CODE_TTL_SECONDS,
    cooldownSeconds: env.MINA_SMS_RESEND_SECONDS,
    maxAttempts: env.MINA_SMS_CODE_MAX_ATTEMPTS,
    phoneHourlyLimit: env.MINA_SMS_PHONE_HOURLY_LIMIT,
    phoneDailyLimit: env.MINA_SMS_PHONE_DAILY_LIMIT,
    ipHourlyLimit: env.MINA_SMS_IP_HOURLY_LIMIT,
    ipDailyLimit: env.MINA_SMS_IP_DAILY_LIMIT,
    globalDailyLimit: env.MINA_SMS_GLOBAL_DAILY_LIMIT,
  },
  smsCaptcha: {
    enabled: env.MINA_SMS_CAPTCHA_ENABLED,
    accessKeyId: env.ALIYUN_CAPTCHA_ACCESS_KEY_ID,
    accessKeySecret: env.ALIYUN_CAPTCHA_ACCESS_KEY_SECRET,
    sceneId: env.ALIYUN_CAPTCHA_SCENE_ID,
    region: env.ALIYUN_CAPTCHA_REGION,
  },
  byokEnabled: env.MINA_BYOK_ENABLED,
  knowledgeRuntimeEnabled: env.MINA_KNOWLEDGE_RUNTIME_ENABLED,
  knowledgeDailyBudgetUsd: env.MINA_KNOWLEDGE_DAILY_BUDGET_USD,
  knowledgeJobBudgetUsd: env.MINA_KNOWLEDGE_JOB_BUDGET_USD,
  aiApiKey: env.MINA_AI_API_KEY,
  aiBaseUrl: env.MINA_AI_BASE_URL,
  aiModel: env.MINA_AI_MODEL,
  aiProviderName: env.MINA_AI_PROVIDER_NAME,
  aiTimeoutMs: env.MINA_AI_TIMEOUT_MS,
  agentExecutionRollout: env.MINA_AGENT_EXECUTION_ROLLOUT,
  agentWatchRollout: env.MINA_AGENT_WATCH_ROLLOUT,
  aiQualityReviewEnabled: env.MINA_AI_QUALITY_REVIEW_ENABLED,
  chatRunTimeoutMs: env.MINA_CHAT_RUN_TIMEOUT_MS,
  chatMaxConcurrentRuns: env.MINA_CHAT_MAX_CONCURRENT_RUNS,
  aiAdmissionConcurrency: env.MINA_AI_ADMISSION_CONCURRENCY,
  aiAdmissionMaxWaiting: env.MINA_AI_ADMISSION_MAX_WAITING,
  aiUserAdmissionConcurrency: env.MINA_AI_USER_ADMISSION_CONCURRENCY,
  aiUserAdmissionMaxWaiting: env.MINA_AI_USER_ADMISSION_MAX_WAITING,
  scriptAiFastModel: env.MINA_SCRIPT_AI_FAST_MODEL,
  scriptAiJudgeModel: env.MINA_SCRIPT_AI_JUDGE_MODEL,
  scriptAiMainModel: env.MINA_SCRIPT_AI_MAIN_MODEL ?? env.MINA_AI_MODEL,
  scriptAiStructuredOutputMode: env.MINA_SCRIPT_AI_STRUCTURED_OUTPUT_MODE,
  authLockoutDurationMinutes: env.MINA_AUTH_LOCKOUT_DURATION_MINUTES,
  authLockoutEnabled: env.MINA_AUTH_LOCKOUT_ENABLED,
  authLockoutThreshold: env.MINA_AUTH_LOCKOUT_THRESHOLD,
  authLockoutWindowMinutes: env.MINA_AUTH_LOCKOUT_WINDOW_MINUTES,
  databaseUrl: env.MINA_DATABASE_URL,
  databasePoolMax: env.MINA_DATABASE_POOL_MAX,
  redisUrl: env.MINA_REDIS_URL,
  redisPrefix: env.MINA_REDIS_PREFIX,
  logLevel: env.MINA_LOG_LEVEL,
  mediaUploadMaxBytes: env.MINA_MEDIA_UPLOAD_MAX_BYTES,
  referenceVideoMaxBytes: env.MINA_REFERENCE_VIDEO_MAX_BYTES,
  scratchDir: env.MINA_SCRATCH_DIR,
  scratchLimitMb: env.MINA_SCRATCH_LIMIT_MB,
  providerMediaUrlExpiresSeconds: env.MINA_PROVIDER_MEDIA_URL_EXPIRES_SECONDS,
  registrationEnabled: env.MINA_REGISTRATION_ENABLED,
  registrationIpBlockMinutes: env.MINA_REGISTRATION_IP_BLOCK_MINUTES,
  registrationIpLimit: env.MINA_REGISTRATION_IP_LIMIT,
  registrationIpWindowMinutes: env.MINA_REGISTRATION_IP_WINDOW_MINUTES,
  s3AccessKeyId: env.MINA_S3_ACCESS_KEY_ID,
  s3Bucket: env.MINA_S3_BUCKET,
  s3Endpoint: env.MINA_S3_ENDPOINT,
  s3ForcePathStyle: env.MINA_S3_FORCE_PATH_STYLE,
  s3InternalEndpoint: env.MINA_S3_INTERNAL_ENDPOINT,
  s3PublicBaseUrl: env.MINA_S3_PUBLIC_BASE_URL,
  s3Region: env.MINA_S3_REGION,
  s3SecretAccessKey: env.MINA_S3_SECRET_ACCESS_KEY,
  schedulerCron: env.MINA_SCHEDULER_CRON,
  shutdownGraceSeconds: env.MINA_SHUTDOWN_GRACE_SECONDS,
  schedulerEnabled: env.MINA_SCHEDULER_ENABLED,
  secretEncryptionKeyCurrentVersion: env.MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION,
  secretEncryptionKeys: env.MINA_SECRET_ENCRYPTION_KEYS,
  storageDriver: env.MINA_STORAGE_DRIVER,
  storageRootPrefix: env.MINA_STORAGE_ROOT_PREFIX,
  systemCredentialsEnabled: env.MINA_SYSTEM_CREDENTIALS_ENABLED,
  providerRequestTimeoutSeconds: env.MINA_PROVIDER_REQUEST_TIMEOUT_SECONDS,
  taskMaxRunningSeconds: env.MINA_TASK_MAX_RUNNING_SECONDS,
  taskPollBatchSize: env.MINA_TASK_POLL_BATCH_SIZE,
  taskStartConcurrency: env.MINA_TASK_START_CONCURRENCY,
  taskPollConcurrency: env.MINA_TASK_POLL_CONCURRENCY,
  taskStartOnCreate: env.MINA_TASK_START_ON_CREATE,
  taskExecutionTimeoutSeconds: env.MINA_TASK_EXECUTION_TIMEOUT_SECONDS ?? env.MINA_PROVIDER_REQUEST_TIMEOUT_SECONDS + 120,
  taskCancelTimeoutSeconds: env.MINA_TASK_CANCEL_TIMEOUT_SECONDS,
  taskPollDefaultIntervalSeconds: env.MINA_TASK_POLL_DEFAULT_INTERVAL_SECONDS,
  taskPollLeaseSeconds: env.MINA_TASK_POLL_LEASE_SECONDS,
  taskPollMaxIntervalSeconds: env.MINA_TASK_POLL_MAX_INTERVAL_SECONDS,
  taskProviderErrorMaxRetries: env.MINA_TASK_PROVIDER_ERROR_MAX_RETRIES,
  trustProxyHeaders: env.MINA_TRUST_PROXY_HEADERS,
  trustedProxyHops: env.MINA_TRUSTED_PROXY_HOPS,
  nodeEnv: env.NODE_ENV,
  port: env.MINA_API_PORT,
} as const
