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
    ignorePatterns: ['**/dist/**', 'docs/**'],
  },
  fmt: {
    singleQuote: true,
    semi: true,
    printWidth: 100,
    ignorePatterns: ['docs/**'],
  },
});
