import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
  timeout: 60000,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:5179",
    viewport: { width: 1260, height: 850 },
    channel: "chrome",
    permissions: ["microphone", "clipboard-read", "clipboard-write"],
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
      ],
    },
  },
  // A dedicated port, and never reuse a server the tests didn't start: another project's
  // dev server on 5173 would otherwise be tested instead of Voices.
  webServer: {
    command: "npx vite --host 127.0.0.1 --port 5179 --strictPort",
    url: "http://127.0.0.1:5179",
    reuseExistingServer: false,
  },
});
