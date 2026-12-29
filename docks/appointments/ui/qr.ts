// Self-contained, zero-dependency ISO/IEC 18004 QR Code encoder (byte mode, EC level L, versions 1-10).
// Supports URLs up to 271 UTF-8 bytes completely offline (no cross-dock imports, no external CDNs).

export const QUIET_ZONE = 4;

interface VersionSpec {
  version: number;
  totalCodewords: number;
  ecPerBlock: number;
  blocksGroup1: number;
  dataPerGroup1: number;
  blocksGroup2: number;
  dataPerGroup2: number;
  alignment: readonly number[];
}

// ISO/IEC 18004 Table 9 (EC Level L) & Annex E alignment pattern centers for versions 1-10.
const VERSION_SPECS: readonly VersionSpec[] = [
  {
    version: 1,
    totalCodewords: 26,
    ecPerBlock: 7,
    blocksGroup1: 1,
    dataPerGroup1: 19,
    blocksGroup2: 0,
    dataPerGroup2: 0,
    alignment: [],
  },
  {
    version: 2,
    totalCodewords: 44,
    ecPerBlock: 10,
    blocksGroup1: 1,
    dataPerGroup1: 34,
    blocksGroup2: 0,
    dataPerGroup2: 0,
    alignment: [6, 18],
  },
  {
    version: 3,
    totalCodewords: 70,
    ecPerBlock: 15,
    blocksGroup1: 1,
    dataPerGroup1: 55,
    blocksGroup2: 0,
    dataPerGroup2: 0,
    alignment: [6, 22],
  },
  {
    version: 4,
    totalCodewords: 100,
    ecPerBlock: 20,
    blocksGroup1: 1,
    dataPerGroup1: 80,
    blocksGroup2: 0,
    dataPerGroup2: 0,
    alignment: [6, 26],
  },
  {
    version: 5,
    totalCodewords: 134,
    ecPerBlock: 26,
    blocksGroup1: 1,
    dataPerGroup1: 108,
    blocksGroup2: 0,
    dataPerGroup2: 0,
    alignment: [6, 30],
  },
  {
    version: 6,
    totalCodewords: 172,
    ecPerBlock: 18,
    blocksGroup1: 2,
    dataPerGroup1: 68,
    blocksGroup2: 0,
    dataPerGroup2: 0,
    alignment: [6, 34],
  },
  {
    version: 7,
    totalCodewords: 196,
    ecPerBlock: 20,
    blocksGroup1: 2,
    dataPerGroup1: 78,
    blocksGroup2: 0,
    dataPerGroup2: 0,
    alignment: [6, 22, 38],
  },
  {
    version: 8,
    totalCodewords: 242,
    ecPerBlock: 24,
    blocksGroup1: 2,
    dataPerGroup1: 97,
    blocksGroup2: 0,
    dataPerGroup2: 0,
    alignment: [6, 24, 42],
  },
  {
    version: 9,
    totalCodewords: 292,
    ecPerBlock: 30,
    blocksGroup1: 2,
    dataPerGroup1: 116,
    blocksGroup2: 0,
    dataPerGroup2: 0,
    alignment: [6, 26, 46],
  },
  {
    version: 10,
    totalCodewords: 346,
    ecPerBlock: 18,
    blocksGroup1: 2,
    dataPerGroup1: 68,
    blocksGroup2: 2,
    dataPerGroup2: 69,
    alignment: [6, 28, 50],
  },
];

// GF(256) with primitive polynomial 0x11D.
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0;
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i] ?? 1;
    for (let j = 0; j < poly.length; j++) {
      const coeff = poly[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ coeff;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(coeff, root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ (rem[0] ?? 0);
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] = (rem[j] ?? 0) ^ gfMul(gen[j + 1] ?? 0, factor);
      }
    }
  }
  return rem;
}

