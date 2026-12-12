import { chromium } from '/var/home/a/code/node_modules/playwright/index.mjs';

const browser = await chromium.launch({
  executablePath: '/home/a/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome',
  headless: true,
});

const context = await browser.newContext({
  viewport: { width: 1352, height: 900 },
  deviceScaleFactor: 1,
});

const page = await context.newPage();

await page.goto('http://127.0.0.1:3000/', { waitUntil: 'networkidle' });

// Wait for the SSE status to show "live" and for metric tiles to populate
await page.waitForSelector('#sse-status[data-state="live"]', { timeout: 15000 });
await page.waitForTimeout(3500);

await page.screenshot({
  path: '/var/home/a/code/observa/docs/screenshot.png',
  fullPage: false,
});

await browser.close();
console.log('screenshot saved');
