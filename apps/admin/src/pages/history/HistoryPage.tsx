import { useCallback, useState } from 'react';
import { Field, MessageLine, SelectField, Table, WordAction } from '@clinic-os/ui';
import { Loaded, SomaPage } from '../../components/SomaPage';
import {
  downloadAdminHistory,
  getAdminHistory,
  type AdminHistoryResponse,
  type HistoryFilter,
} from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import { describeChange } from './describe-change';

const GROUPS = [
  ['', 'Everything'],
  ['prices', 'Prices'],
  ['features', 'Features'],
  ['clinics', 'Clinics'],
  ['connections', 'Connections'],
  ['people', 'Admin people'],
  ['website', 'Website'],
] as const;

const time = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function HistoryPage({ initialHistory }: { initialHistory?: AdminHistoryResponse }) {
  const [filter, setFilter] = useState<HistoryFilter>({});
  const [page, setPage] = useState(1);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const load = useCallback(() => getAdminHistory(filter, page), [filter, page]);
  const { data, failed, loading, reload } = useLoad(load, initialHistory);

  const choose = (change: HistoryFilter) => {
    setFilter({ ...filter, ...change });
    setPage(1);
  };

  const download = async () => {
    setSaving(true);
    setSaveFailed(false);
    try {
      await downloadAdminHistory(filter);
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SomaPage
      title="History"
      intro="Every change made in this admin. Nobody can edit or delete it."
      action={
        <WordAction busy={saving} busyLabel="Preparing" onClick={() => void download()}>
          Download for Excel
        </WordAction>
      }
    >
      {saveFailed && (
        <MessageLine tone="danger" lead="The file was not made.">
          Check your internet, then try again.
        </MessageLine>
      )}
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField
          label="What"
          value={filter.group ?? ''}
          onChange={(e) => choose({ group: e.target.value })}
        >
          {GROUPS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Who"
          value={filter.person ?? ''}
          onChange={(e) => choose({ person: e.target.value })}
        >
          <option value="">Everyone</option>
          {data?.people.map((p) => (
            <option key={p.user_id} value={p.user_id}>
              {p.name || p.email}
            </option>
          ))}
        </SelectField>
        <Field
          label="From"
          type="date"
          value={filter.from ?? ''}
          max={filter.to}
          onChange={(e) => choose({ from: e.target.value })}
        />
        <Field
          label="To"
          type="date"
          value={filter.to ?? ''}
          min={filter.from}
          onChange={(e) => choose({ to: e.target.value })}
        />
      </div>
      <Loaded label="Loading history" data={data} failed={failed} onRetry={() => void reload()}>
        {({ items, has_more: hasMore }) => (
          <div aria-busy={loading} className={loading ? 'opacity-60' : undefined}>
            {items.length === 0 ? (
              <p className="py-3 text-soma-muted">No changes match this. Try other dates.</p>
            ) : (
              <Table
                caption="Changes, newest first"
                rows={items}
                rowKey={(i) => i.id}
                minWidth={760}
                columns={[
                  { id: 'when', header: 'When', cell: (i) => time.format(new Date(i.at)) },
                  { id: 'who', header: 'Who', cell: (i) => i.who || i.who_email },
                  {
                    id: 'what',
                    header: 'What changed',
                    cell: (i) => (
                      <>
                        {i.what}
                        <span className="block text-soma-muted">{i.where}</span>
                      </>
                    ),
                  },
                  {
                    id: 'values',
                    header: 'Old and new',
                    cell: (i) =>
                      describeChange(i.before, i.after).map((line) => (
                        <span key={line} className="block break-words">
                          {line}
                        </span>
                      )),
                  },
                ]}
              />
            )}
            <div className="flex gap-6">
              {page > 1 && (
                <WordAction disabled={loading} onClick={() => setPage(page - 1)}>
                  Newer
                </WordAction>
              )}
              {hasMore && (
                <WordAction disabled={loading} onClick={() => setPage(page + 1)}>
                  Older
                </WordAction>
              )}
            </div>
          </div>
        )}
      </Loaded>
    </SomaPage>
  );
}
