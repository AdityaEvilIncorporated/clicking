import { DockSlot } from '@clinic-os/dock-sdk/react';
import type { ApprovableRx, RxApprover, RxDraft } from '@clinic-os/schemas';
import { PAGE_ROWS, Tabs, useShowMore, WordAction } from '@clinic-os/ui';
import { useId, useState } from 'react';
import { formatDateIst, formatFollowUpInput } from '../../consult/format';
import { medicineName } from '../../consult/medicines';
import { describeOverride, type PreviewLanguage } from '../../consult/rx-text';
import { fetchRxApprover } from '../../lib/clinic-api';
import {
  formatDurationLong,
  type ConsultHistoryItemDto,
  type ConsultLetterheadDto,
  type ConsultWorkspaceDto,
} from '../../lib/consult-api';
import { generateRxPdfBlob } from '../../lib/rx-pdf/browser';
import { rxPdfInput } from '../../lib/rx-pdf/from-consult';
import { openPastRxPdf } from '../../lib/rx-pdf/open-past-rx';
import { RxPaper } from './RxPaper';

export interface RxPaneProps {
  workspace: ConsultWorkspaceDto;
  rx: RxDraft;
  lang: PreviewLanguage;
  /** Whether `rx` is the approved prescription, unchanged. */
  approved: boolean;
  approver?: RxApprover | null | undefined;
  /** What `rx` prints on: its approver's own, or for a draft that of whoever will approve it. */
  letterhead: ConsultLetterheadDto;
  onLang: (lang: PreviewLanguage) => void;
  onRepeat: (past: RxDraft) => void;
  /** While the microphone is on or its text is being written, the draft must not change. */
  busy: boolean;
}

type TabId = 'rx' | 'history' | 'said';

/** Right side: the live prescription, earlier ones, and the words the AI took each line from. */
export function RxPane({
  workspace,
  rx,
  lang,
  approved,
  approver,
  letterhead,
  onLang,
  onRepeat,
  busy,
}: RxPaneProps) {
  const [tab, setTab] = useState<TabId>('rx');
  const { history } = workspace;
  return (
    <aside
      aria-label="Live prescription preview"
      className="relative min-w-0 bg-soma-wash px-6 py-3"
    >
      {tab === 'rx' && <LanguagePick lang={lang} onLang={onLang} />}
      <Tabs<TabId>
        label="Right pane view"
        value={tab}
        onChange={setTab}
        tabs={[
          {
            id: 'rx',
            label: 'Prescription',
            content: (
              <RxPaper
                workspace={{ ...workspace, clinic: { ...workspace.clinic, letterhead } }}
                rx={rx}
                lang={lang}
                approved={approved}
                approver={approver}
              />
            ),
          },
          {
            id: 'history',
            label: history.length > 0 ? `History (${history.length})` : 'History',
            content: (
              <>
                <DockSlot
                  key={workspace.patient.id}
                  name="consult.history"
                  props={{ patientId: workspace.patient.id }}
                />
                <HistoryList
                  history={history}
                  workspace={workspace}
                  lang={lang}
                  onRepeat={onRepeat}
                  busy={busy}
                />
              </>
            ),
          },
          { id: 'said', label: 'What was said', content: <SaidList rx={rx} /> },
        ]}
        className="[&_[role=tablist]]:print:hidden"
      />
    </aside>
  );
}

function LanguagePick({ lang, onLang }: Pick<RxPaneProps, 'lang' | 'onLang'>) {
  const id = useId();
  return (
    <div className="flex items-center justify-end gap-2 sm:absolute sm:right-6 sm:top-4 print:hidden">
      <label htmlFor={id} className="text-soma-sm text-soma-muted sm:sr-only">
        Prints in
      </label>
      <select
        id={id}
        aria-label="Prescription language"
        value={lang}
        onChange={(e) => onLang(e.target.value === 'hi' ? 'hi' : 'en')}
        className="min-h-[44px] rounded-none border-0 border-b border-soma-field bg-transparent py-0 pl-0 font-semibold focus:border-soma-pen focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-soma-pen md:min-h-[40px]"
      >
        <option value="en">English</option>
        <option value="hi">Hindi</option>
      </select>
    </div>
  );
}

