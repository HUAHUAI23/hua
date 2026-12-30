/** 真实桌面会话中的引用、知识库工具与外部编辑。 */
import { addBook } from './helpers/knowledge.ts'
import { expandSidebar } from './helpers/sidebar.ts'
import { captureThemes, openFirstSession, sendOrdinaryMessage } from './helpers/creation.ts'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { collectInvocations, createScriptedLlmServer } from './fixtures/three-shot-llm.ts'

test('助手引用用户指名的独立库，查阅并修改外部编辑的资料', async () => {
  const name = '港口'
  const path = '知识库/灯塔.md'
  const create = '新建并引用知识库「港口」，把灯塔的设定存入其中'
  const update = '请核对并修改这份资料'
  const external = '外部编辑器写入的雾笛'
  let libraryId = ''
  let beforeRead = ''
  let result = ''
  const failures: string[] = []
  await withApp(async ({ openCanvas, page, chat, home }) => {
    await openCanvas()
    const cwd = join(home, 'Documents', 'deepseek-harness', 'default-workspace')
    await chat(create)
    await expect(page.getByText('资料已创建', { exact: true })).toBeVisible()
    expect(failures).toEqual([])
    expect(libraryId).not.toBe('')
    expect(existsSync(join(cwd, '知识库'))).toBe(false)
    const file = join(home, 'knowledge', libraryId, path)
    expect(await readFile(file, 'utf8')).toBe('港口灯塔')
    await writeFile(file, external)
    await chat(update)
    await expect(page.getByText('资料已更新', { exact: true })).toBeVisible()
    expect(failures).toEqual([])
    expect(beforeRead).toContain('本次对话知识库清单')
    expect(beforeRead).toContain(path)
    expect(beforeRead).not.toContain(external)
    expect(result).toContain(external)
    await expect(page.getByTestId('knowledge-picker')).toContainText('1')
    const citations = page.getByTestId('knowledge-citations')
    await expect(citations.getByRole('button')).toHaveCount(1)
    expect(await readFile(file, 'utf8')).toBe('外部编辑器写入的灯光')
    await rm(file)
    await citations.getByRole('button').click()
    await expect(page.getByTestId('knowledge-source')).toContainText(external)
    await expect(page.getByTestId('knowledge-source')).toContainText(/已移动或删除|moved or deleted/)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      const turn = blocks.findLastIndex(block => block.text?.includes(create) || block.text?.includes(update))
      if (turn < 0) return '好的'
      const results = collectInvocations(blocks.slice(turn))
      failures.push(...results.filter(call => call.failed).map(call => call.text))
      if (blocks[turn]?.text?.includes(create)) {
        if (!results.length) return { name: 'knowledge_create', input: { name } }
        libraryId = /"libraryId":"([a-f0-9-]+)"/u.exec(results[0]?.text ?? '')?.[1] ?? ''
        if (results.length === 1) return { name: 'knowledge_reference', input: { name, enabled: true } }
        if (results.length === 2) return { name: 'knowledge_add', input: { libraryId, name: '灯塔', text: '港口灯塔' } }
        return '资料已创建'
      }
      if (!results.length) {
        beforeRead = blocks.map(block => block.text).join('\n')
        return { name: 'knowledge_search', input: { query: '雾笛' } }
      }
      if (results.length === 1) return { name: 'knowledge_read', input: { libraryId, path } }
      if (results.length === 2) {
        result = results[1]?.text ?? ''
        const version = /"version":"([a-f0-9]+)"/u.exec(result)?.[1]
        return { name: 'knowledge_save', input: { libraryId, path, version, text: '外部编辑器写入的灯光' } }
      }
      return '资料已更新'
    }),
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

test('知识库页面直接编辑独立库文件，外部改动自动更新，冲突由用户选择', async () => {
  test.setTimeout(180_000)
  await withApp(async app => {
    const root = join(app.home, 'knowledge')
    const at = (path: string) => {
      const [id] = readdirSync(root)
      if (!id) throw new Error('缺少知识库目录')
      return join(root, id, '知识库', path)
    }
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
    const createBook = async (name: string, index: number) => {
      await button(/^(New library|新建知识库)$/).click()
      const form = dialog(/^(New library|新建知识库)$/)
      await expect(form).toHaveCSS('width', '640px')
      await form.getByLabel(/^(Name|名称)$/).fill(name)
      await form.getByRole('radio').nth(index).check()
      if (index === 0) await shots(app.page, app.resizeWindow, 'knowledge-new')
      await form.getByRole('button', { name: /^(Create|创建)$/ }).click()
      await expect(page().getByRole('heading', { name, exact: true })).toBeVisible()
    }
    await app.resizeWindow(1440, 900)
    await expect(page().getByText('还没有知识库')).toBeVisible()
    await expect(page().getByRole('heading', { name: '知识库', exact: true })).toHaveCSS('font-weight', '600')
    expect(existsSync(root)).toBe(false)
    await createBook('山谷世界观', 0)
    await expect(app.page.getByTestId('knowledge-empty')).toBeVisible()
    await expect(app.page.getByTestId('knowledge-empty')).toContainText('引用这个知识库的对话')
    await shots(app.page, app.resizeWindow, 'knowledge-empty')

    await button(/^(Add sources|添加资料)$/).click()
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
    await expect(page().getByRole('heading', { name: '山谷世界观' })).toHaveCSS('font-weight', '600')
    await expect(page().getByRole('heading', { name: '灯塔' })).toHaveCSS('font-weight', '600')
    await expect(button(/^林守一$/).getByText('林守一', { exact: true })).toHaveCSS('font-weight', '600')
    await expect(button(/^林守一$/).locator('small')).toHaveText('四十七岁，守塔二十年。')
    await expect(button(/^灯塔$/).locator('small')).toHaveText('港口的灯塔建于 1908 年。')
    const pin = () => page().getByRole('switch', { name: '每次都参考「林守一」' })
    await pin().click()
    await expect(pin()).toBeChecked()
    await button(/^用于其他工作区$/).click()
    await item(/默认工作区/).click()
    await expect(button(/解除引用/)).toBeVisible()
    await expect(button(/^用于其他工作区$/)).toHaveCount(0)
    await shots(app.page, app.resizeWindow, 'knowledge-content')
    await button(/解除引用/).click()
    await expect(button(/解除引用/)).toHaveCount(0)

    await button(/^林守一$/).click()
    await body().press('Control+End')
    await body().pressSequentially('他怕海。')
    await expect.poll(() => read('人物/林守一.md')).toBe('# 林守一\r\n\r\n四十七岁，守塔二十年。\r\n他怕海。')

    await writeFile(at('人物/林守一.md'), '外部编辑器改写')
    await expect(body()).toHaveValue('外部编辑器改写')
    await expect(button(/^林守一$/).locator('small')).toHaveText('外部编辑器改写')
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
    await button(/^(Add sources|添加资料)$/).click()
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
    await button(/^山谷世界观/).click()
    await writeFile(at('角色/.配置'), '隐藏')
    await more('角色').click()
    await item(/^(Delete|删除)$/).click()
    await expect(button(/^角色$/)).toHaveCount(0)
    await app.restart()
    await open()
    await button(/^山谷世界观/).click()
    await button(/^(Recently deleted|最近删除)$/).click()
    const deleted = dialog(/^(Recently deleted|最近删除)$/)
    await expect(deleted).toContainText('这个知识库的 .trash')
    await shots(app.page, app.resizeWindow, 'knowledge-deleted')
    await deleted.getByRole('button', { name: /^(Restore|恢复) 角色$/ }).click()
    await expect(deleted.getByRole('listitem')).toHaveCount(0)
    await app.page.keyboard.press('Escape')
    await expect(button(/^角色$/)).toBeVisible()
    await expect(pin()).toBeChecked()
    expect(await read('角色/.配置')).toBe('隐藏')
    expect(await read('角色/林守一.md')).toBe('外部再次改写')
    await button(/^雾笛$/).click()
    await expect(body()).toHaveValue('离开前的修改')
    await expect(button(/^世界观$/)).toHaveCount(0)
    const back = () => button(/^返回知识库首页$/).click()
    await back()
    const names = ['角色设定', '画风手册', '一九三〇年代小镇', '品牌要求', '镜头语言']
    for (const [index, name] of names.entries()) {
      await createBook(name, index + 1)
      await back()
    }
    await expect(button(/^镜头语言/).getByText('镜头语言')).toHaveCSS('font-weight', '600')
    await shots(app.page, app.resizeWindow, 'knowledge-home')
    await page().getByRole('searchbox').fill('离开前')
    await expect(page().getByText('山谷世界观 · 雾笛')).toBeVisible()
    await shots(app.page, app.resizeWindow, 'knowledge-search')
    await button(/离开前的修改/).press('Enter')
    await expect(body()).toHaveValue('离开前的修改')
    await back()
    await expect(page().getByRole('searchbox')).toHaveValue('离开前')
    await button(/^新建知识库$/).click()
    const custom = dialog(/^新建知识库$/)
    await custom.getByLabel('名称').fill('自定义封面')
    const image = app.page.waitForEvent('filechooser')
    await custom.getByRole('button', { name: '选择自定义图片' }).click()
    await (await image).setFiles(test.info().outputPath('knowledge-home-1440-light.png'))
    const preview = custom.locator('svg image')
    await expect(preview).toHaveAttribute('href', /^data:image\/webp;base64,/)
    const cover = await preview.getAttribute('href')
    expect(cover?.length).toBeLessThanOrEqual(4096)
    await custom.getByRole('button', { name: '创建', exact: true }).click()
    await expect(page().getByRole('heading', { name: '自定义封面' })).toBeVisible()
    await back()
    await expect(page().getByRole('searchbox')).toHaveValue('')
    await expect(button(/^自定义封面/).locator('svg image')).toHaveAttribute('href', cover ?? '')

    await mkdir(join(app.home, '海边来信'))
    await app.page.keyboard.press('ControlOrMeta+o')
    const picker = app.page.getByRole('dialog')
    await picker.getByText('海边来信', { exact: true }).click()
    await picker.getByRole('button', { name: '打开 海边来信' }).click()
    await expect(picker).toBeHidden()
    await open()
    await button(/^山谷世界观/).click()
    await button(/^雾笛$/).click()
    await expect(body()).toHaveValue('离开前的修改')
    const link = button(/^用于其他工作区$/)
    await link.click()
    await item(/默认工作区/).click()
    await expect(button(/解除引用/)).toBeVisible()
    await expect(link).toBeVisible()
    await link.click()
    await expect(item(/^海边来信$/)).toBeVisible()
    await expect(item(/默认工作区/)).toHaveCount(0)
    await shots(app.page, app.resizeWindow, 'knowledge-workspaces')
    await item(/^海边来信$/).click()
    await expect(button(/解除引用/)).toHaveCount(2)
    await expect(link).toHaveCount(0)
  }, { patch: '- id: locale\n  config:\n    preference: zh\n' })
})

test('首发选择知识库，回答依据随会话恢复，关闭后工具查不到原文', async () => {
  test.setTimeout(180_000)
  const prompt = '写第三场的开头，林岚夜里到渡口等船。'
  const again = '再查一次渡口的灯光。'
  const quote = '夜里只点一盏煤油灯，挂在桥头的木柱上，灯罩熏黑了半边。雾天看不到栈桥的尽头。'
  const before = '渡口在镇子北边，沿石阶走到底便是栈桥。'
  const after = '末班船开走以后，守渡人把木门锁上。'
  const answer = '雾压得很低。渡口只点着一盏煤油灯，灯罩熏黑了半边，照不到栈桥的尽头。'
  const empty = '这次没有查到渡口的资料。'
  const mention = '按点名的资料再核对。'
  const confirmed = '已从点名的渡口资料核对灯光。'
  const name = '山谷世界观'
  await withApp(async app => {
    await app.resizeWindow(1440, 900)
    const picker = () => app.page.getByTestId('knowledge-picker')
    const menu = () => app.page.getByRole('dialog', { name: '这个对话用哪些知识库' })
    const toggle = () => menu().getByRole('switch', { name })
    const source = () => app.page.getByTestId('knowledge-source')
    const citations = () => app.page.getByTestId('knowledge-citations')
    const book = () => app.page.getByTestId('hua-knowledge')
    await openFirstSession(app.page)
    await addBook(app.page, name, '渡口', [before, quote, after].join('\n\n'))
    for (const [index, other] of ['角色设定', '画风手册', '一九三〇年代小镇', '品牌要求', '镜头语言'].entries()) {
      await book().getByRole('button', { name: '返回知识库首页' }).click()
      await book().getByRole('button', { name: '新建知识库' }).click()
      const form = app.page.getByRole('dialog', { name: '新建知识库' })
      await form.getByLabel('名称', { exact: true }).fill(other)
      await form.getByRole('radio').nth(index + 1).check()
      await form.getByRole('button', { name: '创建', exact: true }).click()
      await expect(book().getByRole('heading', { name: other })).toBeVisible()
      if (index === 0) {
        await book().getByRole('button', { name: '用于其他工作区' }).click()
        await app.page.getByRole('menuitem', { name: /默认工作区/ }).click()
        await expect(book().getByRole('button', { name: '从「默认工作区」解除引用' })).toBeVisible()
      }
    }
    const { row } = await openFirstSession(app.page)
    await picker().click()
    await expect(menu().getByText('1 份资料', { exact: true })).toBeVisible()
    await expect(menu().getByText('0 份资料', { exact: true })).toHaveCount(4)
    await toggle().click()
    await expect(toggle()).toBeChecked()
    await expect(menu()).toContainText('只在这个对话使用')
    await expect(menu()).toContainText('工作区「默认工作区」默认使用')
    await app.page.keyboard.press('Escape')
    await expect(picker()).toContainText('2')
    await sendOrdinaryMessage(app.page, prompt)
    await expect(app.page.getByText(answer, { exact: true })).toBeVisible()
    await expect(citations().getByRole('button')).toHaveText(name + ' · 渡口')
    await picker().click()
    await expect(toggle()).toBeChecked()
    await captureThemes(app.page, 'pick', async () => {
      await expect(menu().getByText('0 份资料', { exact: true })).toHaveCount(4)
    })
    await app.page.keyboard.press('Escape')
    await citations().getByRole('button').click()
    await expect(source().locator('blockquote')).toHaveText(quote)
    await expect(source().locator('p')).toHaveText([before, after])
    await expect(source().getByRole('button', { name: '在知识库中打开' })).toBeVisible()
    await captureThemes(app.page, 'cite')
    const key = await row.getAttribute('data-row-key')
    await app.restart()
    await app.page.locator('[data-row-key="' + key + '"]').click()
    await expect(picker()).toContainText('2')
    await expect(citations()).toHaveCount(1)
    await picker().click()
    await toggle().click()
    await expect(toggle()).not.toBeChecked()
    await expect(menu().getByText('1 份资料', { exact: true })).toBeVisible()
    await app.page.keyboard.press('Escape')
    await sendOrdinaryMessage(app.page, again)
    await expect(app.page.getByText(empty, { exact: true })).toBeVisible()
    await expect(citations()).toHaveCount(1)
    const input = app.page.locator('[data-ordinary=true] [data-composer-input]')
    await input.click()
    await app.page.keyboard.type('@')
    const options = app.page.locator('[data-composer-overlay]').getByRole('option')
    await expect(options.filter({ hasText: '山谷世界观' })).toHaveCount(2)
    await options.filter({ hasText: '渡口.md' }).click()
    await expect(picker()).toContainText('2')
    await expect(input).toContainText('渡口.md')
    await app.page.keyboard.insertText(' ' + mention)
    await input.press('Enter')
    await expect(app.page.getByText(confirmed, { exact: true })).toBeVisible()
    await expect(citations()).toHaveCount(2)
    const root = join(app.home, 'knowledge')
    const file = readdirSync(root).map(id => join(root, id, '知识库', '渡口.md')).find(path => existsSync(path))
    if (!file) throw new Error('未找到渡口资料')
    const revised = ['新增的上文', quote, '后来安装了电灯。'].join('\n\n')
    await writeFile(file, revised)
    await citations().first().getByRole('button').click()
    await expect(source()).toContainText('资料后来改过')
    await expect(source()).toContainText(quote)
    await expect(source()).not.toContainText('新增的上文')
    await expect(source()).not.toContainText('后来安装了电灯。')
    await source().getByRole('button', { name: '在知识库中打开' }).click()
    await expect(book().getByRole('textbox', { name: /的正文$/ })).toHaveValue(revised)
  }, {
    patch: '- id: locale\n  config:\n    preference: zh\n',
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      const turn = blocks.findLastIndex(block => [prompt, again, mention].some(text => block.text?.includes(text)))
      if (turn < 0) return '好的'
      const results = collectInvocations(blocks.slice(turn))
      const user = blocks[turn]?.text ?? ''
      if (user.includes(mention)) {
        const libraryId = /"libraryId":"([a-f0-9-]+)"/u.exec(user)?.[1]
        if (!libraryId || !user.includes('知识库/渡口.md')) return '点名的资料不完整'
        if (!results.length) return { name: 'knowledge_read', input: { libraryId, path: '知识库/渡口.md' } }
        return results[0]?.text.includes(quote) ? confirmed : '没有读到原文'
      }
      if (!results.length) return { name: 'knowledge_search', input: { query: '煤油灯' } }
      if (results[0]?.failed) return '检索失败'
      if (results[0]?.text.includes(quote)) return answer
      return results[0]?.text.includes('"passages":[]') ? empty : '检索结果异常'
    }),
  })
})

