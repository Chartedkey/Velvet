import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: process.env.VELVET_TEST_URL || 'http://127.0.0.1:8765',
    viewport: { width: 1440, height: 900 },
    launchOptions: { executablePath: process.env.VELVET_CHROMIUM || undefined },
    trace: 'retain-on-failure',
  },
  reporter: 'list',
});
