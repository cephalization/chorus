/**
 * The one style sheet for pages the agents generate, and its description for the agent that
 * writes them. A page links `chorus-page.css`; the console puts this sheet in its place when it
 * draws the page, and sets `data-theme` on the root element to the console's own theme, so
 * every page looks like the console and like every other page, in light and dark.
 *
 * No imports: the console bundles this file.
 */
export const PAGE_STYLESHEET = 'chorus-page.css';

export const PAGE_CSS = /* css */ `
:root {
  color-scheme: light;
  --bg: oklch(0.985 0.002 250);
  --fg: oklch(0.2 0.012 255);
  --card: oklch(1 0 0);
  --muted: oklch(0.96 0.004 250);
  --muted-fg: oklch(0.5 0.014 255);
  --border: oklch(0.91 0.005 250);
  --primary: oklch(0.52 0.15 155);
  --primary-fg: oklch(0.99 0.01 155);
  --good: oklch(0.52 0.15 155);
  --warn: oklch(0.62 0.14 70);
  --bad: oklch(0.56 0.2 25);
  --info: oklch(0.52 0.15 250);
  --chart-1: var(--good);
  --chart-2: var(--info);
  --chart-3: var(--warn);
  --chart-4: oklch(0.55 0.17 300);
  --chart-5: var(--bad);
  --radius: 6px;
  --sans: 'Geist Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
  --mono: 'Geist Mono Variable', ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
}
:root[data-theme='dark'] {
  color-scheme: dark;
  --bg: oklch(0.155 0.008 255);
  --fg: oklch(0.93 0.006 250);
  --card: oklch(0.19 0.009 255);
  --muted: oklch(0.225 0.01 255);
  --muted-fg: oklch(0.68 0.014 255);
  --border: oklch(0.27 0.011 255);
  --primary: oklch(0.82 0.17 152);
  --primary-fg: oklch(0.18 0.03 155);
  --good: oklch(0.82 0.17 152);
  --warn: oklch(0.82 0.14 80);
  --bad: oklch(0.7 0.19 22);
  --info: oklch(0.74 0.12 245);
  --chart-4: oklch(0.74 0.14 300);
}
* { box-sizing: border-box; }
html { background: var(--bg); }
body {
  margin: 0;
  padding: 24px;
  color: var(--fg);
  background: var(--bg);
  font: 14px/1.6 var(--sans);
  -webkit-font-smoothing: antialiased;
  overflow-wrap: anywhere;
}
main, .page { max-width: 1100px; margin: 0 auto; }
h1 { font-size: 20px; line-height: 1.3; font-weight: 600; margin: 0 0 4px; letter-spacing: -0.01em; }
h2 { font-size: 15px; line-height: 1.4; font-weight: 600; margin: 28px 0 8px; }
h3 { font-size: 14px; font-weight: 600; margin: 20px 0 6px; }
p { margin: 0 0 12px; }
small, .muted { color: var(--muted-fg); }
.lede { color: var(--muted-fg); margin: 0 0 20px; }
a { color: var(--primary); text-decoration: underline; text-underline-offset: 2px; }
hr { border: 0; border-top: 1px solid var(--border); margin: 24px 0; }
ul, ol { margin: 0 0 12px; padding-left: 20px; }
li { margin: 2px 0; }
code, kbd, pre, .mono { font-family: var(--mono); font-size: 12px; }
code { background: var(--muted); border-radius: 3px; padding: 1px 4px; }
pre {
  background: var(--muted);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px;
  overflow-x: auto;
  line-height: 1.55;
  margin: 0 0 12px;
}
pre code { background: none; padding: 0; }

/* Tables: the default way to show rows. Wrap one in .scroll when it may be wide. */
table { width: 100%; border-collapse: collapse; font-size: 13px; margin: 0 0 16px; }
th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { font-weight: 500; color: var(--muted-fg); font-size: 12px; white-space: nowrap; }
tbody tr:hover { background: var(--muted); }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
/* Words in a cell break between words, not inside them: a narrow column stays readable. */
th, td { overflow-wrap: break-word; word-break: normal; }
.scroll { overflow-x: auto; }

/* Cards and grids. */
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 14px 16px;
  margin: 0 0 12px;
}
.card > :last-child { margin-bottom: 0; }
.card h2, .card h3 { margin-top: 0; }
.grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); margin: 0 0 16px; }
.grid > .card { margin: 0; }
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.spread { justify-content: space-between; }

/* A number with a label: counts, totals, durations. */
.stat .label { color: var(--muted-fg); font-size: 12px; }
.stat .value { font-size: 24px; line-height: 1.2; font-weight: 600; font-variant-numeric: tabular-nums; }

/* Badges: a state in a word. Add good, warn, bad or info for colour. */
.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  color: var(--muted-fg);
}
.badge.good { color: var(--good); border-color: color-mix(in oklab, var(--good) 35%, transparent); }
.badge.warn { color: var(--warn); border-color: color-mix(in oklab, var(--warn) 35%, transparent); }
.badge.bad { color: var(--bad); border-color: color-mix(in oklab, var(--bad) 35%, transparent); }
.badge.info { color: var(--info); border-color: color-mix(in oklab, var(--info) 35%, transparent); }
.good { color: var(--good); }
.warn { color: var(--warn); }
.bad { color: var(--bad); }
.info { color: var(--info); }

/* A note set apart from the text. Add good, warn or bad for colour. */
.note {
  border: 1px solid var(--border);
  border-left: 3px solid var(--info);
  border-radius: var(--radius);
  padding: 10px 12px;
  margin: 0 0 12px;
  background: var(--card);
  color: var(--fg);
}
.note.good { border-left-color: var(--good); }
.note.warn { border-left-color: var(--warn); }
.note.bad { border-left-color: var(--bad); }

/* Horizontal bars for comparing a few values: <div class="bar"><span style="width:62%"></span></div> */
.bar { height: 8px; background: var(--muted); border-radius: 999px; overflow: hidden; }
.bar > span { display: block; height: 100%; background: var(--primary); border-radius: 999px; }

/* Steps or a checklist: <ol class="steps"><li class="done">…</li><li class="now">…</li><li>…</li></ol> */
.steps { list-style: none; padding: 0; margin: 0 0 16px; }
.steps > li { position: relative; padding: 4px 0 4px 24px; }
.steps > li::before {
  content: '';
  position: absolute;
  left: 4px;
  top: 11px;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  border: 1.5px solid var(--muted-fg);
}
.steps > li.done::before { background: var(--good); border-color: var(--good); }
.steps > li.now::before { background: var(--info); border-color: var(--info); }
.steps > li.failed::before { background: var(--bad); border-color: var(--bad); }

/* Controls, for a page that filters or sorts what it shows. */
button, select, input {
  font: inherit;
  color: var(--fg);
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 5px 10px;
}
button { cursor: pointer; }
button:hover { background: var(--muted); }
button.primary { background: var(--primary); color: var(--primary-fg); border-color: transparent; }

/* On a phone: less margin, and a table that is wider than the screen scrolls sideways by
   itself instead of squeezing its columns to a letter each. */
@media (max-width: 640px) {
  body { padding: 14px; }
  h1 { font-size: 18px; }
  table { display: block; overflow-x: auto; -webkit-overflow-scrolling: touch; }
  th, td { min-width: 6.5em; }
  td.num, th.num { min-width: 0; }
  .grid { grid-template-columns: 1fr; }
  .stat .value { font-size: 20px; }
}

svg { max-width: 100%; height: auto; }
svg text { fill: var(--fg); font: 12px var(--sans); }
svg .axis, svg .grid-line { stroke: var(--border); }
`;

