import {
  Field,
  MessageLine,
  SelectField,
  SkeletonRows,
  Table,
  WordAction,
  type TableColumn,
} from '@clinic-os/ui';
import { useEffect, useState } from 'react';
import { fetchAuditLogs, type AuditLogEntryDto } from '../lib/clinic-api';
import { SectionTitle } from './SectionTitle';

function formatIstTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }).format(d);
}

function formatAuditDetails(entry: AuditLogEntryDto): string {
  const parts: string[] = [];
  if (entry.entity_id) parts.push(`${entry.entity_type}:${entry.entity_id.slice(0, 8)}`);
  for (const [k, v] of Object.entries(entry.metadata)) {
    if (v !== null && v !== '') parts.push(`${k}=${String(v)}`);
  }
  return parts.join(', ') || '—';
}

const COLUMNS: TableColumn<AuditLogEntryDto>[] = [
  { id: 'when', header: 'When (IST)', cell: (e) => formatIstTimestamp(e.occurred_at) },
  {
    id: 'who',
    header: 'Who',
    cell: (e) => `${e.actor_label}${e.actor_role ? ` (${e.actor_role})` : ''}`,
  },
  { id: 'what', header: 'What', cell: (e) => e.action },
  { id: 'details', header: 'Details (IDs and codes)', cell: formatAuditDetails },
];

export function ActivitySection({ initialLogs }: { initialLogs?: AuditLogEntryDto[] | undefined }) {
  const [logs, setLogs] = useState<AuditLogEntryDto[]>(initialLogs ?? []);
  const [loading, setLoading] = useState(!initialLogs);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState('');
  const [entity, setEntity] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (initialLogs) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const next = await fetchAuditLogs({
          ...(action ? { action } : {}),
          ...(entity ? { entity_type: entity } : {}),
        });
        if (!cancelled) setLogs(next);
      } catch (err) {
        if (!cancelled)
          setError(err instanceof Error ? err.message : 'Unable to load activity log');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [action, entity, attempt, initialLogs]);

  return (
    <section id="set-audit" className="flex flex-col gap-4">
      <SectionTitle>Activity log</SectionTitle>
      <div className="flex flex-wrap gap-4">
        <SelectField label="About" value={entity} onChange={(e) => setEntity(e.target.value)}>
          <option value="">Everything</option>
          <option value="clinic">Clinic</option>
          <option value="patient">Patient</option>
          <option value="encounter">Visit</option>
          <option value="membership">Staff</option>
          <option value="invite">Invite</option>
        </SelectField>
        <Field
          label="Exact action"
          type="search"
          value={action}
          onChange={(e) => setAction(e.target.value)}
        />
      </div>
      {loading ? (
        <SkeletonRows label="Loading activity log" />
      ) : error ? (
        <>
          <MessageLine tone="danger" lead={error} />
          <div>
            <WordAction onClick={() => setAttempt((n) => n + 1)}>Try again</WordAction>
          </div>
        </>
      ) : logs.length === 0 ? (
        <p className="text-soma-muted">No entries match.</p>
      ) : (
        <Table
          caption="Activity log"
          columns={COLUMNS}
          rows={logs}
          rowKey={(e) => e.id}
          minWidth={640}
        />
      )}
    </section>
  );
}