function chooseVersion(byteLen: number): VersionSpec {
  for (const spec of VERSION_SPECS) {
    const capacityBytes =
      spec.blocksGroup1 * spec.dataPerGroup1 + spec.blocksGroup2 * spec.dataPerGroup2;
    const countBits = spec.version <= 9 ? 8 : 16;
    const dataBitsNeeded = 4 + countBits + byteLen * 8;
    if (dataBitsNeeded <= capacityBytes * 8) return spec;
  }
  throw new Error('QR payload exceeds supported length (max 271 bytes)');
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalData = spec.blocksGroup1 * spec.dataPerGroup1 + spec.blocksGroup2 * spec.dataPerGroup2;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Byte mode indicator (0100) + character count.
  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  // Terminator (up to 4 zero bits) + pad to byte boundary.
  const maxBits = totalData * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(totalData);
  let pos = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | (bits[i + j] ?? 0);
    data[pos++] = byte;
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (pos < totalData) {
    data[pos++] = padBytes[padIdx % 2] ?? 0xec;
    padIdx++;
  }

  // Split into RS blocks and compute EC bytes.
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < spec.blocksGroup1; i++) {
    const block = data.slice(offset, offset + spec.dataPerGroup1);
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
    offset += spec.dataPerGroup1;
  }
  for (let i = 0; i < spec.blocksGroup2; i++) {
    const block = data.slice(offset, offset + spec.dataPerGroup2);
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
    offset += spec.dataPerGroup2;
  }

  const out = new Uint8Array(spec.totalCodewords);
  let outPos = 0;
  const maxDataLen = Math.max(spec.dataPerGroup1, spec.dataPerGroup2);
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out[outPos++] = block[i] ?? 0;
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      out[outPos++] = ec[i] ?? 0;
    }
  }
  return out;
}

function bchEncode(data: number, dataBits: number, poly: number, totalBits: number): number {
  const ecBits = totalBits - dataBits;
  let rem = data << ecBits;
  for (let i = dataBits - 1; i >= 0; i--) {
    if ((rem >>> (i + ecBits)) & 1) {
      rem ^= poly << i;
    }
  }
  return (data << ecBits) | rem;
}

function formatBits(mask: number): number {
  // EC Level L indicator is 01.
  const data = (0b01 << 3) | (mask & 0b111);
  return bchEncode(data, 5, 0x537, 15) ^ 0x5412;
}

function versionBits(version: number): number {
  return bchEncode(version, 6, 0x1f25, 18);
}

function createMatrix(size: number): { modules: boolean[][]; reserved: boolean[][] } {
  const modules = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  return { modules, reserved };
}

function setModule(
  modules: boolean[][],
  reserved: boolean[][],
  r: number,
  c: number,
  dark: boolean,
  reserve = true,
): void {
  const row = modules[r];
  const rRow = reserved[r];
  if (!row || !rRow || c < 0 || c >= row.length) return;
  row[c] = dark;
  if (reserve) rRow[c] = true;
}

function drawFinder(modules: boolean[][], reserved: boolean[][], top: number, left: number): void {
  const size = modules.length;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const isDark =
        inOuter &&
        (dr === 0 ||
          dr === 6 ||
          dc === 0 ||
          dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      setModule(modules, reserved, r, c, isDark, true);
    }
  }
}

function drawAlignment(
  modules: boolean[][],
  reserved: boolean[][],
  centerR: number,
  centerC: number,
): void {
  if (reserved[centerR]?.[centerC]) return;
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setModule(modules, reserved, centerR + dr, centerC + dc, dist !== 1, true);
    }
  }
}

function drawFormatInfo(modules: boolean[][], reserved: boolean[][], mask: number): void {
  const size = modules.length;
  const bits = formatBits(mask);
  const bit = (i: number) => ((bits >>> i) & 1) === 1;

  for (let i = 0; i <= 5; i++) setModule(modules, reserved, 8, i, bit(i), true);
  setModule(modules, reserved, 8, 7, bit(6), true);
  setModule(modules, reserved, 8, 8, bit(7), true);
  setModule(modules, reserved, 7, 8, bit(8), true);
  for (let i = 9; i < 15; i++) setModule(modules, reserved, 14 - i, 8, bit(i), true);

  for (let i = 0; i < 7; i++) setModule(modules, reserved, size - 1 - i, 8, bit(i), true);
  for (let i = 7; i < 15; i++) setModule(modules, reserved, 8, size - 15 + i, bit(i), true);
}

