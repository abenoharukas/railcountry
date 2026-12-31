// npm run build && npm run perf -- dist perf-results 3 300 (uses installed Chrome).
import { preview } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
const [dir = 'dist', output = 'perf-results', rounds = '3', frames = '300'] = process.argv.slice(2);
const server = await preview({ build: { outDir: resolve(dir) }, preview: { host: '127.0.0.1', port: 0 } });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  await mkdir(output, { recursive: true });
  for (let run = 1; run <= Number(rounds); run++) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    page.setDefaultTimeout(120000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' || m.text().includes('[chunks]')) console.error(m.text().slice(0, 350));
    });
    await page.addInitScript(() => {
      window.longTasks = [];
      new PerformanceObserver((list) =>
        window.longTasks.push(...list.getEntries().map((e) => [e.startTime, e.duration]))
      ).observe({ type: 'longtask', buffered: true });
    });
    await page.goto(server.resolvedUrls.local[0] + (process.env.PERF_QUERY || ''));
    await page.waitForFunction(() => window.__RAILCOUNTRY_APP__?.scene?.terrain);
    const meta = await page.evaluate(() => {
      const app = window.__RAILCOUNTRY_APP__,
        s = app.scene,
        gl = s.renderer.getContext();
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      s.finishConstructionImmediately();
      window.jobs = [];
      for (const name of [
        '_loadVisibleChunk',
        '_hydrateIntercityDetails',
        '_hydrateUrbanLine3D',
        '_stepProgressiveDetailHydration'
      ]) {
        const fn = s[name];
        if (!fn) continue;
        s[name] = function (...args) {
          const t = performance.now();
          try {
            return fn.apply(this, args);
          } finally {
            const elapsed = performance.now() - t;
            if (elapsed > 1) window.jobs.push([name, t, elapsed]);
          }
        };
      }
      return {
        state: app.state,
        engine: s.renderer.domElement.dataset.engine,
        options: location.search,
        load: performance.getEntriesByType('navigation')[0].loadEventEnd,
        ready: performance.now(),
        ua: navigator.userAgent,
        dpr: devicePixelRatio,
        gpu: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
        gpuTimer: !!gl.getExtension('EXT_disjoint_timer_query_webgl2')
      };
    });
    console.log(run, meta.gpu, meta.ready);
    for (const mode of (process.env.MODES || 'overview,first,station,move,track,ride').split(',')) {
      const result = await page.evaluate(
        async ([mode, n]) => {
          const s = window.__RAILCOUNTRY_APP__.scene;
          const frame = () => new Promise((r) => requestAnimationFrame(() => r(performance.now())));
          if (mode === 'lowDpr') {
            window.wasAdaptive = s._adaptive;
            s._adaptive = false;
            s.renderer.setPixelRatio(1.25);
          }
          if (mode === 'nativeDpr') {
            s._adaptive = window.wasAdaptive;
            s.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
          }
          if (mode === 'night') s.setTimeOfDay(22);
          if (mode === 'day') s.setTimeOfDay(14.5);
          if (mode === 'shadowsOff') s.renderer.shadowMap.enabled = false;
          if (mode === 'shadowsOn') s.renderer.shadowMap.enabled = true;
          const start = performance.now();
          if (mode === 'first') location.hash = 'cam=14337.5,-9862.5,12,45,0';
          if (mode === 'track' || mode === 'ride') s.followTrain(s.trainVisuals[0].simTrain.id, mode);
          const response = (await frame()) - start;
          let idle = 0;
          const intervals = [];
          const inputLatency = [];
          let t = start;
          if (mode !== 'first') {
            for (let i = 0; i < 20; i++) await frame();
            t = performance.now();
          }
          const sampleStart = t;
          for (let i = 0; i < (mode === 'first' ? 2000 : n); i++) {
            const inputStart = performance.now();
            if (mode === 'move') {
              s.orbitBy(0.005);
              s.renderer.domElement.dispatchEvent(
                new WheelEvent('wheel', {
                  deltaY: i % 60 < 30 ? -3 : 3,
                  clientX: 640,
                  clientY: 360,
                  cancelable: true
                })
              );
            }
            const now = await frame();
            if (mode === 'move') inputLatency.push(now - inputStart);
            intervals.push(now - t);
            t = now;
            const active = window.jobs.at(-1)?.[1] || 0;
            idle =
              now - active > 250 &&
              !s._chunkJobs?.pending &&
              !s._chunkJobs?.ready &&
              !s._worldChunks.some((c) => c.root.visible && c.detailTask)
                ? idle + 1
                : 0;
            if (mode === 'first' && idle >= 15) break;
          }
          await frame();
          const sorted = intervals.slice().sort((a, b) => a - b);
          return {
            response,
            ms: t - sampleStart,
            median: sorted[Math.floor(sorted.length / 2)],
            p95: sorted[Math.floor(sorted.length * 0.95)],
            max: sorted.at(-1),
            intervals,
            inputLatency,
            jobs: window.jobs.filter((x) => x[1] >= start),
            long: window.longTasks.filter((x) => x[0] >= start && x[0] < t),
            ratio: s.renderer.getPixelRatio(),
            stats: s.getPerfDiagnostics(),
            loaded: s.urbanData.loadedStats,
            memory: s.renderer.info.memory,
            heap: performance.memory?.usedJSHeapSize,
            worker: s._chunkJobs?.stats
          };
        },
        [mode, Number(frames)]
      );
      if (errors.length) throw Error(errors[0]);
      if (mode === 'first' && result.intervals.length === 2000) throw Error('Detail timeout');
      console.log(
        run,
        mode,
        ...['median', 'p95', 'max', 'ms'].map((k) => Math.round(result[k])),
        result.long.length,
        result.stats.triangles,
        result.loaded.bldgChunks
      );
      const file = output + '/' + run + '-' + mode;
      await writeFile(file + '.json', JSON.stringify({ meta, ...result }));
      if (run === 1) await page.screenshot({ path: file + '.jpg', quality: 80 });
    }
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
