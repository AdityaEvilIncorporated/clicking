import { createHash, createHmac } from 'node:crypto';
import { z } from 'zod';
import { SYSTEM_PROMPT } from '../../src/prompt';
import { assertIndiaEndpoint } from '../egress';
import type { AudioBakeoffAdapter, AudioExtractionInput, AudioExtractionResult } from './types';

export interface AzureBedrockConfig {
  azureEndpoint: string;
  azureApiKey: string;
  azureDeployment: string;
  azureRegion: string;
  azureApiVersion?: string;
  awsRegion: 'ap-south-1' | 'ap-south-2';
  awsAccessKeyId: string;
  awsSecretAccessKey: string;
  awsSessionToken?: string;
  bedrockModelId: string;
  fetchImpl?: typeof fetch;
}

export function azureBedrockConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): AzureBedrockConfig {
  const required = [
    'AZURE_OPENAI_ENDPOINT',
    'AZURE_OPENAI_KEY',
    'AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT',
    'AZURE_OPENAI_REGION',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'BEDROCK_MODEL_ID',
  ];
  const missing = required.filter((k) => !env[k]);
  if (missing.length > 0) {
    throw new Error(`azure-asr-bedrock-llm needs env vars: ${missing.join(', ')}`);
  }

  const awsRegion = (env.AWS_REGION ?? 'ap-south-1') as 'ap-south-1' | 'ap-south-2';
  if (awsRegion !== 'ap-south-1' && awsRegion !== 'ap-south-2') {
    throw new Error(`azure-asr-bedrock-llm requires AWS_REGION in ap-south-1|ap-south-2 (got ${awsRegion})`);
  }

  const cfg: AzureBedrockConfig = {
    azureEndpoint: env.AZURE_OPENAI_ENDPOINT ?? '',
    azureApiKey: env.AZURE_OPENAI_KEY ?? '',
    azureDeployment: env.AZURE_OPENAI_TRANSCRIBE_DEPLOYMENT ?? '',
    azureRegion: env.AZURE_OPENAI_REGION ?? '',
    awsRegion,
    awsAccessKeyId: env.AWS_ACCESS_KEY_ID ?? '',
    awsSecretAccessKey: env.AWS_SECRET_ACCESS_KEY ?? '',
    bedrockModelId: env.BEDROCK_MODEL_ID ?? '',
  };
  if (env.AZURE_OPENAI_API_VERSION) {
    cfg.azureApiVersion = env.AZURE_OPENAI_API_VERSION;
  }
  if (env.AWS_SESSION_TOKEN) {
    cfg.awsSessionToken = env.AWS_SESSION_TOKEN;
  }
  return cfg;
}

const AzureTranscriptSchema = z.object({
  text: z.string(),
});

const BedrockClaudeResponseSchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).min(1),
  usage: z
    .object({
      input_tokens: z.number().nonnegative().optional(),
      output_tokens: z.number().nonnegative().optional(),
    })
    .optional(),
});

