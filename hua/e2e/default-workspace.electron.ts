/** Fresh product profile with isolated Linux account directories. */
import { statSync } from 'node:fs'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'

test.skip(process.platform !== 'linux', 'Linux XDG account fixture')

async function prepareHome(home: string, state: 'normal' | 'missing' | 'readonly') {
  const documents = join(home, 'Documents')
  await mkdir(join(home, '.config'), { recursive: true })
  await writeFile(join(home, '.config/user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Documents"\n')
  if (state === 'missing') return
  await mkdir(documents)
  if (state === 'readonly') await chmod(documents, 0o555)
}

for (const state of ['normal', 'missing', 'readonly'] as const) {
  test(`首次启动自动创建可写工作区 · ${state}`, async () => {
    await withApp(async ({ page, home }) => {
      const base = state === 'normal' ? join(home, 'Documents') : home
      const path = join(base, 'deepseek-harness', 'default-workspace')
      await expect.poll(() => statSync(path, { throwIfNoEntry: false })?.isDirectory()).toBe(true)
      await writeFile(join(path, 'draft.txt'), '初稿')
      await page.getByRole('button', { name: /^(New session|新建会话)$/u }).first().click()
      await expect(page.getByRole('button', { name: /^(Choose workspace|选择工作区)$/u })).toHaveText(/Default workspace|默认工作区/u)
    }, { models: 'product', prepareHome: home => prepareHome(home, state) })
  })
}
