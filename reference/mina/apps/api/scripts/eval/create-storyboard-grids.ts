import { mkdir } from 'node:fs/promises'
import { chromium } from '@playwright/test'

// Deterministic visual fixtures; no user assets and no image generation service.
const directory = process.argv[2] ?? '/tmp/mina-storyboard-grids'
await mkdir(directory, { recursive: true })
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 370 }, deviceScaleFactor: 1 })
  const actions = ['Red ball rests left of the blue box.', 'Red ball rolls toward the blue box.',
    'Red ball stops in front of the blue box.', 'Red ball rolls behind the blue box.',
    'Red ball emerges to the right of the blue box.', 'Red ball stops beside a yellow flag.']
  for (let grid = 0; grid < 3; grid++) {
    await page.setContent(`<body style="margin:0;display:flex;font-family:Arial;background:white">${[grid * 2, grid * 2 + 1].map(i => `
      <section style="width:480px;height:370px;box-sizing:border-box;border:3px solid black;padding:16px">
        <h2>SHOT ${i + 1}</h2><svg viewBox="0 0 440 170">
        <path d="M0 145H440" stroke="black"/><circle cx="${[65, 135, 190, 230, 310, 380][i]}" cy="122" r="22" fill="#e31717"/>
        <rect x="215" y="66" width="68" height="79" fill="#1869e3"/>
        ${i === 5 ? '<path d="M415 145V40" stroke="black"/><path d="M415 40l-50 20 50 20" fill="#edc900"/>' : ''}</svg>
        <p style="font-size:20px">${actions[i]}</p>
      </section>`).join('')}</body>`)
    await page.screenshot({ path: `${directory}/grid-${grid + 1}.png` })
  }
} finally { await browser.close() }
console.log(`Created three synthetic storyboard grids in ${directory}`)