function sha256Hex(payload: string): string {
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

export function signAwsBedrockHeaders(params: {
  url: URL;
  region: string;
  body: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  now?: Date;
}): Record<string, string> {
  const now = params.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const service = 'bedrock';
  const payloadHash = sha256Hex(params.body);

  const headerEntries: Array<[string, string]> = [
    ['content-type', 'application/json'],
    ['host', params.url.host],
    ['x-amz-content-sha256', payloadHash],
    ['x-amz-date', amzDate],
  ];
  if (params.sessionToken) {
    headerEntries.push(['x-amz-security-token', params.sessionToken]);
  }
  headerEntries.sort(([a], [b]) => a.localeCompare(b));

  const canonicalHeaders = headerEntries.map(([k, v]) => `${k}:${v}\n`).join('');
  const signedHeaders = headerEntries.map(([k]) => k).join(';');
  const canonicalPath = params.url.pathname
    .split('/')
    .map((seg) => encodeURIComponent(decodeURIComponent(seg)))
    .join('/');

  const canonicalRequest = [
    'POST',
    canonicalPath,
    params.url.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    Authorization: `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  if (params.sessionToken) {
    headers['x-amz-security-token'] = params.sessionToken;
  }
  return headers;
}

export class AzureBedrockFallbackAdapter implements AudioBakeoffAdapter {
  readonly id = 'azure-asr-bedrock-llm' as const;
  readonly label: string;
  readonly network = true;
  private readonly cfg: AzureBedrockConfig;

  constructor(cfg: AzureBedrockConfig) {
    this.cfg = cfg;
    this.label = `Azure ${cfg.azureRegion} (${cfg.azureDeployment}) → Bedrock ${cfg.awsRegion} (${cfg.bedrockModelId})`;
  }

  async extractAudio(input: AudioExtractionInput): Promise<AudioExtractionResult> {
    const doFetch = this.cfg.fetchImpl ?? fetch;
    const baseEndpoint = this.cfg.azureEndpoint.replace(/\/+$/, '');
    const apiVersion = this.cfg.azureApiVersion ?? '2025-03-01-preview';
    const asrUrl = `${baseEndpoint}/openai/deployments/${encodeURIComponent(this.cfg.azureDeployment)}/audio/transcriptions?api-version=${encodeURIComponent(apiVersion)}`;
    assertIndiaEndpoint(asrUrl, { azureRegion: this.cfg.azureRegion });

    const bedrockUrlStr = `https://bedrock-runtime.${this.cfg.awsRegion}.amazonaws.com/model/${encodeURIComponent(this.cfg.bedrockModelId)}/invoke`;
    const bedrockUrl = assertIndiaEndpoint(bedrockUrlStr);

    const started = performance.now();

    // Stage 1: Azure OpenAI centralindia ASR
    const form = new FormData();
    const audioCopy = new Uint8Array(input.audioBytes);
    form.append('file', new Blob([audioCopy], { type: input.mimeType }), `${input.caseId}.webm`);
    form.append('response_format', 'json');

    const asrRes = await doFetch(asrUrl, {
      method: 'POST',
      headers: { 'api-key': this.cfg.azureApiKey },
      body: form,
    });
    if (!asrRes.ok) {
      throw new Error(`azure-asr: HTTP ${asrRes.status} for ${input.caseId}`);
    }
    const { text: transcript } = AzureTranscriptSchema.parse(await asrRes.json());

    // Stage 2: AWS Bedrock India Claude extractive compilation
    const userMessage = [
      `Clinic formulary brands: ${input.formulary.join(', ')}`,
      '',
      'Return ONLY valid JSON matching RxDraftSchema (no markdown fences).',
      'Transcript:',
      transcript,
    ].join('\n');

    const bedrockBody = JSON.stringify({
      anthropic_version: 'bedrock-2023-05-31',
      max_tokens: 1500,
      temperature: 0,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userMessage }],
    });

    const signParams: Parameters<typeof signAwsBedrockHeaders>[0] = {
      url: bedrockUrl,
      region: this.cfg.awsRegion,
      body: bedrockBody,
      accessKeyId: this.cfg.awsAccessKeyId,
      secretAccessKey: this.cfg.awsSecretAccessKey,
    };
    if (this.cfg.awsSessionToken) {
      signParams.sessionToken = this.cfg.awsSessionToken;
    }
    const bedrockHeaders = signAwsBedrockHeaders(signParams);

    const llmRes = await doFetch(bedrockUrl.toString(), {
      method: 'POST',
      headers: bedrockHeaders,
      body: bedrockBody,
    });
    const latencyMs = Math.round(performance.now() - started);

    if (!llmRes.ok) {
      throw new Error(`bedrock-llm: HTTP ${llmRes.status} for ${input.caseId}`);
    }

    const llmJson = BedrockClaudeResponseSchema.parse(await llmRes.json());
    const rawText = llmJson.content
      .filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('')
      .trim();

    const cleaned = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const rawDraft = JSON.parse(cleaned) as unknown;

    return {
      rawDraft,
      latencyMs,
      usage: {
        audioSeconds: input.durationSeconds,
        inputTextTokens: llmJson.usage?.input_tokens ?? Math.ceil(userMessage.length / 4),
        outputTextTokens: llmJson.usage?.output_tokens ?? Math.ceil(cleaned.length / 4),
      },
    };
  }
}