function HistoryList({
  history,
  workspace,
  lang,
  onRepeat,
  busy,
}: {
  history: ConsultHistoryItemDto[];
  workspace: ConsultWorkspaceDto;
  lang: PreviewLanguage;
  onRepeat: (past: RxDraft) => void;
  busy: boolean;
}) {
  const { shown, hasMore, showMore } = useShowMore(history);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const openPdf = async (item: ConsultHistoryItemDto) => {
    setOpeningId(item.id);
    setPdfError(null);
    try {
      await openPastRxPdf({
        prescriptionId: item.id,
        version: item.version,
        fallback: async () => {
          const approver = item.approver ?? (await fetchRxApprover(item.id));
          return generateRxPdfBlob(
            await rxPdfInput({
              prescription: {
                version: item.version,
                approved_at: item.approved_at,
                structured_rx: item.structured_rx as ApprovableRx,
                approver,
              },
              patient: workspace.patient,
              clinic: {
                ...workspace.clinic,
                letterhead: item.letterhead ?? workspace.clinic.letterhead,
              },
              vitals: {},
              language: lang,
            }),
          );
        },
      });
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'Could not open this prescription PDF.');
    } finally {
      setOpeningId(null);
    }
  };

  if (history.length === 0) return <p>No earlier approved prescriptions for this patient.</p>;
  return (
    <>
      {pdfError && (
        <p role="alert" className="pb-2 font-semibold text-soma-red">
          {pdfError}
        </p>
      )}
      <ul>
        {shown.map((item) => {
          const rx = item.structured_rx;
          const dx = rx.diagnosis.map((d) => d.text).join(', ');
          const firstComplaint = rx.chief_complaints[0]?.text ?? '';
          const complaints = rx.chief_complaints.map((c) => c.text).join(', ');
          const tests = rx.investigations.map((i) => i.name).join(', ');
          const advice = rx.advice.map((a) => a.text).join(', ');
          const followUp = formatFollowUpInput(rx.follow_up);
          const when = item.approved_at ? formatDateIst(item.approved_at, 'en') : '';
          const meta = [when, `v${item.version}`, item.approver?.name].filter(Boolean).join(' · ');
          return (
            <li key={item.id} className="border-b border-soma-band py-3">
              <div className="flex flex-wrap items-center gap-x-4">
                <span className="min-w-0 font-bold">{dx || firstComplaint || 'Prescription'}</span>
                <span className="tabular-nums text-soma-muted">{meta}</span>
                <div className="ml-auto flex flex-wrap items-center gap-x-4">
                  <WordAction
                    busy={openingId === item.id}
                    busyLabel="Opening"
                    disabled={openingId !== null && openingId !== item.id}
                    onClick={() => void openPdf(item)}
                  >
                    Open PDF
                  </WordAction>
                  <WordAction disabled={busy} onClick={() => onRepeat(rx)}>
                    Repeat Rx
                  </WordAction>
                </div>
              </div>
              {complaints && <p className="text-soma-muted">{`C/o: ${complaints}`}</p>}
              <ol>
                {rx.medications.map((m, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-x-4">
                    <span className="min-w-0">{`${i + 1}. ${medicineName(m)}`}</span>
                    <span className="tabular-nums text-soma-muted">
                      {[m.dose, m.frequency, formatDurationLong(m.duration), m.instructions]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </li>
                ))}
              </ol>
              {tests && <p className="text-soma-muted">{`Tests: ${tests}`}</p>}
              {advice && <p className="text-soma-muted">{`Advice: ${advice}`}</p>}
              {followUp && <p className="text-soma-muted">{`Follow-up: ${followUp}`}</p>}
              {(item.safety_overrides ?? []).map((o, i) => (
                <p key={i} data-rx-override={o.code} className="text-soma-muted">
                  {describeOverride(o, rx)}
                </p>
              ))}
            </li>
          );
        })}
      </ul>
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </>
  );
}

/** The exact words behind each line. Lines typed by hand have none and are not listed. */
function SaidList({ rx }: { rx: RxDraft }) {
  const lines = [
    ...rx.chief_complaints.map((c) => ({ what: c.text, quote: c.source_quote })),
    ...rx.diagnosis.map((d) => ({ what: d.text, quote: d.source_quote })),
    ...rx.medications.map((m) => ({ what: medicineName(m), quote: m.source_quote })),
    ...rx.investigations.map((i) => ({ what: i.name, quote: i.source_quote })),
    ...rx.advice.map((a) => ({ what: a.text, quote: a.source_quote })),
    ...(rx.follow_up ? [{ what: 'Follow-up', quote: rx.follow_up.source_quote }] : []),
  ].filter((l) => l.quote);
  if (lines.length === 0) {
    return <p>After a recording, the words behind each line of the prescription appear here.</p>;
  }
  return (
    <ul>
      {lines.map((l, i) => (
        <li key={i} className="border-b border-soma-band py-2">
          <p className="font-bold">{l.what}</p>
          <p>{`“${l.quote}”`}</p>
        </li>
      ))}
    </ul>
  );
}
