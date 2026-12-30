/** 真实桌面工作区、文件工具和 @ 文件引用共用同一份资料。 */
import { expandSidebar } from './helpers/sidebar.ts'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Page } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { createScriptedLlmServer } from './fixtures/three-shot-llm.ts'

test('知识库按需创建，助手用文件工具维护并通过 @ 引用外部修改的资料', async () => {
  const path = '知识库/港口/灯塔.md'
  const create = '把灯塔的设定存入知识库'
  const update = '请核对并修改这份资料'
  const external = '外部编辑器写入的雾笛'
  let beforeRead = ''
  let result = ''
  const failures: string[] = []
  await withApp(async ({ openCanvas, page, chat, home }) => {
    await openCanvas()
    const cwd = join(home, 'Documents', 'deepseek-harness', 'default-workspace')
    expect(existsSync(join(cwd, '知识库'))).toBe(false)
    await chat(create)
    await expect(page.getByText('资料已创建', { exact: true })).toBeVisible()
    expect(failures).toEqual([])
    expect(await readFile(join(cwd, path), 'utf8')).toBe('港口灯塔')
    await writeFile(join(cwd, path), external)

    const input = page.locator('main[data-mode] aside [data-composer-input][contenteditable=true]')
    await input.fill(update + ' @灯塔')
    await page.getByRole('option', { name: /灯塔\.md/ }).click()
    await expect(input.locator('[data-composer-chip]')).toContainText('灯塔.md')
    await page.getByRole('button', { name: /^(Send message|发送消息)$/ }).click()
    await expect(page.getByText('资料已更新', { exact: true })).toBeVisible()
    expect(failures).toEqual([])
    expect(beforeRead).toContain('工作区知识库清单')
    expect(beforeRead).toContain(path)
    expect(beforeRead).not.toContain(external)
    expect(result).toContain(external)
    expect(await readFile(join(cwd, path), 'utf8')).toBe('外部编辑器写入的灯光')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      const turn = blocks.findLastIndex(block => block.text?.includes(create) || block.text?.includes(update))
      if (turn < 0) return '好的'
      const results = blocks.slice(turn).filter(block => block.type === 'tool_result')
      failures.push(...results.filter(block => block.is_error).map(block => JSON.stringify(block.content)))
      if (blocks[turn]?.text?.includes(create)) {
        return results.length ? '资料已创建' : { name: 'write', input: { file_path: path, content: '港口灯塔' } }
      }
      if (!results.length) {
        beforeRead = blocks.map(block => block.text).join('\n')
        return { name: 'grep', input: { pattern: '雾笛', path: '知识库' } }
      }
      if (results.length === 1) return { name: 'read', input: { file_path: path } }
      if (results.length === 2) {
        result = JSON.stringify(results[1]?.content)
        return { name: 'edit', input: { file_path: path, old_string: '雾笛', new_string: '灯光' } }
      }
      return '资料已更新'
    }),
  })
})

test('启动时把旧资料迁入已登记的默认工作区', async () => {
  await withApp(async ({ openCanvas, home, restart }) => {
    await openCanvas()
    const original = '\uFEFF# 灯塔\r\n夜景  \r\n'
    const db = new DatabaseSync(join(home, 'hua.db'))
    try {
      db.exec("INSERT INTO knowledge_collections (id,name,created_at,updated_at,rev,origin_device_id) VALUES ('c','场景',1,1,1,'d')")
      db.prepare("INSERT INTO knowledge_entries VALUES ('e','c','file','灯塔.md',?,'h',1,1,NULL,1,'d')").run(original)
    } finally {
      db.close()
    }
    await restart()
    const path = join(home, 'Documents', 'deepseek-harness', 'default-workspace', '知识库', '场景', '灯塔.md')
    await expect.poll(() => existsSync(path)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(original)
    const migrated = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      expect(migrated.prepare('SELECT * FROM knowledge_entries').all()).toEqual([])
    } finally {
      migrated.close()
    }
  })
})

