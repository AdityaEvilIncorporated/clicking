import { Dialog, FilledButton, MessageLine, SelectField, WordAction } from '@clinic-os/ui';
import { useId, useState, type FormEvent } from 'react';
import {
  createOwnerDockRequest,
  type OwnerDockCatalogItemDto,
  type OwnerDockRequestDto,
} from '../lib/owner-api';

export interface RequestTarget {
  /** True when the person picks the feature in the dialog ("something else"). */
  custom: boolean;
  dockId: string;
}

export interface RequestDialogProps {
  target: RequestTarget | null;
  docks: readonly OwnerDockCatalogItemDto[];
  onClose: () => void;
  onSent: (request: OwnerDockRequestDto, dockId: string) => void;
}

export function RequestDialog({ target, docks, onClose, onSent }: RequestDialogProps) {
  const formId = useId();
  const noteId = useId();
  const [dockId, setDockId] = useState(target?.dockId ?? '');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    if (!sending) onClose();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!dockId) {
      setError('Select a feature area for your request.');
      return;
    }
    setSending(true);
    setError(null);
    try {
      const created = await createOwnerDockRequest({
        dock_id: dockId,
        note: note.trim() ? note.trim() : null,
      });
      onSent(created, dockId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send request');
    } finally {
      setSending(false);
    }
  };

  const name = docks.find((d) => d.id === dockId)?.name ?? 'this feature';

  return (
    <Dialog
      open={target !== null}
      title={target?.custom ? 'Ask for something else' : `Ask for ${name}`}
      onClose={close}
      actions={
        <>
          <WordAction disabled={sending} onClick={close}>
            Cancel
          </WordAction>
          <FilledButton type="submit" form={formId} busy={sending} busyLabel="Sending">
            Send request
          </FilledButton>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        {target?.custom ? (
          <SelectField
            label="Feature area"
            value={dockId}
            onChange={(e) => setDockId(e.target.value)}
          >
            {docks
              .filter((d) => !d.has_open_request)
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </SelectField>
        ) : null}
        <div>
          <label htmlFor={noteId} className="block text-soma-sm text-soma-muted">
            Note for our team (optional)
          </label>
          <textarea
            id={noteId}
            rows={4}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Tell us how your clinic plans to use this..."
            className="w-full rounded-none border-0 border-b border-soma-field bg-transparent p-0 text-soma-lg placeholder:text-soma-muted focus:border-soma-pen focus:outline-none focus:shadow-[0_2px_0_#1D3FA8]"
          />
        </div>
        {error ? <MessageLine tone="danger" lead={error} /> : null}
      </form>
    </Dialog>
  );
}
