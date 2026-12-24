import { Area, Choice, WordAction, cn } from '@clinic-os/ui';
import { resolveSignatureImgSrc } from '../lib/clinic-api';
import { SaveButton } from './SaveButton';
import { SectionTitle } from './SectionTitle';
import type { Settings } from './useSettings';

const MARGINS = [
  { key: 'topMarginMm', id: 'val-top', label: 'Top space', min: 12, max: 64 },
  { key: 'leftMarginMm', id: 'val-left', label: 'Left space', min: 8, max: 40 },
  { key: 'bottomMarginMm', id: 'val-bottom', label: 'Bottom space', min: 12, max: 48 },
] as const;

export function LetterheadSection({ settings }: { settings: Settings }) {
  const { form, set, canEdit, uploadingLogo, changeLogo } = settings;
  const signature = resolveSignatureImgSrc(form.signatureUrl);
  return (
    <section id="set-letterhead" className="flex flex-col gap-5">
      <div className="print:hidden">
        <SectionTitle>Letterhead</SectionTitle>
        <p className="text-soma-muted">Line up prescriptions with your clinic&apos;s paper.</p>
      </div>
      <div className="flex flex-wrap gap-8">
        <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-4 print:hidden">
          <Choice
            label="Paper"
            options={[
              { value: 'preprinted', label: 'Pre-printed letterhead' },
              { value: 'blank', label: 'Blank paper' },
            ]}
            value={form.paperMode}
            onChange={(v) => set('paperMode', v)}
          />
          <Choice
            label="Size"
            options={[
              { value: 'A4', label: 'A4' },
              { value: 'A5', label: 'A5' },
            ]}
            value={form.paperSize}
            onChange={(v) => set('paperSize', v)}
          />
          {MARGINS.map((m) => (
            <label key={m.key} className="block tabular-nums">
              <span className="flex justify-between">
                <span>{m.label}</span>
                <span id={m.id} className="font-semibold">{`${form[m.key]} mm`}</span>
              </span>
              <input
                type="range"
                min={m.min}
                max={m.max}
                value={form[m.key]}
                aria-label={`${m.label} (mm)`}
                onChange={(e) => set(m.key, Number(e.target.value))}
                className="h-11 w-full accent-soma-pen"
              />
            </label>
          ))}
          <div>
            <p className="text-soma-sm text-soma-muted">Logo (printed on blank paper only)</p>
            <div className="flex flex-wrap items-center gap-6">
              <label className="inline-flex min-h-[44px] cursor-pointer items-center font-semibold text-soma-pen underline-offset-4 hover:underline focus-within:outline focus-within:outline-2 focus-within:outline-soma-pen md:min-h-[40px]">
                {uploadingLogo ? 'Uploading' : form.logoUrl ? 'Replace logo' : 'Upload logo'}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  aria-label="Upload clinic logo"
                  disabled={!canEdit || uploadingLogo}
                  onChange={(e) => {
                    const input = e.target;
                    const file = input.files?.[0];
                    if (file) void changeLogo(file).finally(() => (input.value = ''));
                  }}
                  className="sr-only"
                />
              </label>
              {form.logoUrl && canEdit ? (
                <WordAction onClick={() => void changeLogo(null)}>Remove logo</WordAction>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-6">
            <SaveButton settings={settings} />
            <WordAction onClick={() => window.print()}>Test print</WordAction>
          </div>
        </div>

        <Area tone="side" className="flex-[1_1_300px] print:bg-white">
          <div
            className={cn(
              'mx-auto flex w-full max-w-[330px] flex-col bg-white p-4',
              form.paperSize === 'A5' ? 'aspect-[148/210]' : 'aspect-[210/297]',
            )}
          >
            <div
              id="preview-sheet"
              className="flex flex-1 flex-col justify-between"
              style={{
                marginTop: `${form.topMarginMm}px`,
                marginBottom: `${form.bottomMarginMm}px`,
                marginLeft: `${form.leftMarginMm}px`,
              }}
            >
              <div>
                {form.paperMode === 'blank' ? (
                  <div className="mb-2 flex items-start gap-2 border-b border-soma-row pb-2">
                    {form.logoUrl ? (
                      <img
                        src={form.logoUrl}
                        alt="Clinic logo preview"
                        className="h-10 max-w-[80px] object-contain"
                      />
                    ) : null}
                    <div className="min-w-0">
                      <p className="font-bold">{form.clinicName}</p>
                      <p className="text-soma-sm tabular-nums text-soma-muted">
                        {[form.address, form.city, form.stateName, form.phone]
                          .filter(Boolean)
                          .join(', ')}
                      </p>
                      {form.openingHours ? (
                        <p className="text-soma-sm text-soma-muted">{form.openingHours}</p>
                      ) : null}
                    </div>
                  </div>
                ) : null}
                <p className="font-semibold">Test Patient, 48 M</p>
                <p className="text-soma-sm tabular-nums text-soma-muted">19 Dec 2026, BP 140/90</p>
                <p className="mt-3">1. Dolo 650, 1-1-1, after food, 5 days</p>
              </div>
              <div className="flex flex-col items-end gap-1">
                {signature ? (
                  <img
                    src={signature}
                    alt="Doctor signature preview"
                    className="h-10 object-contain"
                  />
                ) : null}
                <p className="text-right text-soma-sm text-soma-muted">
                  {form.doctorName}
                  {form.regNumber ? ` (${form.regNumber})` : ''}
                </p>
              </div>
            </div>
          </div>
        </Area>
      </div>
    </section>
  );
}
