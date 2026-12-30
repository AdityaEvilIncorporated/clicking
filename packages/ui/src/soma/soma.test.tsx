import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { colors } from '../../tokens';
import {
  Area,
  Choice,
  Dialog,
  Field,
  FilledButton,
  Frame,
  Logo,
  LongList,
  MessageLine,
  OfflineMessage,
  OnOff,
  OpeningSoma,
  RecordingBars,
  RecordingTimer,
  SelectField,
  SkeletonRows,
  Table,
  Tabs,
  WordAction,
  barScale,
} from './index';
import { nextIndex } from './keys';

const html = renderToStaticMarkup;
const noop = () => undefined;
const items = Array.from({ length: 45 }, (_, i) => ({ id: i + 1, name: `Row ${i + 1}.` }));

describe('Soma controls', () => {
  it('draws a filled button and a word action', () => {
    expect(html(<FilledButton>Give token</FilledButton>)).toContain('bg-soma-pen');
    const busy = html(<FilledButton busy>Print</FilledButton>);
    expect(busy).toContain('disabled');
    expect(busy).toContain('aria-busy="true"');
    // The spinner comes only after a moment.
    expect(busy).not.toContain('soma-spin');
    const word = html(<WordAction>More</WordAction>);
    expect(word).toContain('type="button"');
    expect(word).not.toContain('bg-soma-pen');
  });

  it('labels a field and says what is wrong in words', () => {
    const out = html(<Field label="Phone" error="Enter 10 digits" />);
    expect(out).toMatch(/<label for="[^"]+"/);
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain('Enter 10 digits');
    const select = html(
      <SelectField label="Sex">
        <option>Female</option>
      </SelectField>,
    );
    expect(select).toContain('<select');
  });

  it('chooses nothing until the person does', () => {
    const out = html(
      <Choice
        label="Pay by"
        value={null}
        onChange={noop}
        options={[
          { value: 'cash', label: 'Cash' },
          { value: 'upi', label: 'UPI' },
        ]}
      />,
    );
    expect(out).not.toContain('aria-checked="true"');
    expect(out.match(/tabindex="0"/g)).toHaveLength(1);
  });

  it('moves through choices and tabs with the keys', () => {
    expect(nextIndex('ArrowRight', 2, 3)).toBe(0);
    expect(nextIndex('ArrowLeft', 0, 3)).toBe(2);
    expect(nextIndex('End', 0, 3)).toBe(2);
    expect(nextIndex('a', 0, 3)).toBeNull();
    const out = html(
      <Tabs
        label="Queue"
        value="print"
        onChange={noop}
        tabs={[
          { id: 'waiting', label: 'Waiting', content: 'first panel' },
          { id: 'print', label: 'To print', content: 'second panel' },
        ]}
      />,
    );
    expect(out).toContain('second panel');
    expect(out).not.toContain('first panel');
    expect(out).toContain('aria-selected="true"');
  });

  it('draws 20 rows of a list and of a table, then offers 20 more', () => {
    const list = html(
      <LongList label="Waiting" items={items} itemKey={(r) => r.id} renderItem={(r) => r.name} />,
    );
    expect(list.match(/<li/g)).toHaveLength(20);
    expect(list).toContain('Show 20 more');
    // Rows drawn with the list do not move.
    expect(list).not.toMatch(/soma-in\b/);
    const table = html(
      <Table
        caption="Bills"
        rows={items}
        rowKey={(r) => r.id}
        columns={[
          { id: 'name', header: 'Name', cell: (r) => r.name },
          { id: 'due', header: 'Due', cell: () => '₹0', numeric: true },
        ]}
      />,
    );
    expect(table.match(/scope="row"/g)).toHaveLength(20);
    expect(table).toContain('Show 20 more');
    const short = html(
      <LongList
        label="Waiting"
        items={items.slice(0, 3)}
        itemKey={(r) => r.id}
        renderItem={(r) => r.name}
      />,
    );
    expect(short).not.toContain('more');
  });

  it('keeps a closed dialog empty and names an open one', () => {
    const closed = html(
      <Dialog open={false} title="Remove?" onClose={noop} actions={null}>
        Body
      </Dialog>,
    );
    expect(closed).not.toContain('Remove?');
    const open = html(
      <Dialog open title="Remove?" onClose={noop} actions={null}>
        Body
      </Dialog>,
    );
    expect(open).toContain('aria-labelledby');
    expect(open).toContain('Remove?');
  });

  it('words the no-internet line as docs/DESIGN.md says', () => {
    const design = "You can read this page. Changes can't be saved until it is back.";
    const out = html(<OfflineMessage offline />);
    expect(out).toContain('No internet.');
    expect(out).toContain(design.replace("'", '&#x27;'));
    expect(out).not.toContain('saved on this computer');
    expect(html(<OfflineMessage offline keepsChanges />)).toContain('saved on this computer');
    expect(html(<OfflineMessage offline={false} />)).toBe('');
    expect(html(<MessageLine tone="danger" lead="Allergy." />)).toContain('role="alert"');
  });

  it('draws the page frame with the current page marked', () => {
    const out = html(
      <Frame
        current="desk"
        clinicName="Test Clinic"
        items={[
          { id: 'desk', label: 'Front desk', href: '/reception' },
          { id: 'patients', label: 'Patients', href: '/patients' },
        ]}
      >
        work
      </Frame>,
    );
    expect(out).toContain('soma');
    expect(out).toContain('md:flex-col');
    expect(out.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html(<Area tone="band">x</Area>)).toContain('bg-soma-band');
  });

  it('says On or Off in words', () => {
    expect(html(<OnOff label="TV board" checked onChange={noop} />)).toContain('>On<');
    expect(html(<OnOff label="TV board" checked={false} onChange={noop} />)).toContain('>Off<');
  });

  it('draws the name, the loading shapes and the recording pieces', () => {
    expect(html(<Logo />)).toContain('>soma<');
    expect(html(<OpeningSoma />)).toContain('aria-label="Opening Soma"');
    expect(html(<SkeletonRows rows={3} label="Loading" />).match(/min-h-\[56px\]/g)).toHaveLength(
      3,
    );
    expect(html(<RecordingBars getLevel={() => 1} bars={8} />).match(/w-\[3px\]/g)).toHaveLength(8);
    expect(html(<RecordingTimer getElapsedMs={() => 0} />)).toContain('role="timer"');
  });

  it('keeps bar heights inside the bar for any level', () => {
    expect(barScale(0)).toBeCloseTo(0.14);
    expect(barScale(1)).toBe(1);
    expect(barScale(7)).toBe(1);
    expect(barScale(-1)).toBeCloseTo(0.14);
    expect(barScale(Number.NaN)).toBeCloseTo(0.14);
  });

  it('adds the new colours beside the old ones', () => {
    expect(colors['soma-pen']).toBe('#1D3FA8');
    expect(colors['soma-muted']).toBe('#565D6B');
    expect(colors['clinical-teal']).toBe('#0F766E');
  });

  it('bundles fonts and animates only transform and opacity', () => {
    const css = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../styles/soma.css'),
      'utf8',
    );
    expect(css).not.toContain('googleapis');
    expect(css).toContain("@import '@fontsource/mukta/400.css';");
    expect(css).toContain("@import '@fontsource/anek-latin/700.css';");
    const frames = css.match(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})+\s*\}/g) ?? [];
    expect(frames).toHaveLength(12);
    for (const frame of frames) {
      for (const [, property] of frame.matchAll(/^\s*([a-z-]+):/gm)) {
        expect(['opacity', 'transform']).toContain(property);
      }
    }
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });
});
