import { maskSecretValue } from '@clinic-os/db/crypto';
import { z } from 'zod';
import { DEFAULT_GEMINI_MODEL_ID } from '../ai/models';
import { razorpayKeyFits } from '../autopay/razorpay';
import { DEFAULT_GRAPH_VERSION } from './whatsapp';

export const INTEGRATION_KINDS = [
  'ai',
  'storage',
  'realtime',
  'whatsapp',
  'email',
  'payments',
] as const;
export const IntegrationKindSchema = z.enum(INTEGRATION_KINDS);
export type IntegrationKind = z.infer<typeof IntegrationKindSchema>;

export const DATA_MODES = ['synthetic', 'real'] as const;
export const DataModeSchema = z.enum(DATA_MODES);
export type DataMode = z.infer<typeof DataModeSchema>;

export type ResidencyTag = 'india' | 'synthetic_only' | 'local';

export interface IntegrationFieldDescriptor {
  readonly name: string;
  readonly label: string;
  readonly type: 'text' | 'password' | 'select' | 'textarea';
  readonly required: boolean;
  readonly secret: boolean;
  readonly placeholder?: string;
  readonly helpText?: string;
  readonly defaultValue?: string;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
}

export interface ProviderDefinition {
  readonly kind: IntegrationKind;
  readonly providerId: string;
  readonly label: string;
  readonly description: string;
  readonly residency: ResidencyTag;
  readonly allowedInRealMode: boolean;
  readonly settingsSchema: z.ZodObject<Record<string, z.ZodTypeAny>>;
  readonly secretsSchema: z.ZodObject<Record<string, z.ZodTypeAny>>;
  readonly fields: readonly IntegrationFieldDescriptor[];
}

export interface ProviderDescriptor {
  readonly kind: IntegrationKind;
  readonly providerId: string;
  readonly label: string;
  readonly description: string;
  readonly residency: ResidencyTag;
  readonly allowedInRealMode: boolean;
  readonly fields: readonly IntegrationFieldDescriptor[];
}

const nonEmpty = (label: string) => z.string().trim().min(1, `${label} is required`);

const httpsUrl = (label: string) =>
  z
    .string()
    .trim()
    .url(`${label} must be a valid URL`)
    .refine((u) => u.startsWith('https://'), `${label} must use https://`);

const serviceAccountJsonSchema = z
  .string()
  .trim()
  .min(10, 'Service account JSON is required')
  .refine((raw) => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return (
        typeof parsed === 'object' &&
        parsed !== null &&
        typeof (parsed as { client_email?: unknown }).client_email === 'string' &&
        typeof (parsed as { private_key?: unknown }).private_key === 'string'
      );
    } catch {
      return false;
    }
  }, 'Must be a valid GCP service-account JSON key');

