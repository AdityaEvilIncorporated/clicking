import qrcode from 'qrcode-generator';

/** The squares of a QR code (`true` is dark). Drawn on the device: nothing leaves the browser. */
export function generateQrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  return Array.from({ length: count }, (_, row) =>
    Array.from({ length: count }, (_, col) => qr.isDark(row, col)),
  );
}

/** Converts a QR boolean matrix into a compact SVG path string. */
export function qrMatrixToSvgPath(matrix: readonly (readonly boolean[])[]): string {
  return matrix
    .flatMap((row, r) => row.map((dark, c) => (dark ? `M${c},${r}h1v1h-1z` : '')))
    .join('');
}
