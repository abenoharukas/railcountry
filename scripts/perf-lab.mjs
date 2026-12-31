import { build, preview } from 'vite';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
const outDir = await mkdtemp(join(tmpdir(), 'rail-lab-'));
console.log(outDir);
await build({ build: { target: 'esnext', outDir, rollupOptions: { input: 'meshlet-lab.html' } } });
const server = await preview({ build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const mode of process.argv.slice(2).length
    ? process.argv.slice(2)
    : ['meshlet', 'gpu', 'gl', 'meshlet&noGPU', 'meshlet&simulateLoss']) {
    const page = await browser.newPage({ viewport: { width: 1360, height: 1100 } });
    page.on('pageerror', (e) => console.error(e.message));
    let errors = 0;
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type()) && errors++ < 8) console.error(m.text().slice(0, 500));
    });
    await page.goto(server.resolvedUrls.local[0] + 'meshlet-lab.html?mode=' + mode, { timeout: 180000 });
    await page.waitForFunction(() => window.labResult, null, { timeout: 180000 });
    const { times, ...result } = await page.evaluate(() => window.labResult);
    console.log(mode, JSON.stringify(result));
    if (
      result.error ||
      (mode.includes('&') && result.mode !== 'gl') ||
      (result.mode === 'meshlet' && !result.meshlets?.clusters)
    ) {
      throw new Error(result.error || 'No confirmed meshlet work');
    }
    await writeFile(join(outDir, mode + '.json'), JSON.stringify({ ...result, times }));
    await page.locator('canvas').screenshot({ path: join(outDir, mode + '.jpg') });
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
