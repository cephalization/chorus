import { useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();
const isDark = () => document.documentElement.classList.contains('dark');

export const toggleTheme = () => {
  const dark = !isDark();
  document.documentElement.classList.toggle('dark', dark);
  // The browser's own bars follow: the same two colours as in index.html.
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? '#0c0e12' : '#f9fafb');
  try {
    localStorage.setItem('chorus-theme', dark ? 'dark' : 'light');
  } catch {
    // Private windows: the choice lasts for this page.
  }
  for (const l of listeners) l();
};

/** Whether the dark theme is on. The class is set before first paint, in index.html. */
export const useDark = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, isDark);
