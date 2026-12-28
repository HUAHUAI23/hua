/** 桌面版独占数据目录，异常退出后仍能立即重新打开。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'

const holder = (home: string) => JSON.parse(readFileSync(join(home, 'hua.db.lock.json'), 'utf8')) as { program: string; pid: number }

function running(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
    throw error
  }
}

for (const target of ['桌面进程', '桌面进程和后台服务'] as const) {
  test(`强制结束${target}后立即重新打开，画布仍在`, async () => {
    await withApp(async ({ openCanvas, page, home, electron, restart, reopenCanvas }) => {
      await openCanvas()
      await page.getByRole('button', { name: /New node|新建节点/ }).click()
      await page.locator('[data-node-kind="text"]').click()
      await expect(page.locator('.react-flow__node-text')).toBeVisible()
      const previous = holder(home)
      expect(previous.program).toBe('desktop')

      const shell = electron().process()
      const exited = new Promise(resolve => { shell.once('exit', resolve) })
      if (target !== '桌面进程') process.kill(previous.pid, 'SIGKILL')
      shell.kill('SIGKILL')
      await exited

      // 旧的后台服务可能仍在收尾，新窗口等它放开数据后继续启动。
      const reopened = await restart()
      await reopenCanvas()
      await expect(reopened.locator('.react-flow__node-text')).toBeVisible()
      expect(holder(home).pid).not.toBe(previous.pid)
      expect(running(previous.pid)).toBe(false)
    })
  })
}
