import { Area, Choice, Field, FilledButton, OnOff, WordAction, cn } from '@clinic-os/ui';
import { resolveLogoImgSrc, resolveSignatureImgSrc } from '../lib/clinic-api';
import {
  LETTERHEAD_ACCENT_OPTIONS,
  LETTERHEAD_STYLE_OPTIONS,
  resolvePalette,
} from '../lib/rx-pdf/letterhead-theme';
import { SaveButton } from './SaveButton';
import { SectionTitle } from './SectionTitle';
import type { Settings } from './useSettings';

const MARGINS = [
  { key: 'topMarginMm', id: 'val-top', label: 'Top space', min: 12, max: 64 },
  { key: 'leftMarginMm', id: 'val-left', label: 'Left space', min: 8, max: 40 },
  { key: 'bottomMarginMm', id: 'val-bottom', label: 'Bottom space', min: 12, max: 48 },
] as const;

function PreviewEmblem({ color }: { color: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 36 42" className="h-8 w-7 shrink-0" fill="none">
      <line x1="18" y1="5" x2="18" y2="39" stroke={color} strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="18" cy="4" r="2.6" fill={color} />
      <path
        d="M18 11 C11 7, 5 9, 2 12 C6 15, 11 14, 18 16 C25 14, 30 15, 34 12 C31 9, 25 7, 18 11 Z"
        fill={color}
      />
      <path
        d="M12 18 C24 18, 24 24, 12 24 C23 24, 23 30, 14 31 C20 31, 21 35, 18 37"
        stroke={color}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function LetterheadSection({ settings }: { settings: Settings }) {
  const { form, set, canEdit, canEditLetterhead, uploadingLogo, changeLogo, saving } = settings;
  const signature = resolveSignatureImgSrc(form.signatureUrl);
  const logoSrc = resolveLogoImgSrc(form.logoUrl);
  const palette = resolvePalette(form.accentColor);
  const isHospital = form.letterheadStyle === 'hospital';
  const isMinimal = form.letterheadStyle === 'minimal';
  const accent = isMinimal ? '#14171F' : palette.primary;
  const addressLine = [form.address, form.city, form.stateName].filter(Boolean).join(', ');
  const contactItems = [form.phone, form.letterheadEmail.trim(), form.openingHours.trim()].filter(
    Boolean,
  );
  const badgeLines = (
    form.headerBadge.trim() || [form.clinicName, form.city].filter(Boolean).join('\n')
  )
    .split('\n')
    .filter(Boolean);
  const footerLine = form.footerNote.trim() || (isHospital ? addressLine : '');

  return (
    <section id="set-letterhead" className="flex flex-col gap-5">
      <div className="print:hidden">
        <SectionTitle>Letterhead</SectionTitle>
        <p className="text-soma-muted">
          {canEditLetterhead
            ? 'This is your own letterhead: only your prescriptions print on it. Every doctor sets theirs after signing in.'
            : 'Each doctor sets their own letterhead after signing in.'}
        </p>
      </div>
      <div className="flex flex-wrap gap-8">
        <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-4 print:hidden">
          <Choice
            label="Paper"
            options={[
              { value: 'preprinted', label: 'Pre-printed letterhead' },
              { value: 'blank', label: 'Blank paper' },
            ]}
            value={form.paperMode}
            disabled={!canEditLetterhead}
            onChange={(v) => set('paperMode', v)}
          />
          <Choice
            label="Size"
            options={[
              { value: 'A4', label: 'A4' },
              { value: 'A5', label: 'A5' },
            ]}
            value={form.paperSize}
            disabled={!canEditLetterhead}
            onChange={(v) => set('paperSize', v)}
          />

          {form.paperMode === 'blank' && (
            <div className="flex flex-col gap-4 bg-soma-wash p-4">
              <Choice
                label="Design style"
                options={[...LETTERHEAD_STYLE_OPTIONS]}
                value={form.letterheadStyle}
                disabled={!canEditLetterhead}
                onChange={(v) => set('letterheadStyle', v)}
              />
              {!isMinimal && (
                <Choice
                  label="Accent color"
                  options={[...LETTERHEAD_ACCENT_OPTIONS]}
                  value={form.accentColor}
                  disabled={!canEditLetterhead}
                  onChange={(v) => set('accentColor', v)}
                />
              )}
              {isHospital && (
                <>
                  <OnOff
                    label="Show medical emblem"
                    checked={form.showEmblem}
                    disabled={!canEditLetterhead}
                    onChange={(v) => set('showEmblem', v)}
                  />
                  <div className="flex flex-col gap-1">
                    <label htmlFor="lh-badge" className="text-soma-sm text-soma-muted">
                      Header badge / branch (left panel)
                    </label>
                    <textarea
                      id="lh-badge"
                      rows={2}
                      maxLength={160}
                      disabled={!canEditLetterhead}
                      placeholder="e.g. Clinic name, branch or timings"
                      value={form.headerBadge}
                      onChange={(e) => set('headerBadge', e.target.value)}
                      className="w-full border-0 border-b border-soma-field bg-transparent py-1 text-soma-md placeholder:text-soma-muted focus:border-soma-pen focus:outline-none"
                    />
                  </div>
                </>
              )}
              <div className="flex flex-col gap-1">
                <label htmlFor="lh-creds" className="text-soma-sm text-soma-muted">
                  Doctor credentials / designation
                </label>
                <textarea
                  id="lh-creds"
                  rows={2}
                  maxLength={240}
                  disabled={!canEditLetterhead}
                  placeholder="e.g. Senior Consultant, General Medicine"
                  value={form.doctorCredentials}
                  onChange={(e) => set('doctorCredentials', e.target.value)}
                  className="w-full border-0 border-b border-soma-field bg-transparent py-1 text-soma-md placeholder:text-soma-muted focus:border-soma-pen focus:outline-none"
                />
              </div>
              <Field
                label="Email on letterhead"
                type="email"
                maxLength={120}
                disabled={!canEditLetterhead}
                value={form.letterheadEmail}
                onChange={(e) => set('letterheadEmail', e.target.value)}
              />
              <Field
                label="Clinic timings"
                maxLength={200}
                disabled={!canEditLetterhead}
                placeholder="e.g. Mon–Sat 9am–2pm, 5pm–8pm"
                value={form.openingHours}
                onChange={(e) => set('openingHours', e.target.value)}
              />
              <Field
                label="Footer address / note"
                maxLength={240}
                disabled={!canEditLetterhead}
                placeholder="Defaults to clinic address"
                value={form.footerNote}
                onChange={(e) => set('footerNote', e.target.value)}
              />
            </div>
          )}

          <div className="flex flex-col gap-3 bg-soma-wash p-4">
            <OnOff
              label="Show drug count box"
              checked={form.showDrugCount}
              disabled={!canEditLetterhead}
              onChange={(v) => set('showDrugCount', v)}
            />
            <Field
              label="Prescription valid for (days, optional)"
              type="number"
              inputMode="numeric"
              min={1}
              max={365}
              disabled={!canEditLetterhead}
              value={form.validDays}
              onChange={(e) => set('validDays', e.target.value)}
            />
          </div>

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
                disabled={!canEditLetterhead}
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
                  disabled={!canEditLetterhead || uploadingLogo}
                  onChange={(e) => {
                    const input = e.target;
                    const file = input.files?.[0];
                    if (file) void changeLogo(file).finally(() => (input.value = ''));
                  }}
                  className="sr-only"
                />
              </label>
              {form.logoUrl && canEditLetterhead ? (
                <WordAction onClick={() => void changeLogo(null)}>Remove logo</WordAction>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-6">
            {canEdit ? (
              <SaveButton settings={settings} />
            ) : canEditLetterhead ? (
              <FilledButton
                busy={saving}
                busyLabel="Saving"
                onClick={() => settings.saveLetterhead()}
              >
                Save letterhead
              </FilledButton>
            ) : null}
            <WordAction onClick={() => window.print()}>Test print</WordAction>
          </div>
        </div>

        <Area tone="side" className="flex-[1_1_320px] print:bg-white">
          <div
            className={cn(
              'mx-auto flex w-full max-w-[360px] flex-col bg-white p-4 text-[11px] leading-snug',
              form.paperSize === 'A5' ? 'aspect-[148/210]' : 'aspect-[210/297]',
            )}
          >
            <div
              id="preview-sheet"
              className="flex flex-1 flex-col justify-between"
              style={{
                marginTop: `${Math.min(form.topMarginMm, 48)}px`,
                marginBottom: `${Math.min(form.bottomMarginMm, 36)}px`,
                marginLeft: `${Math.min(form.leftMarginMm, 24)}px`,
              }}
            >
              <div>
                {form.paperMode === 'blank' && isHospital ? (
                  <div className="mb-2 flex flex-col gap-1">
                    <div className="flex items-stretch">
                      <div
                        className="z-10 flex w-20 shrink-0 flex-col items-center justify-center rounded-lg px-1.5 py-2 text-center"
                        style={{ backgroundColor: palette.primary, color: palette.textOnPrimary }}
                      >
                        {logoSrc ? (
                          <img
                            src={logoSrc}
                            alt="Clinic logo preview"
                            className="mb-0.5 h-6 max-w-[4rem] object-contain"
                          />
                        ) : null}
                        {badgeLines.map((line, i) => (
                          <p key={i} className="text-[7px] font-semibold leading-tight">
                            {line}
                          </p>
                        ))}
                      </div>
                      <div
                        className="-ml-2 flex min-w-0 flex-1 items-center justify-between gap-1.5 rounded-r-lg py-1.5 pl-3.5 pr-2"
                        style={{ backgroundColor: palette.tint }}
                      >
                        <div className="min-w-0">
                          <p className="text-[11px] font-bold text-soma-ink">
                            {form.doctorName || form.clinicName}
                          </p>
                          <p className="text-[7.5px] text-soma-ink">
                            {[
                              form.qualificationsText,
                              form.regNumber ? `Reg. ${form.regNumber}` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                          {form.doctorCredentials.trim() ? (
                            <p className="whitespace-pre-line text-[7px] text-soma-muted">
                              {form.doctorCredentials.trim()}
                            </p>
                          ) : null}
                        </div>
                        {form.showEmblem ? <PreviewEmblem color={palette.emblem} /> : null}
                      </div>
                    </div>
                    {contactItems.length > 0 ? (
                      <div
                        className="flex flex-wrap justify-center gap-x-2 rounded px-2 py-0.5 text-[7.5px] font-semibold"
                        style={{ backgroundColor: palette.primary, color: palette.textOnPrimary }}
                      >
                        {contactItems.map((item, i) => (
                          <span key={i}>{item}</span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : form.paperMode === 'blank' ? (
                  <div
                    className="mb-2 flex items-start gap-2 pb-2"
                    style={{ borderBottom: `${isMinimal ? '1px' : '2px'} solid ${accent}` }}
                  >
                    {logoSrc ? (
                      <img
                        src={logoSrc}
                        alt="Clinic logo preview"
                        className="h-9 max-w-[72px] object-contain"
                      />
                    ) : null}
                    <div className="min-w-0">
                      <p className="font-bold" style={{ color: accent }}>
                        {form.clinicName}
                      </p>
                      <p className="text-[8.5px] tabular-nums text-soma-muted">
                        {[addressLine, contactItems.join(' · ')].filter(Boolean).join(', ')}
                      </p>
                    </div>
                  </div>
                ) : null}

                <div
                  className={cn(
                    'flex items-start justify-between gap-2 py-1',
                    form.paperMode === 'blank' && isHospital ? 'mb-2' : '',
                  )}
                  style={
                    form.paperMode === 'blank' && isHospital
                      ? {
                          borderTop: `1.5px solid ${palette.primary}`,
                          borderBottom: `1.5px solid ${palette.primary}`,
                        }
                      : undefined
                  }
                >
                  <div>
                    <p className="font-semibold">Test Patient, 48 M</p>
                    <p className="text-[8.5px] tabular-nums text-soma-muted">BP 140/90</p>
                  </div>
                  <p className="text-[8.5px] tabular-nums text-soma-muted">19 Dec 2026</p>
                </div>
                <p className="mt-2 font-bold" style={{ color: accent }}>
                  Rx
                </p>
                <p className="mt-1">1. Dolo 650, 1-1-1, after food, 5 days</p>
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex items-end justify-between gap-2">
                  <div className="text-[8px]">
                    {form.showDrugCount ? (
                      <p className="flex items-center gap-1">
                        <span>No. of drugs prescribed</span>
                        <span className="inline-block rounded border border-soma-ink px-1 font-bold">
                          1
                        </span>
                      </p>
                    ) : null}
                    {form.validDays.trim() ? (
                      <p className="text-soma-muted">
                        (Prescription valid for {form.validDays.trim()} days)
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-col items-end gap-0.5">
                    {signature ? (
                      <img
                        src={signature}
                        alt="Doctor signature preview"
                        className="h-8 object-contain"
                      />
                    ) : null}
                    <p className="text-right text-[8.5px] text-soma-muted">
                      {isHospital && form.doctorName ? `(${form.doctorName})` : form.doctorName}
                      {form.regNumber ? ` (${form.regNumber})` : ''}
                    </p>
                  </div>
                </div>
                {form.paperMode === 'blank' && footerLine ? (
                  <p
                    className="pt-1 text-center text-[7.5px] text-soma-ink"
                    style={{ borderTop: `1.5px solid ${accent}` }}
                  >
                    {footerLine}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        </Area>
      </div>
    </section>
  );
}
