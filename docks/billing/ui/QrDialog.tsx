import { Dialog, WordAction } from '@clinic-os/ui';
import { useMemo, useState } from 'react';
import { formatInrFromPaise } from '../api/schemas';
import { generateQrMatrix, qrMatrixToSvgPath } from './qr';

export interface QrTarget {
  invoiceNumber: string;
  amountPaise: number;
  vpa: string;
  payeeName: string;
  upiUri: string;
}

function UpiQrSvg({ value, label }: { value: string; label: string }) {
  const { size, path } = useMemo(() => {
    const matrix = generateQrMatrix(value);
    return { size: matrix.length, path: qrMatrixToSvgPath(matrix) };
  }, [value]);

  const quiet = 4; // the QR standard asks for at least four white modules
  const viewBox = `${-quiet} ${-quiet} ${size + quiet * 2} ${size + quiet * 2}`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={viewBox}
      width={220}
      height={220}
      shapeRendering="crispEdges"
    >
      <rect
        x={-quiet}
        y={-quiet}
        width={size + quiet * 2}
        height={size + quiet * 2}
        fill="#FFFFFF"
      />
      <path d={path} fill="#14171F" />
    </svg>
  );
}

/** Scan to pay. Drawn on the device, with no outside service. */
export function QrDialog({ target, onClose }: { target: QrTarget; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(target.upiUri);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard may be blocked in headless browsers.
    }
  };
  return (
    <Dialog
      open
      title="Scan to Pay (UPI)"
      onClose={onClose}
      actions={
        <>
          <WordAction onClick={() => void copy()}>{copied ? 'Copied' : 'Copy URI'}</WordAction>
          <a
            href={target.upiUri}
            className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:underline md:min-h-[40px]"
          >
            Open UPI App
          </a>
          <WordAction onClick={onClose}>Close</WordAction>
        </>
      }
    >
      <div data-testid="upi-qr-modal" className="flex flex-col items-center gap-2 tabular-nums">
        <UpiQrSvg
          value={target.upiUri}
          label={`UPI QR code for ${target.invoiceNumber} ${formatInrFromPaise(target.amountPaise)}`}
        />
        <p className="font-soma-head text-soma-title">{formatInrFromPaise(target.amountPaise)}</p>
        <p className="break-all text-center text-soma-muted">
          {[target.payeeName, target.vpa].filter(Boolean).join(', ')}
        </p>
        <p className="text-soma-sm text-soma-muted">{target.invoiceNumber}</p>
      </div>
    </Dialog>
  );
}
