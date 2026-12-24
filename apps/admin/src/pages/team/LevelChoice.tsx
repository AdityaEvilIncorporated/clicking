import { Choice } from '@clinic-os/ui';
import type { AdminLevel } from '../../lib/admin-api';
import { LEVELS, LEVEL_WORDS } from '../../lib/admin-level';

export interface LevelChoiceProps {
  value: AdminLevel | null;
  onChange: (level: AdminLevel) => void;
}

export function LevelChoice({ value, onChange }: LevelChoiceProps) {
  return (
    <div>
      <Choice
        label="Can do"
        options={LEVELS.map((level) => ({ value: level, label: LEVEL_WORDS[level].name }))}
        value={value}
        onChange={onChange}
      />
      <p className="min-h-[3em] text-soma-muted">{value ? `${LEVEL_WORDS[value].can}.` : ''}</p>
    </div>
  );
}
