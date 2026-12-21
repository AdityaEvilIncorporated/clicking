import { AiError } from './errors';

/** Audio types the scribe accepts (browser MediaRecorder Opus first). */
export const SUPPORTED_AUDIO_MIME_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/aac',
  'audio/flac',
] as const;

/** Inline request limit (Vertex generateContent takes ~20 MB per request including base64 overhead). */
export const MAX_INLINE_AUDIO_BYTES = 14 * 1024 * 1024;

/** Validate audio input; returns the bare mime type (codec parameters stripped). */
export function checkAudio(audio: Uint8Array, mimeType: string): string {
  if (audio.byteLength === 0) throw new AiError('input', 'audio is empty');
  if (audio.byteLength > MAX_INLINE_AUDIO_BYTES) {
    throw new AiError('input', `audio is larger than ${MAX_INLINE_AUDIO_BYTES} bytes`);
  }
  const bare = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!(SUPPORTED_AUDIO_MIME_TYPES as readonly string[]).includes(bare)) {
    throw new AiError(
      'input',
      `unsupported audio type (use ${SUPPORTED_AUDIO_MIME_TYPES.join(', ')})`,
    );
  }
  return bare;
}

/** Base64 without Buffer, so it runs on Workers and Node. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
