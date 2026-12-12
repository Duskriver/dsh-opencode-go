import { defineConfig } from 'vitest/config'
import { googleFetchVitePlugin } from './scripts/google-fetch-bridge.mjs'
export default defineConfig({
  plugins: [googleFetchVitePlugin()],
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
    server: { deps: { inline: ['@deepseek-ai/dsh-client-ui-primitives', 'opencode-go-pi-ai', '@google/genai'] } },
  },
})
