/** REL-4 仅在独立桌面进程中运行，默认串行采集三轮。 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { cpus, release, totalmem } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'playwright/test'
import { withApp } from '../fixtures.ts'
import { retention } from './memory.ts'
import { coldInput, visit } from './paths.ts'
import { seedImages } from './seed-images.mjs'

const seedPlugin = `
- insert:
    - id: rel-4
      name: ${JSON.stringify(join(import.meta.dirname, 'seed.mjs'))}
`
const short = process.env.REL4_SMOKE === '1'
const samples: Record<string, number>[] = []

function mediaTimes(home: string) {
  const database = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const originals = database.prepare(`SELECT COUNT(*) AS files, MAX(last_verified_at)-MIN(last_verified_at) AS spanMs
      FROM media_local_state WHERE availability='available'`).get()
    expect(originals?.files).toBe(2000)
    const thumbnails = database.prepare(`SELECT status, COUNT(*) AS files, MAX(updated_at)-MIN(created_at) AS spanMs
      FROM media_derivations GROUP BY status`).all()
    return { originals, thumbnails }
  } finally {
    database.close()
  }
}

test.describe.configure({ mode: 'serial' })
for (let index = 1; index <= (short ? 1 : 3); index++) {
  test(`REL-4 大数据桌面基准 ${String(index)}`, async () => {
    let start = 0
    const stages: Record<string, number> = {}
    await withApp(async app => {
      const control = join(app.home, 'rel-4')
      await writeFile(join(control, 'start'), '')
      const output = join(control, 'result.json')
      await expect.poll(() => existsSync(output), { timeout: 600_000 }).toBe(true)
      const result: { projects: string[]; longSession: string; error?: string } = JSON.parse(await readFile(output, 'utf8'))
      if (result.error) throw new Error(result.error)
      const page = await app.restart('replay', async () => {
        const file = join(app.home, 'providers.yml')
        const profile = await readFile(file, 'utf8')
        expect(profile).toContain(seedPlugin)
        await writeFile(file, profile.replace(seedPlugin, ''))
        await seedImages(app.home, result.projects)
        start = performance.now()
      })
      stages.root = performance.now() - start
      const coldMs = await coldInput(page, start)
      const versions = await app.electron().evaluate(() => ({
        electron: process.versions.electron, chrome: process.versions.chrome,
      }))
      const machine = {
        ...versions, node: process.version, cpu: cpus()[0]?.model, cores: cpus().length, ram: totalmem(),
        kernel: release(), startupWindow: await page.evaluate(() => [innerWidth, innerHeight]),
      }
      await app.resizeWindow(1440, 900)
      console.log('startup', JSON.stringify({ coldMs, stages, machine }))
      const run = () => visit(page, result.longSession)
      const first = await run()
      const media = mediaTimes(app.home)
      console.log('first', JSON.stringify({ first, media }))
      const warm = await run()
      console.log('warm', JSON.stringify(warm))
      const memory = await retention(app.electron(), page, async () => { await run() }, short ? 0 : 60)
      const resultFile = test.info().outputPath('measurements.json')
      await writeFile(resultFile, JSON.stringify({ machine, stages, coldMs, first, media, warm, memory }, null, 2) + '\n')
      samples.push({
        coldMs, homeMs: first.landing.ms, galleryMs: first.gallery.ms, canvasMs: first.canvas.ms, dragFps: first.drag.fps,
        assetsMs: first.assets.ms, scrollFps: first.scroll.fps, sessionMs: first.session.ms,
        knowledgeMs: first.knowledge.ms, searchMs: first.search.ms, idleMiB: memory[0].rssMiB, hourMiB: memory.at(-1)!.rssMiB,
      })
    }, {
      onMainOutput(text) {
        if (!start) return
        for (const label of ['profile load started', 'profile startup started', 'profile startup completed']) {
          if (text.includes(label)) stages[label] = performance.now() - start
        }
      },
      prepareHome: async home => { await mkdir(join(home, 'rel-4')) },
      patch: seedPlugin,
    })
  })
}

test.afterAll(() => {
  if (samples.length !== 3) return
  for (const key of Object.keys(samples[0])) {
    const values = samples.map(row => row[key])
    console.log(key, JSON.stringify({ values, median: values.toSorted((a, b) => a - b)[1] }))
  }
})
