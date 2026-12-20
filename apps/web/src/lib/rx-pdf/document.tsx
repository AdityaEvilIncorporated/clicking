import { Document, Image, Page, StyleSheet, Text, View } from '@react-pdf/renderer';
import type { ReactElement } from 'react';
import { ensurePdfDevanagariFont, pdfFontForText } from './fonts';
import {
  computePageMarginsPt,
  formatDuration,
  formatFollowUp,
  formatFrequency,
  formatInstructions,
  formatPatientDemographics,
  formatRxDate,
  labelsForLanguage,
} from './format';
import type { RxPdfInput } from './types';

const TEAL = '#0F766E';
const INK = '#0F172A';
const MUTED = '#475569';
const HAIRLINE = '#E2E8F0';
const SURFACE_SUBTLE = '#F8FAFC';

const styles = StyleSheet.create({
  page: {
    backgroundColor: '#FFFFFF',
    color: INK,
    fontFamily: 'Helvetica',
    fontSize: 10,
    lineHeight: 1.45,
    flexDirection: 'column',
  },
  calibrationBar: {
    borderWidth: 1,
    borderColor: TEAL,
    borderStyle: 'dashed',
    backgroundColor: SURFACE_SUBTLE,
    padding: 6,
    marginBottom: 10,
  },
  calibrationText: {
    fontSize: 8,
    color: TEAL,
  },
  header: {
    borderBottomWidth: 1.5,
    borderBottomColor: TEAL,
    paddingBottom: 8,
    marginBottom: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  clinicName: {
    fontSize: 15,
    fontWeight: 700,
    color: TEAL,
    marginBottom: 2,
  },
  clinicSub: {
    fontSize: 8.5,
    color: MUTED,
  },
  doctorHeaderRight: {
    alignItems: 'flex-end',
    maxWidth: '46%',
  },
  doctorHeaderName: {
    fontSize: 11,
    fontWeight: 700,
    color: INK,
  },
  patientBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    borderBottomWidth: 1,
    borderBottomColor: HAIRLINE,
    paddingBottom: 6,
    marginBottom: 10,
  },
  patientName: {
    fontSize: 11,
    fontWeight: 700,
    color: INK,
  },
  metaText: {
    fontSize: 9,
    color: MUTED,
  },
  clinicalBlock: {
    marginBottom: 8,
  },
  clinicalLabel: {
    fontSize: 8.5,
    fontWeight: 700,
    color: MUTED,
    marginBottom: 2,
  },
  clinicalValue: {
    fontSize: 9.5,
    color: INK,
  },
  rxHeading: {
    fontSize: 13,
    fontWeight: 700,
    color: TEAL,
    marginTop: 6,
    marginBottom: 6,
  },
  medRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderBottomWidth: 0.75,
    borderBottomColor: HAIRLINE,
    paddingVertical: 6,
    gap: 10,
  },
  medLeft: {
    width: '52%',
  },
  medBrand: {
    fontSize: 10.5,
    fontWeight: 700,
    color: INK,
  },
  medSalt: {
    fontSize: 8.5,
    color: MUTED,
    marginTop: 1,
  },
  medRight: {
    width: '46%',
    alignItems: 'flex-end',
  },
  medSchedule: {
    fontSize: 9.5,
    color: INK,
    textAlign: 'right',
  },
  medTiming: {
    fontSize: 8.5,
    color: MUTED,
    marginTop: 1,
    textAlign: 'right',
  },
  sectionGroup: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: HAIRLINE,
  },
  footer: {
    marginTop: 'auto',
    paddingTop: 16,
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  signatureBlock: {
    alignItems: 'flex-end',
    minWidth: 140,
  },
  signatureImage: {
    width: 110,
    height: 38,
    objectFit: 'contain',
    marginBottom: 4,
  },
  signatureLine: {
    width: 130,
    borderBottomWidth: 0.75,
    borderBottomColor: HAIRLINE,
    marginBottom: 4,
  },
  signatureName: {
    fontSize: 9.5,
    fontWeight: 700,
    color: INK,
  },
  signatureMeta: {
    fontSize: 8,
    color: MUTED,
  },
});

