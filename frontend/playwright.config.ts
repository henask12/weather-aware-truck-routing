import { defineConfig } from '@playwright/test'

// End-to-end test of the main flow against the production build, with the API mocked
// (e2e/fixtures), so it runs in CI with no network or API keys.
// PLAYWRIGHT_CHROME=/path/to/chrome uses an installed browser instead of Playwright's own.
export default defineConfig({
  testDir: 'e2e',
  timeout: 45_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: 'http://127.0.0.1:4174',
    viewport: { width: 1440, height: 900 },
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROME || undefined,
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'], // WebGL without a GPU
    },
  },
  webServer: {
    command: 'npx vite build && npx vite preview --host 127.0.0.1 --port 4174 --strictPort',
    url: 'http://127.0.0.1:4174',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
})
