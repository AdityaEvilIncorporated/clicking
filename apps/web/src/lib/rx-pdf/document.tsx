import {
  Document,
  Image,
  Page,
  StyleSheet,
  Text,
  View,
  pdf,
  type TextProps,
} from '@react-pdf/renderer';
import type { ReactElement } from 'react';
import { ensurePdfDevanagariFont, splitPdfScriptRuns } from './fonts';
import {
  computePageMarginsPt,
  formatDuration,
  formatFollowUp,
  formatFrequency,
  formatInstructions,
  formatPatientDemographics,
  formatRxDate,
  formatVitals,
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
  clinicBlock: {
    maxWidth: '52%',
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  // Fixed box, so no logo can push the medicines down the page by its own shape.
  logo: {
    width: 40,
    height: 32,
    marginRight: 6,
    objectFit: 'contain',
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

type PdfTextStyle = TextProps['style'];

function MixedText({
  text,
  language,
  style,
}: {
  text: string;
  language: 'en' | 'hi';
  style?: PdfTextStyle;
}): ReactElement {
  const runs = splitPdfScriptRuns(text, language);
  const firstRun = runs[0];
  if (runs.length === 1 && firstRun) {
    return (
      <Text
        style={
          style ? [style, { fontFamily: firstRun.fontFamily }] : { fontFamily: firstRun.fontFamily }
        }
      >
        {firstRun.text}
      </Text>
    );
  }
  return (
    <Text {...(style ? { style } : {})}>
      {runs.map((run, idx) => (
        <Text key={`${idx}-${run.fontFamily}`} style={{ fontFamily: run.fontFamily }}>
          {run.text}
        </Text>
      ))}
    </Text>
  );
}

export function RxPdfDocument({ input }: { input: RxPdfInput }): ReactElement {
  const margins = computePageMarginsPt(input.letterhead);
  const labels = labelsForLanguage(input.language);
  const lang = input.language;

  const location = [input.clinic.address, input.clinic.city, input.clinic.state]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(', ');
  const demo = formatPatientDemographics(input.patient.ageYears, input.patient.sex, lang);
  const dateText = formatRxDate(input.issuedAt, lang);
  const followUpText = formatFollowUp(input.rx.follow_up, lang);
  const vitalsText = formatVitals(input.patient.vitals, lang);
  const patientHeader = demo ? `${input.patient.fullName} · ${demo}` : input.patient.fullName;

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
            <MixedText
              style={styles.calibrationText}
              language={lang}
              text={`${labels.calibrationTitle} · ${margins.paperSize} · ${margins.mode}`}
            />
            <Text style={styles.calibrationText}>
              Top: {margins.topMm} mm | Bottom: {margins.bottomMm} mm | Left: {margins.leftMm} mm
            </Text>
          </View>
        ) : null}

        {margins.showClinicHeader ? (
          <View style={styles.header}>
            <View style={styles.clinicBlock}>
              {input.clinic.logoDataUrl ? (
                <Image style={styles.logo} src={input.clinic.logoDataUrl} />
              ) : null}
              <View style={{ flexShrink: 1 }}>
                <MixedText style={styles.clinicName} language={lang} text={input.clinic.name} />
                {location ? (
                  <MixedText style={styles.clinicSub} language={lang} text={location} />
                ) : null}
                {input.clinic.phone ? (
                  <Text style={styles.clinicSub}>{input.clinic.phone}</Text>
                ) : null}
              </View>
            </View>
            <View style={styles.doctorHeaderRight}>
              <MixedText style={styles.doctorHeaderName} language={lang} text={input.doctor.name} />
              {input.doctor.qualifications?.length ? (
                <MixedText
                  style={styles.clinicSub}
                  language={lang}
                  text={input.doctor.qualifications.join(', ')}
                />
              ) : null}
              {input.doctor.registrationNumber ? (
                <MixedText
                  style={styles.clinicSub}
                  language={lang}
                  text={`${labels.regNo} ${input.doctor.registrationNumber}`}
                />
              ) : null}
            </View>
          </View>
        ) : null}

        <View style={styles.patientBar}>
          <MixedText style={styles.patientName} language={lang} text={patientHeader} />
          {dateText ? (
            <MixedText
              style={styles.metaText}
              language={lang}
              text={`${labels.date}: ${dateText}`}
            />
          ) : null}
        </View>

        {vitalsText ? (
          <View style={styles.clinicalBlock}>
            <MixedText style={styles.clinicalValue} language={lang} text={vitalsText} />
          </View>
        ) : null}

        {input.rx.chief_complaints.length > 0 ? (
          <View style={styles.clinicalBlock}>
            <MixedText style={styles.clinicalLabel} language={lang} text={labels.complaints} />
            <MixedText
              style={styles.clinicalValue}
              language={lang}
              text={input.rx.chief_complaints.map((c) => c.text).join(', ')}
            />
          </View>
        ) : null}

        {input.rx.diagnosis.length > 0 ? (
          <View style={styles.clinicalBlock}>
            <MixedText style={styles.clinicalLabel} language={lang} text={labels.diagnosis} />
            <MixedText
              style={styles.clinicalValue}
              language={lang}
              text={input.rx.diagnosis.map((d) => d.text).join(', ')}
            />
          </View>
        ) : null}

        <MixedText style={styles.rxHeading} language={lang} text={labels.rxHeading} />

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
                <MixedText
                  style={styles.medBrand}
                  language={lang}
                  text={`${idx + 1}. ${primaryName}`}
                />
                {med.brand && med.generic_salt ? (
                  <MixedText style={styles.medSalt} language={lang} text={med.generic_salt} />
                ) : null}
              </View>
              <View style={styles.medRight}>
                {topRight ? (
                  <MixedText style={styles.medSchedule} language={lang} text={topRight} />
                ) : null}
                {bottomRight ? (
                  <MixedText style={styles.medTiming} language={lang} text={bottomRight} />
                ) : null}
              </View>
            </View>
          );
        })}

        {input.rx.investigations.length > 0 || input.rx.advice.length > 0 || followUpText ? (
          <View style={styles.sectionGroup}>
            {input.rx.investigations.length > 0 ? (
              <View style={styles.clinicalBlock}>
                <MixedText style={styles.clinicalLabel} language={lang} text={labels.tests} />
                <MixedText
                  style={styles.clinicalValue}
                  language={lang}
                  text={input.rx.investigations.map((t) => t.name).join(', ')}
                />
              </View>
            ) : null}

            {input.rx.advice.length > 0 ? (
              <View style={styles.clinicalBlock}>
                <MixedText style={styles.clinicalLabel} language={lang} text={labels.advice} />
                <MixedText
                  style={styles.clinicalValue}
                  language={lang}
                  text={input.rx.advice.map((a) => a.text).join('; ')}
                />
              </View>
            ) : null}

            {followUpText ? (
              <View style={styles.clinicalBlock}>
                <MixedText style={styles.clinicalLabel} language={lang} text={labels.followUp} />
                <MixedText style={styles.clinicalValue} language={lang} text={followUpText} />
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
            <MixedText style={styles.signatureName} language={lang} text={input.doctor.name} />
            {input.doctor.registrationNumber ? (
              <MixedText
                style={styles.signatureMeta}
                language={lang}
                text={`${labels.regNo} ${input.doctor.registrationNumber}`}
              />
            ) : null}
            {input.doctor.council ? (
              <MixedText style={styles.signatureMeta} language={lang} text={input.doctor.council} />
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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- @react-pdf/renderer DocumentProps typing
  return pdf(buildRxPdfDocument(input) as any).toBlob();
}
