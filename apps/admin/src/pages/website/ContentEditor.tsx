import { useCallback, useEffect, useState } from 'react';
import { Area, Dialog, Field, FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { Loaded } from '../../components/SomaPage';
import { ApiClientError } from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import {
  openContent,
  publishDraft,
  restoreVersion,
  saveDraft,
  type ContentDetail,
  type ContentLang,
  type ContentValue,
} from './api';
import { Preview } from './Preview';
import { AREA_CLASS, RichEditor } from './RichEditor';
import { newBox, toBlocks, toBoxes, type Box } from './rich';

export const when = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export const problemOf = (err: unknown) =>
  err instanceof ApiClientError
    ? err.message
    : 'This did not work. Check your internet, then try again.';

type Form = { text: string } | { title: string; boxes: Box[] };

export function formOf(kind: ContentDetail['kind'], value: ContentValue | null): Form {
  if (kind === 'page' || kind === 'legal') {
    const page = value && 'body' in value ? value : null;
    return { title: page?.title ?? '', boxes: page ? toBoxes(page.body) : [newBox('paragraph')] };
  }
  return { text: value && 'text' in value ? value.text : '' };
}

export const valueOf = (form: Form): ContentValue =>
  'text' in form ? { text: form.text } : { title: form.title, body: toBlocks(form.boxes) };

const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

export interface ContentEditorProps {
  contentKey: string;
  lang: ContentLang;
  /** Tells the page when there is typing that is not saved. */
  onDirty: (dirty: boolean) => void;
  /** After anything that changes what is live or saved, so the list can follow. */
  onChanged: () => void;
  initialDetail?: ContentDetail;
}

/** One text in one language. Remount it (by key) to open another. */
export function ContentEditor({
  contentKey,
  lang,
  onDirty,
  onChanged,
  initialDetail,
}: ContentEditorProps) {
  const load = useCallback(() => openContent(contentKey, lang), [contentKey, lang]);
  const { data, failed, reload } = useLoad(load, initialDetail);
  // Held here: saving the picture starts the form below again, and these must still be shown.
  const [removed, setRemoved] = useState<string[]>([]);
  return (
    <Loaded label="Opening the text" data={data} failed={failed} onRetry={() => void reload()}>
      {(detail) => (
        <Editing
          // A new draft or version starts the form again from what is stored.
          key={`${detail.draft?.revision ?? ''}:${detail.versions[0]?.version ?? 0}`}
          detail={detail}
          removed={removed}
          setRemoved={setRemoved}
          reload={async () => {
            await reload();
            onChanged();
          }}
          onDirty={onDirty}
        />
      )}
    </Loaded>
  );
}

type Ask = { kind: 'publish' } | { kind: 'restore'; version: number };

function Editing({
  detail,
  removed,
  setRemoved,
  reload,
  onDirty,
}: {
  detail: ContentDetail;
  removed: string[];
  setRemoved: (removed: string[]) => void;
  reload: () => Promise<void>;
  onDirty: (dirty: boolean) => void;
}) {
  const { key, lang, kind, draft, versions } = detail;
  const stored = draft?.value ?? detail.version?.value ?? detail.built_in;
  const [form, setForm] = useState<Form>(() => formOf(kind, stored));
  const [saved] = useState(() => JSON.stringify(valueOf(form)));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [old, setOld] = useState<{ version: number; value: ContentValue } | null>(null);

  const picture = kind === 'image';
  const dirty = !picture && JSON.stringify(valueOf(form)) !== saved;
  useEffect(() => {
    onDirty(dirty);
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, onDirty]);

  const run = async (step: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await step();
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
      setAsk(null);
    }
  };

  const save = (value: unknown) =>
    run(async () => {
      const result = await saveDraft(key, lang, draft?.revision ?? null, value);
      setRemoved(result.removed);
      onDirty(false);
      await reload();
    });

  const confirm = () =>
    run(async () => {
      if (ask?.kind === 'publish' && draft) await publishDraft(key, lang, draft.revision);
      if (ask?.kind === 'restore') await restoreVersion(key, lang, ask.version);
      await reload();
    });

  const show = (version: number) =>
    run(async () => {
      const found = await openContent(key, lang, version);
      if (found.version) setOld({ version, value: found.version.value });
    });

  const live = versions[0]?.version ?? null;
  const blocked = detail.missing.length > 0;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div>
        <h2 className="text-soma-h2 font-semibold">{detail.label}</h2>
        <p className="text-soma-muted">
          {live === null
            ? kind === 'legal'
              ? 'Not published. The site says this page is not available yet.'
              : 'Not published. The site shows its built-in words.'
            : `Version ${live} is live.`}{' '}
          {draft ? `Draft saved ${when.format(new Date(draft.updated_at))}.` : 'No draft.'}
        </p>
      </div>

      {picture ? (
        <div>
          <label className="block text-soma-sm text-soma-muted" htmlFor={`file-${key}`}>
            Choose a PNG or SVG file, up to 200 KB. It is saved as a draft.
          </label>
          <input
            id={`file-${key}`}
            type="file"
            accept="image/png,image/svg+xml"
            disabled={busy}
            className="min-h-[44px] max-w-full py-2"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void run(async () => save({ data: await readFile(file) }));
            }}
          />
        </div>
      ) : 'text' in form ? (
        detail.max > 90 ? (
          <div>
            <label className="block text-soma-sm text-soma-muted" htmlFor={`text-${key}`}>
              Text, up to {detail.max} characters
            </label>
            <textarea
              id={`text-${key}`}
              rows={3}
              maxLength={detail.max}
              value={form.text}
              onChange={(e) => setForm({ text: e.target.value.replaceAll('\n', ' ') })}
              className={AREA_CLASS}
            />
          </div>
        ) : (
          <Field
            label={`Text, up to ${detail.max} characters`}
            maxLength={detail.max}
            value={form.text}
            onChange={(e) => setForm({ text: e.target.value })}
          />
        )
      ) : (
        <>
          <Field
            label="Page title"
            maxLength={90}
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
          <RichEditor boxes={form.boxes} onChange={(boxes) => setForm({ ...form, boxes })} />
        </>
      )}

      {removed.length > 0 && (
        <MessageLine tone="warn" lead="Some parts of the file were left out:">
          {removed.join(', ')}. Check the preview.
        </MessageLine>
      )}
      {blocked && (
        <MessageLine tone="warn" lead="This cannot be published yet. Still missing:">
          <ul className="list-disc pl-6">
            {detail.missing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </MessageLine>
      )}

      <h3 className="font-semibold">Preview</h3>
      <Preview value={picture ? (stored ?? null) : valueOf(form)} />

      {problem && (
        <MessageLine tone="danger" lead="Not done.">
          {problem} <WordAction onClick={() => void reload()}>Open it again</WordAction>
        </MessageLine>
      )}

      <div className="flex flex-wrap items-center gap-x-6">
        {!picture && (
          <FilledButton
            busy={busy}
            busyLabel="Saving"
            disabled={!dirty}
            onClick={() => void save(valueOf(form))}
          >
            Save draft
          </FilledButton>
        )}
        {detail.can_publish && (
          <WordAction
            disabled={busy || !draft || dirty || blocked}
            onClick={() => setAsk({ kind: 'publish' })}
          >
            Publish
          </WordAction>
        )}
        {dirty && <span className="text-soma-amber">Not saved yet.</span>}
        {!detail.can_publish && <span className="text-soma-muted">A Super Admin publishes.</span>}
      </div>

      {versions.length > 0 && (
        <div>
          <h3 className="font-semibold">Published versions</h3>
          <ul>
            {versions.map((v) => (
              <li
                key={v.version}
                className="flex flex-wrap items-center gap-x-5 border-b border-soma-row"
              >
                <span className="mr-auto tabular-nums">
                  Version {v.version}, {when.format(new Date(v.published_at))}
                  {v.restored_from ? `, same as version ${v.restored_from}` : ''}
                  {v.version === live ? ', live now' : ''}
                </span>
                <WordAction onClick={() => void show(v.version)}>Show</WordAction>
                {detail.can_publish && v.version !== live && (
                  <WordAction onClick={() => setAsk({ kind: 'restore', version: v.version })}>
                    Bring back
                  </WordAction>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {old && (
        <Area tone="band">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-2">
            <h3 className="font-semibold">Version {old.version}</h3>
            <WordAction onClick={() => setOld(null)}>Close</WordAction>
          </div>
          <Preview value={old.value} />
        </Area>
      )}

      <Dialog
        open={ask !== null}
        title={ask?.kind === 'restore' ? `Bring back version ${ask.version}?` : 'Publish this?'}
        onClose={() => setAsk(null)}
        actions={
          <>
            <WordAction onClick={() => setAsk(null)}>Cancel</WordAction>
            <FilledButton busy={busy} busyLabel="Publishing" onClick={() => void confirm()}>
              {ask?.kind === 'restore' ? 'Bring back' : 'Publish'}
            </FilledButton>
          </>
        }
      >
        Every visitor to the public site will see it, within about two minutes.
        {kind === 'legal' && ' Publish a legal page only after a lawyer has reviewed it.'}
      </Dialog>
    </div>
  );
}
