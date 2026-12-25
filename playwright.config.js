import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/e2e', timeout: 25 * 60e3, workers: 1, retries: 0, reporter: [['list']],
  webServer: process.env.APP_URL ? undefined : { command: 'npx vite preview --port 4173 --strictPort', port: 4173, reuseExistingServer: true },
  projects: [{ name: 'chromium' }, { name: 'webkit' }],
});
