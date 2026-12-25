import { QrCode } from './QrCode';

// The code's box is 100 mm; its dark squares are at least 75 mm of that, the rest is white border.
const PRINT_CSS = `
.qr-poster { display: none; }
@media print {
  @page { size: A5 portrait; margin: 0; }
  html, body { margin: 0; background: #fff; }
  body > :not(.qr-poster) { display: none !important; }
  .qr-poster {
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 8mm; box-sizing: border-box; width: 148mm; height: 209mm; padding: 10mm;
    overflow: hidden; text-align: center; background: #fff; color: #000;
  }
  .qr-poster h1 { font-size: 22pt; font-weight: 600; margin: 0; overflow-wrap: anywhere; }
  .qr-poster svg { width: 100mm; height: 100mm; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  .qr-poster p { font-size: 14pt; margin: 0; }
}
`;

/** The A5 desk poster. Hidden on screen; when printing it is the only thing on the page. */
export function Poster({ url, clinicName }: { url: string; clinicName: string }) {
  return (
    <div className="qr-poster">
      <style>{PRINT_CSS}</style>
      <h1>{clinicName}</h1>
      <QrCode value={url} />
      <div>
        <p lang="en">Scan with your phone camera to check in.</p>
        <p lang="hi" className="font-devanagari">
          चेक-इन के लिए फ़ोन के कैमरे से स्कैन करें।
        </p>
      </div>
    </div>
  );
}
