import { defineConfig } from '@playwright/test'

// The smoke spec only runs when a dev server URL is given, so CI without a
// running player skips it instead of failing.
export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:5194',
    headless: true,
    // A cached service worker would serve an older bundle and hide real regressions.
    serviceWorkers: 'block',
  },
  reporter: 'list',
})
