import type { Block, Span } from './content';
import { FOCUS } from './ui';

/** The server allows only these links (packages/station content). Checked again before showing. */
const SAFE_LINK = /^(https:\/\/|mailto:|tel:)/i;

const spans = (content: Span[]) =>
  content.map((span, i) => {
    const words = span.bold ? (
      <strong key={i}>{span.text}</strong>
    ) : (
      <span key={i}>{span.text}</span>
    );
    return span.href && SAFE_LINK.test(span.href) ? (
      <a
        key={i}
        href={span.href}
        rel="noopener noreferrer"
        className={`text-soma-pen underline underline-offset-4 ${FOCUS}`}
      >
        {words}
      </a>
    ) : (
      words
    );
  });

/** Headings, paragraphs and lists of a published page. */
export function RichBlocks({ blocks }: { blocks: Block[] }) {
  return (
    <div className="flex flex-col gap-3 break-words">
      {blocks.map((block, i) => {
        if (block.type === 'heading') {
          return block.level === 2 ? (
            <h2 key={i} className="pt-3 font-soma-head text-soma-h2 font-semibold">
              {block.text}
            </h2>
          ) : (
            <h3 key={i} className="pt-2 font-semibold">
              {block.text}
            </h3>
          );
        }
        if (block.type === 'paragraph') return <p key={i}>{spans(block.content)}</p>;
        const List = block.ordered ? 'ol' : 'ul';
        return (
          <List key={i} className={block.ordered ? 'list-decimal pl-6' : 'list-disc pl-6'}>
            {block.items.map((item, j) => (
              <li key={j}>{spans(item)}</li>
            ))}
          </List>
        );
      })}
    </div>
  );
}