test('从知识库开始对话，首发前复用空白会话，重启后保留对话引用', async () => {
  const name = '海岸小镇'
  const prompt = '灯塔什么时候亮灯？'
  const answer = '每晚七点亮灯。'
  await withApp(async app => {
    await app.resizeWindow(1440, 900)
    const { row } = await openFirstSession(app.page)
    const key = await row.getAttribute('data-row-key')
    const book = await addBook(app.page, name, '灯塔', answer)
    const start = book.getByRole('button', { name: '用它开始对话' })
    await captureThemes(app.page, 'start-chat', async () => { await expect(start).toBeVisible() })
    await start.click()
    const picker = () => app.page.getByTestId('knowledge-picker')
    const check = async () => {
      await expect(picker()).toContainText('1')
      await picker().click()
      const menu = app.page.getByRole('dialog', { name: '这个对话用哪些知识库' })
      await expect(menu.getByRole('switch', { name })).toBeChecked()
      await expect(menu).toContainText('只在这个对话使用')
      await app.page.keyboard.press('Escape')
    }
    await check()
    await expect(row).toHaveCount(1)
    await expect(row).toHaveAttribute('data-row-key', String(key))
    await sendOrdinaryMessage(app.page, prompt)
    await expect(app.page.getByText(answer, { exact: true })).toBeVisible()
    await app.restart()
    await app.page.locator('[data-row-key="' + key + '"]').click()
    await check()
    await app.page.getByRole('button', { name: '新建会话', exact: true }).last().click()
    await expect(picker()).not.toContainText('1')
    await picker().click()
    await expect(app.page.getByRole('switch', { name })).not.toBeChecked()
  }, {
    patch: '- id: locale\n  config:\n    preference: zh\n',
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      if (!blocks.some(block => block.text?.includes(prompt))) return '好的'
      const results = collectInvocations(blocks)
      if (!results.length) return { name: 'knowledge_search', input: { query: '亮灯' } }
      return results[0]?.text.includes(answer) ? answer : '没有查到资料'
    }),
  })
})
