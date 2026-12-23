/*
 * One storage object per capture session (the "bundle"): every 10-second chunk is a standalone
 * WebM/Opus file (the browser restarts MediaRecorder per chunk, so silent chunks can be dropped),
 * and the bundle holds them by sequence number. A chunk upload rewrites the bundle; Finish reads
 * it once and the wipe deletes it once. That keeps each Worker request to a handful of storage
 * calls (Workers Free allows 50 subrequests per invocation) however long the consult runs.
 *
 * Format: magic "CSB1", then frames sorted by seq: u16 seq (big-endian), u32 length, bytes.
 */

export interface AudioFrame {
  seq: number;
  bytes: Uint8Array;
}

const MAGIC = [0x43, 0x53, 0x42, 0x31]; // "CSB1"
const HEADER = 6;

export class BundleFormatError extends Error {
  override name = 'BundleFormatError';
}

export function encodeBundle(frames: readonly AudioFrame[]): Uint8Array<ArrayBuffer> {
  const sorted = [...frames].sort((a, b) => a.seq - b.seq);
  let size = MAGIC.length;
  for (let i = 0; i < sorted.length; i += 1) {
    const f = sorted[i];
    if (!f) continue;
    if (!Number.isInteger(f.seq) || f.seq < 0 || f.seq > 0xffff)
      throw new BundleFormatError('bad seq');
    if (i > 0 && sorted[i - 1]?.seq === f.seq) throw new BundleFormatError('duplicate seq');
    size += HEADER + f.bytes.byteLength;
  }
  const out = new Uint8Array(size);
  out.set(MAGIC, 0);
  const view = new DataView(out.buffer);
  let at = MAGIC.length;
  for (const f of sorted) {
    view.setUint16(at, f.seq);
    view.setUint32(at + 2, f.bytes.byteLength);
    out.set(f.bytes, at + HEADER);
    at += HEADER + f.bytes.byteLength;
  }
  return out;
}

export function decodeBundle(data: Uint8Array): AudioFrame[] {
  if (data.byteLength < MAGIC.length || MAGIC.some((b, i) => data[i] !== b)) {
    throw new BundleFormatError('not an audio bundle');
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const frames: AudioFrame[] = [];
  let at = MAGIC.length;
  while (at < data.byteLength) {
    if (at + HEADER > data.byteLength) throw new BundleFormatError('truncated frame header');
    const seq = view.getUint16(at);
    const len = view.getUint32(at + 2);
    if (at + HEADER + len > data.byteLength) throw new BundleFormatError('truncated frame');
    frames.push({ seq, bytes: data.slice(at + HEADER, at + HEADER + len) });
    at += HEADER + len;
  }
  return frames;
}

/** Adds the frame, replacing an earlier upload of the same seq (idempotent retries). */
export function upsertFrame(frames: readonly AudioFrame[], frame: AudioFrame): AudioFrame[] {
  return [...frames.filter((f) => f.seq !== frame.seq), frame].sort((a, b) => a.seq - b.seq);
}
