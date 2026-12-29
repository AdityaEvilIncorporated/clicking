import { Dialog, Field, FilledButton, MessageLine, SelectField, WordAction } from '@clinic-os/ui';
import { useState, type FormEvent } from 'react';

export type ReportCategory = 'bug' | 'billing_print' | 'scribe' | 'appointments' | 'lab' | 'other';

export interface ReportProblemDialogProps {
  open: boolean;
  pagePath: string;
  onClose: () => void;
}

const CATEGORY_OPTIONS: ReadonlyArray<{ value: ReportCategory; label: string }> = [
  { value: 'bug', label: 'Bug or error' },
  { value: 'billing_print', label: 'Billing or printing' },
  { value: 'scribe', label: 'Voice scribe' },
  { value: 'appointments', label: 'Appointments' },
  { value: 'lab', label: 'Lab' },
  { value: 'other', label: 'Something else' },
];

export function ReportProblemDialog({ open, pagePath, onClose }: ReportProblemDialogProps) {
  const [category, setCategory] = useState<ReportCategory>('bug');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refId, setRefId] = useState<string | null>(null);

  const cleanPath = pagePath.split(/[?#]/, 1)[0] || '/';

  const reset = () => {
    setCategory('bug');
    setSubject('');
    setMessage('');
    setError(null);
    setRefId(null);
  };

  const handleClose = () => {
    if (busy) return;
    reset();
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
      const res = await fetch('/api/support/reports', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          category,
          subject: subject.trim(),
          message: message.trim(),
          page_path: cleanPath,
        }),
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
        refId ? (
          <>
            <WordAction onClick={reset}>Report another</WordAction>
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
      {refId ? (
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
          <p className="text-soma-sm text-soma-muted tabular-nums">Page: {cleanPath}</p>
          {error && <MessageLine tone="danger" lead={error} />}
        </form>
      )}
    </Dialog>
  );
}
