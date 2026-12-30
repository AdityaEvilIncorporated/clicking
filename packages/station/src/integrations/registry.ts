import {
  ClinicDbCryptoError,
  decryptIntegrationSecrets,
  deriveIntegrationsKey,
  type IntegrationCryptoKey,
} from '@clinic-os/db/crypto';
import {
  createFakeAutopayProvider,
  createRazorpayProvider,
  razorpayKeyFits,
  throughRelay,
  type AutopayProvider,
  type KeysState,
  type RazorpayRelay,
} from '../autopay';
import { createScribeProvider } from '../ai/factory';
import type { AiEnv } from '../ai/mode';
import { DEFAULT_GEMINI_MODEL_ID } from '../ai/models';
import type { ProviderId as AiProviderId, ScribeProvider } from '../ai/types';
import {
  TestEmailOtpProvider,
  UnconfiguredEmailOtpProvider,
  type EmailOtpProvider,
  type TestOtpInbox,
} from '../auth/providers';
import type { RealtimeBroker } from '../realtime/broker';
import type { PostgresRealtimeStore } from '../realtime/broker-postgres';
import type { DurableObjectNamespaceLike } from '../realtime/durable-object';
import { createRealtimeBroker } from '../realtime/select';
import { createUpstashRedis } from '../realtime/upstash';
import { createGcsStorage, createGcsStorageFromEnv } from '../storage/gcs';
import { parseServiceAccountKey, serviceAccountTokenProvider } from '../storage/gcs-auth';
import { createMemoryStorage } from '../storage/memory';
import type { ObjectStorage } from '../storage/types';
import { findProviderDefinition, type DataMode, type IntegrationKind } from './catalog';
import { BrevoEmailOtpProvider, ZeptoMailEmailOtpProvider, type FetchLike } from './email-adapters';
import {
  createFakeWhatsAppProvider,
  createMetaCloudWhatsAppProvider,
  createWaMeProvider,
  DEFAULT_GRAPH_VERSION,
  noticeNamesOutsideIndia,
  type SendOutcome,
  type TemplateMessage,
  type WhatsAppProvider,
} from './whatsapp';

export class IntegrationModeError extends Error {
  override readonly name = 'IntegrationModeError';
  readonly code = 'MODE_GUARD_VIOLATION';
}

export class IntegrationConfigError extends Error {
  override readonly name = 'IntegrationConfigError';
  readonly code = 'INTEGRATION_CONFIG_ERROR';
}

export interface StoredProviderConfig {
  kind: IntegrationKind;
  provider_id: string;
  enabled: boolean;
  settings: Record<string, unknown>;
  secret_enc: string | null;
  version: number;
}

export interface RuntimeIntegrationsSnapshot {
  data_mode: DataMode;
  settings_version: number;
  configs: StoredProviderConfig[];
  /** The saved WhatsApp version a Super Admin allowed real messages for (control 0033). */
  whatsapp_real_version?: number | null;
}

export const DEFAULT_SNAPSHOT: RuntimeIntegrationsSnapshot = {
  data_mode: 'synthetic',
  settings_version: 1,
  configs: [],
};

export interface IntegrationEnv {
  APP_ENV?: string;
  CLINIC_DB_ENCRYPTION_KEY?: string;
  AI_MODE?: string;
  VERTEX_MODEL_ID?: string;
  GEMINI_DEV_SYNTHETIC_API_KEY?: string;
  GCP_PROJECT_ID?: string;
  GCP_LOCATION?: string;
  GCP_SA_KEY_JSON?: string;
  GCS_BUCKET?: string;
  AZURE_OPENAI_ENDPOINT?: string;
  AZURE_OPENAI_REGION?: string;
  AZURE_OPENAI_KEY?: string;
  AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT?: string;
  AZURE_OPENAI_API_VERSION?: string;
  AWS_REGION?: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  AWS_SESSION_TOKEN?: string;
  BEDROCK_MODEL_ID?: string;
  REALTIME_PROVIDER?: string;
  REALTIME_HUB?: DurableObjectNamespaceLike;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  AUTH_OTP_PROVIDER?: string;
  BREVO_API_KEY?: string;
  BREVO_FROM_EMAIL?: string;
  BREVO_FROM_NAME?: string;
  WA_PHONE_NUMBER_ID?: string;
  WA_ACCESS_TOKEN?: string;
  /** Our own server only: it can't reach Razorpay itself (T-180). */
  RAZORPAY_RELAY?: RazorpayRelay;
}

/** How Razorpay is reached: as told, through the relay, or directly. */
const razorpayFetch = (relay?: RazorpayRelay, fetch?: FetchLike) =>
  fetch ? { fetch } : relay ? { fetch: throughRelay(relay) } : {};

export interface ResolveAiOptions {
  fetch?: FetchLike;
  getVertexAccessToken?: () => Promise<string>;
  allowHosts?: readonly string[];
}

export interface ResolveStorageOptions {
  fetch?: FetchLike;
  createPostgresStorage?: () => ObjectStorage;
  memoryFallback?: ObjectStorage;
}

export interface ResolveRealtimeOptions {
  fetch?: FetchLike;
  postgresStore?: PostgresRealtimeStore;
  maxPolls?: number;
  memoryFallback?: RealtimeBroker;
}

export interface ResolveWhatsAppOptions {
  fetch?: FetchLike;
  /** The consent text; only tests pass another one. */
  notices?: Parameters<typeof noticeNamesOutsideIndia>[0];
}

export interface ResolveEmailOptions {
  fetch?: FetchLike;
  testInbox?: TestOtpInbox;
}

export interface ResolvedProviderMeta {
  kind: IntegrationKind;
  providerId: string;
  source: 'env' | 'config' | 'default';
  dataMode: DataMode;
}

const val = (s: unknown): string => (typeof s === 'string' ? s.trim() : '');

