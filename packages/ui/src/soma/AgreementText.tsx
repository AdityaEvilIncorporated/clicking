import { cn } from '../utils/cn';

export type AgreementTextBlock =
  { p: string } | { list: string[] } | { steps: string[] } | { rows: [string, string][] };

export interface AgreementTextPart {
  title: string;
  blocks: AgreementTextBlock[];
}

function Block({ block }: { block: AgreementTextBlock }) {
  if ('p' in block) return <p>{block.p}</p>;
  if ('rows' in block) {
    return (
      <dl className="flex flex-col">
        {block.rows.map(([name, value]) => (
          <div
            key={name}
            className="flex flex-wrap justify-between gap-x-6 border-b border-soma-line py-2"
          >
            <dt className="text-soma-muted">{name}</dt>
            <dd className="font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    );
  }
  const List = 'steps' in block ? 'ol' : 'ul';
  const items = 'steps' in block ? block.steps : block.list;
  return (
    <List
      className={cn('flex flex-col gap-1.5 pl-5', 'steps' in block ? 'list-decimal' : 'list-disc')}
    >
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </List>
  );
}

/** The words of an agreement, the same for the clinic's owner and for the admin's preview. */
export function AgreementText({ parts }: { parts: readonly AgreementTextPart[] }) {
  return (
    <div className="flex flex-col gap-7 font-soma text-soma-md text-soma-ink">
      {parts.map((part) => (
        <section key={part.title} aria-label={part.title} className="flex flex-col gap-3">
          <h2 className="text-soma-h2 font-semibold">{part.title}</h2>
          {part.blocks.map((block, i) => (
            <Block key={i} block={block} />
          ))}
        </section>
      ))}
    </div>
  );
}