type Resize = (width: number, height: number) => Promise<unknown>

async function shots(page: Page, resize: Resize, name: string) {
  await page.mouse.move(0, 0)
  for (const [width, height, colorScheme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [1024, 700, 'light']] as const) {
    await resize(width, height)
    await page.emulateMedia({ colorScheme })
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).colorScheme + String(innerWidth))).toContain(String(width))
    await page.screenshot({ path: test.info().outputPath(`${name}-${String(width)}-${colorScheme}.png`), animations: 'disabled' })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

test('画布对话的斜杠菜单提供命令和技能', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await openCanvas()
    const composer = page.locator('main[data-mode] aside [data-composer-input][contenteditable=true]')
    await composer.click()
    await page.keyboard.type('/')
    const menu = page.locator('[data-composer-overlay]').getByRole('listbox')
    await expect(menu.getByRole('option', { name: /模型 model/ })).toBeVisible()
    await expect(menu.getByText('技能', { exact: true })).toBeVisible()
    await shots(page, resizeWindow, 'slash-menu')
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(composer).toHaveText('/')
  }, { patch: '- id: locale\n  config:\n    preference: zh\n' })
})

test('知识库页面直接编辑工作区文件，外部改动自动更新，冲突由用户选择', async () => {
  test.setTimeout(180_000)
  await withApp(async app => {
    const root = join(app.home, 'Documents', 'deepseek-harness', 'default-workspace', '知识库')
    const at = (path: string) => join(root, path)
    const read = (path: string) => readFile(at(path), 'utf8')
    const page = () => app.page.getByTestId('hua-knowledge')
    const button = (name: RegExp) => page().getByRole('button', { name })
    const dialog = (name: RegExp) => app.page.getByRole('dialog', { name })
    const item = (name: RegExp) => app.page.getByRole('menuitem', { name })
    const open = async () => {
      await expandSidebar(app.page)
      await app.page.getByRole('navigation', { name: /^(Global panels|全局面板)$/ }).getByRole('button', { name: /^(Knowledge|知识库)$/ }).click()
    }
    const body = () => page().getByRole('textbox', { name: /(^Content of|的正文$)/ })
    await app.openCanvas()
    await open()
    await expect(app.page.getByTestId('knowledge-empty')).toBeVisible()
    expect(existsSync(root)).toBe(false)
    await shots(app.page, app.resizeWindow, 'knowledge-empty')

    await button(/^(New|新建)$/).click()
    await item(/^(Paste text|粘贴文字)$/).click()
    const paste = dialog(/^(Paste text|粘贴文字)$/)
    await paste.getByLabel(/^(Name|名称)$/).fill('灯塔')
    await paste.getByLabel(/^(Text|正文)$/).fill('港口的灯塔建于 1908 年。\n\n夜里每 12 秒闪一次，起雾时鸣笛。\n守塔人姓林，只在换班时下山。')
    await paste.getByRole('button', { name: /^(Create|创建)$/ }).click()
    await expect(body()).toHaveValue(/^港口的灯塔/)
    expect(await read('灯塔.md')).toContain('守塔人姓林')

    // 其他程序新建的文件夹和资料自动出现。
    await mkdir(at('人物'), { recursive: true })
    await writeFile(at('人物/林守一.md'), '# 林守一\r\n\r\n四十七岁，守塔二十年。\r\n')
    await writeFile(at('世界观.txt'), '近海小镇，常年有雾。')
    await expect(button(/^林守一$/)).toBeVisible()
    await shots(app.page, app.resizeWindow, 'knowledge-content')

    await button(/^林守一$/).click()
    await body().press('Control+End')
    await body().pressSequentially('他怕海。')
    await expect.poll(() => read('人物/林守一.md')).toBe('# 林守一\r\n\r\n四十七岁，守塔二十年。\r\n他怕海。')

    await writeFile(at('人物/林守一.md'), '外部编辑器改写')
    await expect(body()).toHaveValue('外部编辑器改写')
    // 先断开写入窗口：本地输入后立刻由外部改写，自动保存不得覆盖。
    await body().fill('页面里的修改')
    await writeFile(at('人物/林守一.md'), '外部再次改写')
    await button(/^(Choose a version|选择版本)$/).click()
    const conflict = dialog(/^(Both versions changed|两边都有修改)$/)
    await expect(conflict).toContainText('页面里的修改')
    await expect(conflict).toContainText('外部再次改写')
    expect(await read('人物/林守一.md')).toBe('外部再次改写')
    await shots(app.page, app.resizeWindow, 'knowledge-conflict')
    await conflict.getByRole('button', { name: /^(Keep both|两份都保留)$/ }).click()
    await expect(body()).toHaveValue('外部再次改写')
    await expect(button(/^林守一(（我的修改）| \(my edits\))$/)).toBeVisible()

    const chooser = app.page.waitForEvent('filechooser')
    await button(/^(New|新建)$/).click()
    await item(/^(Import files|导入文件)$/).click()
    await (await chooser).setFiles([
      { name: '小说.txt', mimeType: 'text/plain', buffer: Buffer.from([0xb5, 0xc6, 0xcb, 0xfe]) },
      { name: '图.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0, 0]) },
    ])
    await expect(page().getByRole('status').filter({ hasText: '图.png' })).toBeVisible()
    expect(await read('人物/小说.txt')).toBe('灯塔')

    const more = (name: string) => button(new RegExp(`^(More actions for ${name}|${name} 的更多操作)$`)).first()
    await more('人物').click()
    await item(/^(Rename|重命名)$/).click()
    const renaming = dialog(/^(Rename|重命名)$/)
    await renaming.getByLabel(/^(Name|名称)$/).fill('角色')
    await renaming.getByRole('button', { name: /^(Save|保存)$/ }).click()
    await expect(renaming).toBeHidden()
    await expect(body()).toHaveValue('灯塔')
    expect(existsSync(at('角色/林守一.md'))).toBe(true)

    await more('角色').click()
    await item(/^(Delete|删除)$/).click()
    await expect(button(/^角色$/)).toHaveCount(0)
    expect(existsSync(at('角色'))).toBe(false)
    await button(/^(Undo|撤销)$/).click()
    await expect(button(/^林守一$/)).toBeVisible()
    expect(await read('角色/林守一.md')).toBe('外部再次改写')

    await page().getByRole('searchbox').fill('1908')
    await expect(page().getByText(/建于 1908 年/)).toBeVisible()
    await page().getByRole('searchbox').fill('')

    // 离开页面前保存刚输入的内容。
    await button(/^灯塔$/).click()
    await body().fill('离开前的修改')
    await app.reopenCanvas()
    expect(await read('灯塔.md')).toBe('离开前的修改')
    await rename(at('灯塔.md'), at('雾笛.md'))
    await rm(at('世界观.txt'))
    // 整个文件夹连同隐藏文件，重启后仍能从「最近删除」恢复。
    await open()
    await writeFile(at('角色/.配置'), '隐藏')
    await more('角色').click()
    await item(/^(Delete|删除)$/).click()
    await expect(button(/^角色$/)).toHaveCount(0)
    await app.restart()
    await open()
    await button(/^(Recently deleted|最近删除)$/).click()
    const deleted = dialog(/^(Recently deleted|最近删除)$/)
    await deleted.getByRole('button', { name: /^(Restore|恢复) 角色$/ }).click()
    await expect(deleted.getByRole('listitem')).toHaveCount(0)
    await app.page.keyboard.press('Escape')
    await expect(button(/^角色$/)).toBeVisible()
    expect(await read('角色/.配置')).toBe('隐藏')
    expect(await read('角色/林守一.md')).toBe('外部再次改写')
    await button(/^雾笛$/).click()
    await expect(body()).toHaveValue('离开前的修改')
    await expect(button(/^世界观$/)).toHaveCount(0)
  }, { patch: '- id: locale\n  config:\n    preference: zh\n' })
})
