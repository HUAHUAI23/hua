/** Linux 下采集 Electron 全进程树的 RSS 和渲染进程的存活对象计数。 */
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import type { ElectronApplication, Page } from 'playwright/test'

function resident(pid: number) {
  const rows = execFileSync('ps', ['-e', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' })
  const children = new Map<number, number[]>()
  const rss = new Map<number, number>()
  for (const row of rows.trim().split('\n')) {
    const [id, parent, kb] = row.trim().split(/\s+/u).map(Number)
    const siblings = children.get(parent) ?? []
    siblings.push(id)
    children.set(parent, siblings)
    rss.set(id, kb)
  }
  const ids = [pid]
  for (const id of ids) ids.push(...children.get(id) ?? [])
  if (ids.length === 1) throw new Error('缺少 Electron 子进程')
  return { processes: ids.length, rssMiB: ids.reduce((sum, id) => sum + (rss.get(id) ?? 0), 0) / 1024 }
}

/**
 * @param app - 本次冷启动的 Electron 实例。
 * @param page - 当前主窗口。
 * @param exercise - 从创作首页开始并回到该页的一轮操作。
 * @param minutes - 采集时长，零仅检查空闲样本。
 * @returns 空闲、每隔五分钟及最后一次的内存记录。
 */
export async function retention(app: ElectronApplication, page: Page, exercise: () => Promise<void>, minutes: number) {
  const pid = app.process().pid
  if (!pid || process.platform !== 'linux') throw new Error('进程树 RSS 采样要求 Linux')
  const session = await page.context().newCDPSession(page)
  try {
    const samples = []
    await delay(15_000)
    const start = performance.now()
    for (let minute = 0; minute <= minutes; minute++) {
      if (minute > 0) {
        await exercise()
        const remaining = start + minute * 60_000 - performance.now()
        if (remaining <= 0) throw new Error('单轮操作超过一分钟，无法按约定负载采样')
        await delay(remaining)
      }
      if (minute % 5 !== 0) continue
      const { nodes, jsEventListeners } = await session.send('Memory.getDOMCounters')
      const sample = { seconds: (performance.now() - start) / 1000, ...resident(pid), nodes, jsEventListeners }
      samples.push(sample)
      console.log('memory', JSON.stringify(sample))
    }
    return samples
  } finally {
    await session.detach()
  }
}