function assertAllowedInMode(kind: IntegrationKind, providerId: string, dataMode: DataMode): void {
  if (dataMode !== 'real') return;
  const def = findProviderDefinition(kind, providerId);
  if (!def || !def.allowedInRealMode) {
    throw new IntegrationModeError(
      `Provider ${kind}:${providerId} is synthetic-only and refused in real mode`,
    );
  }
}

const testNumbersOf = (secrets: Record<string, string>): string[] =>
  val(secrets.testNumbers)
    .split(/[,;\n]/)
    .map((n) => n.trim())
    .filter((n) => n !== '');

export class IntegrationRegistry {
  private cached: { snapshot: RuntimeIntegrationsSnapshot; expiresAt: number } | null = null;
  private cachedKeyMaterial: { raw: string; key: IntegrationCryptoKey } | null = null;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? 15_000;
    this.now = options.now ?? (() => Date.now());
  }

  /** Immediately clears cached snapshot (call on Save, Disable, or Data Mode change). */
  invalidate(): void {
    this.cached = null;
  }

  async getSnapshot(
    loader: () => Promise<RuntimeIntegrationsSnapshot>,
  ): Promise<RuntimeIntegrationsSnapshot> {
    const t = this.now();
    if (this.cached && t < this.cached.expiresAt) {
      return this.cached.snapshot;
    }
    const snapshot = await loader();
    this.cached = { snapshot, expiresAt: t + this.ttlMs };
    return snapshot;
  }

  private async cryptoKey(encryptionKey: string | undefined): Promise<IntegrationCryptoKey> {
    const trimmed = val(encryptionKey);
    if (this.cachedKeyMaterial && this.cachedKeyMaterial.raw === trimmed) {
      return this.cachedKeyMaterial.key;
    }
    const key = await deriveIntegrationsKey(encryptionKey);
    this.cachedKeyMaterial = { raw: trimmed, key };
    return key;
  }

  async decryptSecrets(
    cfg: StoredProviderConfig,
    encryptionKey: string | undefined,
  ): Promise<Record<string, string>> {
    if (!cfg.secret_enc) return {};
    const key = await this.cryptoKey(encryptionKey);
    return decryptIntegrationSecrets(key, cfg.kind, cfg.provider_id, cfg.secret_enc);
  }

  private activeConfig(
    snapshot: RuntimeIntegrationsSnapshot,
    kind: IntegrationKind,
  ): StoredProviderConfig | undefined {
    return snapshot.configs.find((c) => c.kind === kind && c.enabled);
  }

  async resolveAiProvider(
    env: IntegrationEnv,
    snapshot: RuntimeIntegrationsSnapshot,
    options: ResolveAiOptions = {},
  ): Promise<{ provider: ScribeProvider; meta: ResolvedProviderMeta }> {
    const dataMode = snapshot.data_mode;
    const envAiMode = val(env.AI_MODE);
    const hasEnvAi =
      envAiMode !== '' ||
      val(env.GCP_SA_KEY_JSON) !== '' ||
      val(env.AZURE_OPENAI_KEY) !== '' ||
      val(env.GEMINI_DEV_SYNTHETIC_API_KEY) !== '';

    // 1. Env override (CI / local explicit overrides).
    if (hasEnvAi) {
      if (
        dataMode === 'real' &&
        (val(env.GEMINI_DEV_SYNTHETIC_API_KEY) !== '' ||
          envAiMode === 'mock' ||
          envAiMode === 'dev_synthetic')
      ) {
        throw new IntegrationModeError(
          'Synthetic AI env settings (GEMINI_DEV_SYNTHETIC_API_KEY / mock / dev_synthetic) are refused in real mode',
        );
      }
      const effectiveMode =
        dataMode === 'real'
          ? 'vertex_mumbai'
          : envAiMode || (val(env.GEMINI_DEV_SYNTHETIC_API_KEY) ? 'dev_synthetic' : 'mock');
      const aiEnv: AiEnv = {
        AI_MODE: effectiveMode,
        VERTEX_MODEL_ID: val(env.VERTEX_MODEL_ID) || DEFAULT_GEMINI_MODEL_ID,
        ...(env.GEMINI_DEV_SYNTHETIC_API_KEY !== undefined
          ? { GEMINI_DEV_SYNTHETIC_API_KEY: env.GEMINI_DEV_SYNTHETIC_API_KEY }
          : {}),
        ...(env.GCP_PROJECT_ID !== undefined ? { GCP_PROJECT_ID: env.GCP_PROJECT_ID } : {}),
        ...(env.GCP_LOCATION !== undefined ? { GCP_LOCATION: env.GCP_LOCATION } : {}),
        ...(env.GCP_SA_KEY_JSON !== undefined ? { GCP_SA_KEY_JSON: env.GCP_SA_KEY_JSON } : {}),
        ...(env.AZURE_OPENAI_ENDPOINT !== undefined
          ? { AZURE_OPENAI_ENDPOINT: env.AZURE_OPENAI_ENDPOINT }
          : {}),
        ...(env.AZURE_OPENAI_REGION !== undefined
          ? { AZURE_OPENAI_REGION: env.AZURE_OPENAI_REGION }
          : {}),
        ...(env.AZURE_OPENAI_KEY !== undefined ? { AZURE_OPENAI_KEY: env.AZURE_OPENAI_KEY } : {}),
        ...(env.AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT !== undefined
          ? { AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT: env.AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT }
          : {}),
        ...(env.AZURE_OPENAI_API_VERSION !== undefined
          ? { AZURE_OPENAI_API_VERSION: env.AZURE_OPENAI_API_VERSION }
          : {}),
        ...(env.AWS_REGION !== undefined ? { AWS_REGION: env.AWS_REGION } : {}),
        ...(env.AWS_ACCESS_KEY_ID !== undefined
          ? { AWS_ACCESS_KEY_ID: env.AWS_ACCESS_KEY_ID }
          : {}),
        ...(env.AWS_SECRET_ACCESS_KEY !== undefined
          ? { AWS_SECRET_ACCESS_KEY: env.AWS_SECRET_ACCESS_KEY }
          : {}),
        ...(env.AWS_SESSION_TOKEN !== undefined
          ? { AWS_SESSION_TOKEN: env.AWS_SESSION_TOKEN }
          : {}),
        ...(env.BEDROCK_MODEL_ID !== undefined ? { BEDROCK_MODEL_ID: env.BEDROCK_MODEL_ID } : {}),
      };
      const providerOverride: AiProviderId | undefined =
        effectiveMode === 'vertex_mumbai'
          ? val(env.AZURE_OPENAI_KEY) && !val(env.GCP_PROJECT_ID)
            ? 'azure_bedrock'
            : 'vertex'
          : undefined;
      const provider = createScribeProvider(aiEnv, {
        ...(providerOverride ? { provider: providerOverride } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.getVertexAccessToken
          ? { getVertexAccessToken: options.getVertexAccessToken }
          : {}),
        ...(options.allowHosts ? { allowHosts: options.allowHosts } : {}),
      });
      const resolvedId =
        providerOverride ?? (effectiveMode === 'dev_synthetic' ? 'gemini_dev' : 'mock');
      assertAllowedInMode('ai', resolvedId, dataMode);
      return {
        provider,
        meta: { kind: 'ai', providerId: resolvedId, source: 'env', dataMode },
      };
    }

    // 2. DB config.
    const cfg = this.activeConfig(snapshot, 'ai');
    if (cfg) {
      assertAllowedInMode('ai', cfg.provider_id, dataMode);
      const secrets = await this.decryptSecrets(cfg, env.CLINIC_DB_ENCRYPTION_KEY);
      const s = cfg.settings;
      let aiEnv: AiEnv;
      switch (cfg.provider_id) {
        case 'mock':
          aiEnv = { AI_MODE: 'mock' };
          break;
        case 'gemini_dev':
          aiEnv = {
            AI_MODE: 'dev_synthetic',
            VERTEX_MODEL_ID: val(s.modelId) || DEFAULT_GEMINI_MODEL_ID,
            GEMINI_DEV_SYNTHETIC_API_KEY: secrets.apiKey,
          };
          break;
        case 'vertex':
          aiEnv = {
            AI_MODE: 'vertex_mumbai',
            GCP_PROJECT_ID: val(s.projectId),
            GCP_LOCATION: val(s.location) || 'asia-south1',
            VERTEX_MODEL_ID: val(s.modelId) || DEFAULT_GEMINI_MODEL_ID,
            GCP_SA_KEY_JSON: secrets.serviceAccountJson,
          };
          break;
        case 'azure_bedrock':
          aiEnv = {
            AI_MODE: 'vertex_mumbai',
            AZURE_OPENAI_ENDPOINT: val(s.azureEndpoint),
            AZURE_OPENAI_REGION: val(s.azureRegion) || 'centralindia',
            AZURE_OPENAI_KEY: secrets.azureApiKey,
            AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT: val(s.azureDeployment),
            ...(val(s.azureApiVersion) ? { AZURE_OPENAI_API_VERSION: val(s.azureApiVersion) } : {}),
            AWS_REGION: val(s.awsRegion) || 'ap-south-1',
            AWS_ACCESS_KEY_ID: secrets.awsAccessKeyId,
            AWS_SECRET_ACCESS_KEY: secrets.awsSecretAccessKey,
            BEDROCK_MODEL_ID: val(s.bedrockModelId),
          };
          break;
        default:
          throw new IntegrationConfigError(`Unknown AI provider: ${cfg.provider_id}`);
      }
      const provider = createScribeProvider(aiEnv, {
        provider: cfg.provider_id as AiProviderId,
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.getVertexAccessToken
          ? { getVertexAccessToken: options.getVertexAccessToken }
          : {}),
        ...(options.allowHosts ? { allowHosts: options.allowHosts } : {}),
      });
      return {
        provider,
        meta: { kind: 'ai', providerId: cfg.provider_id, source: 'config', dataMode },
      };
    }

    // 3. Default: mock in synthetic mode; refused in real mode.
    assertAllowedInMode('ai', 'mock', dataMode);
    return {
      provider: createScribeProvider({ AI_MODE: 'mock' }),
      meta: { kind: 'ai', providerId: 'mock', source: 'default', dataMode },
    };
  }

  async resolveStorageProvider(
    env: IntegrationEnv,
    snapshot: RuntimeIntegrationsSnapshot,
    options: ResolveStorageOptions = {},
  ): Promise<{ storage: ObjectStorage; meta: ResolvedProviderMeta }> {
    const dataMode = snapshot.data_mode;

    if (val(env.GCP_SA_KEY_JSON) && val(env.GCS_BUCKET)) {
      return {
        storage: createGcsStorageFromEnv(env, options.fetch),
        meta: { kind: 'storage', providerId: 'gcs', source: 'env', dataMode },
      };
    }

    const cfg = this.activeConfig(snapshot, 'storage');
    if (cfg) {
      assertAllowedInMode('storage', cfg.provider_id, dataMode);
      if (cfg.provider_id === 'gcs') {
        const secrets = await this.decryptSecrets(cfg, env.CLINIC_DB_ENCRYPTION_KEY);
        const key = parseServiceAccountKey(secrets.serviceAccountJson ?? '');
        const storage = createGcsStorage({
          bucket: val(cfg.settings.bucket),
          requiredLocation: val(cfg.settings.requiredLocation) || 'ASIA-SOUTH1',
          tokens: serviceAccountTokenProvider(key, options.fetch ? { fetch: options.fetch } : {}),
          ...(options.fetch ? { fetch: options.fetch } : {}),
        });
        return {
          storage,
          meta: { kind: 'storage', providerId: 'gcs', source: 'config', dataMode },
        };
      }
      if (cfg.provider_id === 'postgres') {
        if (options.createPostgresStorage) {
          return {
            storage: options.createPostgresStorage(),
            meta: { kind: 'storage', providerId: 'postgres', source: 'config', dataMode },
          };
        }
        if (dataMode === 'real') {
          throw new IntegrationConfigError('Postgres storage adapter is not mounted');
        }
        return {
          storage: options.memoryFallback ?? createMemoryStorage(),
          meta: { kind: 'storage', providerId: 'memory', source: 'config', dataMode },
        };
      }
      if (cfg.provider_id === 'memory') {
        return {
          storage: options.memoryFallback ?? createMemoryStorage(),
          meta: { kind: 'storage', providerId: 'memory', source: 'config', dataMode },
        };
      }
      throw new IntegrationConfigError(`Unknown storage provider: ${cfg.provider_id}`);
    }

    if (options.createPostgresStorage) {
      return {
        storage: options.createPostgresStorage(),
        meta: { kind: 'storage', providerId: 'postgres', source: 'default', dataMode },
      };
    }
    assertAllowedInMode('storage', 'memory', dataMode);
    return {
      storage: options.memoryFallback ?? createMemoryStorage(),
      meta: { kind: 'storage', providerId: 'memory', source: 'default', dataMode },
    };
  }

  async resolveRealtimeBroker(
    env: IntegrationEnv,
    snapshot: RuntimeIntegrationsSnapshot,
    options: ResolveRealtimeOptions = {},
  ): Promise<{ broker: RealtimeBroker; meta: ResolvedProviderMeta }> {
    const dataMode = snapshot.data_mode;
    const hasEnv =
      val(env.REALTIME_PROVIDER) !== '' ||
      Boolean(env.REALTIME_HUB) ||
      (val(env.UPSTASH_REDIS_REST_URL) !== '' && val(env.UPSTASH_REDIS_REST_TOKEN) !== '');

    if (hasEnv) {
      const explicit = val(env.REALTIME_PROVIDER);
      const inferred = explicit || (env.REALTIME_HUB ? 'durable-object' : 'upstash');
      assertAllowedInMode('realtime', inferred, dataMode);
      const broker = createRealtimeBroker({
        env,
        ...(options.postgresStore ? { postgresStore: options.postgresStore } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.maxPolls !== undefined ? { maxPolls: options.maxPolls } : {}),
      });
      return {
        broker,
        meta: { kind: 'realtime', providerId: broker.kind, source: 'env', dataMode },
      };
    }

    const cfg = this.activeConfig(snapshot, 'realtime');
    if (cfg) {
      assertAllowedInMode('realtime', cfg.provider_id, dataMode);
      if (cfg.provider_id === 'upstash') {
        const secrets = await this.decryptSecrets(cfg, env.CLINIC_DB_ENCRYPTION_KEY);
        const broker = createRealtimeBroker({
          env: {
            REALTIME_PROVIDER: 'upstash',
            UPSTASH_REDIS_REST_URL: val(cfg.settings.restUrl),
            UPSTASH_REDIS_REST_TOKEN: secrets.restToken ?? '',
          },
          ...(options.fetch ? { fetch: options.fetch } : {}),
          ...(options.maxPolls !== undefined ? { maxPolls: options.maxPolls } : {}),
        });
        return {
          broker,
          meta: { kind: 'realtime', providerId: 'upstash', source: 'config', dataMode },
        };
      }
      if (cfg.provider_id === 'memory' && options.memoryFallback) {
        return {
          broker: options.memoryFallback,
          meta: { kind: 'realtime', providerId: 'memory', source: 'config', dataMode },
        };
      }
      const broker = createRealtimeBroker({
        env: {
          REALTIME_PROVIDER: cfg.provider_id,
          ...(env.REALTIME_HUB ? { REALTIME_HUB: env.REALTIME_HUB } : {}),
        },
        ...(options.postgresStore ? { postgresStore: options.postgresStore } : {}),
        ...(options.maxPolls !== undefined ? { maxPolls: options.maxPolls } : {}),
      });
      return {
        broker,
        meta: { kind: 'realtime', providerId: cfg.provider_id, source: 'config', dataMode },
      };
    }

    if (options.postgresStore) {
      const broker = createRealtimeBroker({
        env: { REALTIME_PROVIDER: 'postgres' },
        postgresStore: options.postgresStore,
        ...(options.maxPolls !== undefined ? { maxPolls: options.maxPolls } : {}),
      });
      return {
        broker,
        meta: { kind: 'realtime', providerId: 'postgres', source: 'default', dataMode },
      };
    }
    assertAllowedInMode('realtime', 'memory', dataMode);
    return {
      broker:
        options.memoryFallback ?? createRealtimeBroker({ env: { REALTIME_PROVIDER: 'memory' } }),
      meta: { kind: 'realtime', providerId: 'memory', source: 'default', dataMode },
    };
  }

  async resolveWhatsAppProvider(
    env: IntegrationEnv,
    snapshot: RuntimeIntegrationsSnapshot,
    options: ResolveWhatsAppOptions = {},
  ): Promise<{ provider: WhatsAppProvider; meta: ResolvedProviderMeta }> {
    const dataMode = snapshot.data_mode;
    if (val(env.WA_PHONE_NUMBER_ID) && val(env.WA_ACCESS_TOKEN)) {
      if (dataMode === 'real') {
        throw new IntegrationModeError(
          'WhatsApp keys from the server settings are refused in real mode. Save them in Soma',
        );
      }
      return {
        provider: createMetaCloudWhatsAppProvider({
          phoneNumberId: val(env.WA_PHONE_NUMBER_ID),
          accessToken: val(env.WA_ACCESS_TOKEN),
          // The saved connection is where test numbers are listed; from here there are none.
          allowedNumbers: [],
          ...(options.fetch ? { fetch: options.fetch } : {}),
        }),
        meta: { kind: 'whatsapp', providerId: 'meta_cloud', source: 'env', dataMode },
      };
    }

    const cfg = this.activeConfig(snapshot, 'whatsapp');
    if (cfg) {
      assertAllowedInMode('whatsapp', cfg.provider_id, dataMode);
      if (cfg.provider_id === 'meta_cloud') {
        if (
          dataMode === 'real' &&
          (snapshot.whatsapp_real_version !== cfg.version ||
            !noticeNamesOutsideIndia(options.notices))
        ) {
          throw new IntegrationModeError(
            'WhatsApp messages are off in real mode until a Super Admin allows them for these keys',
          );
        }
        const secrets = await this.decryptSecrets(cfg, env.CLINIC_DB_ENCRYPTION_KEY);
        return {
          provider: createMetaCloudWhatsAppProvider({
            phoneNumberId: val(cfg.settings.phoneNumberId),
            apiVersion: val(cfg.settings.apiVersion),
            accessToken: secrets.accessToken ?? '',
            allowedNumbers: dataMode === 'real' ? null : testNumbersOf(secrets),
            ...(options.fetch ? { fetch: options.fetch } : {}),
          }),
          meta: { kind: 'whatsapp', providerId: 'meta_cloud', source: 'config', dataMode },
        };
      }
      if (cfg.provider_id === 'fake') {
        return {
          provider: createFakeWhatsAppProvider(),
          meta: { kind: 'whatsapp', providerId: 'fake', source: 'config', dataMode },
        };
      }
      if (cfg.provider_id === 'wa_me') {
        return {
          provider: createWaMeProvider(val(cfg.settings.defaultCountryCode) || '91'),
          meta: { kind: 'whatsapp', providerId: 'wa_me', source: 'config', dataMode },
        };
      }
      throw new IntegrationConfigError(`Unknown WhatsApp provider: ${cfg.provider_id}`);
    }

    return {
      provider: createWaMeProvider('91'),
      meta: { kind: 'whatsapp', providerId: 'wa_me', source: 'default', dataMode },
    };
  }

  /**
   * One test message, to the first saved test number and never to anybody else. It also works
   * before real messages are allowed. Null = no saved Meta connection, or no test number in it.
   */
  async sendWhatsAppTest(
    env: IntegrationEnv,
    snapshot: RuntimeIntegrationsSnapshot,
    message: TemplateMessage,
    reference: string,
    options: ResolveWhatsAppOptions = {},
  ): Promise<SendOutcome | null> {
    const cfg = this.activeConfig(snapshot, 'whatsapp');
    if (cfg?.provider_id !== 'meta_cloud') return null;
    const secrets = await this.decryptSecrets(cfg, env.CLINIC_DB_ENCRYPTION_KEY);
    const allowedNumbers = testNumbersOf(secrets);
    const [to] = allowedNumbers;
    if (!to) return null;
    const provider = createMetaCloudWhatsAppProvider({
      phoneNumberId: val(cfg.settings.phoneNumberId),
      apiVersion: val(cfg.settings.apiVersion),
      accessToken: secrets.accessToken ?? '',
      allowedNumbers,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    return (await provider.sendTemplate?.(to, message, reference)) ?? null;
  }

  /** What Meta's callback is checked with, or null while that part is not set up. */
  async resolveWhatsAppWebhook(
    env: IntegrationEnv,
    snapshot: RuntimeIntegrationsSnapshot,
  ): Promise<{ phoneNumberId: string; appSecret: string; verifyToken: string } | null> {
    const cfg = this.activeConfig(snapshot, 'whatsapp');
    if (cfg?.provider_id !== 'meta_cloud') return null;
    const secrets = await this.decryptSecrets(cfg, env.CLINIC_DB_ENCRYPTION_KEY);
    const phoneNumberId = val(cfg.settings.phoneNumberId);
    const appSecret = val(secrets.appSecret);
    const verifyToken = val(secrets.webhookVerifyToken);
    return phoneNumberId && appSecret && verifyToken
      ? { phoneNumberId, appSecret, verifyToken }
      : null;
  }

  /**
   * The payment company for autopay (T-113). No connection saved = an error, never a stand-in.
   * `liveVersion` is the version of the saved connection for which a Super Admin turned on real
   * money (control 0018). Live keys without it are refused, and so are other keys saved later.
   */
  async resolveAutopayProvider(
    env: IntegrationEnv,
    snapshot: RuntimeIntegrationsSnapshot,
    options: { liveVersion: number | null; fetch?: FetchLike },
  ): Promise<{ provider: AutopayProvider; meta: ResolvedProviderMeta }> {
    const dataMode = snapshot.data_mode;
    const cfg = this.activeConfig(snapshot, 'payments');
    if (!cfg) throw new IntegrationConfigError('No payment company is connected');
    assertAllowedInMode('payments', cfg.provider_id, dataMode);
    const meta: ResolvedProviderMeta = {
      kind: 'payments',
      providerId: cfg.provider_id,
      source: 'config',
      dataMode,
    };
    if (cfg.provider_id === 'fake') return { provider: createFakeAutopayProvider(), meta };
    if (cfg.provider_id !== 'razorpay') {
      throw new IntegrationConfigError(`Unknown payment provider: ${cfg.provider_id}`);
    }
    const live = cfg.settings.environment === 'live';
    if (live && options.liveVersion !== cfg.version) {
      throw new IntegrationModeError('Real money is off until a Super Admin turns it on');
    }
    if (!live && dataMode === 'real') {
      throw new IntegrationModeError('Test payment keys are refused in real mode');
    }
    const secrets = await this.decryptSecrets(cfg, env.CLINIC_DB_ENCRYPTION_KEY);
    // Test payments must never be written down as money, nor real ones as practice.
    if (!razorpayKeyFits(secrets.keyId ?? '', live)) {
      throw new IntegrationConfigError('The saved Razorpay keys are not for this environment');
    }
    return {
      provider: createRazorpayProvider({
        live,
        keyId: secrets.keyId ?? '',
        keySecret: secrets.keySecret ?? '',
        ...(secrets.webhookSecret ? { webhookSecret: secrets.webhookSecret } : {}),
        ...razorpayFetch(env.RAZORPAY_RELAY, options.fetch),
      }),
      meta,
    };
  }

  /**
   * Whether the payment company accepts the saved keys, also while real money is off. null: there
   * are no keys of a real company, or they can't be read.
   */
  async checkAutopayKeys(
    env: IntegrationEnv,
    snapshot: RuntimeIntegrationsSnapshot,
    fetch?: FetchLike,
  ): Promise<KeysState | null> {
    const cfg = this.activeConfig(snapshot, 'payments');
    if (cfg?.provider_id !== 'razorpay') return null;
    let secrets: Record<string, string>;
    try {
      secrets = await this.decryptSecrets(cfg, env.CLINIC_DB_ENCRYPTION_KEY);
    } catch {
      return null;
    }
    return createRazorpayProvider({
      live: cfg.settings.environment === 'live',
      keyId: secrets.keyId ?? '',
      keySecret: secrets.keySecret ?? '',
      ...razorpayFetch(env.RAZORPAY_RELAY, fetch),
    }).checkKeys();
  }

  async resolveEmailOtpProvider(
    env: IntegrationEnv,
    snapshot: RuntimeIntegrationsSnapshot,
    options: ResolveEmailOptions = {},
  ): Promise<{ provider: EmailOtpProvider; meta: ResolvedProviderMeta }> {
    const dataMode = snapshot.data_mode;
    const appEnv = val(env.APP_ENV) || 'production';
    const isProdLike = appEnv === 'production' || appEnv === 'preview';

    if (val(env.AUTH_OTP_PROVIDER) === 'test') {
      assertAllowedInMode('email', 'dev_display', dataMode);
      if (isProdLike) {
        throw new IntegrationModeError('AUTH_OTP_PROVIDER=test is refused in production/preview');
      }
      if (!options.testInbox) {
        throw new IntegrationConfigError('testInbox is required when AUTH_OTP_PROVIDER=test');
      }
      return {
        provider: new TestEmailOtpProvider(options.testInbox),
        meta: { kind: 'email', providerId: 'dev_display', source: 'env', dataMode },
      };
    }

    const cfg = this.activeConfig(snapshot, 'email');
    if (cfg) {
      assertAllowedInMode('email', cfg.provider_id, dataMode);
      if (cfg.provider_id === 'dev_display') {
        if (isProdLike || !options.testInbox) {
          throw new IntegrationModeError('dev_display is refused in production/preview');
        }
        return {
          provider: new TestEmailOtpProvider(options.testInbox),
          meta: { kind: 'email', providerId: 'dev_display', source: 'config', dataMode },
        };
      }
      if (cfg.provider_id === 'zeptomail') {
        const secrets = await this.decryptSecrets(cfg, env.CLINIC_DB_ENCRYPTION_KEY);
        return {
          provider: new ZeptoMailEmailOtpProvider({
            apiKey: secrets.apiKey ?? '',
            fromEmail: val(cfg.settings.fromEmail),
            fromName: val(cfg.settings.fromName) || 'Soma',
            apiEndpoint: val(cfg.settings.apiEndpoint) || 'https://api.zeptomail.in/v1.1/email',
            ...(options.fetch ? { fetch: options.fetch } : {}),
          }),
          meta: { kind: 'email', providerId: 'zeptomail', source: 'config', dataMode },
        };
      }
      if (cfg.provider_id === 'brevo') {
        const secrets = await this.decryptSecrets(cfg, env.CLINIC_DB_ENCRYPTION_KEY);
        return {
          provider: new BrevoEmailOtpProvider({
            apiKey: secrets.apiKey ?? '',
            fromEmail: val(cfg.settings.fromEmail),
            fromName: val(cfg.settings.fromName) || 'Soma',
            ...(options.fetch ? { fetch: options.fetch } : {}),
          }),
          meta: { kind: 'email', providerId: 'brevo', source: 'config', dataMode },
        };
      }
      if (cfg.provider_id === 'none') {
        return {
          provider: new UnconfiguredEmailOtpProvider(),
          meta: { kind: 'email', providerId: 'none', source: 'config', dataMode },
        };
      }
      throw new IntegrationConfigError(`Unknown email provider: ${cfg.provider_id}`);
    }

    // Bootstrap env fallback (avoids first-login chicken-and-egg before /system → Integrations is reachable).
    // Active DB config above always wins so Super Admin UI changes take precedence.
    if (val(env.BREVO_API_KEY) !== '' && val(env.BREVO_FROM_EMAIL) !== '') {
      return {
        provider: new BrevoEmailOtpProvider({
          apiKey: val(env.BREVO_API_KEY),
          fromEmail: val(env.BREVO_FROM_EMAIL),
          fromName: val(env.BREVO_FROM_NAME) || 'Soma',
          ...(options.fetch ? { fetch: options.fetch } : {}),
        }),
        meta: { kind: 'email', providerId: 'brevo', source: 'env', dataMode },
      };
    }

    // Default: dev_display in synthetic non-prod when inbox is mounted; else unconfigured (fail closed 503).
    if (dataMode === 'synthetic' && !isProdLike && options.testInbox) {
      return {
        provider: new TestEmailOtpProvider(options.testInbox),
        meta: { kind: 'email', providerId: 'dev_display', source: 'default', dataMode },
      };
    }

    return {
      provider: new UnconfiguredEmailOtpProvider(),
      meta: { kind: 'email', providerId: 'none', source: 'default', dataMode },
    };
  }
}

export interface ConnectionTestResult {
  ok: boolean;
  kind: IntegrationKind;
  provider_id: string;
  latency_ms: number;
  detail: string;
}

export interface TestConnectionOptions {
  dataMode: DataMode;
  appEnv?: string;
  fetch?: FetchLike;
  realtimeHub?: DurableObjectNamespaceLike;
  razorpayRelay?: RazorpayRelay;
  pingPostgres?: () => Promise<void>;
  createPostgresStorage?: () => ObjectStorage;
}

/**
 * Executes a real, low-cost probe for the given provider without logging or echoing secrets:
 *   - AI: tiny generateContent extraction on synthetic text via createScribeProvider
 *   - Storage (GCS): list('') which checks bucket ASIA-SOUTH1 location + auth
 *   - Realtime (Upstash): Redis PING via REST
 *   - WhatsApp (Meta): Graph API phone-number metadata lookup
 *   - Email (Brevo / ZeptoMail): account / token probe
 */
export async function testProviderConnection(
  kind: IntegrationKind,
  providerId: string,
  settings: Record<string, unknown>,
  secrets: Record<string, string>,
  options: TestConnectionOptions,
): Promise<ConnectionTestResult> {
  const started = Date.now();
  assertAllowedInMode(kind, providerId, options.dataMode);
  const doFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  switch (kind) {
    case 'ai': {
      const registry = new IntegrationRegistry();
      const snapshot: RuntimeIntegrationsSnapshot = {
        data_mode: options.dataMode,
        settings_version: 1,
        configs: [
          {
            kind: 'ai',
            provider_id: providerId,
            enabled: true,
            settings,
            secret_enc: null,
            version: 1,
          },
        ],
      };
      // Build directly from decrypted secrets without touching env overrides.
      let aiEnv: AiEnv;
      if (providerId === 'mock') {
        aiEnv = { AI_MODE: 'mock' };
      } else if (providerId === 'gemini_dev') {
        aiEnv = {
          AI_MODE: 'dev_synthetic',
          VERTEX_MODEL_ID: val(settings.modelId) || DEFAULT_GEMINI_MODEL_ID,
          GEMINI_DEV_SYNTHETIC_API_KEY: secrets.apiKey,
        };
      } else if (providerId === 'vertex') {
        aiEnv = {
          AI_MODE: 'vertex_mumbai',
          GCP_PROJECT_ID: val(settings.projectId),
          GCP_LOCATION: val(settings.location) || 'asia-south1',
          VERTEX_MODEL_ID: val(settings.modelId) || DEFAULT_GEMINI_MODEL_ID,
          GCP_SA_KEY_JSON: secrets.serviceAccountJson,
        };
      } else if (providerId === 'azure_bedrock') {
        aiEnv = {
          AI_MODE: 'vertex_mumbai',
          AZURE_OPENAI_ENDPOINT: val(settings.azureEndpoint),
          AZURE_OPENAI_REGION: val(settings.azureRegion) || 'centralindia',
          AZURE_OPENAI_KEY: secrets.azureApiKey,
          AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT: val(settings.azureDeployment),
          AWS_REGION: val(settings.awsRegion) || 'ap-south-1',
          AWS_ACCESS_KEY_ID: secrets.awsAccessKeyId,
          AWS_SECRET_ACCESS_KEY: secrets.awsSecretAccessKey,
          BEDROCK_MODEL_ID: val(settings.bedrockModelId),
        };
      } else {
        throw new IntegrationConfigError(`Unknown AI provider: ${providerId}`);
      }
      void snapshot;
      void registry;
      const scribe = createScribeProvider(aiEnv, {
        provider: providerId as AiProviderId,
        fetch: doFetch,
      });
      const draft = await scribe.extract({
        text: 'DOCTOR: Tab Paracetamol 500mg SOS for fever.',
      });
      return {
        ok: true,
        kind,
        provider_id: providerId,
        latency_ms: Date.now() - started,
        detail: `Synthetic generateContent probe succeeded (${draft.medications.length} med extracted)`,
      };
    }

    case 'storage': {
      if (providerId === 'gcs') {
        const key = parseServiceAccountKey(secrets.serviceAccountJson ?? '');
        const storage = createGcsStorage({
          bucket: val(settings.bucket),
          requiredLocation: val(settings.requiredLocation) || 'ASIA-SOUTH1',
          tokens: serviceAccountTokenProvider(key, { fetch: doFetch }),
          fetch: doFetch,
        });
        const keys = await storage.list('');
        return {
          ok: true,
          kind,
          provider_id: providerId,
          latency_ms: Date.now() - started,
          detail: `GCS bucket verified in ASIA-SOUTH1 (${keys.length} objects listed)`,
        };
      }
      if (providerId === 'postgres') {
        if (options.createPostgresStorage) {
          const keys = await options.createPostgresStorage().list('');
          return {
            ok: true,
            kind,
            provider_id: providerId,
            latency_ms: Date.now() - started,
            detail: `Postgres storage probe succeeded (${keys.length} objects)`,
          };
        }
        if (options.pingPostgres) await options.pingPostgres();
        return {
          ok: true,
          kind,
          provider_id: providerId,
          latency_ms: Date.now() - started,
          detail: 'Postgres storage reachable',
        };
      }
      return {
        ok: true,
        kind,
        provider_id: providerId,
        latency_ms: Date.now() - started,
        detail: 'In-memory storage ready (synthetic mode)',
      };
    }

    case 'realtime': {
      if (providerId === 'upstash') {
        const redis = createUpstashRedis({
          url: val(settings.restUrl),
          token: secrets.restToken ?? '',
          fetch: doFetch,
        });
        const pong = await redis.ping();
        return {
          ok: true,
          kind,
          provider_id: providerId,
          latency_ms: Date.now() - started,
          detail: `Upstash Redis PING → ${pong}`,
        };
      }
      if (providerId === 'durable-object') {
        if (!options.realtimeHub) {
          throw new IntegrationConfigError('REALTIME_HUB Durable Object binding is not attached');
        }
        return {
          ok: true,
          kind,
          provider_id: providerId,
          latency_ms: Date.now() - started,
          detail: 'ClinicRealtimeHub Durable Object binding attached',
        };
      }
      if (providerId === 'postgres') {
        if (options.pingPostgres) await options.pingPostgres();
        return {
          ok: true,
          kind,
          provider_id: providerId,
          latency_ms: Date.now() - started,
          detail: 'Postgres event_outbox polling ready',
        };
      }
      return {
        ok: true,
        kind,
        provider_id: providerId,
        latency_ms: Date.now() - started,
        detail: 'In-memory broker ready (synthetic mode)',
      };
    }

    case 'whatsapp': {
      if (providerId === 'meta_cloud') {
        const version = val(settings.apiVersion) || DEFAULT_GRAPH_VERSION;
        const phoneId = val(settings.phoneNumberId);
        const res = await doFetch(
          `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(phoneId)}?fields=id,verified_name`,
          {
            method: 'GET',
            headers: { authorization: `Bearer ${secrets.accessToken ?? ''}` },
          },
        );
        await res.body?.cancel();
        if (!res.ok) {
          throw new IntegrationConfigError(`Meta Cloud API probe failed (${res.status})`);
        }
        return {
          ok: true,
          kind,
          provider_id: providerId,
          latency_ms: Date.now() - started,
          detail: 'Meta WhatsApp Cloud API phone number verified',
        };
      }
      if (providerId === 'fake') {
        return {
          ok: true,
          kind,
          provider_id: providerId,
          latency_ms: Date.now() - started,
          detail: 'Practice sending is ready. Nothing leaves Soma.',
        };
      }
      const wa = createWaMeProvider(val(settings.defaultCountryCode) || '91');
      const link = wa.createShareLink('+919000000000', 'Soma probe');
      return {
        ok: link.startsWith('https://wa.me/'),
        kind,
        provider_id: providerId,
        latency_ms: Date.now() - started,
        detail: 'wa.me deep-link builder ready',
      };
    }

    case 'payments': {
      if (providerId === 'razorpay') {
        const live = settings.environment === 'live';
        const keyId = secrets.keyId ?? '';
        if (!razorpayKeyFits(keyId, live)) {
          throw new IntegrationConfigError(
            live
              ? 'These are not live keys. A live Key ID starts with rzp_live_'
              : 'These are not test keys. A test Key ID starts with rzp_test_',
          );
        }
        const keys = await createRazorpayProvider({
          live,
          keyId,
          keySecret: secrets.keySecret ?? '',
          ...razorpayFetch(options.razorpayRelay, options.fetch),
        }).checkKeys();
        if (keys !== 'ok') {
          throw new IntegrationConfigError(
            keys === 'refused'
              ? 'Razorpay did not accept these keys'
              : 'Razorpay could not be reached. Try again',
          );
        }
      }
      return {
        ok: true,
        kind,
        provider_id: providerId,
        latency_ms: Date.now() - started,
        detail:
          providerId === 'razorpay'
            ? 'Razorpay accepted the keys. Nothing was charged.'
            : 'Practice payments are ready. No money moves.',
      };
    }

    case 'email': {
      if (providerId === 'brevo') {
        const res = await doFetch('https://api.brevo.com/v3/account', {
          method: 'GET',
          headers: { accept: 'application/json', 'api-key': secrets.apiKey ?? '' },
        });
        await res.body?.cancel();
        if (!res.ok) {
          throw new IntegrationConfigError(`Brevo API probe failed (${res.status})`);
        }
        return {
          ok: true,
          kind,
          provider_id: providerId,
          latency_ms: Date.now() - started,
          detail: 'Brevo account credentials verified',
        };
      }
      if (providerId === 'zeptomail') {
        const endpoint = val(settings.apiEndpoint) || 'https://api.zeptomail.in/v1.1/email';
        const token = secrets.apiKey ?? '';
        const authHeader = token.startsWith('Zoho-enczapikey') ? token : `Zoho-enczapikey ${token}`;
        const res = await doFetch(endpoint, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            authorization: authHeader,
          },
          body: JSON.stringify({}),
        });
        await res.body?.cancel();
        // 401/403 means bad token; 200/400/422 means endpoint + auth accepted (empty validation).
        if (res.status === 401 || res.status === 403 || res.status >= 500) {
          throw new IntegrationConfigError(`ZeptoMail token probe failed (${res.status})`);
        }
        return {
          ok: true,
          kind,
          provider_id: providerId,
          latency_ms: Date.now() - started,
          detail: 'ZeptoMail India API token verified',
        };
      }
      if (providerId === 'dev_display') {
        const appEnv = val(options.appEnv) || 'development';
        if (appEnv === 'production' || appEnv === 'preview') {
          throw new IntegrationModeError('dev_display is refused in production/preview');
        }
        return {
          ok: true,
          kind,
          provider_id: providerId,
          latency_ms: Date.now() - started,
          detail: 'Dev OTP inbox active (synthetic mode only)',
        };
      }
      return {
        ok: true,
        kind,
        provider_id: providerId,
        latency_ms: Date.now() - started,
        detail: 'Email OTP disabled (fail closed 503)',
      };
    }
  }
}

export { ClinicDbCryptoError };
