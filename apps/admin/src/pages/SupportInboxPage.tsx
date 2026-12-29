import { useEffect, useState } from 'react';
import {
  Choice,
  cn,
  Field,
  FilledButton,
  LongList,
  SelectField,
  SkeletonRows,
} from '@clinic-os/ui';
import { Problem, Saved } from '../components/bits';
import { SomaPage } from '../components/SomaPage';
import {
  listAdminSupport,
  updateAdminSupport,
  type AdminSupportCounts,
  type AdminSupportSubmission,
  type SupportKind,
  type SupportStatus,
} from '../lib/admin-api';

export interface SupportInboxPageProps {
  initialItems?: AdminSupportSubmission[];
  initialCounts?: AdminSupportCounts;
}

type KindFilter = 'all' | SupportKind;
type StatusFilter = 'active' | 'resolved' | 'all';
type UrgencyFilter = 'all' | 'urgent';

const CATEGORY_LABELS: Record<string, string> = {
  demo: 'Demo request',
  pricing: 'Pricing enquiry',
  general: 'General question',
  bug: 'Bug or error',
  billing_print: 'Billing or printing',
  scribe: 'Voice scribe',
  appointments: 'Appointments',
  lab: 'Lab',
  reception: 'Front desk or queue',
  other: 'Other',
};

const STATUS_LABELS: Record<SupportStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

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

