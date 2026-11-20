import { lazy, Suspense } from 'react';

const Rendered = lazy(async () => {
  const { Markdown } = await import('@pierre/words/react');
  return { default: ({ text }: { text: string }) => <Markdown mode="static">{text}</Markdown> };
});

/** Agent-written Markdown. The renderer loads on first use; until then the text shows as is. */
export const AgentMarkdown = ({ text }: { text: string }) => (
  <div className="prose-agent">
    <Suspense fallback={<p className="whitespace-pre-wrap">{text}</p>}>
      <Rendered text={text} />
    </Suspense>
  </div>
);
