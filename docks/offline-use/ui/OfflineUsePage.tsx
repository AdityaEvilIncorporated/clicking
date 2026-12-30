import { computerChanged, computerId, rememberComputer } from '@clinic-os/offline';
import { useOffline } from '@clinic-os/offline/react';
import {
  Dialog,
  Field,
  FilledButton,
  MessageLine,
  OfflineMessage,
  SkeletonRows,
  WordAction,
} from '@clinic-os/ui';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  addComputer,
  approveComputer,
  fetchComputers,
  removeComputer,
  type ComputerDto,
  type ComputersDto,
} from './api-client';

/** Everything the browser needs to keep the day encrypted and to open Soma without internet. */
const browserCan = (): boolean =>
  typeof indexedDB !== 'undefined' &&
  typeof crypto !== 'undefined' &&
  crypto.subtle !== undefined &&
  'serviceWorker' in navigator;

export default function OfflineUsePage() {
  const offline = useOffline();
  const [list, setList] = useState<ComputersDto | null>(null);
  const [failed, setFailed] = useState(false);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mayBeCleared, setMayBeCleared] = useState(false);
  const [removing, setRemoving] = useState<ComputerDto | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setList(await fetchComputers());
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const ownId = list ? computerId(list.clinic_id) : null;
  const own = list?.computers.find((c) => c.id === ownId) ?? null;

  const run = async (id: string, work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(id);
    setError(null);
    try {
      await work();
      await load();
      if (id === ownId || id === 'new') computerChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const onAdd = (e: FormEvent) => {
    e.preventDefault();
    if (!list || !label.trim()) return;
    void run('new', async () => {
      const { computer } = await addComputer(label.trim());
      rememberComputer(list.clinic_id, computer.id);
      setLabel('');
      const safe = await navigator.storage?.persist?.().catch(() => false);
      setMayBeCleared(safe !== true);
    });
  };

  return (
    <section data-dock-page="offline-use" className="font-soma text-soma-md text-soma-ink">
      <OfflineMessage offline={offline} />
      <div className="flex flex-col gap-6 p-6">
        <div className="max-w-2xl">
          <h1 className="font-soma-head text-[28px] font-bold leading-tight">
            Work without internet
          </h1>
          <p className="text-soma-muted">
            A computer in this list keeps today’s queue and patients, locked, until the end of the
            day. If the internet goes, Soma still opens on it and you can read them.
          </p>
        </div>
        {error && <MessageLine tone="danger" lead={error} />}
        {failed && (
          <MessageLine tone="danger" lead="The computers did not load.">
            <WordAction onClick={() => void load()}>Try again</WordAction>
          </MessageLine>
        )}
        {!list && !failed && <SkeletonRows rows={3} label="Loading the computers" />}

        {list && (
          <div className="flex flex-wrap items-start gap-8">
            <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-3 bg-soma-wash p-5 md:max-w-sm">
              <h2 className="text-soma-h2 font-semibold">This computer</h2>
              {own?.status === 'approved' ? (
                <>
                  <p>
                    <strong className="font-semibold">{own.label}</strong> keeps today’s patients.
                  </p>
                  <p className="text-soma-sm text-soma-muted">
                    They are deleted when you sign out, and at the start of a new day.
                  </p>
                </>
              ) : own ? (
                <p>
                  <strong className="font-semibold">{own.label}</strong> waits for the clinic’s
                  owner. Until then it keeps nothing.
                </p>
              ) : !browserCan() ? (
                <p>This browser can’t do it. Use Chrome or Edge.</p>
              ) : (
                <form onSubmit={onAdd} className="flex flex-col gap-3">
                  <Field
                    label="Name of this computer"
                    placeholder="Front desk"
                    required
                    maxLength={60}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                  <FilledButton
                    type="submit"
                    disabled={!label.trim() || offline}
                    busy={busy === 'new'}
                    busyLabel="Adding"
                  >
                    {list.can_approve ? 'Use without internet' : 'Ask the owner'}
                  </FilledButton>
                </form>
              )}
              {mayBeCleared && (
                <MessageLine tone="warn" lead="This browser may clear what it keeps.">
                  If the disk is full, Soma may not open without internet.
                </MessageLine>
              )}
              <ul className="list-disc pl-5 text-soma-sm text-soma-muted">
                <li>Only a computer of the clinic, with its own password and screen lock.</li>
                <li>Use Chrome or Edge. Safari deletes what it keeps after a week.</li>
              </ul>
            </div>

            <div className="min-w-0 flex-[999_1_360px]">
              <h2 className="text-soma-h2 font-semibold">The clinic’s computers</h2>
              {list.computers.length === 0 ? (
                <p className="py-3 text-soma-muted">None yet.</p>
              ) : (
                <ul>
                  {list.computers.map((c) => (
                    <li
                      key={c.id}
                      className="flex flex-wrap items-center gap-x-6 border-b border-soma-row py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <h3 className="font-semibold">{c.label}</h3>
                        <p className="text-soma-sm text-soma-muted">
                          {c.status === 'approved'
                            ? 'Can be used without internet'
                            : 'Waits for you'}
                          {c.id === ownId && ' (this computer)'}
                        </p>
                      </div>
                      {list.can_approve && c.status === 'requested' && (
                        <WordAction
                          disabled={busy !== null || offline}
                          aria-label={`Approve ${c.label}`}
                          onClick={() => void run(c.id, () => approveComputer(c.id))}
                        >
                          Approve
                        </WordAction>
                      )}
                      {list.can_approve && (
                        <WordAction
                          disabled={busy !== null || offline}
                          aria-label={`Remove ${c.label}`}
                          onClick={() => setRemoving(c)}
                        >
                          Remove
                        </WordAction>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
      <Dialog
        open={removing !== null}
        title={`Remove ${removing?.label ?? 'this computer'}?`}
        onClose={() => setRemoving(null)}
        actions={
          <>
            <WordAction onClick={() => setRemoving(null)}>Keep it</WordAction>
            <FilledButton
              onClick={() => {
                const { id } = removing ?? {};
                setRemoving(null);
                if (id) void run(id, () => removeComputer(id));
              }}
            >
              Remove
            </FilledButton>
          </>
        }
      >
        <p>
          It deletes what it keeps the next time it has internet. If it was lost or stolen, also
          remove the person who was signed in on it, under Settings, Team, and invite them again.
        </p>
      </Dialog>
    </section>
  );
}
