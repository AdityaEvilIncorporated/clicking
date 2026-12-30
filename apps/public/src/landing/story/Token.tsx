/* The paper token of the film: one torn edge, one number. */

const TEETH = 20;
const EDGE = Array.from(
  { length: TEETH },
  (_, i) => `L${240 - i * 12 - 6} 292 L${240 - (i + 1) * 12} 300`,
).join(' ');
const PAPER = `M0 0 H240 V300 ${EDGE} Z`;

export function Token({ n, tone = 'pen' }: { n: number; tone?: 'pen' | 'paper' }) {
  const pen = tone === 'pen';
  const ink = pen ? '#ffffff' : '#1d3fa8';
  return (
    <svg viewBox="0 0 240 300" className="st-token" aria-hidden="true" focusable="false">
      <path d={PAPER} fill={pen ? '#1d3fa8' : '#ffffff'} />
      <text x="20" y="42" fill={ink} fontSize="19" fontWeight="600" className="font-soma">
        Arogya Care Clinic
      </text>
      <rect x="20" y="58" width="200" height="2" fill={ink} />
      <text
        x="120"
        y="226"
        fill={ink}
        fontSize="180"
        fontWeight="700"
        letterSpacing="-6"
        textAnchor="middle"
        className="font-soma-head"
      >
        {n}
      </text>
    </svg>
  );
}

/** A headline whose sentences each start on a line of their own where there is room. */
export function Sentences({ text }: { text: string }) {
  return text.split(/(?<=[.!?])\s+/).map((sentence, i) => (
    <span key={i}>
      {i > 0 && ' '}
      <span className="inline-block">{sentence}</span>
    </span>
  ));
}
