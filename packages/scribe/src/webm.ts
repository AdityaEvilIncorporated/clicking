// Joins the browser's 10-second recordings into one WebM file (T-122). Each piece is a complete
// file whose clock starts at zero. Pasting the bytes together is not a valid recording: a decoder
// plays the first pieces and drops the rest, so the doctor's later words never reached the model.
// This copies the Opus packets untouched and gives them one running clock. No decoding, no Node APIs.

export class WebmFormatError extends Error {
  override name = 'WebmFormatError';
}

const ID = {
  ebml: 0x1a45dfa3,
  segment: 0x18538067,
  info: 0x1549a966,
  timestampScale: 0x2ad7b1,
  muxingApp: 0x4d80,
  writingApp: 0x5741,
  tracks: 0x1654ae6b,
  trackEntry: 0xae,
  trackNumber: 0xd7,
  codecId: 0x86,
  cluster: 0x1f43b675,
  timestamp: 0xe7,
  simpleBlock: 0xa3,
  blockGroup: 0xa0,
  block: 0xa1,
} as const;

/** Block times are 16-bit offsets from their cluster, so clusters stay well below 32 s. */
const CLUSTER_MS = 5_000;
const DEFAULT_SCALE_NS = 1_000_000;

interface Element {
  id: number;
  start: number;
  end: number;
}

interface Packet {
  /** Milliseconds from the start of its own piece. */
  atMs: number;
  data: Uint8Array;
}

interface Piece {
  header: Uint8Array;
  tracks: Uint8Array;
  track: number;
  packets: Packet[];
}

const bad = (what: string): never => {
  throw new WebmFormatError(`webm: ${what}`);
};

/** Reads an element id or size at `at`; `keepMarker` for ids. Unknown size → null value. */
function vint(b: Uint8Array, at: number, keepMarker: boolean) {
  const first = b[at];
  if (first === undefined || first === 0) return bad('broken element header');
  const length = Math.clz32(first) - 23;
  if (at + length > b.length || (keepMarker && length > 4)) return bad('broken element header');
  let value = keepMarker ? first : first & (0xff >> length);
  let unknown = !keepMarker && value === 0xff >> length;
  for (let i = 1; i < length; i += 1) {
    const byte = b[at + i] as number;
    if (byte !== 0xff) unknown = false;
    value = value * 256 + byte;
  }
  return { value: unknown ? null : value, length };
}

function elementAt(b: Uint8Array, at: number, limit: number): Element {
  const id = vint(b, at, true);
  const size = vint(b, at + id.length, false);
  const start = at + id.length + size.length;
  const end = size.value === null ? limit : start + size.value;
  if (end > limit) return bad('cut off');
  return { id: id.value ?? 0, start, end };
}

function* children(b: Uint8Array, start: number, end: number): Generator<Element> {
  let at = start;
  while (at < end) {
    const el = elementAt(b, at, end);
    yield el;
    at = el.end;
  }
}

function uint(b: Uint8Array, el: Element): number {
  let n = 0;
  for (let i = el.start; i < el.end; i += 1) n = n * 256 + (b[i] as number);
  return n;
}

/** Length of one Opus packet from its first bytes (RFC 6716 §3.1). */
function opusMs(p: Uint8Array): number {
  const toc = p[0];
  if (toc === undefined) return 0;
  const config = toc >> 3;
  const frame =
    config < 12
      ? ([10, 20, 40, 60][config & 3] as number)
      : config < 16
        ? ([10, 20][config & 1] as number)
        : ([2.5, 5, 10, 20][config & 3] as number);
  const code = toc & 3;
  return frame * (code === 0 ? 1 : code === 3 ? (p[1] ?? 0) & 0x3f : 2);
}

