// The PDF of a bill from AnAtom (T-183), made in the browser like the prescriptions. Loaded only
// when somebody downloads one.
import type { BillText } from '@clinic-os/station/bills';
import { Document, Page, StyleSheet, Text, View, pdf, type TextProps } from '@react-pdf/renderer';
import { ensurePdfDevanagariFont, splitPdfScriptRuns } from './rx-pdf/fonts';

const s = StyleSheet.create({
  page: {
    padding: 48,
    fontFamily: 'Helvetica',
    fontSize: 10.5,
    lineHeight: 1.5,
    color: '#14171F',
  },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  top: { borderBottomWidth: 2, borderBottomColor: '#1D3FA8', paddingBottom: 12, marginBottom: 24 },
  title: { fontSize: 22, lineHeight: 1.2, fontWeight: 600 },
  right: { textAlign: 'right' },
  bold: { fontWeight: 600 },
  blue: { color: '#1D3FA8' },
  red: { color: '#B3261E' },
  muted: { color: '#565D6B' },
  party: { width: '47%' },
  table: { marginTop: 28 },
  line: { borderTopWidth: 1, borderTopColor: '#ECEEF2', paddingVertical: 8 },
  item: { width: '72%' },
  notes: { marginTop: 32 },
});

/** The rupee sign and Hindi names are not in the PDF's own letters, so they bring their own. */
function T({ children, ...props }: Omit<TextProps, 'children'> & { children: string }) {
  return (
    <Text {...props}>
      {splitPdfScriptRuns(children, 'hi').map((run, i) => (
        <Text key={i} style={{ fontFamily: run.fontFamily }}>
          {run.text}
        </Text>
      ))}
    </Text>
  );
}

function Party({ name, lines }: { name: string; lines: string[] }) {
  return (
    <View style={s.party}>
      <T style={s.muted}>{name}</T>
      {lines.map((line, i) => (
        <T key={i} style={i === 0 ? s.bold : {}}>
          {line}
        </T>
      ))}
    </View>
  );
}

export async function billPdf(t: BillText): Promise<Blob> {
  await ensurePdfDevanagariFont();
  return pdf(
    <Document title={`${t.title} ${t.number}`} author={t.from[0] ?? ''}>
      <Page size="A4" style={s.page}>
        <View style={[s.row, s.top]}>
          <View>
            <T style={s.title}>{t.title}</T>
            <T>{t.number}</T>
          </View>
          <View style={s.right}>
            <T style={[s.bold, t.cancelled ? s.red : s.blue]}>{t.status}</T>
            <T>{t.issued}</T>
          </View>
        </View>
        <View style={s.row}>
          <Party name="From" lines={t.from} />
          <Party name="To" lines={t.to} />
        </View>
        <View style={s.table}>
          <View style={[s.row, s.line]}>
            <T style={s.item}>{t.item}</T>
            <T>{t.amount}</T>
          </View>
          <View style={[s.row, s.line]}>
            <T style={s.bold}>Total paid</T>
            <T style={s.bold}>{t.total}</T>
          </View>
          {t.paid.map(([name, value]) => (
            <View key={name} style={[s.row, s.line]}>
              <T style={s.muted}>{name}</T>
              <T>{value}</T>
            </View>
          ))}
        </View>
        <View style={s.notes}>
          {t.notes.map((note) => (
            <T key={note} style={s.muted}>
              {note}
            </T>
          ))}
        </View>
      </Page>
    </Document>,
  ).toBlob();
}
