export interface VitalsSparklineCardProps {
  label: string;
  values: readonly number[];
  unit: string;
  stroke?: string;
}

/**
 * Crisp inline SVG sparkline card matching Stitch A4 longitudinal trend aesthetics.
 * Displays latest reading in tabular monospace alongside min–max range.
 */
export function VitalsSparklineCard({
  label,
  values,
  unit,
  stroke = '#0F766E',
}: VitalsSparklineCardProps) {
  if (values.length === 0) {
    return (
      <div className="border border-light-outline-variant rounded-lg p-gutter-sm bg-light-surface-container-low flex items-center justify-between gap-gutter-sm">
        <div>
          <div className="font-label text-label-sm text-light-on-surface-variant">{label}</div>
          <div className="font-mono text-label-lg text-light-outline tabular-nums">—</div>
        </div>
        <span className="font-label text-label-sm text-light-outline">No readings</span>
      </div>
    );
  }

  const latest = values[values.length - 1] ?? 0;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const coords = values.map((v, i) => {
    const x = values.length === 1 ? 58 : (i / (values.length - 1)) * 108 + 4;
    const y = 24 - ((v - min) / span) * 18;
    return { x, y };
  });
  const points = coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
  const lastPoint = coords[coords.length - 1];

  return (
    <div className="border border-light-outline-variant rounded-lg p-gutter-sm bg-light-surface-container-low flex items-center justify-between gap-gutter-sm">
      <div className="min-w-0">
        <div className="font-label text-label-sm text-light-on-surface-variant">{label}</div>
        <div className="font-mono text-label-lg text-light-on-surface tabular-nums">
          {`${latest} ${unit}`}
        </div>
        {values.length > 1 && (
          <div className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
            {min === max ? `${min} ${unit}` : `${min}–${max} ${unit}`}
          </div>
        )}
      </div>
      <svg viewBox="0 0 116 28" className="w-24 h-7 shrink-0" aria-hidden="true">
        <polyline
          fill="none"
          stroke={stroke}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={points}
        />
        {lastPoint && (
          <circle cx={lastPoint.x.toFixed(1)} cy={lastPoint.y.toFixed(1)} r="2.5" fill={stroke} />
        )}
      </svg>
    </div>
  );
}
