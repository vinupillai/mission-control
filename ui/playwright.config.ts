import { defineConfig, devices } from '@playwright/test';

/**
 * Runtime-parity smoke harness.
 *
 * Boots once against the running vite dev server (port 5173) which proxies
 * `/api/*` to FastAPI on 8765. Tests visit each route under both runtimes
 * and assert (a) no console errors, (b) no React error-boundary fallback,
 * (c) at least one numeric value rendered (i.e. the screen isn't a sea of
 * skeletons), and screenshot each surface for human review.
 *
 * The active runtime is set via localStorage before navigation — same key
 * the workspace switcher writes (`mc:prefs:v1.runtime.active.id`).
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false, // Tests share a server + cache; serialise.
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'off',
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
  },
  projects: [
    {
      name: 'chrome',
      // The bundled chromium-headless-shell requires macOS 12+; use the
      // user's installed Chrome instead so the harness works on macOS 11.
      use: { ...devices['Desktop Chrome'], channel: 'chrome' },
    },
  ],
  expect: {
    timeout: 8_000,
  },
});