/** What the page writer is told about the style sheet. */
export const PAGE_STYLE_GUIDE = [
  `Link the shared style sheet and nothing else for looks: <link rel="stylesheet" href="${PAGE_STYLESHEET}">. Do not set fonts, page colours or a page background yourself, and do not load a CSS framework. The sheet follows the reader's light or dark theme; a colour you hard-code will be wrong in one of them.`,
  'It styles plain HTML: h1 (one, the title), h2, h3, p, ul, ol, table, pre, code, a, hr, button, select, input. Put the content in <main>.',
  'Classes: .lede (one sentence under the title); .muted; .card; .grid (cards side by side); .row and .spread (items on a line); .stat with .label and .value (a number with its label); .badge with .good .warn .bad or .info (a state in a word); .note with .good .warn or .bad (a remark set apart); .bar with a <span style="width:NN%"> inside (comparing a few values); ol.steps with li.done, li.now, li.failed (steps or a checklist); td.num and th.num (numbers, right-aligned); .scroll (around a wide table); .mono.',
  'Pages are read on phones as well as desks: from about 380 pixels wide to over 1000. Do not set widths in pixels on tables, cards or the page; a table wider than the screen scrolls sideways by itself, and .grid becomes one column. Give an SVG a viewBox and no fixed width, so that it shrinks to fit. Controls must work with a finger: nothing that needs hover.',
  'Colours for anything you draw yourself (SVG, canvas): the variables --fg, --muted-fg, --border, --card, --muted, --primary, --good, --warn, --bad, --info, and --chart-1 to --chart-5 for series. In SVG use them through CSS: style="fill: var(--chart-1)". SVG text is styled by the sheet.',
].join('\n');
