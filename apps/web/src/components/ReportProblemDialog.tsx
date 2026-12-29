import {
  Choice,
  Dialog,
  Field,
  FilledButton,
  MessageLine,
  SelectField,
  SkeletonRows,
  WordAction,
} from '@clinic-os/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { clearLastApiError, getLastApiError } from '../lib/error-context';

export type ReportCategory =
  'bug' | 'billing_print' | 'scribe' | 'appointments' | 'lab' | 'reception' | 'other';

export type ReportUrgency = 'normal' | 'urgent';

interface MyReportItem {
  id: string;
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  urgency: ReportUrgency;
  error_ref: string | null;
  category: string;
  page_path: string | null;
  subject: string;
  admin_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReportProblemDialogProps {
  open: boolean;
  pagePath: string;
  initialRef?: string | null;
  initialSummary?: string | null;
  onClose: () => void;
}

const CATEGORY_OPTIONS: ReadonlyArray<{ value: ReportCategory; label: string }> = [
  { value: 'bug', label: 'Bug or error' },
  { value: 'reception', label: 'Front desk or queue' },
  { value: 'billing_print', label: 'Billing or printing' },
  { value: 'scribe', label: 'Voice scribe' },
  { value: 'appointments', label: 'Appointments' },
  { value: 'lab', label: 'Lab' },
  { value: 'other', label: 'Something else' },
];

const QUICK_ISSUES: ReadonlyArray<{ label: string; category: ReportCategory; summary: string }> = [
  { label: 'Print failed', category: 'billing_print', summary: 'Print did not open' },
  { label: 'Scribe slow', category: 'scribe', summary: 'Voice scribe took too long' },
  { label: 'Queue stuck', category: 'reception', summary: 'Queue did not update' },
  { label: 'Lab upload failed', category: 'lab', summary: 'Lab report upload failed' },
  {
    label: 'Booking not showing',
    category: 'appointments',
    summary: 'Appointment booking not showing',
  },
];

const STATUS_LABELS: Record<MyReportItem['status'], string> = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

function defaultCategoryForPath(path: string): ReportCategory {
  if (path.startsWith('/billing') || path.startsWith('/fee-tally')) return 'billing_print';
  if (path.startsWith('/appointments')) return 'appointments';
  if (path.startsWith('/lab-lite')) return 'lab';
  if (
    path.startsWith('/ambient-scribe') ||
    path.startsWith('/quick-dictate') ||
    path.startsWith('/consult')
  ) {
    return 'scribe';
  }
  if (
    path.startsWith('/reception') ||
    path.startsWith('/qr-checkin') ||
    path.startsWith('/tv-board')
  ) {
    return 'reception';
  }
  return 'bug';
}

function formatIst(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  }).format(dt);
}

