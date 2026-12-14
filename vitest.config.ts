import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
export default defineConfig({
  resolve: {
    alias: {
      // DSH packages the browser entry as a loader registration. Use its source in jsdom.
      '@deepseek-ai/dsh-client-ui-primitives/client': fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts')),
    },
  },
  test: {
    setupFiles: ['tests/setup.ts'],
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['tests/{host,shared}/**/*.spec.ts', 'tests/client/**/*.node.spec.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'client',
          environment: 'jsdom',
          include: ['tests/client/**/*.spec.{ts,tsx}'],
          exclude: ['**/*.node.spec.ts'],
        },
      },
    ],
    testTimeout: 15000,
    sequence: { hooks: 'stack' },
    server: { deps: { inline: ['@deepseek-ai/dsh-client-ui-primitives'] } },
  },
})