function drawVersionInfo(modules: boolean[][], reserved: boolean[][], version: number): void {
  if (version < 7) return;
  const size = modules.length;
  const bits = versionBits(version);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = Math.floor(i / 3);
    const b = i % 3;
    setModule(modules, reserved, a, size - 11 + b, dark, true);
    setModule(modules, reserved, size - 11 + b, a, dark, true);
  }
}

function maskPredicate(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function penaltyScore(modules: boolean[][]): number {
  const n = modules.length;
  let score = 0;

  // Rule 1: runs of 5+ same-colored modules.
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (modules[r]?.[c] === modules[r]?.[c - 1]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (modules[r]?.[c] === modules[r - 1]?.[c]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
  }

  // Rule 2: 2x2 blocks.
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = modules[r]?.[c];
      if (v === modules[r]?.[c + 1] && v === modules[r + 1]?.[c] && v === modules[r + 1]?.[c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 4: dark ratio balance.
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (modules[r]?.[c]) dark++;
    }
  }
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export interface QrSvgData {
  /** ViewBox width & height including the 4-module quiet zone on each side. */
  size: number;
  /** Combined SVG path `d` attribute for all dark modules. */
  path: string;
  /** Standalone SVG markup for print posters. */
  svg: string;
}

function escapeAttr(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

export function encodeQrMatrix(value: string): boolean[][] {
  const bytes = new TextEncoder().encode(value);
  const spec = chooseVersion(bytes.length);
  const codewords = encodeCodewords(bytes, spec);
  const size = 17 + 4 * spec.version;

  let bestModules: boolean[][] | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let mask = 0; mask < 8; mask++) {
    const { modules, reserved } = createMatrix(size);
    drawFinder(modules, reserved, 0, 0);
    drawFinder(modules, reserved, 0, size - 7);
    drawFinder(modules, reserved, size - 7, 0);

    for (const r of spec.alignment) {
      for (const c of spec.alignment) {
        drawAlignment(modules, reserved, r, c);
      }
    }

    for (let i = 8; i < size - 8; i++) {
      if (!reserved[6]?.[i]) setModule(modules, reserved, 6, i, i % 2 === 0, true);
      if (!reserved[i]?.[6]) setModule(modules, reserved, i, 6, i % 2 === 0, true);
    }

    // Reserve dark module + format info areas before data placement.
    setModule(modules, reserved, size - 8, 8, true, true);
    drawFormatInfo(modules, reserved, mask);
    drawVersionInfo(modules, reserved, spec.version);

    // Place data bits in zig-zag columns from bottom-right.
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let right = size - 1; right > 0; right -= 2) {
      if (right === 6) right -= 1;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (reserved[r]?.[c]) continue;
          let dark = false;
          if (bitIdx < totalBits) {
            const cw = codewords[bitIdx >>> 3] ?? 0;
            dark = ((cw >>> (7 - (bitIdx & 7))) & 1) === 1;
            bitIdx++;
          }
          if (maskPredicate(mask, r, c)) dark = !dark;
          setModule(modules, reserved, r, c, dark, false);
        }
      }
      upward = !upward;
    }

    const score = penaltyScore(modules);
    if (score < bestScore) {
      bestScore = score;
      bestModules = modules;
    }
  }

  return bestModules ?? createMatrix(size).modules;
}

export function buildQrSvg(value: string, label?: string): QrSvgData {
  const matrix = encodeQrMatrix(value);
  const count = matrix.length;
  const size = count + QUIET_ZONE * 2;
  let path = '';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (matrix[row]?.[col]) {
        path += `M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
      }
    }
  }
  const ariaLabel = escapeAttr(label ?? `QR code for ${value}`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${ariaLabel}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
  return { size, path, svg };
}
