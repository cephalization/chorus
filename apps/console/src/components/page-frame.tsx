/**
 * A page an agent generated, drawn in a frame. The frame is sandboxed without the console's
 * origin: the page's scripts run, but it cannot read the console's cookies or storage or call
 * its API as the signed-in person. The shared style sheet is put in where the page links it,
 * and the page is told the console's theme.
 */
import { PAGE_CSS, PAGE_STYLESHEET } from '@chorus/core/page-style';
import { useEffect, useMemo, useState } from 'react';
import { Spinner } from '@/components/ui/spinner';
import { rawUrl } from '@/lib/files';
import { useDark } from '@/lib/theme';

/** Generated pages are kept per session, under the notes. */
export const isPage = (path: string) => /^notes\/[^/]+-pages\/[^/]+\.html?$/i.test(path);

/** Larger than this, a page is not drawn. */
const MAX_BYTES = 5_000_000;

const LINK = new RegExp(
  `<link\\b[^>]*href=["'](?:\\./)?${PAGE_STYLESHEET.replace('.', '\\.')}["'][^>]*>`,
  'i',
);

/** The page with the shared style in place of its link, and the theme on its root element. */
export const prepare = (html: string, dark: boolean) => {
  const style = `<style>${PAGE_CSS}</style>`;
  let out = LINK.test(html)
    ? html.replace(LINK, style)
    : /<head[^>]*>/i.test(html)
      ? html.replace(/<head[^>]*>/i, (head) => `${head}${style}`)
      : `${style}${html}`;
  const theme = dark ? 'dark' : 'light';
  out = /<html[^>]*>/i.test(out)
    ? out.replace(/<html([^>]*)>/i, (_all, rest: string) => {
        const kept = rest.replace(/\sdata-theme=["'][^"']*["']/i, '');
        return `<html${kept} data-theme="${theme}">`;
      })
    : `<html data-theme="${theme}">${out}</html>`;
  return out;
};

export const PageFrame = ({ path, version }: { path: string; version: number }) => {
  const dark = useDark();
  const [html, setHtml] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let stale = false;
    fetch(`${rawUrl(path)}&v=${version}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`The page could not be read (HTTP ${res.status}).`);
        const text = await res.text();
        if (text.length > MAX_BYTES) throw new Error('This page is over 5 MB and is not drawn.');
        if (!stale) {
          setHtml(text);
          setError(undefined);
        }
      })
      .catch((e: unknown) => !stale && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      stale = true;
    };
  }, [path, version]);
  const doc = useMemo(() => (html === undefined ? undefined : prepare(html, dark)), [html, dark]);
  if (error) return <p className="text-stop p-6 text-sm">{error}</p>;
  if (doc === undefined) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  return (
    <iframe
      title={path.split('/').pop() ?? 'Page'}
      srcDoc={doc}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      className="bg-background h-full w-full border-0"
    />
  );
};
