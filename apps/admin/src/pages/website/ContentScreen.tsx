import { useCallback, useRef, useState } from 'react';
import { Area, Choice, Dialog, FilledButton, SelectField, WordAction, cn } from '@clinic-os/ui';
import { Loaded, SomaPage } from '../../components/SomaPage';
import { useLoad } from '../../lib/use-load';
import {
  listContent,
  type ContentDetail,
  type ContentLang,
  type ContentListItem,
  type ContentListResponse,
} from './api';
import { ContentEditor } from './ContentEditor';

export interface ContentGroup {
  title: string;
  keys: readonly string[];
}

export interface ContentScreenProps {
  title: string;
  intro: string;
  groups: readonly ContentGroup[];
  /** Also offer Hindi, for the pages the site shows in Hindi. */
  hindi?: boolean;
  initialList?: ContentListResponse;
  initialDetail?: ContentDetail;
}

export function statusOf(item: ContentListItem, lang: ContentLang): string {
  const state = item.languages.find((l) => l.lang === lang);
  const live = state?.version ? `Live, version ${state.version}` : null;
  if (state?.draft_saved_at) return live ? `${live}, new draft` : 'Draft, not live';
  return live ?? (item.kind === 'legal' ? 'Not written' : 'Built-in');
}

/** The list of texts on one side, the open one on the other. */
export function ContentScreen({
  title,
  intro,
  groups,
  hindi = false,
  initialList,
  initialDetail,
}: ContentScreenProps) {
  const load = useCallback(() => listContent(), []);
  const { data, failed, reload } = useLoad(load, initialList);
  const [key, setKey] = useState(groups[0]?.keys[0] ?? '');
  const [lang, setLang] = useState<ContentLang>('en');
  const [leave, setLeave] = useState<{ go: () => void } | null>(null);
  const dirty = useRef(false);
  const onDirty = useCallback((now: boolean) => {
    dirty.current = now;
  }, []);

  /** Asks first when there is typing that would be lost. */
  const open = (go: () => void) => {
    if (dirty.current) setLeave({ go });
    else go();
  };

  return (
    <SomaPage title={title} intro={intro}>
      <Loaded label="Loading the texts" data={data} failed={failed} onRetry={() => void reload()}>
        {({ items }) => {
          const byKey = new Map(items.map((item) => [item.key, item]));
          const found = groups.map((g) => ({
            title: g.title,
            items: g.keys.flatMap((k) => byKey.get(k) ?? []),
          }));
          return (
            <div className="flex min-w-0 flex-col gap-6 lg:flex-row lg:items-start">
              <SelectField
                label="Text"
                className="lg:hidden"
                value={key}
                onChange={(e) => {
                  const next = e.target.value;
                  open(() => setKey(next));
                }}
              >
                {found.map((g) => (
                  <optgroup key={g.title} label={g.title}>
                    {g.items.map((item) => (
                      <option key={item.key} value={item.key}>
                        {item.label}: {statusOf(item, lang)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </SelectField>
              <Area tone="side" className="hidden w-72 shrink-0 lg:block">
                <nav aria-label="Texts" className="flex flex-col gap-4">
                  {found.map((g) => (
                    <div key={g.title}>
                      <h2 className="text-soma-sm text-soma-muted">{g.title}</h2>
                      {g.items.map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          aria-current={item.key === key ? 'true' : undefined}
                          onClick={() => open(() => setKey(item.key))}
                          className={cn(
                            'block w-full px-2 py-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen',
                            item.key === key && 'bg-soma-band',
                          )}
                        >
                          <span className={cn('block', item.key === key && 'font-bold')}>
                            {item.label}
                          </span>
                          <span className="block text-soma-sm text-soma-muted">
                            {statusOf(item, lang)}
                          </span>
                        </button>
                      ))}
                    </div>
                  ))}
                </nav>
              </Area>
              <div className="min-w-0 max-w-[760px] flex-1">
                {hindi && (
                  <Choice
                    label="Language"
                    options={[
                      { value: 'en', label: 'English' },
                      { value: 'hi', label: 'हिन्दी' },
                    ]}
                    value={lang}
                    onChange={(next) => open(() => setLang(next))}
                    className="pb-3"
                  />
                )}
                <ContentEditor
                  key={`${key}:${lang}`}
                  contentKey={key}
                  lang={lang}
                  onDirty={onDirty}
                  onChanged={() => void reload()}
                  {...(initialDetail?.key === key ? { initialDetail } : {})}
                />
              </div>
            </div>
          );
        }}
      </Loaded>
      <Dialog
        open={leave !== null}
        title="Leave without saving?"
        onClose={() => setLeave(null)}
        actions={
          <>
            <WordAction
              onClick={() => {
                dirty.current = false;
                leave?.go();
                setLeave(null);
              }}
            >
              Discard my changes
            </WordAction>
            <FilledButton onClick={() => setLeave(null)}>Keep editing</FilledButton>
          </>
        }
      >
        What you typed here is not saved.
      </Dialog>
    </SomaPage>
  );
}
