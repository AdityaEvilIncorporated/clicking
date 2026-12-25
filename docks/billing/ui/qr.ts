/*
 * Zero-dependency, 100% offline ISO/IEC 18004 QR Code SVG generator (Byte mode, ECC Level L, V1-V10).
 * Keeps Clinic OS strictly free of external QR image CDNs (AGENTS A2 / zero-PII egress rule).
 */

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  align: readonly number[];
  byteCap: number;
}

const VERSION_SPECS: readonly QrVersionSpec[] = [
  {
    version: 1,
    size: 21,
    dataCodewords: 19,
    ecPerBlock: 7,
    g1Blocks: 1,
    g1Data: 19,
    g2Blocks: 0,
    g2Data: 0,
    align: [],
    byteCap: 17,
  },
  {
    version: 2,
    size: 25,
    dataCodewords: 34,
    ecPerBlock: 10,
    g1Blocks: 1,
    g1Data: 34,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 18],
    byteCap: 32,
  },
  {
    version: 3,
    size: 29,
    dataCodewords: 55,
    ecPerBlock: 15,
    g1Blocks: 1,
    g1Data: 55,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 22],
    byteCap: 53,
  },
  {
    version: 4,
    size: 33,
    dataCodewords: 80,
    ecPerBlock: 20,
    g1Blocks: 1,
    g1Data: 80,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 26],
    byteCap: 78,
  },
  {
    version: 5,
    size: 37,
    dataCodewords: 108,
    ecPerBlock: 26,
    g1Blocks: 1,
    g1Data: 108,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 30],
    byteCap: 106,
  },
  {
    version: 6,
    size: 41,
    dataCodewords: 136,
    ecPerBlock: 18,
    g1Blocks: 2,
    g1Data: 68,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 34],
    byteCap: 134,
  },
  {
    version: 7,
    size: 45,
    dataCodewords: 156,
    ecPerBlock: 20,
    g1Blocks: 2,
    g1Data: 78,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 22, 38],
    byteCap: 154,
  },
  {
    version: 8,
    size: 49,
    dataCodewords: 194,
    ecPerBlock: 24,
    g1Blocks: 2,
    g1Data: 97,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 24, 42],
    byteCap: 192,
  },
  {
    version: 9,
    size: 53,
    dataCodewords: 232,
    ecPerBlock: 30,
    g1Blocks: 2,
    g1Data: 116,
    g2Blocks: 0,
    g2Data: 0,
    align: [6, 26, 46],
    byteCap: 230,
  },
  {
    version: 10,
    size: 57,
    dataCodewords: 274,
    ecPerBlock: 18,
    g1Blocks: 2,
    g1Data: 68,
    g2Blocks: 2,
    g2Data: 69,
    align: [6, 28, 50],
    byteCap: 271,
  },
];

// GF(256) exp/log tables with primitive polynomial 0x11d.
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0;
}

