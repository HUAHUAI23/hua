import { chromium } from 'playwright-core'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

const contentTypes = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' }
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.route('http://canvas.fixture/**', async route => {
    const path = new URL(route.request().url()).pathname
    const filename = path === '/' ? '/index.html' : path
    const contentType = contentTypes[extname(filename)]
    if (!contentType) throw new Error('Unexpected benchmark resource ' + filename)
    await route.fulfill({ contentType, body: await readFile(new URL('./dist' + filename, import.meta.url)) })
  })
  const dense = process.argv.includes('--dense')
  const baseline = process.argv.includes('--baseline')
  const samples = []
  for (let trial = 0; trial < 21; trial++) {
    await page.goto(dense ? 'http://canvas.fixture/?dense' + (baseline ? '&baseline' : '') : 'http://canvas.fixture/')
    await page.evaluate(() => window.startCanvas())
    await page.waitForFunction(() => window.bench.ready && (document.querySelector('canvas[data-nodes="1000"][data-edges="999"]') || window.flow?.getNodes().length === 1000 && window.flow?.getEdges().length === 999 && document.querySelector('.react-flow__node')))
    const result = await page.evaluate(() => ({ ...window.bench, visible: Number(document.querySelector('canvas[data-nodes]')?.dataset.nodes) || document.querySelectorAll('.react-flow__node').length }))
    if (trial > 0) samples.push(result)
  }
  const gestures = await page.evaluate(async dense => {
    const results = []
    for (const mode of ['pan', 'zoom']) {
      const durations = []
      const start = await new Promise(resolve => requestAnimationFrame(resolve))
      let previous = start
      await new Promise(resolve => {
        const frame = now => {
          durations.push(now - previous)
          previous = now
          const seconds = (now - start) / 1000
          if (seconds >= 5) return resolve()
          const position = (1 + Math.sin(seconds * Math.PI)) / 2
          const zoom = dense ? 0.13 + 0.22 * position : 0.8 + 0.4 * position
          const viewport = mode === 'pan'
            ? { x: -600 * position, y: -100 * position, zoom: dense ? 0.18 : 1 }
            : { x: 720 - 3800 * zoom, y: 450 - 1200 * zoom, zoom }
          void window.flow.setViewport(viewport)
          requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      })
      results.push({ mode, durations })
    }
    return results
  }, dense)
  const percentile = (values, p) => values.toSorted((a,b) => a-b)[Math.ceil(values.length * p) - 1]
  const opens = samples.map(result => result.openMs)
  console.log(JSON.stringify({ dense, baseline, browser: browser.version(), trials: opens.length, bytes: samples[0].bytes, visible: samples[0].visible,
    openMs: { median: percentile(opens, 0.5), p95: percentile(opens, 0.95), max: Math.max(...opens) },
    gestures: gestures.map(({mode,durations}) => ({ mode, frames: durations.length, fps: 1000 * durations.length / durations.reduce((a,b) => a+b,0), frameP95Ms: percentile(durations,0.95) })),
  }, null, 2))
} finally {
  await browser.close()
}
