import type { VitalsSparklines } from '../api/schemas';

const ROWS = [
  ['weight_kg', 'Weight', 'kg'],
  ['temp_f', 'Temperature', '°F'],
  ['bp_sys', 'Upper BP', 'mmHg'],
  ['pulse', 'Pulse', 'bpm'],
  ['spo2', 'SpO2', '%'],
] as const;

function linePoints(values: readonly number[], min: number, max: number): string {
  const span = max - min || 1;
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * 108 + 4;
      const y = 24 - ((v - min) / span) * 18;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

/** The latest value of each measure, with its range and line once there is more than one. */
export function VitalsTrends({ series }: { series: VitalsSparklines }) {
  const measured = ROWS.filter(([key]) => series[key].length > 0);
  if (measured.length === 0) return null;
  return (
    <dl className="tabular-nums">
      {measured.map(([key, label, unit]) => {
        const values = series[key];
        const min = Math.min(...values);
        const max = Math.max(...values);
        return (
          <div
            key={key}
            className="flex items-center justify-between gap-4 border-b border-soma-row py-2"
          >
            <div>
              <dt className="text-soma-sm text-soma-muted">{label}</dt>
              <dd>
                <strong className="font-semibold">{`${values.at(-1)} ${unit}`}</strong>
                {min !== max && (
                  <span className="text-soma-sm text-soma-muted">{`, between ${min} and ${max}`}</span>
                )}
              </dd>
            </div>
            {values.length > 1 && (
              <svg
                viewBox="0 0 116 28"
                className="h-7 w-28 shrink-0 text-soma-pen"
                aria-hidden="true"
              >
                <polyline
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={linePoints(values, min, max)}
                />
              </svg>
            )}
          </div>
        );
      })}
    </dl>
  );
}
