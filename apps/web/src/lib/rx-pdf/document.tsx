import {
  Circle,
  Document,
  Image,
  Line,
  Page,
  Path,
  StyleSheet,
  Svg,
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
  formatNotWritten,
  formatPatientDemographics,
  formatRxDate,
  formatVitals,
  labelsForLanguage,
} from './format';
import { resolvePalette, resolveStyle } from './letterhead-theme';
import type { RxPdfInput } from './types';

const PEN = '#1D3FA8';
const INK = '#14171F';
const MUTED = '#565D6B';
const HAIRLINE = '#ECEEF2';
const SURFACE_SUBTLE = '#F1F5FD';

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
    borderColor: PEN,
    borderStyle: 'dashed',
    backgroundColor: SURFACE_SUBTLE,
    padding: 6,
    marginBottom: 10,
  },
  calibrationText: {
    fontSize: 8,
    color: PEN,
  },
  // Classic & minimal header
  clinicBlock: {
    maxWidth: '52%',
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  logo: {
    width: 40,
    height: 32,
    marginRight: 6,
    objectFit: 'contain',
  },
  header: {
    borderBottomWidth: 1.5,
    borderBottomColor: PEN,
    paddingBottom: 8,
    marginBottom: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  clinicName: {
    fontSize: 15,
    fontWeight: 700,
    color: PEN,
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
  // Hospital banner header (T-157)
  hospWrap: {
    marginBottom: 10,
  },
  hospRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  hospBadge: {
    width: 112,
    paddingVertical: 10,
    paddingHorizontal: 9,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: -10,
  },
  hospBadgeLogo: {
    width: 44,
    height: 32,
    objectFit: 'contain',
    marginBottom: 3,
  },
  hospBadgeText: {
    fontSize: 7.5,
    textAlign: 'center',
    lineHeight: 1.3,
    fontWeight: 700,
  },
  hospCenter: {
    flex: 1,
    paddingVertical: 9,
    paddingLeft: 18,
    paddingRight: 10,
    borderTopRightRadius: 12,
    borderBottomRightRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  hospDoctorBlock: {
    flex: 1,
    paddingRight: 8,
  },
  hospDoctorName: {
    fontSize: 13.5,
    fontWeight: 700,
    color: INK,
    marginBottom: 2,
  },
  hospDoctorMeta: {
    fontSize: 8.2,
    color: INK,
    lineHeight: 1.32,
  },
  hospDoctorCreds: {
    fontSize: 7.8,
    color: MUTED,
    lineHeight: 1.3,
    marginTop: 1,
  },
  hospContactBar: {
    marginTop: 5,
    paddingVertical: 3.5,
    paddingHorizontal: 10,
    borderRadius: 6,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 14,
  },
  hospContactText: {
    fontSize: 8,
    fontWeight: 700,
  },
  patientBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    borderBottomWidth: 1,
    borderBottomColor: HAIRLINE,
    paddingVertical: 6,
    marginBottom: 10,
  },
  patientBarHospital: {
    borderTopWidth: 1.5,
    borderBottomWidth: 1.5,
    paddingVertical: 7,
    marginBottom: 10,
  },
  patientName: {
    fontSize: 11,
    fontWeight: 700,
    color: INK,
  },
  patientSub: {
    fontSize: 8.5,
    color: MUTED,
    marginTop: 1,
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
    color: PEN,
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
    paddingTop: 14,
  },
  footerTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    gap: 12,
  },
  footerMetaLeft: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  drugCountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
  },
  drugCountLabel: {
    fontSize: 8.5,
    color: INK,
    marginRight: 6,
  },
  drugCountBox: {
    minWidth: 24,
    paddingVertical: 2,
    paddingHorizontal: 6,
    borderWidth: 1,
    borderColor: INK,
    borderRadius: 3,
    textAlign: 'center',
    fontSize: 9,
    fontWeight: 700,
  },
  validText: {
    fontSize: 8,
    color: MUTED,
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
  footerAddressBar: {
    marginTop: 10,
    borderTopWidth: 1.5,
    paddingTop: 5,
    alignItems: 'center',
  },
  footerAddressText: {
    fontSize: 8,
    color: INK,
    textAlign: 'center',
  },
});