function rsGeneratorPoly(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const factor = GF_EXP[i] ?? 1;
    for (let j = 0; j < poly.length; j += 1) {
      const coef = poly[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ coef;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(coef, factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: readonly number[], ecLen: number): number[] {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Array<number>(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ (rem[0] ?? 0);
    rem.shift();
    rem.push(0);
    for (let j = 0; j < ecLen; j += 1) {
      rem[j] = (rem[j] ?? 0) ^ gfMul(gen[j + 1] ?? 0, factor);
    }
  }
  return rem;
}

function encodeDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): number[] {
  const bits: number[] = [];
  const pushBits = (value: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((value >>> i) & 1);
    }
  };

  // Mode indicator: Byte mode = 0100.
  pushBits(0b0100, 4);
  // Character count indicator: 8 bits for V1-V9, 16 bits for V10.
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const capacityBits = spec.dataCodewords * 8;
  const termLen = Math.min(4, capacityBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) byte = (byte << 1) | (bits[i + b] ?? 0);
    out.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (out.length < spec.dataCodewords) {
    out.push(padBytes[padIdx % 2] ?? 0xec);
    padIdx += 1;
  }
  return out;
}

function interleaveCodewords(data: readonly number[], spec: QrVersionSpec): number[] {
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;

  for (let i = 0; i < spec.g1Blocks; i += 1) {
    const block = data.slice(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeEcc(block, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Blocks; i += 1) {
    const block = data.slice(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    dataBlocks.push(block);
    ecBlocks.push(rsComputeEcc(block, spec.ecPerBlock));
  }

  const out: number[] = [];
  const maxData = Math.max(spec.g1Data, spec.g2Data);
  for (let col = 0; col < maxData; col += 1) {
    for (const block of dataBlocks) {
      if (col < block.length) out.push(block[col] ?? 0);
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col += 1) {
    for (const block of ecBlocks) {
      if (col < block.length) out.push(block[col] ?? 0);
    }
  }
  return out;
}

function computeFormatBits(mask: number): number {
  // ECC level L = 01
  const data = (0b01 << 3) | (mask & 7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function makeBaseMatrix(spec: QrVersionSpec): {
  modules: boolean[][];
  reserved: boolean[][];
} {
  const n = spec.size;
  const modules: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const reserved: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));

  const set = (r: number, c: number, dark: boolean) => {
    const row = modules[r];
    const res = reserved[r];
    if (row && res) {
      row[c] = dark;
      res[c] = true;
    }
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const isBorder = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        const isOuter = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        set(r, c, !isBorder && (isOuter || isCenter));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i += 1) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if (reserved[ar]?.[ac]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          set(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Dark module
  set(n - 8, 8, true);

  // Reserve format info strips
  for (let i = 0; i < 9; i += 1) {
    const r8 = reserved[8];
    if (r8) r8[i] = true;
    const ri = reserved[i];
    if (ri) ri[8] = true;
  }
  for (let i = 0; i < 8; i += 1) {
    const r8 = reserved[8];
    if (r8) r8[n - 1 - i] = true;
    const rTail = reserved[n - 1 - i];
    if (rTail) rTail[8] = true;
  }

  // Version info (V7+)
  if (spec.version >= 7) {
    const bits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = i % 3;
      set(n - 11 + b, a, dark);
      set(a, n - 11 + b, dark);
    }
  }

  return { modules, reserved };
}

function writeFormatInfo(modules: boolean[][], mask: number) {
  const n = modules.length;
  const bits = computeFormatBits(mask);
  const bit = (i: number) => ((bits >>> i) & 1) === 1;

  for (let i = 0; i < 6; i += 1) {
    const row = modules[i];
    if (row) row[8] = bit(i);
  }
  if (modules[7]) modules[7][8] = bit(6);
  if (modules[8]) {
    modules[8][8] = bit(7);
    modules[8][7] = bit(8);
  }
  for (let i = 0; i < 6; i += 1) {
    if (modules[8]) modules[8][5 - i] = bit(9 + i);
  }

  for (let i = 0; i < 8; i += 1) {
    if (modules[8]) modules[8][n - 1 - i] = bit(i);
  }
  for (let i = 0; i < 7; i += 1) {
    const row = modules[n - 7 + i];
    if (row) row[8] = bit(8 + i);
  }
}

function applyMask(mask: number, r: number, c: number): boolean {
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

  // Rule 1: horizontal and vertical runs >= 5
  for (let r = 0; r < n; r += 1) {
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (modules[r]?.[c] === modules[r]?.[c - 1]) {
        runLen += 1;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c += 1) {
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (modules[r]?.[c] === modules[r - 1]?.[c]) {
        runLen += 1;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = modules[r]?.[c];
      if (v === modules[r]?.[c + 1] && v === modules[r + 1]?.[c] && v === modules[r + 1]?.[c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) if (modules[r]?.[c]) dark += 1;
  }
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;

  return score;
}

/** Generates a QR Code boolean matrix (`true` = dark module) for UTF-8 text (up to 271 bytes). */
export function generateQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSION_SPECS.find((s) => bytes.length <= s.byteCap);
  if (!spec) {
    throw new Error(`QR payload too long (${bytes.length} bytes, max 271)`);
  }

  const data = encodeDataCodewords(bytes, spec);
  const codewords = interleaveCodewords(data, spec);
  const bitStream: boolean[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b -= 1) {
      bitStream.push(((cw >>> b) & 1) === 1);
    }
  }

  const { modules: base, reserved } = makeBaseMatrix(spec);
  const n = spec.size;

  // Place data bits in zig-zag columns from right to left.
  let bitIdx = 0;
  let goingUp = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < n; step += 1) {
      const r = goingUp ? n - 1 - step : step;
      for (const c of [col, col - 1]) {
        if (c < 0 || reserved[r]?.[c]) continue;
        const row = base[r];
        if (row) {
          row[c] = bitStream[bitIdx] ?? false;
          bitIdx += 1;
        }
      }
    }
    goingUp = !goingUp;
  }

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestMatrix: boolean[][] = base;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row, r) =>
      row.map((val, c) => (reserved[r]?.[c] ? val : applyMask(mask, r, c) ? !val : val)),
    );
    writeFormatInfo(candidate, mask);
    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }
  void bestMask;
  return bestMatrix;
}

/** Converts a QR boolean matrix into a compact SVG path string. */
export function qrMatrixToSvgPath(matrix: readonly (readonly boolean[])[]): string {
  const parts: string[] = [];
  for (let r = 0; r < matrix.length; r += 1) {
    const row = matrix[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c += 1) {
      if (row[c]) {
        parts.push(`M${c},${r}h1v1h-1z`);
      }
    }
  }
  return parts.join('');
}
