import type { ContentValue } from './api';
import type { RichBlock, RichSpan } from './rich';

const spans = (content: RichSpan[]) =>
  content.map((span, i) => {
    const words = span.bold ? (
      <strong key={i}>{span.text}</strong>
    ) : (
      <span key={i}>{span.text}</span>
    );
    // Shown as a link but not followed: a click here must not leave the unsaved text.
    return span.href ? (
      <span key={i} title={span.href} className="text-soma-pen underline">
        {words}
      </span>
    ) : (
      words
    );
  });

function Block({ block }: { block: RichBlock }) {
  if (block.type === 'heading') {
    return block.level === 2 ? (
      <h3 className="pt-2 text-soma-h2 font-semibold">{block.text}</h3>
    ) : (
      <h4 className="pt-1 font-semibold">{block.text}</h4>
    );
  }
  if (block.type === 'paragraph') return <p>{spans(block.content)}</p>;
  const List = block.ordered ? 'ol' : 'ul';
  return (
    <List className={block.ordered ? 'list-decimal pl-6' : 'list-disc pl-6'}>
      {block.items.map((item, i) => (
        <li key={i}>{spans(item)}</li>
      ))}
    </List>
  );
}

/** How a value will read. A picture is shown on a light and on a dark background. */
export function Preview({ value }: { value: ContentValue | null }) {
  if (!value) return <p className="text-soma-muted">Nothing to show yet.</p>;
  if ('data' in value) {
    const src = `data:${value.type};base64,${value.data}`;
    return (
      <div className="flex flex-wrap gap-4">
        <div className="bg-white p-4">
          <img src={src} alt="Logo on a light background" className="max-h-16 max-w-[240px]" />
        </div>
        <div className="bg-soma-ink p-4">
          <img src={src} alt="Logo on a dark background" className="max-h-16 max-w-[240px]" />
        </div>
      </div>
    );
  }
  if ('text' in value) return <p className="break-words bg-white p-4">{value.text}</p>;
  return (
    <div className="flex max-h-[420px] flex-col gap-2 overflow-y-auto break-words bg-white p-4">
      <h2 className="text-soma-title font-bold">{value.title}</h2>
      {value.body.map((block, i) => (
        <Block key={i} block={block} />
      ))}
    </div>
  );
}
