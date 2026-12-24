// What making a list live would add, change and take off (T-057).
import { useCallback, useState } from 'react';
import { Choice, MessageLine, Table } from '@clinic-os/ui';
import { Loaded } from '../../components/SomaPage';
import { getDrugListChanges, type AdminDrugListChange } from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';

type Kind = AdminDrugListChange['kind'];
const WORDS: Record<Kind, string> = {
  added: 'Added',
  changed: 'Changed',
  removed: 'No longer listed',
};
const number = (n: number) => n.toLocaleString('en-IN');

export function ListChanges({ listId }: { listId: string }) {
  const load = useCallback(async () => ({ changes: await getDrugListChanges(listId) }), [listId]);
  const { data, failed, reload } = useLoad(load);
  const [chosen, setChosen] = useState<Kind | null>(null);
  return (
    <Loaded
      label="Comparing with the live list"
      data={data}
      failed={failed}
      onRetry={() => void reload()}
    >
      {({ changes }) => {
        if (!changes) {
          return (
            <MessageLine tone="warn" lead="This list can no longer be compared.">
              Open the page again.
            </MessageLine>
          );
        }
        // The first kind that has something in it, until the person picks one.
        const now = changes.find((c) => (chosen === null ? c.total > 0 : c.kind === chosen));
        return (
          <div className="flex flex-col gap-3">
            <Choice
              label="What will change"
              value={now?.kind ?? null}
              onChange={setChosen}
              options={changes.map((c) => ({
                value: c.kind,
                label: `${WORDS[c.kind]}: ${number(c.total)}`,
              }))}
            />
            {!now || now.total === 0 ? (
              <p className="text-soma-muted">
                {now ? 'None.' : 'Nothing. The list has the same medicines as the live one.'}
              </p>
            ) : (
              <>
                {now.kind === 'removed' && (
                  <p>
                    Doctors no longer find these by name. They stay in saved prescriptions and in
                    each doctor’s own list.
                  </p>
                )}
                <Table
                  key={now.kind}
                  caption={WORDS[now.kind]}
                  minWidth={560}
                  rows={now.examples}
                  rowKey={(e) => e.brand_name}
                  columns={[
                    {
                      id: 'brand',
                      header: 'Brand',
                      cell: (e) => <strong className="font-semibold">{e.brand_name}</strong>,
                    },
                    ...(now.kind === 'added'
                      ? []
                      : [
                          {
                            id: 'before',
                            header: 'Now',
                            cell: (e: (typeof now.examples)[number]) => e.before ?? '',
                          },
                        ]),
                    ...(now.kind === 'removed'
                      ? []
                      : [
                          {
                            id: 'after',
                            header: 'In this list',
                            cell: (e: (typeof now.examples)[number]) => e.after ?? '',
                          },
                        ]),
                  ]}
                />
                {now.total > now.examples.length && (
                  <p className="text-soma-muted">
                    The first {number(now.examples.length)} by name, of {number(now.total)}.
                  </p>
                )}
              </>
            )}
          </div>
        );
      }}
    </Loaded>
  );
}
