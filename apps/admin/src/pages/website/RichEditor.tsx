import { useRef, useState } from 'react';
import { Dialog, Field, FilledButton, SelectField, WordAction, useShowMore } from '@clinic-os/ui';
import { newBox, retype, setLink, toggleBold, type Box, type BoxType } from './rich';

const TYPES: readonly [BoxType, string][] = [
  ['paragraph', 'Paragraph'],
  ['heading', 'Heading'],
  ['subheading', 'Small heading'],
  ['list', 'List with dots'],
  ['numbered', 'Numbered list'],
];

export const AREA_CLASS =
  'block w-full resize-y rounded-none border-0 border-b border-soma-field bg-transparent p-0 py-2 font-soma text-soma-lg text-soma-ink focus:border-soma-pen focus:shadow-[0_2px_0_#1D3FA8] focus:outline-none';

const rowsOf = (text: string) =>
  text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 70)), 0);

interface Chosen {
  id: number;
  from: number;
  to: number;
}

export interface RichEditorProps {
  boxes: Box[];
  onChange: (boxes: Box[]) => void;
}

/** A page as a column of text boxes, with plain buttons for headings, lists, bold and links. */
export function RichEditor({ boxes, onChange }: RichEditorProps) {
  const { shown, hasMore, showMore } = useShowMore(boxes);
  const areas = useRef(new Map<number, HTMLTextAreaElement>());
  const [linking, setLinking] = useState<Chosen | null>(null);
  const [address, setAddress] = useState('');
  const [hint, setHint] = useState<number | null>(null);

  const update = (id: number, edit: (box: Box) => Box) =>
    onChange(boxes.map((box) => (box.id === id ? edit(box) : box)));

  /** The words selected in a box. A box keeps its selection when a button takes the focus. */
  const chosen = (id: number): Chosen | null => {
    const area = areas.current.get(id);
    const found = area && area.selectionEnd > area.selectionStart;
    setHint(found ? null : id);
    return found ? { id, from: area.selectionStart, to: area.selectionEnd } : null;
  };

  const move = (i: number, by: -1 | 1) => {
    const next = [...boxes];
    const [box] = next.splice(i, 1);
    if (box) next.splice(i + by, 0, box);
    onChange(next);
  };

  const finishLink = (href: string | null) => {
    if (linking) update(linking.id, (b) => setLink(b, linking.from, linking.to, href));
    setLinking(null);
  };
  const addressOk = /^(https:\/\/|mailto:|tel:)\S+$/i.test(address.trim());

  return (
    <div className="flex flex-col gap-5">
      {shown.map((box, i) => (
        <div key={box.id} className="min-w-0">
          <div className="flex flex-wrap items-end gap-x-5">
            <SelectField
              label={`Part ${i + 1}`}
              value={box.type}
              onChange={(e) => update(box.id, (b) => ({ ...b, type: e.target.value as BoxType }))}
            >
              {TYPES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </SelectField>
            {box.type !== 'heading' && box.type !== 'subheading' && (
              <>
                <WordAction
                  onClick={() => {
                    const at = chosen(box.id);
                    if (at) update(box.id, (b) => toggleBold(b, at.from, at.to));
                  }}
                >
                  Bold
                </WordAction>
                <WordAction
                  onClick={() => {
                    const at = chosen(box.id);
                    if (!at) return;
                    setAddress(box.marks[at.from]?.href ?? '');
                    setLinking(at);
                  }}
                >
                  Link
                </WordAction>
              </>
            )}
            <WordAction disabled={i === 0} onClick={() => move(i, -1)}>
              Move up
            </WordAction>
            <WordAction disabled={i === boxes.length - 1} onClick={() => move(i, 1)}>
              Move down
            </WordAction>
            <WordAction onClick={() => onChange(boxes.filter((b) => b.id !== box.id))}>
              Remove
            </WordAction>
          </div>
          <textarea
            ref={(el) => {
              if (el) areas.current.set(box.id, el);
              else areas.current.delete(box.id);
            }}
            aria-label={`Text of part ${i + 1}`}
            rows={rowsOf(box.text)}
            value={box.text}
            onChange={(e) => update(box.id, (b) => retype(b, e.target.value))}
            className={AREA_CLASS}
          />
          {(box.type === 'list' || box.type === 'numbered') && (
            <p className="text-soma-sm text-soma-muted">One point on each line.</p>
          )}
          {hint === box.id && (
            <p role="status" className="text-soma-sm font-semibold text-soma-amber">
              Select some words in this box first.
            </p>
          )}
        </div>
      ))}
      {hasMore && <WordAction onClick={showMore}>Show 20 more</WordAction>}
      {!hasMore && (
        <div className="flex flex-wrap gap-x-6">
          <WordAction onClick={() => onChange([...boxes, newBox('paragraph')])}>
            Add paragraph
          </WordAction>
          <WordAction onClick={() => onChange([...boxes, newBox('heading')])}>
            Add heading
          </WordAction>
          <WordAction onClick={() => onChange([...boxes, newBox('list')])}>Add list</WordAction>
        </div>
      )}
      <Dialog
        open={linking !== null}
        title="Link for the selected words"
        onClose={() => setLinking(null)}
        actions={
          <>
            <WordAction onClick={() => setLinking(null)}>Cancel</WordAction>
            <WordAction onClick={() => finishLink(null)}>Remove link</WordAction>
            <FilledButton disabled={!addressOk} onClick={() => finishLink(address.trim())}>
              Add link
            </FilledButton>
          </>
        }
      >
        <Field
          label="Address, starting with https://, mailto: or tel:"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
      </Dialog>
    </div>
  );
}
