import qrcode from 'qrcode-generator';

/** White modules on every side. The QR standard asks for at least four. */
export const QUIET_ZONE = 4;

export interface QrSvgData {
  /** ViewBox width and height, with the quiet zone. */
  size: number;
  /** SVG path of all dark modules. */
  path: string;
  /** The whole SVG, for the printed poster. */
  svg: string;
}

function escapeAttr(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

/** Draws `value` as a QR code. Drawn on the device: nothing leaves the browser. */
export function buildQrSvg(value: string, label = `QR code for ${value}`): QrSvgData {
  const qr = qrcode(0, 'M');
  qr.addData(value);
  qr.make();
  const count = qr.getModuleCount();
  const size = count + QUIET_ZONE * 2;
  let path = '';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) path += `M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeAttr(label)}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
  return { size, path, svg };
}
