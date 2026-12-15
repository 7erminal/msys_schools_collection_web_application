import { defineConfig } from 'vitest/config'

// Test-only config: keeps the app's Vite config untouched.
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
    setupFiles: ['vitest.setup.ts'],
    restoreMocks: true,
  },
})