export function SupportInboxPage({ initialItems, initialCounts }: SupportInboxPageProps) {
  const [items, setItems] = useState<AdminSupportSubmission[]>(initialItems ?? []);
  const [counts, setCounts] = useState<AdminSupportCounts>(
    initialCounts ?? { open_total: 0, open_contact: 0, open_problem: 0, open_urgent: 0 },
  );
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [urgencyFilter, setUrgencyFilter] = useState<UrgencyFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(initialItems?.[0]?.id ?? null);
  const [loading, setLoading] = useState(!initialItems);
  const [saving, setSaving] = useState(false);
  const [draftStatus, setDraftStatus] = useState<SupportStatus>('open');
  const [draftNote, setDraftNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const res = await listAdminSupport({ kind: 'all', status: 'all' });
      setItems(res.items);
      setCounts(res.counts);
      if (!selectedId && res.items.length > 0) {
        setSelectedId(res.items[0]?.id ?? null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load support inbox');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!initialItems) void refresh();
  }, [initialItems]);

  const visible = items.filter((item) => {
    if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
    if (urgencyFilter === 'urgent' && item.urgency !== 'urgent') return false;
    if (statusFilter === 'active') return item.status === 'open' || item.status === 'in_progress';
    if (statusFilter === 'resolved') return item.status === 'resolved' || item.status === 'closed';
    return true;
  });
  const selected = visible.find((i) => i.id === selectedId) ?? visible[0] ?? null;

  useEffect(() => {
    if (!selected) return;
    setDraftStatus(selected.status);
    setDraftNote(selected.admin_note ?? '');
  }, [selected?.id, selected?.status, selected?.admin_note]);

  async function handleSave() {
    if (!selected) return;
    setSaving(true);
    setError(null);
    try {
      const res = await updateAdminSupport(selected.id, {
        status: draftStatus,
        admin_note: draftNote.trim() || null,
      });
      setItems((prev) => prev.map((it) => (it.id === res.item.id ? res.item : it)));
      setToast('Saved');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update item');
    } finally {
      setSaving(false);
    }
  }

  return (
    <SomaPage title="Support & enquiries">
      <Saved text={toast} onClose={() => setToast(null)} />
      <Problem text={error} onRetry={() => void refresh()} />

      <div className="flex flex-wrap gap-6">
        <Choice
          label="Type"
          value={kindFilter}
          onChange={setKindFilter}
          options={[
            { value: 'all', label: `All (${counts.open_total} open)` },
            { value: 'contact', label: `Contact enquiries (${counts.open_contact})` },
            { value: 'problem', label: `Problem reports (${counts.open_problem})` },
          ]}
        />
        <Choice
          label="Status"
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'active', label: 'Open' },
            { value: 'resolved', label: 'Resolved' },
            { value: 'all', label: 'All' },
          ]}
        />
        <Choice
          label="Urgency"
          value={urgencyFilter}
          onChange={setUrgencyFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'urgent', label: `Urgent (${counts.open_urgent})` },
          ]}
        />
      </div>

      {loading ? (
        <SkeletonRows label="Loading enquiries and reports" rows={5} />
      ) : !selected ? (
        <p className="text-soma-muted">Nothing waiting here.</p>
      ) : (
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
          <section aria-label="Support list" className="bg-soma-wash p-2 lg:w-80 lg:shrink-0">
            <LongList
              label="Support submissions"
              items={visible}
              itemKey={(it) => it.id}
              renderItem={(it) => (
                <button
                  type="button"
                  aria-current={selected.id === it.id ? 'true' : undefined}
                  onClick={() => setSelectedId(it.id)}
                  className={cn(
                    'flex w-full flex-col gap-0.5 py-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen',
                    selected.id === it.id && 'font-bold text-soma-pen',
                  )}
                >
                  <span>
                    {it.urgency === 'urgent' && (
                      <strong className="mr-1.5 font-bold text-red-700">Urgent</strong>
                    )}
                    {it.subject}
                  </span>
                  <span className="text-soma-sm font-normal text-soma-muted tabular-nums">
                    {it.kind === 'contact' ? 'Enquiry' : 'Problem'} ·{' '}
                    {it.clinic_name ?? it.reporter_name} · {STATUS_LABELS[it.status]}
                  </span>
                </button>
              )}
            />
          </section>

          <section aria-label="Support item" className="flex min-w-0 flex-1 flex-col gap-4">
            <div className="bg-soma-band px-4 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-soma-h2 font-semibold">{selected.subject}</h2>
                <span className="text-soma-sm text-soma-muted tabular-nums">
                  {formatIst(selected.created_at)} IST
                </span>
              </div>
              <p className="text-soma-sm text-soma-muted">
                {selected.urgency === 'urgent' && (
                  <>
                    <strong className="font-bold text-red-700">Urgent</strong> ·{' '}
                  </>
                )}
                {selected.kind === 'contact' ? 'Contact enquiry' : 'Problem report'} ·{' '}
                {CATEGORY_LABELS[selected.category] ?? selected.category} ·{' '}
                <strong className="font-semibold text-soma-ink">
                  {STATUS_LABELS[selected.status]}
                </strong>
                {selected.error_ref && (
                  <>
                    {' '}
                    · <span className="tabular-nums">Ref: {selected.error_ref}</span>
                  </>
                )}
              </p>
            </div>

            <div className="flex flex-wrap gap-x-8 gap-y-2 text-soma-sm">
              <div>
                <span className="block text-soma-muted">From</span>
                <span>
                  {selected.reporter_name}
                  {selected.reporter_role ? ` (${selected.reporter_role})` : ''}
                </span>
              </div>
              {selected.clinic_name && (
                <div>
                  <span className="block text-soma-muted">Clinic</span>
                  {selected.clinic_id ? (
                    <a
                      href={`/clinics/${selected.clinic_id}`}
                      className="font-semibold text-soma-pen underline underline-offset-[3px]"
                    >
                      {selected.clinic_name}
                    </a>
                  ) : (
                    <span>{selected.clinic_name}</span>
                  )}
                </div>
              )}
              {selected.contact_number && (
                <div>
                  <span className="block text-soma-muted">Phone</span>
                  <a
                    href={`tel:${selected.contact_number.replace(/[^\d+]/g, '')}`}
                    className="font-semibold text-soma-pen underline underline-offset-[3px] tabular-nums"
                  >
                    {selected.contact_number}
                  </a>
                </div>
              )}
              {selected.reporter_email && (
                <div>
                  <span className="block text-soma-muted">Email</span>
                  <a
                    href={`mailto:${selected.reporter_email}`}
                    className="font-semibold text-soma-pen underline underline-offset-[3px]"
                  >
                    {selected.reporter_email}
                  </a>
                </div>
              )}
              {selected.page_path && (
                <div>
                  <span className="block text-soma-muted">Page</span>
                  <span className="tabular-nums">{selected.page_path}</span>
                </div>
              )}
            </div>

            <div>
              <p className="text-soma-sm text-soma-muted">Message</p>
              <p className="whitespace-pre-wrap">{selected.message}</p>
            </div>

            <div className="flex flex-col gap-3 border-t border-soma-row pt-4 sm:flex-row sm:items-end sm:gap-5">
              <SelectField
                label="Status"
                value={draftStatus}
                onChange={(e) => setDraftStatus(e.target.value as SupportStatus)}
                className="sm:w-44"
              >
                <option value="open">Open</option>
                <option value="in_progress">In progress</option>
                <option value="resolved">Resolved</option>
                <option value="closed">Closed</option>
              </SelectField>
              <Field
                label="Internal note"
                maxLength={1000}
                value={draftNote}
                onChange={(e) => setDraftNote(e.target.value)}
                placeholder="Note for the team (not shown to clinic)"
                className="flex-1"
              />
              <FilledButton busy={saving} busyLabel="Saving…" onClick={() => void handleSave()}>
                Save
              </FilledButton>
            </div>
          </section>
        </div>
      )}
    </SomaPage>
  );
}