export function RxPdfDocument({ input }: { input: RxPdfInput }): ReactElement {
  const margins = computePageMarginsPt(input.letterhead);
  const labels = labelsForLanguage(input.language);
  const lang = input.language;

  const txtFont = (text: string) => ({ fontFamily: pdfFontForText(text, lang) });

  const location = [input.clinic.address, input.clinic.city, input.clinic.state]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(', ');
  const demo = formatPatientDemographics(input.patient.ageYears, input.patient.sex, lang);
  const dateText = formatRxDate(input.issuedAt, lang);
  const followUpText = formatFollowUp(input.rx.follow_up, lang);

  return (
    <Document
      title={`${input.clinic.name} Prescription`}
      author={input.doctor.name}
      creator="Clinic OS"
    >
      <Page
        size={margins.paperSize}
        style={[
          styles.page,
          {
            paddingTop: margins.paddingTopPt,
            paddingBottom: margins.paddingBottomPt,
            paddingLeft: margins.paddingLeftPt,
            paddingRight: margins.paddingRightPt,
          },
        ]}
      >
        {input.calibrationTest ? (
          <View style={styles.calibrationBar}>
            <Text style={[styles.calibrationText, txtFont(labels.calibrationTitle)]}>
              {labels.calibrationTitle} · {margins.paperSize} · {margins.mode}
            </Text>
            <Text style={styles.calibrationText}>
              Top: {margins.topMm} mm | Bottom: {margins.bottomMm} mm | Left: {margins.leftMm} mm
            </Text>
          </View>
        ) : null}

        {margins.showClinicHeader ? (
          <View style={styles.header}>
            <View style={{ maxWidth: '52%' }}>
              <Text style={[styles.clinicName, txtFont(input.clinic.name)]}>
                {input.clinic.name}
              </Text>
              {location ? (
                <Text style={[styles.clinicSub, txtFont(location)]}>{location}</Text>
              ) : null}
              {input.clinic.phone ? (
                <Text style={styles.clinicSub}>{input.clinic.phone}</Text>
              ) : null}
            </View>
            <View style={styles.doctorHeaderRight}>
              <Text style={[styles.doctorHeaderName, txtFont(input.doctor.name)]}>
                {input.doctor.name}
              </Text>
              {input.doctor.qualifications?.length ? (
                <Text style={styles.clinicSub}>{input.doctor.qualifications.join(', ')}</Text>
              ) : null}
              {input.doctor.registrationNumber ? (
                <Text style={[styles.clinicSub, txtFont(labels.regNo)]}>
                  {labels.regNo} {input.doctor.registrationNumber}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

        <View style={styles.patientBar}>
          <Text style={[styles.patientName, txtFont(input.patient.fullName)]}>
            {input.patient.fullName}
            {demo ? ` · ${demo}` : ''}
          </Text>
          {dateText ? (
            <Text style={[styles.metaText, txtFont(`${labels.date}: ${dateText}`)]}>
              {labels.date}: {dateText}
            </Text>
          ) : null}
        </View>

        {input.rx.chief_complaints.length > 0 ? (
          <View style={styles.clinicalBlock}>
            <Text style={[styles.clinicalLabel, txtFont(labels.complaints)]}>
              {labels.complaints}
            </Text>
            <Text
              style={[
                styles.clinicalValue,
                txtFont(input.rx.chief_complaints.map((c) => c.text).join(', ')),
              ]}
            >
              {input.rx.chief_complaints.map((c) => c.text).join(', ')}
            </Text>
          </View>
        ) : null}

        {input.rx.diagnosis.length > 0 ? (
          <View style={styles.clinicalBlock}>
            <Text style={[styles.clinicalLabel, txtFont(labels.diagnosis)]}>
              {labels.diagnosis}
            </Text>
            <Text
              style={[
                styles.clinicalValue,
                txtFont(input.rx.diagnosis.map((d) => d.text).join(', ')),
              ]}
            >
              {input.rx.diagnosis.map((d) => d.text).join(', ')}
            </Text>
          </View>
        ) : null}

        <Text style={[styles.rxHeading, txtFont(labels.rxHeading)]}>{labels.rxHeading}</Text>

        {input.rx.medications.map((med, idx) => {
          const primaryName = med.brand ?? med.generic_salt ?? '';
          const freqText = formatFrequency(med.frequency, lang);
          const durText = formatDuration(med.duration, lang);
          const instText = formatInstructions(med.instructions, lang);
          const topRight = [med.dose, freqText].filter(Boolean).join(' · ');
          const bottomRight = [instText, durText].filter(Boolean).join(' · ');
          return (
            <View key={`${idx}-${primaryName}`} style={styles.medRow} wrap={false}>
              <View style={styles.medLeft}>
                <Text style={[styles.medBrand, txtFont(primaryName)]}>
                  {idx + 1}. {primaryName}
                </Text>
                {med.brand && med.generic_salt ? (
                  <Text style={[styles.medSalt, txtFont(med.generic_salt)]}>
                    {med.generic_salt}
                  </Text>
                ) : null}
              </View>
              <View style={styles.medRight}>
                {topRight ? (
                  <Text style={[styles.medSchedule, txtFont(topRight)]}>{topRight}</Text>
                ) : null}
                {bottomRight ? (
                  <Text style={[styles.medTiming, txtFont(bottomRight)]}>{bottomRight}</Text>
                ) : null}
              </View>
            </View>
          );
        })}

        {input.rx.investigations.length > 0 || input.rx.advice.length > 0 || followUpText ? (
          <View style={styles.sectionGroup}>
            {input.rx.investigations.length > 0 ? (
              <View style={styles.clinicalBlock}>
                <Text style={[styles.clinicalLabel, txtFont(labels.tests)]}>{labels.tests}</Text>
                <Text
                  style={[
                    styles.clinicalValue,
                    txtFont(input.rx.investigations.map((t) => t.name).join(', ')),
                  ]}
                >
                  {input.rx.investigations.map((t) => t.name).join(', ')}
                </Text>
              </View>
            ) : null}

            {input.rx.advice.length > 0 ? (
              <View style={styles.clinicalBlock}>
                <Text style={[styles.clinicalLabel, txtFont(labels.advice)]}>{labels.advice}</Text>
                <Text
                  style={[
                    styles.clinicalValue,
                    txtFont(input.rx.advice.map((a) => a.text).join('; ')),
                  ]}
                >
                  {input.rx.advice.map((a) => a.text).join('; ')}
                </Text>
              </View>
            ) : null}

            {followUpText ? (
              <View style={styles.clinicalBlock}>
                <Text style={[styles.clinicalLabel, txtFont(labels.followUp)]}>
                  {labels.followUp}
                </Text>
                <Text style={[styles.clinicalValue, txtFont(followUpText)]}>{followUpText}</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <View style={styles.footer} wrap={false}>
          <View style={styles.signatureBlock}>
            {input.doctor.signatureDataUrl ? (
              <Image src={input.doctor.signatureDataUrl} style={styles.signatureImage} />
            ) : (
              <View style={styles.signatureLine} />
            )}
            <Text style={[styles.signatureName, txtFont(input.doctor.name)]}>
              {input.doctor.name}
            </Text>
            {input.doctor.registrationNumber ? (
              <Text style={[styles.signatureMeta, txtFont(labels.regNo)]}>
                {labels.regNo} {input.doctor.registrationNumber}
              </Text>
            ) : null}
            {input.doctor.council ? (
              <Text style={[styles.signatureMeta, txtFont(input.doctor.council)]}>
                {input.doctor.council}
              </Text>
            ) : null}
          </View>
        </View>
      </Page>
    </Document>
  );
}

/** Builds the `@react-pdf/renderer` document element for an Rx. */
export function buildRxPdfDocument(input: RxPdfInput): ReactElement {
  return <RxPdfDocument input={input} />;
}

/**
 * Generates an A4/A5 prescription PDF entirely in the browser (AGENTS A1.4: zero server CPU).
 * Lazily loads Noto Sans Devanagari ONLY when `language === 'hi'`.
 */
export async function generateRxPdfBlob(input: RxPdfInput): Promise<Blob> {
  if (input.language === 'hi') {
    await ensurePdfDevanagariFont();
  }
  const { pdf } = await import('@react-pdf/renderer');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- @react-pdf/renderer DocumentProps typing
  return pdf(buildRxPdfDocument(input) as any).toBlob();
}

/** Converts a PDF Blob into a raw base64 string for `POST /api/rx/:prescriptionId/share`. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** 1-click browser print helper using a hidden same-origin iframe (cleans up object URL after). */
export function printRxPdf(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.visibility = 'hidden';
  iframe.src = url;

  const cleanup = () => {
    window.setTimeout(() => {
      iframe.remove();
      URL.revokeObjectURL(url);
    }, 60_000);
  };

  iframe.addEventListener('load', () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      cleanup();
    }
  });

  document.body.appendChild(iframe);
}
