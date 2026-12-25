import { DockSlot } from '@clinic-os/dock-sdk/react';
import type { RxApprover, RxDraft } from '@clinic-os/schemas';
import { PAGE_ROWS, Tabs, useShowMore, WordAction } from '@clinic-os/ui';
import { useId, useState } from 'react';
import { formatDateIst } from '../../consult/format';
import { medicineName } from '../../consult/medicines';
import { describeOverride, type PreviewLanguage } from '../../consult/rx-text';
import {
  formatDurationLong,
  type ConsultHistoryItemDto,
  type ConsultWorkspaceDto,
} from '../../lib/consult-api';
import { RxPaper } from './RxPaper';

export interface RxPaneProps {
  workspace: ConsultWorkspaceDto;
  rx: RxDraft;
  lang: PreviewLanguage;
  /** Whether `rx` is the approved prescription, unchanged. */
  approved: boolean;
  approver?: RxApprover | null | undefined;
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
                workspace={workspace}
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
                <HistoryList history={history} onRepeat={onRepeat} busy={busy} />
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
  onRepeat,
  busy,
}: {
  history: ConsultHistoryItemDto[];
  onRepeat: (past: RxDraft) => void;
  busy: boolean;
}) {
  const { shown, hasMore, showMore } = useShowMore(history);
  if (history.length === 0) return <p>No earlier approved prescriptions for this patient.</p>;
  return (
    <>
      <ul>
        {shown.map((item) => {
          const dx = item.structured_rx.diagnosis.map((d) => d.text).join(', ');
          const when = item.approved_at ? formatDateIst(item.approved_at, 'en') : '';
          return (
            <li key={item.id} className="border-b border-soma-band py-3">
              <div className="flex flex-wrap items-center gap-x-4">
                <span className="min-w-0 font-bold">{dx || 'Prescription'}</span>
                <span className="tabular-nums text-soma-muted">
                  {`${when} v${item.version}`.trim()}
                </span>
                <WordAction
                  className="ml-auto"
                  disabled={busy}
                  onClick={() => onRepeat(item.structured_rx)}
                >
                  Repeat Rx
                </WordAction>
              </div>
              <ol>
                {item.structured_rx.medications.map((m, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-x-4">
                    <span className="min-w-0">{`${i + 1}. ${medicineName(m)}`}</span>
                    <span className="tabular-nums text-soma-muted">
                      {[m.dose, m.frequency, formatDurationLong(m.duration)]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </li>
                ))}
              </ol>
              {(item.safety_overrides ?? []).map((o, i) => (
                <p key={i} data-rx-override={o.code} className="text-soma-muted">
                  {describeOverride(o, item.structured_rx)}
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
