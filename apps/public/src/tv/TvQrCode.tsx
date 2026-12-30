import { useEffect, useState } from 'react';

/** White squares on every side. The QR standard asks for at least four. */
const QUIET_ZONE = 4;

interface Drawing {
  size: number;
  path: string;
}

export async function drawQr(value: string): Promise<Drawing> {
  // Only a waiting-room TV draws one, so the other patient pages don't load it.
  const { default: qrcode } = await import('qrcode-generator');
  const qr = qrcode(0, 'M');
  qr.addData(value);
  qr.make();
  const count = qr.getModuleCount();
  let path = '';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) path += `M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
    }
  }
  return { size: count + QUIET_ZONE * 2, path };
}

/** The clinic's check-in page on this site, to scan from a seat in the waiting room. */
export function TvQrCode({ path }: { path: string }) {
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  useEffect(() => {
    let active = true;
    drawQr(new URL(path, window.location.origin).href).then(
      (next) => {
        if (active) setDrawing(next);
      },
      () => undefined, // Without the code, the words beside it still say where to check in.
    );
    return () => {
      active = false;
    };
  }, [path]);
  return (
    <div className="h-44 w-44 shrink-0 bg-white" data-testid="tv-qr">
      {drawing && (
        <svg
          role="img"
          aria-label="QR code for self check-in"
          viewBox={`0 0 ${drawing.size} ${drawing.size}`}
          shapeRendering="crispEdges"
          className="soma-in h-full w-full"
        >
          <path d={drawing.path} fill="#000" />
        </svg>
      )}
    </div>
  );
}
