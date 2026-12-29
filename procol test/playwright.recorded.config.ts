import { defineConfig } from "@playwright/test";

/**
 * Recorded API flows — the API twin of the sheet cases run in the browser (tests/recorded, flows in ./flows).
 * Its own config so it never touches the API suite's evidence (globalSetup clears reports/api-calls) or its report.
 *
 *   npm run test:flows                          every flow
 *   FLOW_SHEET=<sheet> FLOW_CASES=S1,PO-01 npm run test:flows
 *
 * Reports: reports/recorded-html (Playwright), reports/recorded/<sheet>/<case>.result.json (spine),
 * reports/recorded-junit.xml when CI or FLOW_JUNIT is set.
 */
const junit = process.env.FLOW_JUNIT && process.env.FLOW_JUNIT !== "1" ? process.env.FLOW_JUNIT : "reports/recorded-junit.xml";

export default defineConfig({
  testDir: "tests/recorded",
  // a flow is a chain of real writes on a shared environment: one at a time
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  // a replay creates records; a retry would create them twice — a failure is reported, not retried
  retries: 0,
  timeout: 120_000,
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: process.env.PLAYWRIGHT_HTML_OUTPUT_DIR ?? "reports/recorded-html" }],
    ...(process.env.CI || process.env.FLOW_JUNIT ? ([["junit", { outputFile: junit }]] as const) : []),
  ],
  outputDir: "test-results/recorded",
  use: { trace: "retain-on-failure" },
});
