import { lazy, Suspense } from 'react';
import { useDark } from '@/lib/theme';

const Rendered = lazy(async () => {
  const [{ Markdown }, { createHighlightsPlugin }, dark, light] = await Promise.all([
    import('@pierre/words/react'),
    import('@pierre/words/highlights'),
    import('@pierre/highlights/themes/pierre-dark'),
    import('@pierre/highlights/themes/pierre-light'),
  ]);
  // One highlighter per theme, made once: token colours are written into the HTML.
  const plugins = {
    dark: { code: createHighlightsPlugin({ theme: dark.default }) },
    light: { code: createHighlightsPlugin({ theme: light.default }) },
  };
  return {
    default: ({ text }: { text: string }) => {
      const theme = useDark() ? 'dark' : 'light';
      return (
        <Markdown key={theme} mode="static" plugins={plugins[theme]}>
          {text}
        </Markdown>
      );
    },
  };
});

/** Agent-written Markdown. The renderer loads on first use; until then the text shows as is. */
export const AgentMarkdown = ({ text }: { text: string }) => (
  <div className="prose-agent">
    <Suspense fallback={<p className="whitespace-pre-wrap">{text}</p>}>
      <Rendered text={text} />
    </Suspense>
  </div>
);
