/** 旧测试数据库在桌面 Host 加载插件之前进入启动恢复页。 */
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron, expect, test } from 'playwright/test'
import { dataVersionStatus } from '../packages/foundation/db/src/data-version.ts'
import { desktopProject, waitForInitialSession } from './fixtures.ts'

test('旧测试数据可以整目录保留后重新开始', async ({}, info) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'hua-version-'))
  const home = join(root, 'data')
  const userData = home
  const profile = join(root, 'data-Electron')
  try {
    const { desktop, executablePath, projectDir } = desktopProject(root)
    await mkdir(join(profile, 'desktop'), { recursive: true })
    await writeFile(join(profile, 'desktop/locale-cache'), 'zh-CN')
    await mkdir(home)
    const path = join(home, 'hua.db')
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE hua_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    db.close()
    const original = await readFile(path)
    await writeFile(join(home, 'media.txt'), '原件')
    const launch = () => _electron.launch({
      executablePath, cwd: desktop,
      args: ['--disable-gpu', '--disable-background-networking', '--user-data-dir=' + userData, desktop],
      env: {
        ...process.env, HOME: root, XDG_CONFIG_HOME: join(root, '.config'), HUA_HOME: home, DSH_HOME: join(home, 'dsh'),
        HUA_MODEL_MODE: 'mock',
        DSH_DESKTOP_USER_DATA_DIR: userData, DSH_DESKTOP_DSH_DIR: projectDir, DSH_DESKTOP_PRIMARY_RUNTIME_DIR: join(root, 'primary-runtime'),
        DSH_DESKTOP_OPEN_DEVTOOLS: '0', DSH_DESKTOP_HOST_STDERR: '1', HUA_DESKTOP_PROFILE_DIR: join(home, 'profiles/hua'),
      },
    })
    const app = await launch()
    let exited = false
    app.once('close', () => { exited = true })
    try {
      const page = await app.firstWindow()
      expect(await app.evaluate(({ app: main }) => [main.getPath('userData'), main.getPath('sessionData')]))
        .toEqual([profile, profile])
      await page.waitForURL('dsh-app://app/', { waitUntil: 'commit' })
      const dialogUrl = 'dsh-app://shell/update-dialog.html'
      const findDialog = () => app.context().pages().find(item => item.url() === dialogUrl)
      await expect.poll(() => findDialog() !== undefined).toBe(true)
      const overlay = findDialog()
      if (!overlay) throw new Error('启动恢复页已关闭')
      await expect(overlay.locator('h1')).toContainText('这份测试数据来自旧版本')
      const detail = overlay.locator('#detail')
      await expect(detail).toContainText('模型连接和密钥')
      await expect(detail).toContainText('工作区文件夹中的用户文件不受影响')
      const archivePath = async () => (await detail.innerText()).split('\n').find(line => line.startsWith(join(root, 'Hua-')))
      const archive = await archivePath()
      if (!archive) throw new Error('未说明保留位置')
      await expect(overlay.locator('#actions button')).toHaveText(['重新开始', '退出'])
      for (const theme of ['light', 'dark'] as const) {
        await overlay.emulateMedia({ colorScheme: theme })
        await page.emulateMedia({ colorScheme: theme })
        await expect.poll(() => overlay.locator('body').evaluate(el => el.hasAttribute('data-ds-dark-theme'))).toBe(theme === 'dark')
        await overlay.screenshot({ path: info.outputPath(theme + '.png'), fullPage: true, animations: 'disabled' })
      }
      await mkdir(dirname(archive))
      const start = overlay.getByRole('button', { name: '重新开始' })
      await start.click()
      await expect(detail).toContainText('EEXIST')
      expect(await readFile(path)).toEqual(original)
      const retry = await archivePath()
      if (!retry || retry === archive) throw new Error('重试时没有新的保留路径')
      await overlay.keyboard.press('Tab')
      await expect(overlay.locator('#close')).toBeFocused()
      // 用测试启动器重开，确保新进程仍在同一个临时环境内。
      await app.evaluate(({ app: main }) => { main.relaunch = () => {} })
      const closed = app.waitForEvent('close')
      await start.click()
      await closed
      expect(await readFile(join(retry, 'hua.db'))).toEqual(original)
      expect(await readFile(join(retry, 'media.txt'), 'utf8')).toBe('原件')
      expect(await readdir(home)).not.toContain('hua.db')
    } finally {
      if (!exited) await app.close()
    }
    const next = await launch()
    try {
      const page = await next.firstWindow()
      await page.waitForURL('dsh-app://app/', { waitUntil: 'commit' })
      await waitForInitialSession(page)
    } finally {
      await next.close()
    }
    // Host 初始化 SQLite 时文件已存在，等它退出后再核对落盘版本。
    expect(dataVersionStatus(path)).toBe('current')
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
