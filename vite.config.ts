import { defineConfig } from 'vite-plus';

export default defineConfig({
  run: { cache: true },
  test: {
    include: ['apps/*/test/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
    testTimeout: 5_000,
  },
  lint: {
    plugins: ['typescript'],
    options: { typeAware: true, typeCheck: true },
    // components/ui is shadcn's code, added by its CLI: formatted with ours, not linted.
    ignorePatterns: ['**/dist/**', '**/build/**', 'docs/**', 'apps/console/src/components/ui/**'],
  },
  fmt: {
    singleQuote: true,
    semi: true,
    printWidth: 100,
    ignorePatterns: ['docs/**', '**/build/**'],
  },
});
