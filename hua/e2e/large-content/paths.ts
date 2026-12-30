/** 各计时终点均要求用户可见的内容，并留出一次绘制机会。 */
import { expandSidebar } from '../helpers/sidebar.ts'
import type { Page } from 'playwright/test'
import { motion } from './motion.ts'

function home(page: Page) {
  return page.getByRole('button', { name: /^(New session|新建会话)$/iu }).first().click()
}

async function painted(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
}

// 从真实输入开始，排除 Playwright 在 300 个会话行中定位按钮的耗时。
async function measure(page: Page, act: () => Promise<void>, ready: () => boolean, event = 'pointerdown') {
  const timer = await page.evaluateHandle(type => {
    let start = 0
    const tasks: number[] = []
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (start && entry.startTime >= start) tasks.push(entry.duration)
      }
    })
    observer.observe({ type: 'longtask' })
    document.addEventListener(type, e => { start = e.timeStamp }, { once: true, capture: true })
    return () => {
      observer.disconnect()
      if (!start) throw new Error('没有收到输入事件')
      return { ms: performance.now() - start, longTaskMs: tasks.reduce((a, b) => a + b, 0), longestMs: Math.max(0, ...tasks) }
    }
  }, event)
  try {
    await act()
    await page.waitForFunction(ready, undefined, { timeout: 120_000 })
    await painted(page)
    return await timer.evaluate(stop => stop())
  } finally {
    await timer.dispose()
  }
}

/**
 * @param page - 冷启动的主窗口。
 * @param start - 启动 Electron 前的单调时钟读数。
 * @returns 到输入内容可见的毫秒数。
 */
export async function coldInput(page: Page, start: number) {
  await home(page)
  const input = page.locator('[data-ordinary=true] [data-composer-input][contenteditable=true]')
  await input.fill('海港')
  await page.waitForFunction(() => document.querySelector('[data-ordinary=true] [data-composer-input]')?.textContent?.includes('海港'))
  await painted(page)
  const ms = performance.now() - start
  await input.fill('')
  return ms
}

function firstScreen() {
  const list = document.querySelector('[data-testid="hua-assets-list"]')
  if (!list?.parentElement) return false
  const { top, bottom } = list.parentElement.getBoundingClientRect()
  const visible = [...list.querySelectorAll('[data-testid="hua-library-image"]')].filter(item => {
    const box = item.getBoundingClientRect()
    return box.bottom > top && box.top < bottom && box.width > 0
  })
  return visible.length > 0 && visible.every(item => {
    const img = item.querySelector('img')
    return img && img.complete && img.naturalWidth > 0
  })
}

/**
 * @param page - 已打开默认空会话的主窗口。
 * @param long - 500 轮历史会话 ID。
 * @returns 页面切换、搜索与交互样本。
 */
export async function visit(page: Page, long: string) {
  const panel = (name: RegExp) => () => page.getByRole('navigation', { name: /^(Global panels|全局面板)$/u })
    .getByRole('button', { name }).click()
  const gallery = await measure(page, panel(/^(Canvas|画布)$/u),
    () => document.querySelectorAll('button[title^="海港画布-"]').length === 6)
  const canvas = await measure(page, () => page.getByTitle('海港画布-0', { exact: true }).click(),
    () => !!document.querySelector('canvas[data-nodes="1000"]')?.getBoundingClientRect().width)
  const drag = await motion(page, 'canvas')
  await expandSidebar(page)
  const assets = await measure(page, panel(/^(Assets|资产)$/u), firstScreen)
  const scroll = await motion(page, 'assets')
  const session = await measure(page, () => page.locator(`[data-row-key="session:${long}"]`).click(),
    () => !!document.querySelector<HTMLElement>('[data-ordinary=true]')?.innerText?.includes('镜头 500 定稿 · 10'))
  const knowledge = await measure(page, async () => {
    await panel(/^(Knowledge|知识库)$/u)()
    await page.getByTestId('hua-knowledge').getByRole('button', { name: /^外景地/u }).click()
  },
    () => document.querySelectorAll('[data-testid="hua-knowledge"] [data-file]').length === 500)
  const search = await measure(page, () => page.getByTestId('hua-knowledge').getByRole('searchbox').fill('REL4999'),
    () => !!document.querySelector<HTMLElement>('[data-testid="hua-knowledge"] ul')?.innerText.includes('潮位编号 REL4999 蓝色浮标'), 'input')
  const landing = await measure(page, () => home(page),
    () => /今天想创作什么|What would you like to create today/u.test(document.querySelector<HTMLElement>('[data-ordinary=true]')?.innerText ?? ''))
  return { gallery, canvas, drag, assets, scroll, session, knowledge, search, landing }
}
