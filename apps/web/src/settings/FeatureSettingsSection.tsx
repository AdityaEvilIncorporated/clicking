import {
  Choice,
  Dialog,
  Field,
  FilledButton,
  MessageLine,
  OnOff,
  SkeletonRows,
  WordAction,
} from '@clinic-os/ui';
import { useEffect, useState, type FormEvent } from 'react';
import {
  fetchFeatureSettings,
  saveFeatureSettings,
  type FeatureSettingDto,
  type FeatureSettingsDto,
} from '../lib/clinic-api';
import { listFrom } from './doctorDetails';
import { SectionTitle } from './SectionTitle';

/** What the person has typed: text for every field except a switch. */
type Draft = Record<string, string | boolean>;

const idOf = (f: FeatureSettingDto) => `${f.dock_id}.${f.key}`;

const shown = (f: FeatureSettingDto): string | boolean => {
  if (typeof f.value === 'boolean') return f.value;
  return Array.isArray(f.value) ? f.value.join(', ') : String(f.value ?? '');
};

function valueOf(f: FeatureSettingDto, typed: string | boolean): unknown {
  if (typeof typed === 'boolean') return typed;
  // An empty number is sent as it is, so the server refuses it instead of saving 0.
  if (f.kind === 'number') return typed.trim() === '' ? '' : Number(typed);
  return f.kind === 'list' ? listFrom(typed) : typed.trim();
}

function SettingInput({
  field,
  value,
  disabled,
  onChange,
}: {
  field: FeatureSettingDto;
  value: string | boolean;
  disabled: boolean;
  onChange: (value: string | boolean) => void;
}) {
  if (typeof value === 'boolean') {
    return <OnOff label={field.label} checked={value} disabled={disabled} onChange={onChange} />;
  }
  if (field.kind === 'choice' && !disabled) {
    return (
      <Choice
        label={field.label}
        options={(field.options ?? []).map((o) => ({ value: o, label: o }))}
        value={value}
        onChange={onChange}
      />
    );
  }
  return (
    <Field
      label={field.kind === 'list' ? `${field.label} (separate with commas)` : field.label}
      value={value}
      disabled={disabled}
      {...(field.kind === 'number'
        ? { type: 'number', required: true, min: field.min, max: field.max, step: 1 }
        : { maxLength: field.maxLength })}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** One form for every feature the clinic has, built from each feature's own definition (T-072). */
export function FeatureSettingsSection({
  offline,
  notify,
}: {
  offline: boolean;
  notify: (message: string) => void;
}) {
  const [data, setData] = useState<FeatureSettingsDto | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [warnAbout, setWarnAbout] = useState<FeatureSettingDto | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    fetchFeatureSettings().then(
      (res) => {
        if (!cancelled) setData(res);
      },
      (err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load feature settings');
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const title = <SectionTitle>Feature settings</SectionTitle>;
  if (!data) {
    return (
      <section className="flex flex-col gap-4">
        {title}
        {error ? (
          <>
            <MessageLine tone="danger" lead={error} />
            <div>
              <WordAction onClick={() => setAttempt((n) => n + 1)}>Try again</WordAction>
            </div>
          </>
        ) : (
          <SkeletonRows label="Loading feature settings" />
        )}
      </section>
    );
  }

  const changed = data.groups
    .flatMap((g) => g.fields)
    .filter((f) => (draft[idOf(f)] ?? shown(f)) !== shown(f));

  const change = (f: FeatureSettingDto, value: string | boolean) => {
    setError(null);
    if (f.warning && value === f.warning.on) setWarnAbout(f);
    else setDraft((d) => ({ ...d, [idOf(f)]: value }));
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const saved = await saveFeatureSettings(
        changed.map((f) => ({
          dock_id: f.dock_id,
          key: f.key,
          value: valueOf(f, draft[idOf(f)] ?? shown(f)),
        })),
      );
      setData(saved);
      setDraft({});
      notify('Settings saved');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save settings');
    } finally {
      setSaving(false);
    }
  };

  const warning = warnAbout?.warning;
  return (
    <section className="flex max-w-2xl flex-col gap-4">
      {title}
      {data.can_edit ? null : (
        <p className="text-soma-muted">Only the clinic owner can change these.</p>
      )}
      {data.groups.length === 0 ? (
        <p className="text-soma-muted">Your features have nothing to set.</p>
      ) : (
        <form onSubmit={(e) => void save(e)} className="flex flex-col gap-6">
          {data.groups.map((g) => (
            <fieldset key={g.id} className="flex min-w-0 flex-col gap-3">
              <legend className="mb-2 text-soma-h2 font-semibold">{g.name}</legend>
              <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
                {g.fields.map((f) => (
                  <div key={idOf(f)} className="min-w-0">
                    <SettingInput
                      field={f}
                      value={draft[idOf(f)] ?? shown(f)}
                      disabled={!data.can_edit || saving}
                      onChange={(value) => change(f, value)}
                    />
                    {f.help ? <p className="pt-1 text-soma-sm text-soma-muted">{f.help}</p> : null}
                  </div>
                ))}
              </div>
            </fieldset>
          ))}
          {error ? <MessageLine tone="danger" lead={error} /> : null}
          {offline ? (
            <p className="text-soma-amber">You are offline. Save when the internet returns.</p>
          ) : null}
          {data.can_edit ? (
            <div>
              <FilledButton
                type="submit"
                busy={saving}
                busyLabel="Saving"
                disabled={offline || changed.length === 0}
              >
                Save
              </FilledButton>
            </div>
          ) : null}
        </form>
      )}
      <Dialog
        open={warning !== undefined}
        title={warning?.title ?? ''}
        onClose={() => setWarnAbout(null)}
        actions={
          <>
            <WordAction
              onClick={() => {
                if (warnAbout && warning) {
                  setDraft((d) => ({ ...d, [idOf(warnAbout)]: warning.on }));
                }
                setWarnAbout(null);
              }}
            >
              {warning?.accept}
            </WordAction>
            <FilledButton onClick={() => setWarnAbout(null)}>Cancel</FilledButton>
          </>
        }
      >
        <p>{warning?.text}</p>
      </Dialog>
    </section>
  );
}