function readPiece(b: Uint8Array): Piece {
  const ebml = elementAt(b, 0, b.length);
  if (ebml.id !== ID.ebml) return bad('not a WebM file');
  const segment = elementAt(b, ebml.end, b.length);
  if (segment.id !== ID.segment) return bad('no segment');

  let scale = DEFAULT_SCALE_NS;
  let tracks: Uint8Array | null = null;
  let track = 0;
  let clusterAt = 0;
  const packets: Packet[] = [];

  const block = (el: Element) => {
    const number = vint(b, el.start, false);
    if (number.value !== track) return;
    const at = el.start + number.length;
    if (at + 3 > el.end) return bad('broken block');
    const offset = ((((b[at] as number) << 8) | (b[at + 1] as number)) << 16) >> 16;
    if (((b[at + 2] as number) & 0x06) !== 0) return bad('laced blocks are not supported');
    packets.push({
      atMs: ((clusterAt + offset) * scale) / 1_000_000,
      data: b.subarray(at + 3, el.end),
    });
  };

  // A cluster of unknown size (live recordings) ends where the next one starts, so its children
  // are read at the same level as the clusters themselves.
  let at = segment.start;
  while (at < segment.end) {
    const el = elementAt(b, at, segment.end);
    at = el.end;
    if (el.id === ID.cluster) {
      if (!tracks) return bad('no track before the audio');
      at = el.start;
    } else if (el.id === ID.timestamp) clusterAt = uint(b, el);
    else if (el.id === ID.simpleBlock) block(el);
    else if (el.id === ID.blockGroup) {
      for (const c of children(b, el.start, el.end)) if (c.id === ID.block) block(c);
    } else if (el.id === ID.info) {
      for (const c of children(b, el.start, el.end))
        if (c.id === ID.timestampScale) scale = uint(b, c) || DEFAULT_SCALE_NS;
    } else if (el.id === ID.tracks) {
      const entries = [...children(b, el.start, el.end)].filter((c) => c.id === ID.trackEntry);
      const only = entries[0];
      if (!only || entries.length !== 1) return bad('expected one audio track');
      let codec = '';
      for (const c of children(b, only.start, only.end)) {
        if (c.id === ID.trackNumber) track = uint(b, c);
        if (c.id === ID.codecId) codec = String.fromCharCode(...b.subarray(c.start, c.end));
      }
      if (!codec.startsWith('A_OPUS')) return bad('expected Opus audio');
      tracks = b.subarray(el.start, el.end);
    }
  }
  if (!tracks) return bad('no track');
  return { header: b.subarray(0, ebml.end), tracks, track, packets };
}

function idBytes(id: number): number[] {
  const out: number[] = [];
  for (let n = id; n > 0; n = Math.floor(n / 256)) out.unshift(n % 256);
  return out;
}

/** Element header with a 4-byte size (enough for 256 MB; the audio limit is far below). */
const head = (id: number, size: number): number[] => [
  ...idBytes(id),
  0x10 | (size >>> 24),
  (size >>> 16) & 0xff,
  (size >>> 8) & 0xff,
  size & 0xff,
];
const u32 = (n: number): number[] => [n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const text = (id: number, s: string): number[] => [
  ...head(id, s.length),
  ...[...s].map((c) => c.charCodeAt(0)),
];

/** The pieces, in order, as one WebM/Opus file. A single piece comes back as an unchanged copy. */
export function joinWebm(pieces: readonly Uint8Array[]): Uint8Array {
  if (pieces.length === 0) return bad('nothing to join');
  if (pieces.length === 1) return (pieces[0] as Uint8Array).slice();

  const read = pieces.map(readPiece);
  const first = read[0] as Piece;
  const timeline: { atMs: number; data: Uint8Array }[] = [];
  let offset = 0;
  for (const piece of read) {
    let end = offset;
    const base = piece.packets[0]?.atMs ?? 0;
    for (const p of piece.packets) {
      const atMs = offset + p.atMs - base;
      timeline.push({ atMs, data: p.data });
      end = Math.max(end, atMs + opusMs(p.data));
    }
    offset = end;
  }
  if (timeline.length === 0) return bad('no audio');

  const parts: (Uint8Array | number[])[] = [];
  const info = [
    ...head(ID.timestampScale, 4),
    ...u32(DEFAULT_SCALE_NS),
    ...text(ID.muxingApp, 'soma'),
    ...text(ID.writingApp, 'soma'),
  ];
  parts.push(head(ID.info, info.length), info, head(ID.tracks, first.tracks.length), first.tracks);

  for (let i = 0; i < timeline.length;) {
    const startMs = Math.round((timeline[i] as Packet).atMs);
    const body: (Uint8Array | number[])[] = [[...head(ID.timestamp, 4), ...u32(startMs)]];
    for (; i < timeline.length; i += 1) {
      const p = timeline[i] as Packet;
      const rel = Math.round(p.atMs) - startMs;
      if (rel >= CLUSTER_MS) break;
      const block = [0x80 | first.track, (rel >> 8) & 0xff, rel & 0xff, 0x80];
      body.push([...head(ID.simpleBlock, block.length + p.data.length), ...block], p.data);
    }
    parts.push(head(ID.cluster, sizeOf(body)), ...body);
  }

  const segment = sizeOf(parts);
  const all = [first.header, head(ID.segment, segment), ...parts];
  const out = new Uint8Array(sizeOf(all));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const sizeOf = (parts: readonly { length: number }[]): number =>
  parts.reduce((n, p) => n + p.length, 0);
