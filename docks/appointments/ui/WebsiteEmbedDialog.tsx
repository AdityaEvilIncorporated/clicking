import { Dialog, FilledButton, MessageLine, SelectField, WordAction } from '@clinic-os/ui';
import { useMemo, useState } from 'react';
import type { AppointmentDoctor } from './api-client';
import { buildQrSvg } from './qr';

type ShareTab = 'link' | 'iframe' | 'button' | 'qr';

export interface WebsiteEmbedDialogProps {
  open: boolean;
  onClose: () => void;
  clinicName: string;
  clinicSlug: string;
  publicOrigin: string;
  doctors: readonly AppointmentDoctor[];
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function WebsiteEmbedDialog({
  open,
  onClose,
  clinicName,
  clinicSlug,
  publicOrigin,
  doctors,
}: WebsiteEmbedDialogProps) {
  const [tab, setTab] = useState<ShareTab>('link');
  const [doctorId, setDoctorId] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [printBlocked, setPrintBlocked] = useState(false);

  const selectedDoctor = useMemo(
    () => doctors.find((d) => d.id === doctorId) ?? null,
    [doctors, doctorId],
  );

  const origin = publicOrigin.replace(/\/$/, '');
  const query = doctorId ? `?doctor=${encodeURIComponent(doctorId)}` : '';
  const bookingUrl = `${origin}/p/book/${encodeURIComponent(clinicSlug)}${query}`;
  const embedUrl = `${origin}/p/embed/book/${encodeURIComponent(clinicSlug)}${query}`;
  const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(
    `Book an appointment at ${clinicName}${selectedDoctor ? ` with ${selectedDoctor.name}` : ''}: ${bookingUrl}`,
  )}`;

  const iframeSnippet = `<iframe id="soma-booking-frame" src="${embedUrl}" title="Book an appointment at ${escapeHtml(clinicName)}" style="width:100%;max-width:520px;min-height:620px;border:0;" loading="lazy"></iframe>
<script>
window.addEventListener("message",function(e){
  if(e.data&&e.data.type==="soma:booking:resize"&&e.data.height){
    var f=document.getElementById("soma-booking-frame");
    if(f)f.style.height=Math.max(420,Number(e.data.height))+"px";
  }
});
</script>`;

  const floatingButtonSnippet = `<button type="button" onclick="(function(){var o=document.createElement('div');o.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px;';o.innerHTML='<div style=&quot;position:relative;width:100%;max-width:520px;max-height:92vh;background:#fff;overflow:auto;&quot;><button type=&quot;button&quot; aria-label=&quot;Close&quot; style=&quot;position:absolute;top:8px;right:8px;z-index:2;border:0;background:#1D3FA8;color:#fff;padding:6px 10px;cursor:pointer;&quot; onclick=&quot;this.parentNode.parentNode.remove()&quot;>Close</button><iframe src=&quot;${embedUrl}&quot; style=&quot;width:100%;height:640px;border:0;&quot;></iframe></div>';o.onclick=function(e){if(e.target===o)o.remove();};document.body.appendChild(o);})()" style="position:fixed;right:20px;bottom:20px;z-index:99990;background:#1D3FA8;color:#fff;border:0;padding:12px 18px;font:600 15px system-ui,sans-serif;cursor:pointer;">Book an appointment</button>`;

  const qr = useMemo(
    () => buildQrSvg(bookingUrl, `QR code to book at ${clinicName}`),
    [bookingUrl, clinicName],
  );

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
    } catch {
      setCopiedKey(`fail:${key}`);
    }
  }

  function handlePrintPoster() {
    const popup = window.open('', '_blank', 'width=640,height=840');
    setPrintBlocked(!popup);
    if (!popup) return;
    const doctorLine = selectedDoctor
      ? `<p style="margin:6px 0 0;font-size:18px;color:#445;">${escapeHtml(selectedDoctor.name)}${selectedDoctor.specialty ? ` · ${escapeHtml(selectedDoctor.specialty)}` : ''}</p>`
      : '';
    popup.document
      .write(`<!doctype html><html><head><title>Book an appointment — ${escapeHtml(clinicName)}</title></head><body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 24px;color:#111;">
      <h1 style="margin:0;font-size:30px;">${escapeHtml(clinicName)}</h1>
      ${doctorLine}
      <p style="margin:20px 0 24px;font-size:18px;">Scan to book your appointment online</p>
      <div style="width:280px;height:280px;margin:0 auto;">${qr.svg}</div>
      <p style="margin:24px 0 0;font-size:14px;color:#445;word-break:break-all;">${escapeHtml(bookingUrl)}</p>
    </body></html>`);
    popup.document.close();
    // From here, not from a script in the poster: the site's own rules refuse inline scripts.
    popup.focus();
    popup.print();
  }

  const tabs: ReadonlyArray<{ id: ShareTab; label: string }> = [
    { id: 'link', label: 'Share link' },
    { id: 'iframe', label: 'Embed on website' },
    { id: 'button', label: 'Book button' },
    { id: 'qr', label: 'QR poster' },
  ];

  return (
    <Dialog
      open={open}
      title="Website and sharing"
      onClose={onClose}
      actions={<FilledButton onClick={onClose}>Done</FilledButton>}
    >
      <div className="flex flex-col gap-4">
        {doctors.length > 0 && (
          <SelectField
            label="Doctor link"
            value={doctorId}
            onChange={(e) => {
              setDoctorId(e.target.value);
              setCopiedKey(null);
            }}
          >
            <option value="">All doctors</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
                {d.specialty ? ` · ${d.specialty}` : ''}
              </option>
            ))}
          </SelectField>
        )}

        <div className="flex flex-wrap gap-4 border-b border-soma-row pb-2">
          {tabs.map((item) => (
            <WordAction
              key={item.id}
              onClick={() => {
                setTab(item.id);
                setCopiedKey(null);
              }}
              className={
                tab === item.id
                  ? 'font-bold text-soma-pen underline underline-offset-[4px]'
                  : 'font-normal text-soma-muted'
              }
            >
              {item.label}
            </WordAction>
          ))}
        </div>

        {tab === 'link' && (
          <div className="flex flex-col gap-3">
            <p className="text-soma-sm text-soma-muted">
              Share this direct link on WhatsApp, Google Business, or SMS so patients can pick a
              slot without calling.
            </p>
            <code className="block break-all bg-soma-wash p-3 text-soma-sm text-soma-ink">
              {bookingUrl}
            </code>
            <div className="flex flex-wrap items-center gap-4">
              <FilledButton onClick={() => void copyText('link', bookingUrl)}>
                {copiedKey === 'link' ? 'Copied' : 'Copy link'}
              </FilledButton>
              <a
                href={whatsappShareUrl}
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-soma-pen underline underline-offset-[3px]"
              >
                Share on WhatsApp
              </a>
            </div>
            {copiedKey === 'fail:link' && (
              <MessageLine tone="warn" lead="Copy blocked.">
                Select the link above and copy it manually.
              </MessageLine>
            )}
          </div>
        )}

        {tab === 'iframe' && (
          <div className="flex flex-col gap-3">
            <p className="text-soma-sm text-soma-muted">
              Paste this code into any page on your clinic website (WordPress, Wix, Squarespace, or
              custom HTML). Height adjusts automatically.
            </p>
            <textarea
              readOnly
              rows={8}
              aria-label="Embed iframe code"
              value={iframeSnippet}
              className="w-full bg-soma-wash p-3 font-mono text-soma-sm text-soma-ink focus:outline-none"
            />
            <div className="flex flex-wrap items-center gap-4">
              <FilledButton onClick={() => void copyText('iframe', iframeSnippet)}>
                {copiedKey === 'iframe' ? 'Copied' : 'Copy embed code'}
              </FilledButton>
            </div>
          </div>
        )}

        {tab === 'button' && (
          <div className="flex flex-col gap-3">
            <p className="text-soma-sm text-soma-muted">
              Adds a floating &ldquo;Book an appointment&rdquo; button to your website that opens
              the booking form in a clean pop-up.
            </p>
            <textarea
              readOnly
              rows={7}
              aria-label="Floating book button code"
              value={floatingButtonSnippet}
              className="w-full bg-soma-wash p-3 font-mono text-soma-sm text-soma-ink focus:outline-none"
            />
            <div className="flex flex-wrap items-center gap-4">
              <FilledButton onClick={() => void copyText('button', floatingButtonSnippet)}>
                {copiedKey === 'button' ? 'Copied' : 'Copy button code'}
              </FilledButton>
            </div>
          </div>
        )}

        {tab === 'qr' && (
          <div className="flex flex-col items-center gap-3 py-2 text-center">
            <p className="font-semibold text-soma-ink">
              {clinicName}
              {selectedDoctor ? ` · ${selectedDoctor.name}` : ''}
            </p>
            <svg
              role="img"
              aria-label={`QR code for ${bookingUrl}`}
              viewBox={`0 0 ${qr.size} ${qr.size}`}
              shapeRendering="crispEdges"
              className="h-52 w-52 bg-white p-2"
            >
              <rect width={qr.size} height={qr.size} fill="#fff" />
              <path d={qr.path} fill="#000" />
            </svg>
            <p className="max-w-sm break-all text-soma-sm text-soma-muted">{bookingUrl}</p>
            <FilledButton onClick={handlePrintPoster}>Print QR poster</FilledButton>
            {printBlocked && (
              <MessageLine tone="warn" lead="The poster could not open.">
                Allow pop-ups for this site, then press Print QR poster again.
              </MessageLine>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