export const PROVIDER_CATALOG: readonly ProviderDefinition[] = [
  // ───────────── AI Scribe ─────────────
  {
    kind: 'ai',
    providerId: 'mock',
    label: 'Mock Scribe (Offline)',
    description: 'Zero-network deterministic mock for CI and offline UI verification.',
    residency: 'synthetic_only',
    allowedInRealMode: false,
    settingsSchema: z.object({}),
    secretsSchema: z.object({}),
    fields: [],
  },
  {
    kind: 'ai',
    providerId: 'gemini_dev',
    label: 'Google AI Studio (testing)',
    description:
      'Synthetic data only. Uses GEMINI_DEV_SYNTHETIC_API_KEY; blocked automatically in Real mode.',
    residency: 'synthetic_only',
    allowedInRealMode: false,
    settingsSchema: z.object({
      modelId: z.string().trim().min(1).default(DEFAULT_GEMINI_MODEL_ID),
    }),
    secretsSchema: z.object({
      apiKey: nonEmpty('AI Studio API Key'),
    }),
    fields: [
      {
        name: 'modelId',
        label: 'Model ID',
        type: 'text',
        required: true,
        secret: false,
        defaultValue: DEFAULT_GEMINI_MODEL_ID,
        placeholder: DEFAULT_GEMINI_MODEL_ID,
      },
      {
        name: 'apiKey',
        label: 'AI Studio API Key',
        type: 'password',
        required: true,
        secret: true,
        placeholder: 'AIzaSy…',
        helpText: 'Synthetic audio/text only. Encrypted at rest (AES-256-GCM).',
      },
    ],
  },
  {
    kind: 'ai',
    providerId: 'vertex',
    label: 'Google Vertex AI (Mumbai asia-south1)',
    description:
      'India-resident primary AI pipeline via generateContent with ephemeral Opus audio.',
    residency: 'india',
    allowedInRealMode: true,
    settingsSchema: z.object({
      projectId: nonEmpty('GCP Project ID'),
      location: z.literal('asia-south1').default('asia-south1'),
      modelId: z.string().trim().min(1).default(DEFAULT_GEMINI_MODEL_ID),
    }),
    secretsSchema: z.object({
      serviceAccountJson: serviceAccountJsonSchema,
    }),
    fields: [
      {
        name: 'projectId',
        label: 'GCP Project ID',
        type: 'text',
        required: true,
        secret: false,
        placeholder: 'clinic-os-india',
      },
      {
        name: 'location',
        label: 'Vertex Region',
        type: 'select',
        required: true,
        secret: false,
        defaultValue: 'asia-south1',
        options: [{ value: 'asia-south1', label: 'asia-south1 (Mumbai)' }],
      },
      {
        name: 'modelId',
        label: 'Vertex Model ID',
        type: 'text',
        required: true,
        secret: false,
        defaultValue: DEFAULT_GEMINI_MODEL_ID,
        placeholder: DEFAULT_GEMINI_MODEL_ID,
      },
      {
        name: 'serviceAccountJson',
        label: 'GCP Service Account JSON',
        type: 'textarea',
        required: true,
        secret: true,
        placeholder: '{"type":"service_account",...}',
        helpText: 'Write-only. Encrypted with HKDF("integrations") from CLINIC_DB_ENCRYPTION_KEY.',
      },
    ],
  },
  {
    kind: 'ai',
    providerId: 'azure_bedrock',
    label: 'Azure OpenAI (centralindia) + AWS Bedrock India',
    description: 'India-resident fallback stack: gpt-4o-transcribe + in.anthropic.claude-*.',
    residency: 'india',
    allowedInRealMode: true,
    settingsSchema: z.object({
      azureEndpoint: httpsUrl('Azure OpenAI Endpoint'),
      azureRegion: z.literal('centralindia').default('centralindia'),
      azureDeployment: nonEmpty('Azure Transcribe Deployment'),
      azureApiVersion: z.string().trim().optional(),
      awsRegion: z.enum(['ap-south-1', 'ap-south-2']).default('ap-south-1'),
      bedrockModelId: nonEmpty('Bedrock Model ID').refine(
        (id) => id.startsWith('in.anthropic.claude-'),
        'Bedrock model must use an India inference profile (in.anthropic.claude-*)',
      ),
    }),
    secretsSchema: z.object({
      azureApiKey: nonEmpty('Azure OpenAI Key'),
      awsAccessKeyId: nonEmpty('AWS Access Key ID'),
      awsSecretAccessKey: nonEmpty('AWS Secret Access Key'),
    }),
    fields: [
      {
        name: 'azureEndpoint',
        label: 'Azure OpenAI Endpoint',
        type: 'text',
        required: true,
        secret: false,
        placeholder: 'https://clinic-centralindia.openai.azure.com',
      },
      {
        name: 'azureRegion',
        label: 'Azure Region',
        type: 'select',
        required: true,
        secret: false,
        defaultValue: 'centralindia',
        options: [{ value: 'centralindia', label: 'centralindia (Pune)' }],
      },
      {
        name: 'azureDeployment',
        label: 'Transcribe Deployment',
        type: 'text',
        required: true,
        secret: false,
        placeholder: 'gpt-4o-transcribe',
      },
      {
        name: 'awsRegion',
        label: 'AWS Bedrock Region',
        type: 'select',
        required: true,
        secret: false,
        defaultValue: 'ap-south-1',
        options: [
          { value: 'ap-south-1', label: 'ap-south-1 (Mumbai)' },
          { value: 'ap-south-2', label: 'ap-south-2 (Hyderabad)' },
        ],
      },
      {
        name: 'bedrockModelId',
        label: 'Bedrock Model ID',
        type: 'text',
        required: true,
        secret: false,
        placeholder: 'in.anthropic.claude-3-5-sonnet-20241022-v2:0',
      },
      {
        name: 'azureApiKey',
        label: 'Azure OpenAI API Key',
        type: 'password',
        required: true,
        secret: true,
      },
      {
        name: 'awsAccessKeyId',
        label: 'AWS Access Key ID',
        type: 'password',
        required: true,
        secret: true,
      },
      {
        name: 'awsSecretAccessKey',
        label: 'AWS Secret Access Key',
        type: 'password',
        required: true,
        secret: true,
      },
    ],
  },

  // ───────────── Storage ─────────────
  {
    kind: 'storage',
    providerId: 'postgres',
    label: 'Postgres Object Store (Zero Extra Account)',
    description: 'Stores signatures and Rx blobs in the clinic patient DB (T-029 default).',
    residency: 'india',
    allowedInRealMode: true,
    settingsSchema: z.object({}),
    secretsSchema: z.object({}),
    fields: [],
  },
  {
    kind: 'storage',
    providerId: 'gcs',
    label: 'Google Cloud Storage (Mumbai asia-south1)',
    description: 'UPI-prepaid GCP bucket pinned to ASIA-SOUTH1 for signatures, Rx PDFs & backups.',
    residency: 'india',
    allowedInRealMode: true,
    settingsSchema: z.object({
      bucket: nonEmpty('GCS Bucket Name'),
      requiredLocation: z.literal('ASIA-SOUTH1').default('ASIA-SOUTH1'),
    }),
    secretsSchema: z.object({
      serviceAccountJson: serviceAccountJsonSchema,
    }),
    fields: [
      {
        name: 'bucket',
        label: 'Bucket Name',
        type: 'text',
        required: true,
        secret: false,
        placeholder: 'clinic-os-mumbai-files',
      },
      {
        name: 'requiredLocation',
        label: 'Bucket Location',
        type: 'select',
        required: true,
        secret: false,
        defaultValue: 'ASIA-SOUTH1',
        options: [{ value: 'ASIA-SOUTH1', label: 'ASIA-SOUTH1 (Mumbai)' }],
      },
      {
        name: 'serviceAccountJson',
        label: 'GCP Service Account JSON',
        type: 'textarea',
        required: true,
        secret: true,
        placeholder: '{"type":"service_account",...}',
      },
    ],
  },
  {
    kind: 'storage',
    providerId: 'memory',
    label: 'In-Memory Storage (Dev/Test Only)',
    description: 'Ephemeral in-memory store for tests and local UI preview.',
    residency: 'synthetic_only',
    allowedInRealMode: false,
    settingsSchema: z.object({}),
    secretsSchema: z.object({}),
    fields: [],
  },

  // ───────────── Realtime ─────────────
  {
    kind: 'realtime',
    providerId: 'postgres',
    label: 'Postgres Outbox Polling (Zero Extra Account)',
    description: 'Streams SSE updates via patient DB event_outbox polling (D-031 fallback).',
    residency: 'india',
    allowedInRealMode: true,
    settingsSchema: z.object({}),
    secretsSchema: z.object({}),
    fields: [],
  },
  {
    kind: 'realtime',
    providerId: 'durable-object',
    label: 'Cloudflare SQLite Durable Object',
    description: 'Sub-5ms per-clinic SSE hub via Workers ClinicRealtimeHub binding (D-032).',
    residency: 'india',
    allowedInRealMode: true,
    settingsSchema: z.object({}),
    secretsSchema: z.object({}),
    fields: [],
  },
  {
    kind: 'realtime',
    providerId: 'upstash',
    label: 'Upstash Redis Streams (Mumbai ap-south-1)',
    description: 'Shared Redis Streams & distributed auth rate-limit backend.',
    residency: 'india',
    allowedInRealMode: true,
    settingsSchema: z.object({
      restUrl: httpsUrl('Upstash REST URL'),
    }),
    secretsSchema: z.object({
      restToken: nonEmpty('Upstash REST Token'),
    }),
    fields: [
      {
        name: 'restUrl',
        label: 'Upstash REST URL',
        type: 'text',
        required: true,
        secret: false,
        placeholder: 'https://ap-south-1-example.upstash.io',
      },
      {
        name: 'restToken',
        label: 'Upstash REST Token',
        type: 'password',
        required: true,
        secret: true,
      },
    ],
  },
  {
    kind: 'realtime',
    providerId: 'memory',
    label: 'In-Memory Broker (Dev/Test Only)',
    description: 'Single-isolate in-memory SSE broker for automated tests.',
    residency: 'synthetic_only',
    allowedInRealMode: false,
    settingsSchema: z.object({}),
    secretsSchema: z.object({}),
    fields: [],
  },

  // ───────────── WhatsApp ─────────────
  {
    kind: 'whatsapp',
    providerId: 'wa_me',
    label: 'wa.me Deep Links (Pilot Zero-Account)',
    description:
      'Opens pre-filled WhatsApp share links directly from the browser (no WABA needed).',
    residency: 'local',
    allowedInRealMode: true,
    settingsSchema: z.object({
      defaultCountryCode: z
        .string()
        .trim()
        .regex(/^[0-9]{1,4}$/, 'Digits only (e.g. 91)')
        .default('91'),
    }),
    secretsSchema: z.object({}),
    fields: [
      {
        name: 'defaultCountryCode',
        label: 'Default Country Code',
        type: 'text',
        required: true,
        secret: false,
        defaultValue: '91',
        placeholder: '91',
      },
    ],
  },
  {
    kind: 'whatsapp',
    providerId: 'fake',
    label: 'Practice sending (nothing leaves Soma)',
    description: 'Marks every message as sent without sending it. For trying the screens.',
    residency: 'synthetic_only',
    allowedInRealMode: false,
    settingsSchema: z.object({}),
    secretsSchema: z.object({}),
    fields: [],
  },
  {
    kind: 'whatsapp',
    providerId: 'meta_cloud',
    label: 'WhatsApp Business (Meta)',
    description:
      'Sends by itself from AnAtom’s number. With test data only the test numbers get a message. With real data nothing leaves until a Super Admin allows real messages in the list below. Meta may handle a message outside India for up to an hour.',
    // Saving it with real data is fine; sending needs the yes (T-133, resolveWhatsAppProvider).
    residency: 'india',
    allowedInRealMode: true,
    settingsSchema: z.object({
      phoneNumberId: z
        .string()
        .trim()
        .regex(/^[0-9]{5,32}$/, 'Numeric Meta Phone Number ID is required'),
      apiVersion: z
        .string()
        .trim()
        .regex(/^v[0-9]+\.[0-9]+$/, `Format: ${DEFAULT_GRAPH_VERSION}`)
        .default(DEFAULT_GRAPH_VERSION),
    }),
    secretsSchema: z.object({
      accessToken: nonEmpty('Meta Permanent Access Token'),
      appSecret: z.string().optional(),
      webhookVerifyToken: z.string().min(16, 'Use at least 16 characters').optional(),
      testNumbers: z.string().optional(),
    }),
    fields: [
      {
        name: 'phoneNumberId',
        label: 'Phone number ID',
        type: 'text',
        required: true,
        secret: false,
        placeholder: '123456789012345',
        helpText: 'In Meta: WhatsApp > API setup. It is not the phone number itself.',
      },
      {
        name: 'apiVersion',
        label: 'Graph API version',
        type: 'text',
        required: true,
        secret: false,
        defaultValue: DEFAULT_GRAPH_VERSION,
        placeholder: DEFAULT_GRAPH_VERSION,
      },
      {
        name: 'accessToken',
        label: 'System user access token',
        type: 'password',
        required: true,
        secret: true,
      },
      {
        name: 'appSecret',
        label: 'App secret',
        type: 'password',
        required: false,
        secret: true,
        helpText: 'In Meta: App settings > Basic. Needed for STOP replies and delivery status.',
      },
      {
        name: 'webhookVerifyToken',
        label: 'Webhook verify token',
        type: 'password',
        required: false,
        secret: true,
        helpText: 'Make up at least 16 characters and type the same ones in Meta’s webhook page.',
      },
      {
        name: 'testNumbers',
        label: 'Test numbers',
        type: 'password',
        required: false,
        secret: true,
        helpText:
          'Your own numbers, separated by commas. The test message goes to the first one. With test data, nobody else gets a message.',
      },
    ],
  },

  // ───────────── Email OTP ─────────────
  {
    kind: 'email',
    providerId: 'dev_display',
    label: 'Dev OTP Display (Synthetic Only)',
    description:
      'Keeps OTP codes in memory for test/dev sign-in without a mail provider. Blocked in Real mode.',
    residency: 'synthetic_only',
    allowedInRealMode: false,
    settingsSchema: z.object({}),
    secretsSchema: z.object({}),
    fields: [],
  },
  {
    kind: 'email',
    providerId: 'zeptomail',
    label: 'Zoho ZeptoMail India',
    description: 'India-resident transactional OTP email via api.zeptomail.in (no card needed).',
    residency: 'india',
    allowedInRealMode: true,
    settingsSchema: z.object({
      fromEmail: z.email('Valid sender email is required'),
      fromName: z.string().trim().min(1).default('Soma'),
      apiEndpoint: httpsUrl('ZeptoMail API Endpoint').default(
        'https://api.zeptomail.in/v1.1/email',
      ),
    }),
    secretsSchema: z.object({
      apiKey: nonEmpty('ZeptoMail Send Mail Token'),
    }),
    fields: [
      {
        name: 'fromEmail',
        label: 'Verified Sender Email',
        type: 'text',
        required: true,
        secret: false,
        placeholder: 'noreply@clinic.example.in',
      },
      {
        name: 'fromName',
        label: 'Sender Name',
        type: 'text',
        required: true,
        secret: false,
        defaultValue: 'Soma',
      },
      {
        name: 'apiEndpoint',
        label: 'ZeptoMail Endpoint',
        type: 'text',
        required: true,
        secret: false,
        defaultValue: 'https://api.zeptomail.in/v1.1/email',
      },
      {
        name: 'apiKey',
        label: 'ZeptoMail Send Mail Token',
        type: 'password',
        required: true,
        secret: true,
        placeholder: 'Zoho-enczapikey …',
      },
    ],
  },
  {
    kind: 'email',
    providerId: 'brevo',
    label: 'Brevo Transactional Email',
    description: 'Transactional OTP email API (300/day free without a credit card).',
    residency: 'india',
    allowedInRealMode: true,
    settingsSchema: z.object({
      fromEmail: z.email('Valid sender email is required'),
      fromName: z.string().trim().min(1).default('Soma'),
    }),
    secretsSchema: z.object({
      apiKey: nonEmpty('Brevo API Key'),
    }),
    fields: [
      {
        name: 'fromEmail',
        label: 'Verified Sender Email',
        type: 'text',
        required: true,
        secret: false,
        placeholder: 'noreply@clinic.example.in',
      },
      {
        name: 'fromName',
        label: 'Sender Name',
        type: 'text',
        required: true,
        secret: false,
        defaultValue: 'Soma',
      },
      {
        name: 'apiKey',
        label: 'Brevo API Key',
        type: 'password',
        required: true,
        secret: true,
        placeholder: 'xkeysib-…',
      },
    ],
  },
  {
    kind: 'email',
    providerId: 'none',
    label: 'Disabled (Fail Closed 503)',
    description: 'Refuses email OTP requests with 503 OTP_NOT_CONFIGURED.',
    residency: 'local',
    allowedInRealMode: true,
    settingsSchema: z.object({}),
    secretsSchema: z.object({}),
    fields: [],
  },

  // ───────────── Clinics paying AnAtom (T-113, T-180) ─────────────
  {
    kind: 'payments',
    providerId: 'fake',
    label: 'Practice payments (no money moves)',
    description:
      'Approves and pays by itself. For trying the screens. It forgets everything when the server restarts.',
    residency: 'synthetic_only',
    allowedInRealMode: false,
    settingsSchema: z.object({}),
    secretsSchema: z.object({}),
    fields: [],
  },
  {
    kind: 'payments',
    providerId: 'razorpay',
    label: 'Razorpay',
    description:
      'Autopay, and payments by UPI or card that a clinic makes itself. Test keys move no money. Live keys do nothing until a Super Admin turns on real money on the Payments page.',
    residency: 'india',
    allowedInRealMode: true,
    settingsSchema: z.object({ environment: z.enum(['test', 'live']).default('test') }),
    secretsSchema: z.object({
      keyId: nonEmpty('Key ID'),
      keySecret: nonEmpty('Key secret'),
      webhookSecret: nonEmpty('Webhook secret'),
    }),
    fields: [
      {
        name: 'environment',
        label: 'Keys are for',
        type: 'select',
        required: true,
        secret: false,
        defaultValue: 'test',
        options: [
          { value: 'test', label: 'Testing' },
          { value: 'live', label: 'Real payments' },
        ],
      },
      { name: 'keyId', label: 'Key ID', type: 'password', required: true, secret: true },
      { name: 'keySecret', label: 'Key secret', type: 'password', required: true, secret: true },
      {
        name: 'webhookSecret',
        label: 'Webhook secret',
        type: 'password',
        required: true,
        secret: true,
        helpText:
          'You choose this one: a long password. Type the same one at Razorpay with the webhook address.',
      },
    ],
  },
];

