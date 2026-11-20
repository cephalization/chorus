import { useSyncExternalStore } from 'react';

/** Whether the window is at least `minWidth` pixels wide. */
export const useWide = (minWidth = 1100) => {
  const query = `(min-width: ${minWidth}px)`;
  return useSyncExternalStore(
    (listener) => {
      const media = matchMedia(query);
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    },
    () => matchMedia(query).matches,
  );
};
