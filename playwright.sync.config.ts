import { defineConfig, devices } from '@playwright/test'
const qualification = Boolean(process.env.WORKOUT_G1_QUALIFICATION_ORIGIN)
export default defineConfig({
  testDir: './tests/sync-browser', fullyParallel: false, workers: 1, timeout: 60_000,
  ...(qualification ? { testMatch: 'g1-workout-write.spec.ts' } : { testIgnore: 'g1-workout-write.spec.ts', globalSetup: './tests/support/browser-setup.mjs' }),
  outputDir: './test-results-sync', reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5174/apps/workout/', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
