import { useEffect, useSyncExternalStore } from 'react';

const useMedia = (query: string) =>
  useSyncExternalStore(
    (listener) => {
      const media = matchMedia(query);
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    },
    () => matchMedia(query).matches,
  );

/**
 * How the console is laid out, by the width of the window:
 *
 *   wide    1100 px and up   a bar along the top, a side panel, and tabs that can be split
 *   medium  820 to 1099 px   the bar along the top and a side panel, beside one set of tabs
 *                            (a folding phone open in landscape, a small tablet)
 *   narrow  under 820 px     the bar along the top with less in it, one set of tabs, and the
 *                            side panel as a sheet over them (a phone, a folding phone open
 *                            in portrait)
 */
export type Layout = 'wide' | 'medium' | 'narrow';
export const useLayout = (): Layout => {
  const wide = useMedia('(min-width: 1100px)');
  const medium = useMedia('(min-width: 820px)');
  return wide ? 'wide' : medium ? 'medium' : 'narrow';
};

/**
 * Whether there is little room: a phone-width window, or a short one (a phone on its side, a
 * folding phone open in landscape). Controls that can be smaller are, so that what people came
 * to read keeps the space.
 */
export const useCompact = () => useMedia('(max-width: 480px), (max-height: 600px)');

/** Whether the main input is a finger: there is no hover, and targets need to be larger. */
export const useTouch = () => useMedia('(pointer: coarse)');

/**
 * Keep `--app-height` on the root element at the height that is actually visible. On a phone
 * the on-screen keyboard covers the bottom of the page without changing its height, so a
 * page sized to the window has its message box under the keyboard. Sized to this variable,
 * the console ends where the keyboard begins. Opening or closing a folding phone changes it
 * too.
 */
export const useVisibleHeight = () => {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const root = document.documentElement;
    let frame = 0;
    const apply = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        root.style.setProperty('--app-height', `${Math.round(view.height)}px`);
        // Safari pans the page up to show a focused field. The console is already sized to
        // what is visible, so the page is put back.
        if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
      });
    };
    apply();
    view.addEventListener('resize', apply);
    view.addEventListener('scroll', apply);
    return () => {
      cancelAnimationFrame(frame);
      view.removeEventListener('resize', apply);
      view.removeEventListener('scroll', apply);
      root.style.removeProperty('--app-height');
    };
  }, []);
};
