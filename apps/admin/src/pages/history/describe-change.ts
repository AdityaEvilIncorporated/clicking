import { formatInrPaise } from '../../lib/admin-api';

type Values = Record<string, unknown> | null;

const NAMES: Record<string, string> = {
  monthly_price_paise: 'Price a month',
  ends_at: 'Ends',
  data_mode: 'Data',
  dock_ids: 'Features',
};

const WORDS: Record<string, string> = {
  super_admin: 'Super Admin',
  editor: 'Editor',
  support: 'Support',
  past_due: 'past due',
};

function nameOf(key: string): string {
  const words = key.replaceAll('_', ' ');
  return NAMES[key] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

function say(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'none';
  if (value === true) return 'on';
  if (value === false) return 'off';
  if (typeof value === 'number' && key.endsWith('_paise')) return formatInrPaise(value);
  if (Array.isArray(value)) {
    return value.length > 0 ? value.map((v) => say(key, v)).join(', ') : 'none';
  }
  if (typeof value === 'object') {
    const parts = Object.entries(value).map(([name, v]) => `${nameOf(name)} ${say(name, v)}`);
    return parts.length > 0 ? parts.join(', ') : 'none';
  }
  const text = String(value);
  return WORDS[text] ?? text;
}

/** One line for each value that differs, for example "Status: active to past due". */
export function describeChange(before: Values, after: Values): string[] {
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
  return keys
    .filter((key) => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]))
    .map((key) => {
      const now = say(key, after?.[key]);
      if (!before) return `${nameOf(key)}: ${now}`;
      if (!after) return `${nameOf(key)}: was ${say(key, before[key])}`;
      return before[key] === undefined
        ? `${nameOf(key)}: ${now}`
        : `${nameOf(key)}: ${say(key, before[key])} to ${now}`;
    });
}