function PdfMedicalEmblem({ color }: { color: string }): ReactElement {
  return (
    <Svg width={34} height={38} viewBox="0 0 36 42">
      <Line x1="18" y1="5" x2="18" y2="39" stroke={color} strokeWidth={2.2} strokeLinecap="round" />
      <Circle cx="18" cy="4" r="2.6" fill={color} />
      <Path
        d="M18 11 C11 7, 5 9, 2 12 C6 15, 11 14, 18 16 C25 14, 30 15, 34 12 C31 9, 25 7, 18 11 Z"
        fill={color}
      />
      <Path
        d="M12 18 C24 18, 24 24, 12 24 C23 24, 23 30, 14 31 C20 31, 21 35, 18 37"
        stroke={color}
        strokeWidth={1.6}
        fill="none"
        strokeLinecap="round"
      />
    </Svg>
  );
}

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
  const lh = input.letterhead;
  const styleKind = resolveStyle(lh?.style);
  const palette = resolvePalette(lh?.accent_color);
  const showEmblem = lh?.show_emblem !== false;
  const showDrugCount =
    lh?.show_drug_count === true || (styleKind === 'hospital' && lh?.show_drug_count !== false);
  const validDays = lh?.valid_days ?? null;

  const location = [input.clinic.address, input.clinic.city, input.clinic.state]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(', ');
  const footerLine = lh?.footer_note?.trim() || (styleKind === 'hospital' ? location : '') || null;
  const contactItems = [input.clinic.phone, lh?.email, lh?.opening_hours].filter((v): v is string =>
    Boolean(v && v.trim()),
  );
  const badgeText =
    lh?.header_badge?.trim() ||
    [input.clinic.name, input.clinic.city]
      .filter((v): v is string => Boolean(v?.trim()))
      .join('\n');
  const demo = formatPatientDemographics(input.patient.ageYears, input.patient.sex, lang);
  const dateText = formatRxDate(input.issuedAt, lang);
  const followUpText = formatFollowUp(input.rx.follow_up, lang);
  const vitalsText = formatVitals(input.patient.vitals, lang);
  const patientHeader = demo ? `${input.patient.fullName} · ${demo}` : input.patient.fullName;
  const isHospital = styleKind === 'hospital';
  const isMinimal = styleKind === 'minimal';
  const accent = isMinimal ? INK : palette.primary;

  return (
    <Document title={`${input.clinic.name} Prescription`} author={input.doctor.name} creator="Soma">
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

        {margins.showClinicHeader && isHospital ? (
          <View style={styles.hospWrap}>
            <View style={styles.hospRow}>
              <View style={[styles.hospBadge, { backgroundColor: palette.primary }]}>
                {input.clinic.logoDataUrl ? (
                  <Image style={styles.hospBadgeLogo} src={input.clinic.logoDataUrl} />
                ) : null}
                <MixedText
                  style={[styles.hospBadgeText, { color: palette.textOnPrimary }]}
                  language={lang}
                  text={badgeText}
                />
              </View>
              <View style={[styles.hospCenter, { backgroundColor: palette.tint }]}>
                <View style={styles.hospDoctorBlock}>
                  <MixedText
                    style={styles.hospDoctorName}
                    language={lang}
                    text={input.doctor.name}
                  />
                  {input.doctor.qualifications?.length || input.doctor.registrationNumber ? (
                    <MixedText
                      style={styles.hospDoctorMeta}
                      language={lang}
                      text={[
                        input.doctor.qualifications?.join(', '),
                        input.doctor.registrationNumber
                          ? `${labels.regNo} ${input.doctor.registrationNumber}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    />
                  ) : null}
                  {lh?.doctor_credentials?.trim() ? (
                    <MixedText
                      style={styles.hospDoctorCreds}
                      language={lang}
                      text={lh.doctor_credentials.trim()}
                    />
                  ) : input.doctor.specialty ? (
                    <MixedText
                      style={styles.hospDoctorCreds}
                      language={lang}
                      text={input.doctor.specialty}
                    />
                  ) : null}
                </View>
                {showEmblem ? <PdfMedicalEmblem color={palette.emblem} /> : null}
              </View>
            </View>
            {contactItems.length > 0 ? (
              <View style={[styles.hospContactBar, { backgroundColor: palette.primary }]}>
                {contactItems.map((item, idx) => (
                  <MixedText
                    key={`${idx}-${item}`}
                    style={[styles.hospContactText, { color: palette.textOnPrimary }]}
                    language={lang}
                    text={item}
                  />
                ))}
              </View>
            ) : null}
          </View>
        ) : margins.showClinicHeader ? (
          <View
            style={[
              styles.header,
              {
                borderBottomColor: accent,
                borderBottomWidth: isMinimal ? 0.75 : 1.5,
              },
            ]}
          >
            <View style={styles.clinicBlock}>
              {input.clinic.logoDataUrl ? (
                <Image style={styles.logo} src={input.clinic.logoDataUrl} />
              ) : null}
              <View style={{ flexShrink: 1 }}>
                <MixedText
                  style={[styles.clinicName, { color: accent }]}
                  language={lang}
                  text={input.clinic.name}
                />
                {location ? (
                  <MixedText style={styles.clinicSub} language={lang} text={location} />
                ) : null}
                {contactItems.length > 0 ? (
                  <MixedText
                    style={styles.clinicSub}
                    language={lang}
                    text={contactItems.join(' · ')}
                  />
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
              {lh?.doctor_credentials?.trim() ? (
                <MixedText
                  style={[styles.clinicSub, { textAlign: 'right' }]}
                  language={lang}
                  text={lh.doctor_credentials.trim()}
                />
              ) : null}
            </View>
          </View>
        ) : null}

        <View
          style={[
            styles.patientBar,
            ...(margins.showClinicHeader && isHospital
              ? [styles.patientBarHospital, { borderColor: palette.primary }]
              : []),
          ]}
        >
          <View style={{ flex: 1, paddingRight: 8 }}>
            <MixedText style={styles.patientName} language={lang} text={patientHeader} />
            {input.patient.patientCode ||
            (margins.showClinicHeader && isHospital && input.patient.phone) ? (
              <Text style={styles.patientSub}>
                {[
                  input.patient.patientCode ? `ID: ${input.patient.patientCode}` : null,
                  margins.showClinicHeader && isHospital && input.patient.phone
                    ? input.patient.phone
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            ) : null}
          </View>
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

        <MixedText
          style={[styles.rxHeading, { color: accent }]}
          language={lang}
          text={labels.rxHeading}
        />

        {input.rx.medications.map((med, idx) => {
          const primaryName = med.brand ?? med.generic_salt ?? '';
          const freqText = formatFrequency(med.frequency, lang);
          const durText = formatDuration(med.duration, lang);
          const instText = formatInstructions(med.instructions, lang);
          const topRight = [med.dose, freqText].filter(Boolean).join(' · ');
          const bottomRight = [instText, durText].filter(Boolean).join(' · ');
          const notWritten = formatNotWritten(med, lang);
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
                {notWritten ? (
                  <MixedText style={styles.medTiming} language={lang} text={notWritten} />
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
          <View style={styles.footerTopRow}>
            <View style={styles.footerMetaLeft}>
              {showDrugCount ? (
                <View style={styles.drugCountRow}>
                  <MixedText
                    style={styles.drugCountLabel}
                    language={lang}
                    text={lang === 'hi' ? 'कुल दवाइयाँ:' : 'No. of drugs prescribed'}
                  />
                  <Text style={styles.drugCountBox}>{input.rx.medications.length}</Text>
                </View>
              ) : null}
              {validDays ? (
                <MixedText
                  style={styles.validText}
                  language={lang}
                  text={
                    lang === 'hi'
                      ? `(यह पर्चा ${validDays} दिनों के लिए मान्य है)`
                      : `(Prescription valid for ${validDays} days)`
                  }
                />
              ) : null}
            </View>
            <View style={styles.signatureBlock}>
              {input.doctor.signatureDataUrl ? (
                <Image src={input.doctor.signatureDataUrl} style={styles.signatureImage} />
              ) : (
                <View style={styles.signatureLine} />
              )}
              <MixedText
                style={styles.signatureName}
                language={lang}
                text={isHospital ? `(${input.doctor.name})` : input.doctor.name}
              />
              {input.doctor.registrationNumber ? (
                <MixedText
                  style={styles.signatureMeta}
                  language={lang}
                  text={`${labels.regNo} ${input.doctor.registrationNumber}`}
                />
              ) : null}
              {input.doctor.council ? (
                <MixedText
                  style={styles.signatureMeta}
                  language={lang}
                  text={input.doctor.council}
                />
              ) : null}
            </View>
          </View>
          {margins.showClinicHeader && footerLine ? (
            <View style={[styles.footerAddressBar, { borderTopColor: accent }]}>
              <MixedText style={styles.footerAddressText} language={lang} text={footerLine} />
            </View>
          ) : null}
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