export function findProviderDefinition(
  kind: IntegrationKind,
  providerId: string,
): ProviderDefinition | undefined {
  return PROVIDER_CATALOG.find((p) => p.kind === kind && p.providerId === providerId);
}

export function listProviderDescriptors(): ProviderDescriptor[] {
  return PROVIDER_CATALOG.map((p) => ({
    kind: p.kind,
    providerId: p.providerId,
    label: p.label,
    description: p.description,
    residency: p.residency,
    allowedInRealMode: p.allowedInRealMode,
    fields: p.fields,
  }));
}

export class IntegrationValidationError extends Error {
  override readonly name = 'IntegrationValidationError';
  constructor(
    readonly field: string | null,
    message: string,
  ) {
    super(message);
  }
}

export interface ValidatedProviderPayload {
  settings: Record<string, unknown>;
  secrets: Record<string, string>;
  secretHints: Record<string, string>;
}

/**
 * Validates non-secret `settings` and write-only `secrets` against the provider's Zod schemas.
 * When editing the same provider, omitted/blank secret fields preserve `existingSecrets`.
 * Errors carry field names or fixed messages only, never submitted secret values (L-039).
 */
export function validateProviderPayload(
  def: ProviderDefinition,
  rawSettings: Record<string, unknown>,
  rawSecrets: Record<string, unknown>,
  existingSecrets: Record<string, string> = {},
): ValidatedProviderPayload {
  const settingsRes = def.settingsSchema.safeParse(rawSettings);
  if (!settingsRes.success) {
    const issue = settingsRes.error.issues[0];
    const path = issue?.path.join('.') || null;
    throw new IntegrationValidationError(path, path ? `Check field: ${path}` : 'Invalid settings');
  }

  const mergedSecrets: Record<string, string> = {};
  for (const field of def.fields) {
    if (!field.secret) continue;
    const submitted = rawSecrets[field.name];
    if (typeof submitted === 'string' && submitted.trim() !== '') {
      mergedSecrets[field.name] = submitted.trim();
    } else if (
      typeof existingSecrets[field.name] === 'string' &&
      existingSecrets[field.name] !== ''
    ) {
      mergedSecrets[field.name] = existingSecrets[field.name] as string;
    }
  }

  const secretsRes = def.secretsSchema.safeParse(mergedSecrets);
  if (!secretsRes.success) {
    const issue = secretsRes.error.issues[0];
    const path = issue?.path.join('.') || null;
    throw new IntegrationValidationError(
      path,
      path ? `Check secret field: ${path}` : 'Invalid secret configuration',
    );
  }

  if (def.providerId === 'razorpay') {
    const live = settingsRes.data.environment === 'live';
    if (!razorpayKeyFits(mergedSecrets.keyId ?? '', live)) {
      throw new IntegrationValidationError(
        'keyId',
        live
          ? 'These are not live keys. A live Key ID starts with rzp_live_'
          : 'These are not test keys. A test Key ID starts with rzp_test_',
      );
    }
  }

  const validatedSecrets: Record<string, string> = {};
  const secretHints: Record<string, string> = {};
  for (const [k, v] of Object.entries(secretsRes.data)) {
    if (typeof v === 'string' && v !== '') {
      validatedSecrets[k] = v;
      secretHints[k] = maskSecretValue(v);
    }
  }

  return {
    settings: settingsRes.data,
    secrets: validatedSecrets,
    secretHints,
  };
}