export function ReportProblemDialog({
  open,
  pagePath,
  initialRef,
  initialSummary,
  onClose,
}: ReportProblemDialogProps) {
  const cleanPath = pagePath.split(/[?#]/, 1)[0] || '/';
  const [tab, setTab] = useState<'new' | 'mine'>('new');
  const [category, setCategory] = useState<ReportCategory>(() => defaultCategoryForPath(cleanPath));
  const [urgency, setUrgency] = useState<ReportUrgency>('normal');
  const [errorRef, setErrorRef] = useState<string>('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refId, setRefId] = useState<string | null>(null);
  const [myReports, setMyReports] = useState<MyReportItem[] | null>(null);
  const [loadingMine, setLoadingMine] = useState(false);
  const [mineError, setMineError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const recent = getLastApiError();
    setTab('new');
    setCategory(defaultCategoryForPath(cleanPath));
    setUrgency('normal');
    setErrorRef(initialRef?.trim() || recent?.supportRef || '');
    setSubject(initialSummary?.trim() || '');
    setMessage('');
    setError(null);
    setRefId(null);
  }, [open, cleanPath, initialRef, initialSummary]);

  const loadMyReports = async () => {
    setLoadingMine(true);
    setMineError(null);
    try {
      const res = await fetch('/api/support/my-reports', { credentials: 'include' });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        items?: MyReportItem[];
        error?: string;
      };
      if (!res.ok || !body.ok) {
        setMineError(body.error ?? 'Could not load your reports.');
        return;
      }
      setMyReports(body.items ?? []);
    } catch {
      setMineError('Network error. Please try again.');
    } finally {
      setLoadingMine(false);
    }
  };

  useEffect(() => {
    if (open && tab === 'mine') void loadMyReports();
  }, [open, tab]);

  const resetNew = () => {
    setCategory(defaultCategoryForPath(cleanPath));
    setUrgency('normal');
    setErrorRef('');
    setSubject('');
    setMessage('');
    setError(null);
    setRefId(null);
  };

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!subject.trim()) {
      setError('Enter a short summary.');
      return;
    }
    if (!message.trim()) {
      setError('Describe what happened.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, string> = {
        category,
        urgency,
        subject: subject.trim(),
        message: message.trim(),
        page_path: cleanPath,
      };
      if (errorRef.trim()) payload.error_ref = errorRef.trim().slice(0, 40);
      const res = await fetch('/api/support/reports', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        id?: string;
        error?: string;
      };
      if (!res.ok || !body.ok) {
        setError(body.error ?? 'Could not send report. Please try again.');
        return;
      }
      clearLastApiError();
      setRefId(body.id ? body.id.slice(0, 8) : 'sent');
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      title="Report a problem"
      onClose={handleClose}
      actions={
        tab === 'mine' ? (
          <>
            <WordAction onClick={() => setTab('new')}>New report</WordAction>
            <FilledButton onClick={handleClose}>Close</FilledButton>
          </>
        ) : refId ? (
          <>
            <WordAction onClick={resetNew}>Report another</WordAction>
            <WordAction onClick={() => setTab('mine')}>My reports</WordAction>
            <FilledButton onClick={handleClose}>Close</FilledButton>
          </>
        ) : (
          <>
            <WordAction disabled={busy} onClick={handleClose}>
              Cancel
            </WordAction>
            <FilledButton type="submit" form="report-problem-form" busy={busy} busyLabel="Sending…">
              Send report
            </FilledButton>
          </>
        )
      }
    >
      <div className="mb-3 flex flex-wrap gap-4 border-b border-soma-row pb-2">
        <WordAction
          onClick={() => setTab('new')}
          className={
            tab === 'new'
              ? 'font-bold text-soma-pen underline underline-offset-[4px]'
              : 'font-normal text-soma-muted'
          }
        >
          New report
        </WordAction>
        <WordAction
          onClick={() => setTab('mine')}
          className={
            tab === 'mine'
              ? 'font-bold text-soma-pen underline underline-offset-[4px]'
              : 'font-normal text-soma-muted'
          }
        >
          My reports
        </WordAction>
      </div>

      {tab === 'mine' ? (
        <div className="flex flex-col gap-3">
          {loadingMine ? (
            <SkeletonRows rows={3} label="Loading your reports" />
          ) : mineError ? (
            <MessageLine tone="danger" lead={mineError} />
          ) : !myReports || myReports.length === 0 ? (
            <p className="text-soma-muted">You have not sent any reports yet.</p>
          ) : (
            <ul className="flex max-h-80 flex-col divide-y divide-soma-row overflow-y-auto">
              {myReports.map((item) => (
                <li key={item.id} className="flex flex-col gap-1 py-2.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-semibold text-soma-ink">{item.subject}</span>
                    <span className="text-soma-sm text-soma-muted tabular-nums">
                      {STATUS_LABELS[item.status]} · {formatIst(item.created_at)} IST
                    </span>
                  </div>
                  <p className="text-soma-sm text-soma-muted">
                    {item.urgency === 'urgent' ? 'Urgent · ' : ''}
                    {item.error_ref ? `Ref ${item.error_ref} · ` : ''}
                    {item.page_path ?? '/'}
                  </p>
                  {item.admin_note && (
                    <p className="text-soma-sm text-soma-ink">Note: {item.admin_note}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : refId ? (
        <MessageLine tone="info" lead="Report sent.">
          {refId !== 'sent'
            ? `Reference: ${refId}. Our team will review it in the admin console.`
            : 'Our team will review it in the admin console.'}
        </MessageLine>
      ) : (
        <form
          id="report-problem-form"
          onSubmit={(e) => void handleSubmit(e)}
          className="flex flex-col gap-3"
        >
          <MessageLine tone="warn" lead="No patient details.">
            Do not include patient names, phone numbers, or medical details.
          </MessageLine>
          <div className="flex flex-col gap-1">
            <span className="text-soma-sm text-soma-muted">Quick issue</span>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {QUICK_ISSUES.map((issue) => (
                <WordAction
                  key={issue.label}
                  className="min-h-[32px] text-soma-sm font-normal text-soma-pen underline underline-offset-[3px]"
                  onClick={() => {
                    setCategory(issue.category);
                    setSubject(issue.summary);
                    setError(null);
                  }}
                >
                  {issue.label}
                </WordAction>
              ))}
            </div>
          </div>
          <SelectField
            label="Area"
            value={category}
            onChange={(e) => setCategory(e.target.value as ReportCategory)}
          >
            {CATEGORY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </SelectField>
          <Choice
            label="Urgency"
            value={urgency}
            onChange={setUrgency}
            options={[
              { value: 'normal', label: 'Normal' },
              { value: 'urgent', label: 'Urgent — blocking patients' },
            ]}
          />
          <Field
            label="Short summary"
            required
            maxLength={160}
            value={subject}
            onChange={(e) => {
              setSubject(e.target.value);
              setError(null);
            }}
            placeholder="e.g. Print button did not open bill"
          />
          <div className="min-w-0 font-soma">
            <label htmlFor="report-problem-message" className="block text-soma-sm text-soma-muted">
              What happened
            </label>
            <textarea
              id="report-problem-message"
              required
              rows={4}
              maxLength={2000}
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                setError(null);
              }}
              placeholder="Steps to reproduce or what looked wrong."
              className="w-full rounded-none border-0 border-b border-soma-field bg-transparent py-2 font-soma text-soma-lg text-soma-ink placeholder:text-soma-muted focus:border-soma-pen focus:outline-none focus:shadow-[0_2px_0_#1D3FA8]"
            />
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-soma-sm text-soma-muted tabular-nums">
            <span>Page: {cleanPath}</span>
            {errorRef && <span>Error ref: {errorRef}</span>}
          </div>
          {error && <MessageLine tone="danger" lead={error} />}
        </form>
      )}
    </Dialog>
  );
}
