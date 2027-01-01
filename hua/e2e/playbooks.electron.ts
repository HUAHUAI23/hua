/** 文字创作的产品装配验收。服务、Remote 与 Agent 工具来自产品 profile，只有模型回复来自本地回放。 */
import { addBook } from './helpers/knowledge.ts'
import { expandSidebar } from './helpers/sidebar.ts'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { expect, test, type Page } from 'playwright/test'
import { captureThemes, cutShots, expectShotSequence, openFirstSession, sendOrdinaryMessage, useChinese } from './helpers/creation.ts'
import { withApp } from './fixtures.ts'
import { THREE_SHOT_VIDEO_MODEL_KEY } from './fixtures/three-shot-video-chain.ts'
import { collectInvocations, createScriptedLlmServer, lighthouseCharacters, type ScriptedLlmReply, type ScriptedMessageBlock } from './fixtures/three-shot-llm.ts'

const prompts = {
  publish: '发布逐集写作方法',
  reset: '恢复内置默认写作方法',
  read: '查看作品当前进度',
  replace: '把渡口设定改成两盏红灯',
  run: '续写第二集',
  chain: '归纳画面风格',
} as const
const instruction = '把原文写成本集剧本，保留人物与地点。'
const title = '雨夜灯塔'
const scripts = ['第一场 雾港 夜\n林岚提灯踏上栈桥，从船夫手里接过密信。', '第一场 栈桥 夜\n渡船失联，林岚望着远处的船灯。'] as const
const stage = 'drafts'
const step = 'write'
const materialsName = /^(Story materials|故事资料)$/
const revisionsTabName = /^(Revisions|修订)$/

interface ToolResult { readonly text: string; readonly failed: boolean }

function resultText(block: ScriptedMessageBlock): string {
  if (typeof block.content === 'string') return block.content
  return (block.content ?? []).map(item => item.text ?? '').join('\n')
}

/** 对话请求按最后一条作者指令回放工具调用，写作请求按方法指令回放正文。 */
function scriptedModel(target: () => { readonly scriptId: string; readonly revision: number; readonly materialId?: string }) {
  const tools = new Map<keyof typeof prompts, ToolResult>()
  const writes: string[] = []
  function call(prompt: keyof typeof prompts): ScriptedLlmReply {
    if (prompt === 'publish') {
      return {
        name: 'playbook_publish',
        input: {
          name: '逐集写作', formatVersion: 1, language: 'zh-Hans', delivery: { stageId: stage, stepId: step },
          stages: [{
            id: stage, title: '初稿', episodic: { batchSize: 1, resumeStep: step, continuity: 0 },
            steps: [{ id: step, title: '剧本', instruction, scope: 'episode', context: [{ kind: 'source' }] }],
          }],
        },
      }
    }
    if (prompt === 'reset') return { name: 'playbook_activate', input: { methodId: null } }
    if (prompt === 'chain') {
      return {
        name: 'set_style', input: { description: '雨夜冷色调水墨风' },
      }
    }
    const { scriptId, revision, materialId } = target()
    if (prompt === 'replace') return {
      name: 'playbook_material_replace',
      input: { scriptId, expectedRevision: revision, target: { documentId: materialId, version: 1 }, text: '两盏红灯' },
    }
    if (prompt === 'read') return { name: 'playbook_read', input: { view: 'script', id: scriptId, position: { stageId: stage, stepId: step, episode: 1 } } }
    return {
      name: 'playbook_run',
      input: { scriptId, expectedRevision: revision, position: { stageId: stage, stepId: step, episode: 2 }, requestId: 'e2e-episode-2' },
    }
  }
  function reply(blocks: readonly ScriptedMessageBlock[], defaultReply: string): ScriptedLlmReply {
    if (blocks.some(block => block.type === 'text' && block.text?.includes('雨夜冷色调水墨风'))) {
      return JSON.stringify({ summary: '雨夜', image: { prompt: '冷色调水墨' }, video: { prompt: '缓慢移动' } })
    }
    if (blocks.some(block => block.type === 'text' && block.text?.includes(instruction))) {
      const text = scripts[writes.length] ?? scripts[1]
      writes.push(text)
      return text
    }
    // 标题生成请求和画布摘要也会引用首条指令，只匹配独立的作者消息。
    const start = blocks.findLastIndex(block => block.type === 'text' && Object.values(prompts).some(prompt => block.text === prompt))
    if (start < 0) return defaultReply
    const prompt = (Object.keys(prompts) as (keyof typeof prompts)[]).find(key => blocks[start].text === prompts[key])!
    const result = blocks.slice(start + 1).find(block => block.type === 'tool_result')
    if (!result) return call(prompt)
    tools.set(prompt, { text: resultText(result), failed: result.is_error === true })
    return `${prompts[prompt]}：已处理`
  }
  return { reply, tools, writes }
}

type App = Parameters<Parameters<typeof withApp>[0]>[0]

/** 工作台界面操作。每次读取 `app.page`，重启后无需重建。 */
function workbench(app: App, model: ReturnType<typeof scriptedModel>) {
  const shot = async (name: string) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await app.page.emulateMedia({ colorScheme })
      await app.page.waitForTimeout(150)
      await app.page.screenshot({ path: test.info().outputPath(`${name}-${colorScheme}.png`) })
    }
    await app.page.emulateMedia({ colorScheme: 'light' })
  }
  const panel = async (name: RegExp) => {
    await expandSidebar(app.page)
    await app.page.getByRole('navigation', { name: /^(Global panels|全局面板)$/u }).getByRole('button', { name }).click()
  }
  const open = () => panel(/^(Writing|文字创作)$/)
  const button = (name: RegExp) => app.page.getByTestId('playbook-script-detail').getByRole('button', { name })
  /** 工作区任何时候只有一个主操作。 */
  const primary = (name: RegExp) => app.page.getByTestId('playbook-script-detail').getByTestId('writing-primary').and(app.page.getByRole('button', { name }))
  /** 候选稿在稿件面板阅读。 */
  const candidate = () => app.page.getByTestId('manuscript-panel')
  const chooseEpisode = async (episode: number) => {
    await app.page.getByTestId('writing-episode').click()
    await app.page.getByRole('menuitem', { name: new RegExp(`^(Ep|第) ${String(episode)}\\b`) }).click()
    await expect(app.page.getByTestId('writing-episode')).toHaveAttribute('data-value', String(episode))
  }
  const onlyComposer = async () => {
    const workspace = app.page.getByTestId('playbook-script-detail')
    // 稿件正文编辑器独立于会话，工作区的消息输入只允许一个。
    await expect(workspace.locator('textarea:visible, input[type=text]:visible, [data-composer-input]:visible')).toHaveCount(1)
    await expect(workspace.getByTestId('playbooks-conversation-pane').getByRole('textbox')).toBeVisible()
  }
  const send = async (text: string) => {
    const composer = app.page.getByTestId('playbooks-conversation-pane').getByRole('textbox')
    // The submission echo can appear before the Host accepts the draft and unlocks the editor.
    await expect(composer).toHaveAttribute('contenteditable', 'true')
    await composer.fill(text)
    await composer.press('Enter')
  }
  const requestStyle = async () => {
    await send(prompts.chain)
    const conversation = app.page.getByTestId('playbooks-conversation-pane')
    await expect(conversation.getByText(`${prompts.chain}：已处理`)).toBeVisible()
    // 已完成回合的工具过程默认折叠，卡片在两层展开后可见。
    await conversation.getByRole('button', { name: /^(Completed in|已完成)/ }).last().click()
    await conversation.getByRole('button', { name: /^(Called tools|已调用工具)$/ }).click()
    return conversation
  }
  /** 助手发布方法，作者在工作台粘贴原文或选取上部作品的原文。 */
  const createScript = async (episodes = 2) => {
    await app.resizeWindow(1440, 900)
    await app.openCanvas()
    await app.chat(prompts.publish)
    await expect.poll(() => model.tools.get('publish')?.text ?? '').not.toBe('')
    const published = model.tools.get('publish')!
    expect(published.failed, published.text).toBe(false)
    expect(JSON.parse(published.text)).toMatchObject({ status: 'method', stageCount: 1 })
    await expect(app.page.getByText(`${prompts.publish}：已处理`)).toBeVisible()
    const composer = app.page.getByRole('textbox', { name: /Message or run a task|发消息或创建任务/ })
    await composer.fill(prompts.reset)
    await composer.press('Enter')
    await expect.poll(() => model.tools.get('reset')?.failed).toBe(false)

    await open()
    await addScript(title, episodes)
  }
  const addScript = async (name: string, episodes = 2) => {
    await app.page.getByTestId('playbooks-new-script-button').click()
    const form = app.page.getByTestId('create-script-modal')
    await form.getByTestId('create-script-title').fill(name)
    const choose = form.getByRole('radio', { name: /^(Choose from Writing|从文字创作中选取)$/ })
    if (name === title) {
      await expect(choose).toHaveCount(0)
      await form.getByTestId('create-script-story').fill(story)
    } else {
      await choose.click()
      await expect(form.getByTestId('create-script-document')).toContainText(title)
    }
    const picker = form.getByTestId('playbook-method-picker-trigger')
    await expect(picker).toContainText(/短剧创作|Short drama/)
    await picker.click()
    await form.getByRole('button', { name: /逐集写作/ }).click()
    await expect(picker).toContainText('逐集写作')
    await expect(form.getByRole('spinbutton')).toHaveCount(0)
    await form.getByRole('button', { name: /^(Create work|新建作品)$/ }).click()
    await expect(app.page.getByTestId('script-detail-title')).toHaveText(name)
    // 等作品会话的输入框挂载完毕，再改写底栏预填的集数。
    await expect(app.page.getByTestId('playbooks-conversation-pane').getByRole('textbox')).toHaveAttribute('contenteditable', 'true')
    const count = app.page.getByLabel(/^(Total episodes|总集数)$/)
    const episodePicker = app.page.getByTestId('writing-episode')
    await expect(count).toHaveValue('2')
    await expect(episodePicker).toHaveCount(0)
    await expect(button(/^(Episode structure|分集结构|Manage episodes|管理分集)$/)).toHaveCount(0)
    if (episodes !== 2) {
      // 打开作品后会话输入框会自动取得焦点，等它完成再填集数。
      await expect(app.page.getByTestId('playbooks-conversation-pane').getByRole('textbox')).toBeFocused()
      await count.fill(String(episodes))
    }
    await expect(count).toHaveValue(String(episodes))
    await primary(/^(Confirm and continue|确认并进入分集)$/).click()
    await expect(episodePicker).toHaveAttribute('data-value', '1')
    await episodePicker.click()
    await expect(app.page.getByRole('menuitem', { name: /^(Ep|第) \d+\b/ })).toHaveCount(episodes)
    await app.page.keyboard.press('Escape')
  }
  return { shot, open, button, primary, candidate, chooseEpisode, send, onlyComposer, requestStyle, createScript, addScript }
}

const story = '第一集林岚抵达雾港接下密信。第二集渡船失联。'
const synopsis = [
  '# 雾港密信',
  '## 一句话故事\n失去记忆的灯塔守夜人林岚，要在渡船失联的雨夜查出一封密信的来历。',
  '## 故事梗概\n林岚提灯踏上雾港栈桥，从船夫手里接过一封没有落款的信。信里写着她自己的名字，字迹却属于三年前失踪的姐姐。',
  '第二天，载着船夫的渡船在雾中失联。林岚发现港口的人都在回避那盏每晚多亮一刻钟的灯。',
  '## 结局方向\n灯是姐姐留下的信号，密信是写给林岚的求救。',
].join('\n\n')

/**
 * 让产品数据库的一类写入失败，模拟存储故障。
 * @param home - 应用数据目录。
 * @param write - 触发器匹配的写入。
 * @returns 恢复写入的函数。
 */
function breakWrites(home: string, write: string): () => void {
  const execute = (sql: string) => {
    const db = new DatabaseSync(join(home, 'hua.db'))
    try { db.exec(sql) } finally { db.close() }
  }
  execute(`CREATE TRIGGER e2e_broken_write BEFORE ${write} BEGIN SELECT RAISE(ABORT, 'e2e'); END`)
  return () => { execute('DROP TRIGGER e2e_broken_write') }
}

test('普通对话用默认方法新建并读取作品，从回执打开独立会话', async () => {
  const request = '帮我写个剧本，叫雨夜灯塔，核对原文并创建人物和场景'
  const done = '已核对作品'
  const text = '雾中传来汽笛声。'
  await withApp(async ({ page }) => {
    await useChinese(page)
    await openFirstSession(page)
    await sendOrdinaryMessage(page, request)
    const chat = page.locator('[data-ordinary=true]')
    await expect(chat.getByText(done, { exact: true })).toBeVisible()
    await chat.getByRole('button', { name: /^(Completed in|已完成)/ }).last().click()
    await chat.getByRole('button', { name: /^(Called tools|已调用工具)$/ }).last().click()
    await chat.locator('[data-card-kind=playbook][data-status=created]').getByRole('button', { name: '打开文字创作' }).click()
    await expect(page.getByTestId('script-detail-title')).toHaveText(title)
    const pane = page.getByTestId('playbooks-conversation-pane')
    await expect(pane.getByRole('textbox')).toBeVisible()
    await expect(pane).not.toContainText(request)
    await expect(page.locator('[data-row-key^="session:writing-"]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '设定集' })).toHaveCount(0)
    await page.getByRole('button', { name: '人物', exact: true }).click()
    const dialog = page.getByTestId('writing-characters')
    await expect(dialog.getByRole('button', { name: '新增人物' })).toBeEnabled()
    await expect(dialog).not.toContainText('守塔人')
    await expect(dialog).not.toContainText('灯塔码头')
  }, {
    llm: options => createScriptedLlmServer(options, blocks => {
      if (!blocks.some(block => block.text === request)) return options.defaultReply
      const calls = collectInvocations(blocks)
      const created = calls.find(call => call.name === 'playbook_create_from_text')
      if (!created) return { name: 'playbook_create_from_text', input: { title, text, requestId: 'lighthouse' } }
      if (!created.ok) return created.text
      const read = calls.find(call => call.name === 'playbook_read')
      if (!read) return { name: 'playbook_read', input: { view: 'script', id: (JSON.parse(created.text) as { scriptId: string }).scriptId } }
      if (!read.ok) return read.text
      const original = calls.find(call => call.name === 'doc_read')
      if (!original) return { name: 'doc_read', input: (JSON.parse(read.text) as { source: { documentId: string, version: number } }).source }
      if (!original.ok || (JSON.parse(original.text) as { content: string }).content !== text) return '未读到作品原文'
      const assets = calls.filter(call => call.name === 'create_asset')
      if (assets.some(call => !call.ok)) return '创建资产失败'
      if (!assets.length) return { name: 'create_asset', input: { type: 'character', name: '守塔人' } }
      if (assets.length === 1) return { name: 'create_asset', input: { type: 'scene', name: '灯塔码头' } }
      return done
    }),
  })
})

test('作品网格在两种桌面宽度下与顶栏右侧对齐', async () => {
  test.setTimeout(120_000)
  await withApp(async app => {
    const { page } = app
    await app.resizeWindow(1440, 900)
    await useChinese(page)
    await app.openCanvas()
    await expandSidebar(page)
    await page.getByRole('button', { name: '文字创作', exact: true }).click()
    for (const title of ['雾港密信', '末班渡船', '回声', '潮汐表', '灯塔守夜人', '旧船票', '黎明之前']) {
      await page.getByTestId('playbooks-new-script-button').click()
      const form = page.getByTestId('create-script-modal')
      await form.getByTestId('create-script-title').fill(title)
      await form.getByTestId('create-script-story').fill(story)
      await form.getByRole('button', { name: '新建作品', exact: true }).click()
      await expect(page.getByTestId('script-detail-title')).toHaveText(title)
      await page.getByTestId('script-detail-back').click()
    }
    await expect(page.getByTestId(/^playbook-script-card-/)).toHaveCount(7)
    await expect(page.getByText('最近更新 · 7')).toBeVisible()
    const cards = page.getByTestId('playbooks-script-grid').getByRole('listitem')
    await expect(cards.first().getByTestId('playbooks-new-script-card')).toBeVisible()
    await cards.nth(1).getByRole('button', { name: /更多/u }).click()
    await expect(page.getByRole('menuitem', { name: '重命名' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toBeHidden()
    for (const width of [1440, 1920]) {
      await app.resizeWindow(width, width === 1440 ? 900 : 1080)
      const { right, edge } = await page.getByTestId('playbooks-workspace').evaluate(workspace => {
        const button = workspace.querySelector('[data-testid="playbooks-new-script-button"]')!
        const grid = workspace.querySelector('[data-testid="playbooks-script-grid"]')!
        return {
          right: button.getBoundingClientRect().right,
          edge: Math.max(...Array.from(grid.children, card => card.getBoundingClientRect().right)),
        }
      })
      expect(Math.abs(right - edge)).toBeLessThanOrEqual(1)
      await captureThemes(page, `works-${String(width)}`)
    }
  })
})

test('粘贴一段故事新建作品，完成首阶段各步骤并确认，进入下一阶段后重启仍在原位置', async () => {
  test.setTimeout(180_000)
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  await withApp(async app => {
    let page = app.page
    const { open, shot, button, primary, candidate, onlyComposer } = workbench(app, model)
    const shotBoth = async (name: string) => {
      await shot(`${name}-1440`)
      await app.resizeWindow(1100, 800)
      await shot(`${name}-1100`)
      await app.resizeWindow(1440, 900)
    }
    await app.resizeWindow(1440, 900)
    await useChinese(page)
    await app.openCanvas()
    await open()
    await shot('list-empty-1440')
    await page.getByTestId('playbooks-new-script-button').click()
    const form = page.getByTestId('create-script-modal')
    await form.getByTestId('create-script-title').fill('雾港密信')
    await form.getByTestId('create-script-story').fill(story)
    await expect(form.getByRole('spinbutton')).toHaveCount(0)
    await shot('create-1440')
    await app.resizeWindow(1100, 800)
    await shot('create-1100')
    await form.getByRole('button', { name: /^(Create work|新建作品)$/ }).click()
    await expect(page.getByTestId('script-detail-title')).toHaveText('雾港密信')

    await page.getByTestId('script-detail-back').click()
    const card = page.getByTestId(/^playbook-script-card-/)
    await expect(card).toHaveAttribute('title', /第一集林岚抵达雾港/u)
    await expect(card).not.toContainText(/共 \d+ 集|\d+ episodes/)
    await shot('list-1100')
    await app.resizeWindow(1440, 900)
    await shot('list-1440')

    // 作品保存的原文不在方法库中重复显示。
    await page.getByTestId('playbooks-tab-methods').click()
    await page.getByRole('button', { name: /^(查看短剧创作|View Short drama)$/ }).click()
    await expect(page.getByTestId('method-snapshot-detail')).toContainText(/短剧创作|Short drama/)
    await shotBoth('methods')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('method-snapshot-detail')).toHaveCount(0)

    // 写第一步。没有稿件时会话占满，写好后右侧出现候选稿。
    await page.getByTestId('playbooks-tab-scripts').click()
    await card.click()
    const panel = () => page.getByTestId('manuscript-panel')
    const stage = (index: number) => page.getByRole('navigation', { name: /^(Stages|阶段)$/ }).getByRole('button').nth(index)
    await expect(primary(/^(Start writing: |开始写作：)/)).toBeEnabled()
    await expect(panel()).toHaveCount(0)
    await onlyComposer()
    await expect(page.getByTestId('writing-card')).toHaveCount(0)
    await expect(stage(1)).toBeDisabled()
    await expect(button(/^(Episode structure|分集结构|Manage episodes|管理分集)$/)).toHaveCount(0)
    await expect(page.getByTestId('writing-episode')).toHaveCount(0)
    await expect(page.getByLabel(/^(Total episodes|总集数)$/)).toHaveCount(0)
    const historyName = /^(Writing history|创作历史)$/
    const checkpoints = page.getByTestId('writing-checkpoints')
    await button(historyName).click()
    await expect(checkpoints).toContainText(/Adopt a draft|采用稿件后/)
    await page.keyboard.press('Escape')
    await expect(checkpoints).toHaveCount(0)
    await shotBoth('workspace-ready')
    await primary(/^(Start writing: |开始写作：)/).click()
    await expect(candidate()).toContainText('从船夫手里接过一封没有落款的信')
    await expect(panel()).toContainText('失去记忆的灯塔守夜人林岚')
    await shotBoth('workspace-candidate')

    // 放大和窄窗时保留聊天框，采用失败后仍能看到原因并再试。
    const confirm = primary(/^(Confirm and write: |确认并继续：)/)
    const failure = page.getByTestId('playbook-script-detail').getByRole('alert')
    const conversation = page.getByTestId('playbooks-conversation-pane')
    const repairAdoption = breakWrites(app.home, "UPDATE ON script_runs WHEN NEW.state = 'applying'")
    await button(/^(Expand draft|放大稿件)$/).click()
    await expect(conversation.getByRole('textbox')).toBeInViewport()
    await confirm.click()
    await expect(failure).toHaveText(/^(Failed to save or load Writing data\.|读写文字创作数据失败)/)
    await expect(failure).toBeInViewport({ ratio: 1 })
    await shot('failure-expanded')
    await button(/^(Restore layout|还原布局)$/).click()
    await expect(conversation).toBeVisible()
    await onlyComposer()
    await app.resizeWindow(620, 800)
    await expect(conversation.getByRole('textbox')).toBeInViewport()
    await confirm.click()
    await expect(failure).toBeInViewport({ ratio: 1 })
    await expect(confirm).toBeEnabled()
    await shot('failure-narrow')
    repairAdoption()
    await app.resizeWindow(1440, 900)
    await confirm.click()
    await expect(failure).toHaveCount(0)

    // 重试成功后第一步立即成为已采用版本，工作区转到第二步。
    const stepNav = page.getByRole('navigation', { name: /^(Steps|步骤)$/ })
    const steps = stepNav.getByRole('button')
    await expect(steps).toHaveCount(5)
    await expect(steps.nth(1)).toHaveAttribute('aria-current', 'step')
    await expect(steps.nth(0)).toHaveAttribute('data-status', 'done')
    await expect(steps.nth(1)).toHaveAttribute('data-status', 'review')
    await steps.nth(0).click()
    await expect(panel().getByText(/^(Adopted|已采用) v1$/)).toBeVisible()
    await onlyComposer()
    // 待确认时允许编辑上一步，快捷键也只能保留本机草稿。
    const upstream = panel().locator('[data-slate-editor]')
    await upstream.click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type('等潮水退去。')
    await page.keyboard.press('ControlOrMeta+s')
    await expect(panel().getByText(/^(Local draft|本机草稿)$/)).toBeVisible()
    await expect(panel()).toContainText(/After writing ends|写完并处理候选稿后/)
    await shot('workspace-local-draft')
    await steps.nth(1).click()

    // 其余步骤逐个确认，最后一步采用后才完成首阶段。
    for (const index of [1, 2, 3, 4]) {
      await expect(steps.nth(index)).toHaveAttribute('aria-current', 'step')
      await expect(steps.nth(index)).toHaveAttribute('data-status', 'review')
      await expect(stage(1)).toBeDisabled()
      await (index < 4 ? confirm : primary(/^(Confirm and finish|确认，完成)/)).click()
      await expect(steps.nth(index)).toHaveAttribute('data-status', 'done')
    }
    await expect(panel().getByText(/^(Adopted|已采用) v1$/)).toBeVisible()
    await expect(stage(1)).toBeEnabled()
    await shotBoth('workspace-adopted')
    await app.resizeWindow(1100, 720)
    for (let i = 0; i < 3; i++) await button(/^(Increase font size|增大字号)$/).click()
    const scrollArea = panel().locator('[data-slate-editor]').locator('..')
    const offset = await scrollArea.evaluate(element => {
      element.scrollTop = 100
      return element.scrollTop
    })
    expect(offset).toBeGreaterThan(0)
    const basis = panel().getByRole('tab', { name: /^(Sources|依据)$/ })
    await basis.click()
    await panel().getByRole('button', { name: / \/ .* · v1$/ }).last().click()
    const back = panel().getByRole('button', { name: /^(Back|返回)$/ })
    await expect(back.locator('svg')).toBeVisible()
    await expect(panel().getByRole('tab', { name: revisionsTabName })).toHaveAttribute('aria-selected', 'true')
    await expect(panel().getByRole('button', { name: /^v1 ·/ })).toHaveAttribute('aria-current', 'true')
    await expect(page.getByTestId('document-editor-dialog')).toHaveCount(0)
    await app.resizeWindow(1440, 900)
    await shotBoth('writing-return')
    await app.resizeWindow(1100, 720)
    await back.click()
    await expect(steps.nth(4)).toHaveAttribute('aria-current', 'step')
    await expect(basis).toHaveAttribute('aria-selected', 'true')
    await panel().getByRole('tab', { name: /^(Text|正文)$/ }).click()

    await expect.poll(() => scrollArea.evaluate(element => element.scrollTop)).toBe(offset)
    await button(/^(Reset font size|重置字号)$/).click()
    await app.resizeWindow(1440, 900)

    // 直接修改正文，保存后与已采用的版本比较，再采用。
    await panel().locator('[contenteditable="true"]').getByText('灯是姐姐留下的信号').click()
    await page.keyboard.press('End')
    await page.keyboard.type('林岚决定出海。')
    await page.keyboard.press('ControlOrMeta+s')
    await expect(panel().getByText(/v2 · (not adopted|未采用)$/)).toBeVisible()
    await panel().getByRole('tab', { name: revisionsTabName }).click()
    await expect(panel()).toContainText('林岚决定出海')
    await shotBoth('workspace-versions')

    // 收起稿件后采用失败，提示留在主操作上方，可在原处再试。
    const amend = primary(/^(Adopt my changes|采用我的修改)$/)
    const repairAmend = breakWrites(app.home, 'INSERT ON script_checkpoints')
    await button(/^(Hide draft|收起稿件)$/).click()
    await expect(panel()).toHaveCount(0)
    await amend.click()
    await expect(failure).toBeInViewport({ ratio: 1 })
    await shot('failure-closed')
    repairAmend()
    await failure.getByRole('button', { name: /^(Retry|重试)$/ }).click()
    await expect(failure).toHaveCount(0)
    await amend.click()
    await expect(stepNav.locator('..').getByRole('button', { name: /^(Open draft|打开稿件)$/ })).toHaveCount(0)
    const output = page.getByRole('complementary', { name: /^(Stage outputs|本阶段产出)$/ }).getByRole('button', { name: /v2$/ })
    await expect(output).toBeInViewport()
    await shot('stage-outputs')
    await output.click()
    await expect(panel().getByRole('tab', { name: /^(Text|正文)$/ })).toHaveAttribute('aria-selected', 'true')
    await expect(panel().locator('[contenteditable="true"]')).toContainText('林岚决定出海')
    const adoptedV2 = /^(Adopted|已采用) v2$/
    await expect(panel().locator('header').getByText(adoptedV2)).toBeVisible()
    const revisionsTab = panel().getByRole('tab', { name: revisionsTabName })
    await revisionsTab.click()
    await expect(revisionsTab).toHaveAttribute('aria-selected', 'true')
    const history = panel().getByRole('navigation', { name: /^(Revision history|修改记录)$/ })
    await expect(history.getByRole('button', { name: /^v2 ·/ }).getByText(adoptedV2)).toBeVisible()

    // 进入下一阶段，重启后直接回到这里。
    await primary(/^(Next stage: |进入下一阶段：)/).click()
    await expect(stage(1)).toHaveAttribute('aria-current', 'step')
    await expect(primary(/^(Start writing: |开始写作：)/)).toBeEnabled()
    await button(historyName).click()
    await expect(checkpoints).toContainText('灯是姐姐留下的信号')
    const timeline = checkpoints.getByRole('navigation', { name: historyName })
    await expect(timeline.locator('button[aria-current="true"]')).toHaveAccessibleName(/^1[.] .+v1.*[0-9]:[0-9]{2}/)
    await expect(timeline.getByRole('heading', { level: 4 })).toHaveCount(1)
    await expect(timeline.getByRole('button', { name: /^v2 ·/ })).toBeVisible()
    // 第一步在第二步待确认时留下了本机修改，回退其他步骤不受影响。
    const unsaved = checkpoints.getByText(/The selected draft has unsaved edits|所选稿件有未保存的修改/)
    await expect(unsaved).toBeVisible()
    await expect(checkpoints.getByRole('button', { name: /^(Continue from here|从这里继续)$/ })).toBeDisabled()
    const redo = checkpoints.getByRole('button', { name: /^(Redo this step|重做这一步)$/ })
    await expect(redo).toBeDisabled()
    await shotBoth('writing-checkpoints')
    const search = checkpoints.getByRole('searchbox')
    await search.fill('v2')
    await expect(checkpoints).toContainText('林岚决定出海')
    await checkpoints.getByRole('button', { name: /^(Copy|复制)$/ }).click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('林岚决定出海')
    await expect(unsaved).toHaveCount(0)
    await redo.click()
    await expect(checkpoints.getByRole('button', { name: /^(Confirm redo|确认重做)$/ })).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(checkpoints).toHaveCount(0)
    await expect(stage(1)).toHaveAttribute('aria-current', 'step')
    await button(materialsName).click()
    const materials = page.getByRole('dialog', { name: materialsName })
    const source = materials.getByTestId('document-plate-editor')
    await expect(source.locator('[contenteditable="true"]')).toBeVisible()
    await materials.getByRole('button', { name: /^(New material|新增资料)$/ }).click()
    await materials.getByRole('textbox', { name: /^(Material name|资料名称)$/ }).fill('雾港渡口')
    await materials.getByRole('textbox', { name: /^(Content|资料正文)$/ }).fill('渡口有一盏蓝灯。')
    await materials.getByRole('button', { name: /^(Add material|添加资料)$/ }).click()
    const reference = materials.getByRole('checkbox', { name: '雾港渡口' })
    await reference.click()
    await expect(reference).toBeChecked()
    await materials.getByRole('button', { name: /^(Source text|原文)$/ }).click()
    await expect(source.locator('[contenteditable="true"]')).toBeVisible()
    const drafts = materials.getByRole('list', { name: /Adopted draft|已采用稿件/ })
    await expect(drafts.getByRole('button').last()).toContainText('· v2')
    await shot('workspace-materials')
    await drafts.getByRole('button').last().click()
    await expect(source.locator('[contenteditable="true"]')).toHaveCount(0)
    await expect(materials.getByText(/^(Adopted|已采用) v\d+$/)).toBeVisible()
    await materials.getByRole('button', { name: /^(Creative notes|创作备注)$/ }).click()
    await materials.getByRole('textbox', { name: /^(Creative notes|创作备注)$/ }).fill('避免旁白')
    await expect(materials.getByText(/^(Autosaved|已自动保存)$/)).toBeVisible()
    await materials.locator('section').filter({ has: page.getByRole('heading', { name: /Writing method|写作方法/ }) }).getByRole('button').click()
    await expect(materials.getByRole('button', { name: /Full preview|完整预览/ })).toBeVisible()
    await expect(page.getByTestId('document-editor-dialog')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(materials).toHaveCount(0)
    page = await app.restart()
    await app.resizeWindow(1440, 900)
    await open()
    await expect(page.getByTestId('script-detail-title')).toHaveText('雾港密信')
    await expect(stage(1)).toHaveAttribute('aria-current', 'step')
    await primary(/^(Start writing: |开始写作：)/).click()
    const outline = page.getByRole('navigation', { name: /^(Steps|步骤)$/ }).getByRole('button')
    for (let index = 0; index < 6; index++) {
      await expect(outline.nth(index)).toHaveAttribute('data-status', 'review')
      await expect(page.getByLabel(/^(Total episodes|总集数)$/)).toHaveCount(0)
      await primary(index < 5 ? /^(Confirm and write: |确认并继续：)/ : /^(Confirm and finish|确认，完成)/).click()
    }
    const total = page.getByLabel(/^(Total episodes|总集数)$/)
    await expect(total).toHaveValue('4')
    await expect(button(/^(Episode structure|分集结构|Manage episodes|管理分集)$/)).toHaveCount(0)
    await shotBoth('episode-gate')
    await total.fill('3')
    await primary(/^(Confirm and continue|确认并进入分集)$/).click()
    await expect(stage(2)).toHaveAttribute('aria-current', 'step')
    await expect(page.getByTestId('writing-episode')).toBeVisible()
    await expect(button(/^(Episode structure|分集结构)$/)).toBeVisible()
    await shotBoth('episode-ready')
    await button(/^(Manage episodes|管理分集)$/).click()
    await expect(total).toHaveValue('3')
    await total.fill('5')
    await page.getByTestId('update-episode-count').click()
    await expect(page.getByTestId('manage-episodes').getByRole('button', { name: /^(Delete|删除)$/ })).toHaveCount(5)
    await total.fill('2')
    await page.getByTestId('update-episode-count').click()
    await page.getByTestId('confirm-shrink').getByRole('button', { name: /^(Update total|修改总集数)$/ }).click()
    await expect(total).toHaveValue('2')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      if (!blocks.some(block => block.type === 'text' && block.text?.includes(story))) return model.reply(blocks, options.defaultReply)
      return blocks.some(block => block.text?.includes('完整大纲') || block.text?.includes('Complete outline'))
        ? '全剧共四集。\n\n' + synopsis + '\n\n## 后续线索\n\n第一集，林岚在灯塔里发现旧航海图。\n\n第二集，船夫带回一张没有日期的船票。\n\n第三集，林岚登上消失的渡船。\n\n第四集，姐妹在旧码头重逢。' : synopsis
    }),
  })
})

test('从空白新建不分集的文案方法，写出初稿并改写定稿', async () => {
  test.setTimeout(180_000)
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  const drafts = ['一盏热茶，陪你看雨。', '听雨，慢饮一杯春茶。']
  const requests: string[] = []
  await withApp(async app => {
    const { page } = app
    const { open, primary, candidate, shot } = workbench(app, model)
    await app.resizeWindow(1440, 900)
    await app.openCanvas()
    const book = await addBook(page, '春茶手册', '品种', '茶树来自天目山')
    const pin = book.getByRole('switch', { name: /品种/ })
    await pin.click()
    await expect(pin).toBeChecked()
    await open()
    await page.getByTestId('playbooks-tab-methods').click()
    await page.getByRole('button', { name: /^(New method|新建方法)$/ }).click()
    const editor = page.getByRole('dialog', { name: /^(Writing method|写作方法)$/ })
    await editor.getByLabel(/^(Method name|方法名称)$/).fill('文案')
    await editor.getByRole('button', { name: /^(Add stage|添加阶段)$/ }).click()
    const stageGuide = page.getByRole('dialog', { name: /^(Choose a starting point|选择阶段起点)$/ })
    await stageGuide.getByLabel(/^(Stage title|阶段标题)$/).fill('广告语')
    await expect(stageGuide.getByRole('checkbox')).not.toBeChecked()
    await stageGuide.getByRole('button', { name: /^(Choose the first step|选择第一步用途)$/ }).click()
    const guide = page.getByRole('dialog', { name: /^(What should this step do\?|这一步要做什么？)$/ })
    await guide.getByRole('button', { name: /^(Free writing|自由创作)$/ }).click()
    await guide.getByLabel(/^(Step title|步骤标题)$/).fill('初稿')
    await guide.getByRole('textbox', { name: /Writing instructions|写作指导/ }).fill('为春茶写一句广告语')
    await guide.getByRole('button', { name: /^(Add stage|添加阶段)$/ }).click()
    await editor.getByRole('button', { name: /^(Add step|添加步骤)$/ }).click()
    await guide.getByRole('button', { name: /^(Rewrite|改写)$/ }).click()
    const add = guide.getByRole('button', { name: /^(Add step|添加步骤)$/ })
    await expect(add).toBeDisabled()
    await guide.getByRole('button', { name: /^(Original draft|原稿)/ }).click()
    await page.getByRole('menuitem', { name: /广告语 \/ 初稿/ }).click()
    await guide.getByLabel(/^(Step title|步骤标题)$/).fill('定稿')
    await guide.getByRole('textbox', { name: /Writing instructions|写作指导/ }).fill('改用动词开头')
    await add.click()
    await editor.getByRole('button', { name: /^(Save method|保存方法)$/ }).click()
    await page.getByTestId('method-use-to-create').click()
    const form = page.getByTestId('create-script-modal')
    await expect(form.getByTestId('playbook-method-picker-trigger')).toContainText('文案')
    await expect(form.getByTestId('create-script-episode-count')).toHaveCount(0)
    await form.getByTestId('create-script-title').fill('雨天的春茶')
    await form.getByTestId('create-script-story').fill('产品是新采的春茶，场景是雨天。')
    await form.getByRole('button', { name: /^(Create work|新建作品)$/ }).click()
    const detail = page.getByTestId('playbook-script-detail')
    const stages = detail.getByRole('navigation', { name: /^(Stages|阶段)$/ })
    const steps = detail.getByRole('navigation', { name: /^(Steps|步骤)$/ })
    const first = steps.getByRole('button', { name: /初稿/ })
    const final = steps.getByRole('button', { name: /定稿/ })
    await expect(stages.getByRole('button', { name: '广告语' })).toHaveAttribute('aria-current', 'step')
    await expect(first).toHaveAttribute('aria-current', 'step')
    const picker = detail.getByTestId('knowledge-picker')
    await picker.click()
    const library = page.getByRole('switch', { name: '春茶手册' })
    await expect(page.getByRole('dialog').getByText(/^(1 份资料|Sources · 1)$/)).toBeVisible()
    await library.click()
    await expect(library).toBeChecked()
    await expect(picker).toContainText('1')
    await page.keyboard.press('Escape')
    await primary(/^(Start writing: |开始写作：)初稿$/).click()
    await expect(candidate()).toContainText(drafts[0])
    await primary(/^(Confirm and write: |确认并继续：)定稿$/).click()
    await expect(first).toHaveAttribute('data-status', 'done')
    await expect(final).toHaveAttribute('aria-current', 'step')
    await expect(candidate()).toContainText(drafts[1])
    await primary(/^(Confirm and finish|确认，完成)/).click()
    await expect(final).toHaveAttribute('data-status', 'done')
    await expect(candidate().getByText(/^(Adopted|已采用) v1$/)).toBeVisible()
    await expect(detail.getByLabel(/^(Total episodes|总集数)$/)).toHaveCount(0)
    await expect(detail.getByTestId('writing-episode')).toHaveCount(0)
    await expect(detail.getByRole('button', { name: /^(Episode structure|分集结构|Manage episodes|管理分集)$/ })).toHaveCount(0)
    await shot('series-only')
    expect(requests).toHaveLength(2)
    expect(requests[1]).toContain(drafts[0])
    for (const request of requests) expect(request).toContain('茶树来自天目山')
    await primary(/Send to canvas|交给画布/).click()
    const handoff = page.getByTestId('handoff-dialog')
    await expect(handoff.getByRole('checkbox')).toHaveCount(0)
    await handoff.getByRole('switch', { name: /知识库|libraries/ }).click()
    await handoff.getByRole('button', { name: /Add to conversation|填入对话/ }).click()
    await expect(page.locator('[data-ordinary=true] [data-composer-input]')).toContainText('v1')
    const production = page.locator('[data-ordinary=true]').getByTestId('knowledge-picker')
    await expect(production).toContainText('1')
    await production.click()
    await expect(page.getByRole('switch', { name: '春茶手册' })).toBeChecked()
    await expect(page.getByRole('dialog')).toContainText(/默认工作区|Default workspace/)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      const text = blocks.map(block => block.text ?? '').join('\n')
      if (!text.includes('为春茶写一句广告语') && !text.includes('改用动词开头')) return options.defaultReply
      requests.push(text)
      return drafts[requests.length - 1] ?? options.defaultReply
    }),
  })
})

async function withReplacedMaterial(check: (app: App, model: ReturnType<typeof scriptedModel>) => Promise<void>) {
  test.setTimeout(180_000)
  let target = { scriptId: '', revision: 0, materialId: '' }
  const model = scriptedModel(() => target)
  await withApp(async app => {
    const { page } = app
    await useChinese(page)
    const { createScript, button, primary, candidate, send } = workbench(app, model)
    await createScript(1)
    await button(materialsName).click()
    const materials = page.getByRole('dialog', { name: materialsName })
    await materials.getByRole('button', { name: /^(New material|新增资料)$/ }).click()
    await materials.getByRole('textbox', { name: /^(Material name|资料名称)$/ }).fill('渡口')
    await materials.locator('input[type="file"]').setInputFiles({
      name: '渡口.md', mimeType: 'text/markdown', buffer: Buffer.from('一盏蓝灯'),
    })
    await expect(materials.getByRole('textbox', { name: /^(Content|资料正文)$/ })).toHaveValue('一盏蓝灯')
    await materials.getByRole('button', { name: /^(Add material|添加资料)$/ }).click()
    const checkbox = materials.getByRole('checkbox', { name: '渡口' })
    await checkbox.click()
    await expect(checkbox).toBeChecked()
    await page.keyboard.press('Escape')
    await expect(materials).toHaveCount(0)

    await primary(/^(Start writing: |开始写作：)剧本$/).click()
    await expect(candidate()).toContainText('从船夫手里接过密信')
    await primary(/^(Confirm and finish|确认，完成)/).click()
    await expect(candidate().getByText(/^(Adopted|已采用) v1$/)).toBeVisible()
    await expect(candidate().getByRole('tab', { name: /^(Sources|依据)$/ })).toBeVisible()
    const db = new DatabaseSync(join(app.home, 'hua.db'), { readOnly: true })
    try {
      target = db.prepare(`SELECT id AS scriptId, revision, json_extract(supplements_json, '$[0].documentId') AS materialId
        FROM scripts`).get() as typeof target
    } finally {
      db.close()
    }
    await send(prompts.replace)
    await expect.poll(() => model.tools.get('replace')?.failed).toBe(false)
    expect(JSON.parse(model.tools.get('replace')!.text)).toMatchObject({ revision: target.revision, version: 2 })
    await expect(button(/^1 份待更新$/)).toBeVisible()
    expect(model.writes).toHaveLength(1)
    await check(app, model)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      if (blocks.some(block => block.type === 'text' && block.text?.includes(instruction)) && model.writes.length > 0) {
        const update = '第一场 雾港 夜\n渡口亮起两盏红灯。林岚踏上栈桥，从船夫手里接过密信。'
        model.writes.push(update)
        return update
      }
      return model.reply(blocks, options.defaultReply)
    }),
  })
}

test('助手替换资料后，打开的已采纳稿件显示依据版本变化并保留原文', async () => {
  await withReplacedMaterial(async (app, model) => {
    const { page } = app
    const { button, primary, candidate } = workbench(app, model)
    const materials = page.getByRole('dialog', { name: materialsName })
    await candidate().getByRole('tab', { name: /^(Sources|依据) · 1$/ }).click()
    await candidate().getByRole('button', { name: /渡口 · v1 → v2/ }).click()
    const body = materials.getByRole('textbox', { name: /^(Content|资料正文)$/ })
    await expect(materials.getByTestId('document-plate-editor')).toContainText('两盏红灯')
    await materials.getByRole('button', { name: /^(Open latest version|打开最新版)$/ }).click()
    await expect(body).toHaveValue('两盏红灯')
    await expect(page.getByTestId('document-editor-dialog')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(materials).toHaveCount(0)
    await candidate().getByRole('button', { name: /^渡口 · v1$/ }).click()
    await expect(materials.getByTestId('document-plate-editor')).toContainText('一盏蓝灯')
    await materials.getByRole('button', { name: /^(Open latest version|打开最新版)$/ }).click()
    await expect(body).toHaveValue('两盏红灯')
    await page.keyboard.press('Escape')
    await expect(materials).toHaveCount(0)
    await candidate().getByRole('tab', { name: /^(Text|正文)$/ }).click()
    await expect(candidate().getByText(/^(Adopted|已采用) v1$/)).toBeVisible()
    const text = candidate().locator('[contenteditable="true"]')
    await expect(text).toHaveText(scripts[0], { useInnerText: true })
    await candidate().getByRole('tab', { name: /^(Sources|依据) · 1$/ }).click()
    await candidate().getByRole('button', { name: /^(Update references|更新依据)$/ }).click()
    await expect(primary(/^(Adopt my changes|采用我的修改)$/)).toBeEnabled()
    await expect(page.getByTestId('document-editor-dialog')).toHaveCount(0)
    await candidate().getByRole('tab', { name: /^(Text|正文)$/ }).click()
    await expect(text).toHaveText(scripts[0], { useInnerText: true })
    await expect(candidate().locator('header')).toContainText(/v2 · (not adopted|未采用)/u)
    await primary(/^(Adopt my changes|采用我的修改)$/).click()
    await expect(candidate().getByText(/^(Adopted|已采用) v2$/)).toBeVisible()
    await expect(button(/份待更新$/)).toHaveCount(0)
    await expect(text).toHaveText(scripts[0], { useInnerText: true })
    expect(model.writes).toHaveLength(1)
  })
})

test('助手替换资料后，批量更新的待审稿重启后可采用并对照版本', async () => {
  await withReplacedMaterial(async (app, model) => {
    const { button, open, shot } = workbench(app, model)
    const count = /^1 份待更新$/
    await expect(button(count).locator('svg[aria-hidden="true"]')).toBeVisible()
    await shot('updates-rail')
    await button(count).click()
    const dialog = () => app.page.getByTestId('draft-updates')
    const draft = () => dialog().getByRole('checkbox', { name: '第 1 集 · 剧本 渡口 · v1 → v2', exact: true })
    await expect(draft()).toBeChecked()
    await expect(dialog()).toContainText('渡口 · v1 → v2')
    await shot('updates-list')
    await dialog().getByRole('button', { name: /^(Update selected|更新所选)$/ }).click()
    await expect(dialog()).toContainText('两盏红灯')
    await app.resizeWindow(620, 760)
    const accept = () => dialog().getByRole('button', { name: '全部接受' })
    await expect(accept()).toBeInViewport()
    await expect(dialog()).toContainText('两盏红灯')
    await app.restart()
    await app.resizeWindow(1440, 900)
    await open()
    await button(count).click()
    await expect(draft()).toBeChecked()
    await expect(dialog()).toContainText('两盏红灯')
    expect(model.writes).toHaveLength(2)
    await shot('updates-review')
    await accept().click()
    await expect(button(/份待更新$/)).toHaveCount(0)
    const card = app.page.getByTestId('writing-change').filter({ hasText: /v2 · (Applied|已应用)/ })
    await expect(card).toBeVisible()
    await shot('updates-applied')
    await card.click()
    await expect(app.page.getByTestId('writing-comparison')).toContainText('v1 → v2')
    await expect(app.page.getByTestId('writing-comparison')).toContainText('两盏红灯')
    expect(model.writes).toHaveLength(2)
  })
})

/** 只根据本轮模型实际收到的位置调用工具，不从数据库或测试夹具补入参数。 */
function revisionReply(context: Record<string, unknown>, authorRequest: string): ScriptedLlmReply {
  const { scriptId, expectedRevision, position, candidateRunId, candidateText } = context
  return { name: 'playbook_run', input: {
    scriptId, expectedRevision, position, candidateRunId, candidateText, authorRequest, requestId: 'revise-opening',
  } }
}

function writingContext(blocks: readonly ScriptedMessageBlock[]): Record<string, unknown> | undefined {
  const data = blocks.flatMap(block => block.text?.split('\n') ?? []).find(line => line.startsWith('{"scriptId"'))
  return data ? JSON.parse(data) as Record<string, unknown> : undefined
}

test('候选稿和正式稿只改第二处加粗文字，可逐版比较、撤销和提问', async () => {
  test.setTimeout(150_000)
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  const draft = '第一场 雾港 夜\n\n林岚在雾中看见了**灯塔**。\n\n渡船靠岸时，**灯塔**又亮了。'
  const suggestions = ['旧灯塔', '白色航标', '远处的灯塔']
  const selectionPrompts: string[] = []
  const questions = ['// 在这里可以表示转场吗？', '/ 表示停顿合适吗？', '/没有这个命令']
  const received: string[] = []
  let count = 0
  await withApp(async app => {
    const { page } = app
    await useChinese(page)
    const { createScript, candidate, primary } = workbench(app, model)
    await createScript(1)
    await primary(/^开始写作：剧本/).click()
    const editor = candidate().locator('[data-slate-editor]')
    const select = async () => {
      await expect(editor).toContainText('又亮了')
      await editor.focus()
      await editor.evaluate(root => {
        const spans = Array.from(root.querySelectorAll('[data-slate-string]')).filter(span => span.textContent === '灯塔')
        const node = spans[1]?.firstChild
        if (!node) throw new Error('缺少第二处加粗文字')
        window.getSelection()?.setBaseAndExtent(node, 2, node, 0)
        document.dispatchEvent(new Event('selectionchange'))
      })
    }
    await app.resizeWindow(1440, 900)
    const pane = page.getByTestId('playbooks-conversation-pane')
    const input = pane.getByRole('textbox')
    const tools = pane.getByRole('group', { name: '选段助手' })
    const remove = tools.getByRole('button', { name: '移除选段引用' })
    const bubbles = pane.locator('[data-message-bubble]')
    const labels = pane.getByTestId('selection-change')
    await select()
    await expect(tools).toBeVisible()
    await expect(tools).toContainText('灯塔2 字')
    await expect(tools.getByRole('radiogroup')).toHaveCount(0)
    await expect(page.getByRole('group', { name: '选段助手' })).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+c')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('灯塔')
    const sameRow = () => tools.evaluate(group => {
      const buttons = Array.from(group.querySelectorAll('button'))
      const centers = buttons.map(button => {
        const rect = button.getBoundingClientRect()
        return rect.top + rect.height / 2
      })
      return buttons.length === 5 && Math.max(...centers) - Math.min(...centers) < 2
    })
    await captureThemes(page, 'selection-toolbar', async () => { expect(await sameRow()).toBe(true) })
    await app.electron().evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows()[0]!
      main.blur()
      main.focus()
    })
    await input.click()
    await expect(remove).toBeVisible()
    await input.press('Escape')
    await expect(tools).toHaveCount(0)
    await expect(input).toHaveAccessibleName(/怎样修改/)
    await select()
    await remove.click()
    await expect(tools).toHaveCount(0)
    await select()
    const send = pane.getByRole('button', { name: '发送消息' })
    for (const [index, question] of questions.entries()) {
      await input.fill(question)
      await expect(send).toBeEnabled()
      if (index === 1) await send.click()
      else await input.press('Enter')
      await expect(pane).toContainText(`已答第 ${index + 1} 个问题`)
      await expect(remove).toContainText('灯塔')
      await expect(bubbles.last()).toHaveText('灯塔' + question)
    }
    expect(received).toEqual(questions.map(question => expect.stringContaining('\n> 灯塔\n要求：' + question)))
    await input.fill('/model')
    await send.click()
    const search = page.getByPlaceholder('搜索模型…')
    await expect(search).toBeVisible()
    await page.getByRole('option', { name: /mock-model/ }).click()
    await expect(search).toBeHidden()
    await expect(input).toHaveText('')
    await expect(bubbles).toHaveCount(questions.length)
    await tools.getByRole('button', { name: '润色' }).click()
    await expect(candidate().locator('ins')).toContainText('旧')
    await expect(labels).toHaveCount(1)
    await input.fill('保留原文')
    await input.press('Enter')
    await expect(tools).toContainText('没有改动')
    await expect(labels).toHaveCount(1)
    await candidate().getByRole('button', { name: '再来一版' }).click()
    await expect.poll(() => selectionPrompts.length).toBe(3)
    await expect(tools).toContainText('没有改动')
    await expect(labels).toHaveCount(1)
    await candidate().getByRole('button', { name: '再来一版' }).click()
    await expect(candidate().locator('ins')).toContainText('白色')
    await candidate().getByRole('button', { name: '上一版建议' }).click()
    await expect(candidate().locator('ins')).toContainText('旧')
    await candidate().getByRole('button', { name: '下一版建议' }).click()
    await expect(candidate().locator('del')).toHaveText('灯塔')
    await expect(candidate().locator('ins')).toHaveText('白色航标')
    await expect(candidate().locator('del')).toHaveCSS('text-decoration-line', 'line-through')
    await expect(candidate().locator('ins')).toHaveCSS('text-decoration-line', 'underline')
    await expect(bubbles).toHaveText([...questions.map(question => '灯塔' + question), '灯塔润色', '灯塔保留原文', '灯塔润色', '灯塔润色'])
    await expect(labels).toHaveCount(2)
    await expect(pane).not.toContainText(/只回复替换|上一版建议|scriptId|documentId|candidateRunId|playbook_rewrite_selection/u)
    expect(selectionPrompts[0]).toContain('只回复替换后的正文')
    expect(selectionPrompts[1]).toContain('上一版建议：\n> 旧灯塔')
    await expect(pane).not.toContainText('白色航标')
    await expect(labels.last()).toContainText('查看更改')
    await captureThemes(page, 'selection-review')
    await labels.last().click()
    const compare = page.getByTestId('writing-comparison')
    await expect(compare).toContainText('原文 → 修改建议 2')
    await expect(compare).toContainText('白色航标')
    await expect(compare).toContainText('灯塔')
    await captureThemes(page, 'selection-comparison')
    await page.keyboard.press('Escape')
    await expect(compare).toHaveCount(0)
    await candidate().getByRole('button', { name: '接受', exact: true }).click()
    await expect(editor).toContainText('看见了灯塔')
    await expect(editor).toContainText('白色航标又亮了')
    await expect(labels.first()).toContainText('已放弃')
    await expect(labels.last()).toContainText('已应用')
    await candidate().getByRole('button', { name: '撤销修改', exact: true }).click()
    await expect(editor).not.toContainText('白色航标')
    await primary(/^确认/).click()
    await expect(candidate()).toContainText('已采用 v1')
    await select()
    await candidate().getByRole('button', { name: '放大稿件' }).click()
    await expect(input).toBeInViewport({ ratio: 1 })
    await expect.poll(sameRow).toBe(false)
    await expect(tools.getByRole('button', { name: '换个说法' })).toBeInViewport({ ratio: 1 })
    await input.fill('这里应该具体一点吗？')
    await captureThemes(page, 'selection-ask')
    await pane.getByRole('button', { name: '发送消息' }).click()
    await expect(pane).toContainText('可以写出距离')
    await expect(bubbles.last()).toHaveText('灯塔这里应该具体一点吗？')
    await expect(candidate().locator('ins')).toHaveCount(0)
    await expect(labels).toHaveCount(2)
    await app.resizeWindow(1024, 700)
    await expect(tools.getByRole('button', { name: '润色' })).toBeEnabled()
    await input.fill('写出距离')
    await input.press('Enter')
    await expect(candidate().locator('ins')).toContainText('远处的')
    await expect(bubbles.last()).toHaveText('灯塔写出距离')
    await expect(labels).toHaveCount(3)
    await expect(pane).not.toContainText('远处的灯塔')
    await input.press('Control+Enter')
    await expect(candidate().locator('ins')).toContainText('远处的')
    await candidate().getByRole('button', { name: '接受', exact: true }).press('Control+Enter')
    await expect(editor).toContainText('远处的灯塔又亮了')
    await expect(labels.last()).toContainText('已应用')
    await expect(candidate()).toContainText('v2')
    await editor.focus()
    await editor.evaluate(root => {
      const first = root.querySelector('[data-slate-string]')!.firstChild!
      window.getSelection()?.setBaseAndExtent(first, 0, first, 1)
      document.dispatchEvent(new Event('selectionchange'))
    })
    await expect(remove).toBeVisible()
    await page.keyboard.insertText('首')
    await expect(editor).toContainText('首一场')
    await expect(tools).toHaveCount(0)
    expect(count).toBe(3)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, (blocks, tools) => {
      const last = blocks.findLast(block => block.type === 'text' && (block.text?.startsWith('请修改《') || block.text?.startsWith('只处理《') || questions.includes(block.text ?? '')))
      if (last?.text && tools.length) {
        if (questions.some(question => last.text?.endsWith(question))) {
          received.push(last.text)
          return `已答第 ${received.length} 个问题`
        }
        selectionPrompts.push(last.text)
        if (last.text.endsWith('保留原文')) return '### 修改建议\n灯塔'
        if (selectionPrompts.length === 3) return '旧灯塔'
        if (last.text.endsWith('这里应该具体一点吗？')) return '可以写出距离，让镜头更清楚。'
        if (last.text.startsWith('只处理《')) return '### 修改建议\n' + suggestions[count++]
        return suggestions[count++] ?? options.defaultReply
      }
      if (blocks.some(block => block.text?.includes(instruction))) return draft
      return model.reply(blocks, options.defaultReply)
    }),
  })
})

test('文字创作只用会话输入框，开始写作带入草稿，发送修改意见替换同一集的候选稿', async () => {
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  const note = '保留雾港的场景'
  const revision = '开头更紧张一些'
  const revised = '第一场 雾港 夜\n枪声划破浓雾，林岚攥紧密信。'
  const requests: string[] = []
  let context: Record<string, unknown> | undefined
  await withApp(async app => {
    const { createScript, candidate, primary, send, shot, onlyComposer } = workbench(app, model)
    await createScript()
    const detail = app.page.getByTestId('playbook-script-detail')
    const pane = detail.getByTestId('playbooks-conversation-pane')
    const composer = pane.getByRole('textbox')
    await onlyComposer()
    await expect(composer).toHaveAccessibleName(/创作要求|Share ideas/)
    await expect(composer).toBeEditable()
    await expect(pane.getByRole('button', { name: /添加文件或调用指令|Add files or run commands/ })).toBeEnabled()
    await expect(pane.getByRole('button', { name: /^(发送消息|Send message)$/ })).toBeDisabled()
    // The shared editor grows with the draft instead of reserving three empty rows.
    await composer.fill('第一行\n第二行\n第三行')
    await expect.poll(() => composer.evaluate(input => input.clientHeight)).toBeGreaterThan(50)
    await composer.fill(note)
    await primary(/^(Start writing: |开始写作：)剧本$/).click()
    await expect(candidate()).toContainText('从船夫手里接过密信')
    const changes = pane.getByTestId('writing-change')
    await expect(changes).toHaveCount(1)
    await expect(changes).toContainText(/剧本.*(View changes|查看更改).*\+2−0.*(Changes: 1|1 处变更)/)
    await candidate().getByRole('tab', { name: revisionsTabName }).click()
    await expect(candidate()).toContainText('从船夫手里接过密信')
    await candidate().getByRole('tab', { name: /正文|Text/ }).click()
    expect(requests[0]).toContain(note)
    await onlyComposer()
    await expect(composer).toHaveAccessibleName(/怎样修改|How should/)
    const expectMaterialEntries = async (mode: 'labelled' | 'icons') => {
      await expect(detail.getByRole('button', { name: /^(Creative notes|创作备注)$/ })).toHaveCount(0)
      for (const name of [/^(Episode structure|分集结构)$/, materialsName]) {
        const entry = detail.getByRole('button', { name })
        await expect(entry).toBeVisible()
        if (mode === 'labelled') await expect(entry.getByText(name)).toBeVisible()
        else await expect(entry.getByText(name)).toBeHidden()
      }
    }
    await expectMaterialEntries('labelled')
    await shot('single-composer-1440')
    await send(revision)
    await expect(candidate()).toContainText('枪声划破浓雾')
    await onlyComposer()
    expect(context).toMatchObject({
      title, stage: '初稿', step: '剧本', position: { stageId: stage, stepId: step, episode: 1 },
      candidateRunId: expect.any(String), scriptId: expect.any(String), expectedRevision: expect.any(Number),
    })
    expect(requests).toHaveLength(2)
    expect(requests[1]).toContain(revision)
    expect(requests[1]).toContain('从船夫手里接过密信')
    await expect(detail.getByTestId('writing-episode')).toHaveAttribute('data-value', '1')
    await expect(primary(/^(Confirm and write: |确认并继续：)/)).toBeEnabled()
    await expect(changes).toHaveCount(2)
    await expect(changes.first()).toContainText(/Discarded|已放弃/)
    await expect(changes.last()).toContainText(/\+1−1.*(Changes: 1|1 处变更)/)
    await shot('single-composer-revised-1440')
    await changes.last().click()
    const compare = app.page.getByTestId('writing-comparison')
    await expect(compare).toContainText('枪声划破浓雾')
    await expect(compare).toContainText('从船夫手里接过密信')
    await expect(compare).toContainText(/上一版候选稿 → 候选稿|Previous draft → Draft to review/)
    const row = compare.locator('[data-diff-kind="changed"]')
    const columns = () => row.evaluate(item => getComputedStyle(item).display)
    await expect.poll(columns).toBe('grid')
    await expect(row.locator('mark').first()).toBeVisible()
    await shot('writing-comparison-1440')
    await app.resizeWindow(640, 700)
    await expect.poll(columns).toBe('block')
    await expect(row).toBeInViewport()
    await app.page.keyboard.press('Escape')
    await app.resizeWindow(1100, 800)
    await onlyComposer()
    await expectMaterialEntries('icons')
    await shot('single-composer-revised-1100')
    await candidate().getByRole('tab', { name: revisionsTabName }).click()
    await expect(candidate()).toContainText('从船夫手里接过密信')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      const text = blocks.map(block => block.text ?? '').join('\n')
      if (text.includes(instruction)) {
        requests.push(text)
        return requests.length === 1 ? scripts[0] : revised
      }
      const index = blocks.findLastIndex(block => block.text === revision)
      if (index === -1) return model.reply(blocks, options.defaultReply)
      if (blocks.slice(index + 1).some(block => block.type === 'tool_result')) return options.defaultReply
      context = writingContext(blocks.slice(index))
      return context ? revisionReply(context, revision) : '没有收到当前步骤'
    }),
  })
})

/** 由用例逐段放行的正文。 */
function stagedText() {
  const queue: string[] = []
  let ended = false
  let wake = Promise.withResolvers<undefined>()
  const signal = () => {
    wake.resolve(undefined)
    wake = Promise.withResolvers<undefined>()
  }
  async function* chunks() {
    for (;;) {
      const text = queue.shift()
      if (text !== undefined) yield text
      else if (ended) return
      else await wake.promise
    }
  }
  return {
    chunks: chunks(),
    write: (text: string) => { queue.push(text); signal() },
    end: () => { ended = true; signal() },
  }
}

function sessionLogs(home: string): string {
  return readdirSync(home, { recursive: true, encoding: 'utf8' })
    .filter(name => name.endsWith('.jsonl')).map(name => readFileSync(join(home, name), 'utf8')).join('\n')
}

test('跨标题选段，写作中可提问，停下后逐处修改未完成稿并接着写', async () => {
  test.setTimeout(150_000)
  const draft = stagedText()
  const requests: string[] = []
  const prompts: string[] = []
  const opening = '\uFEFF# 雾港密信\n\n雨夜，渡船驶入港口。\n\n## 灯塔\n\n林岚在栈桥尽头发现一封密信。'
  const ending = '\n\n汽笛从海面上响起。\n\n> 林岚出场。\n> 船靠岸。'
  await withApp(async app => {
    const { page } = app
    const { open, primary, candidate } = workbench(app, scriptedModel(() => ({ scriptId: '', revision: 0 })))
    await app.resizeWindow(1440, 900)
    await useChinese(page)
    await app.openCanvas()
    await open()
    await page.getByTestId('playbooks-new-script-button').click()
    const form = page.getByTestId('create-script-modal')
    await form.getByTestId('create-script-title').fill('雾港密信')
    await form.getByTestId('create-script-story').fill(story)
    await form.getByRole('button', { name: '新建作品', exact: true }).click()
    const detail = page.getByTestId('playbook-script-detail')
    const tools = page.getByRole('group', { name: '选段助手' })
    const pane = detail.getByTestId('playbooks-conversation-pane')
    const edit = tools.getByRole('button', { name: '润色' })
    const input = pane.getByRole('textbox')
    const select = async (shortcut: string) => {
      const body = candidate().locator('[data-manuscript-markdown]')
      await expect(body).toContainText('一封密信')
      const [start, end] = await body.evaluate(root => {
        const point = (selector: string, side: 'left' | 'right') => {
          const paragraph = root.querySelector(selector)
          if (!paragraph) throw new Error('找不到标题两侧的段落')
          const range = document.createRange()
          range.selectNodeContents(paragraph)
          const rect = range.getBoundingClientRect()
          return { x: rect[side] + (side === 'left' ? 1 : -1), y: rect.top + rect.height / 2 }
        }
        return [point('p', 'left'), point('h2 + p', 'right')] as const
      })
      await page.mouse.move(end.x, end.y)
      await page.mouse.down()
      await page.mouse.move(start.x, start.y, { steps: 8 })
      await page.mouse.up()
      await expect(tools).toBeVisible()
      await expect(tools.getByText('雨夜，渡船驶入港口。 灯塔 林岚在栈桥尽头发现一封密信。', { exact: true })).toBeVisible()
      await page.keyboard.press(shortcut)
      await expect(input).toBeFocused()
    }
    await primary(/^开始写作：/).click()
    const hint = candidate().getByText('选中文字可提问或让助手修改')
    await expect(hint).toBeVisible()
    draft.write(opening)
    await select('Control+j')
    await expect(edit).toHaveCount(0)
    await expect(tools).toContainText('写完或停下后可修改')
    await input.fill('这里的悬念是什么？')
    draft.write(ending)
    await expect(candidate()).toContainText('汽笛从海面上响起')
    await input.press('Enter')
    await expect(pane).toContainText('密信从何而来。')
    expect(prompts[0]).toContain('灯塔')
    expect(prompts[0]).not.toContain('汽笛')
    await expect(hint).toBeHidden({ timeout: 8000 })
    await captureThemes(page, 'uf11-live')
    await input.press('Escape')
    await detail.getByRole('button', { name: '停止', exact: true }).click()
    const unfinished = detail.getByTestId('unfinished-manuscript')
    await expect(unfinished).toBeVisible()
    draft.end()
    await select('Meta+j')
    await expect(edit).toBeEnabled()
    await input.fill('调整时间和地点')
    await captureThemes(page, 'uf11-edit')
    await input.press('Enter')
    await expect(unfinished.locator('ins')).toHaveCount(2)
    expect(prompts[1]).toContain('> ## 灯塔')
    await captureThemes(page, 'uf11-review')
    await unfinished.getByRole('button', { name: '放弃', exact: true }).nth(1).click()
    await expect(unfinished.locator('ins')).toHaveText('清晨')
    await expect(tools).toBeVisible()
    await input.fill('保留栈桥可以吗？')
    await input.press('Enter')
    await expect(pane).toContainText('可以保留原来的地点。')
    await expect(unfinished.locator('ins')).toHaveCount(1)
    await unfinished.getByRole('button', { name: '全部接受' }).click()
    await expect(tools).toHaveCount(0)
    await expect(unfinished).toContainText('清晨，渡船驶入港口。')
    await expect(unfinished).toContainText('林岚在栈桥尽头')
    await expect(candidate().getByText('没写完', { exact: true })).toBeVisible()
    await candidate().getByRole('button', { name: '接着写', exact: true }).click()
    await expect(candidate().getByText('候选稿', { exact: true })).toBeVisible()
    expect(requests).toHaveLength(2)
    expect(JSON.parse(requests[1]!)).toMatchObject({ writtenText: opening.replace('雨夜', '清晨') + ending })
    await expect(candidate()).toContainText('清晨，渡船驶入港口。')
    await expect(candidate()).toContainText('她拆开密信。')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, (blocks, tools) => {
      const prompt = blocks.findLast(block => block.text?.startsWith('只讨论《') || block.text?.startsWith('只处理《'))?.text
      if (tools.length && prompt) {
        prompts.push(prompt)
        if (prompt.includes('保留栈桥可以吗？')) return '可以保留原来的地点。'
        return prompt.startsWith('只讨论《') ? '密信从何而来。' : '### 修改建议\n清晨，渡船驶入港口。\n\n## 灯塔\n\n林岚在码头尽头发现一封密信。'
      }
      if (!blocks.some(block => block.text?.includes(story))) return options.defaultReply
      requests.push(blocks.map(block => block.text ?? '').join('\n'))
      return requests.length === 1 ? { chunks: draft.chunks } : '她拆开密信。'
    }),
  }).finally(draft.end)
})

async function expectWritingAlignment(page: Page) {
  const pane = page.getByTestId('playbooks-conversation-pane')
  const card = pane.getByTestId('writing-card')
  const input = pane.locator('[data-composer-card]')
  await expect(card).toBeVisible()
  await expect(input).toBeVisible()
  // 从画布进入作品时侧栏仍可能在移动，同一帧内比较两处的边缘和阴影。
  const boxes = await card.or(input).evaluateAll(elements => elements.map(element => {
    const { x, width } = element.getBoundingClientRect()
    return { x, width, shadow: getComputedStyle(element).boxShadow }
  }))
  expect(boxes).toHaveLength(2)
  expect(boxes[0].shadow).not.toBe('none')
  expect(boxes[0]).toEqual(boxes[1])
}

test('助手写作失败只显示一条记录，关闭状态后可从步骤找回', async () => {
  test.setTimeout(120_000)
  const request = '帮我写故事梗概'
  const authorRequest = '只用第一人称，结尾留悬念'
  const writingPrompts: string[] = []
  const notices: string[] = []
  let retry = false
  await withApp(async app => {
    const { page } = app
    const { open, send } = workbench(app, scriptedModel(() => ({ scriptId: '', revision: 0 })))
    await app.resizeWindow(1440, 900)
    await useChinese(page)
    await app.openCanvas()
    await open()
    await page.getByTestId('playbooks-new-script-button').click()
    const form = page.getByTestId('create-script-modal')
    await form.getByTestId('create-script-title').fill('雾港密信')
    await form.getByTestId('create-script-story').fill(story)
    await form.getByRole('button', { name: '新建作品', exact: true }).click()
    const detail = page.getByTestId('playbook-script-detail')
    await expect(detail.getByTestId('writing-primary')).toBeEnabled()
    await captureThemes(page, 'synopsis')
    await send(request)
    await expect.poll(() => notices.length).toBe(1)
    const record = detail.getByRole('region', { name: '写作结果' })
    const status = detail.getByTestId('writing-card')
    await expect(record).toHaveCount(1)
    await expect(status).toBeVisible()
    await expect(status.getByRole('button', { name: '重试', exact: true })).toBeEnabled()
    await expect(detail.getByRole('navigation', { name: '轮次导航' })).toHaveCount(0)
    await captureThemes(page, 'failed', async () => {
      await expectWritingAlignment(page)
      for (const row of [record, status]) {
        const step = row.getByText('创意诊断与受众共鸣', { exact: true })
        const reason = row.getByText('模型没有返回正文，请重试或更换模型', { exact: true })
        await expect(step).toBeVisible()
        await expect(reason).toBeVisible()
        const gap = await step.or(reason).evaluateAll(([title, message]) =>
          message.getBoundingClientRect().left - title.getBoundingClientRect().right)
        expect(gap).toBeGreaterThanOrEqual(0)
        expect(gap).toBeLessThanOrEqual(12)
      }
    })
    await expect(record).toContainText('模型没有返回正文，请重试或更换模型')
    await expect(status).toContainText('模型没有返回正文，请重试或更换模型')
    await status.getByRole('button', { name: '关闭写作状态' }).click()
    await expect(status).toHaveCount(0)
    await detail.getByRole('button', { name: /未完成/ }).click()
    await expect(status).toBeVisible()
    await expect(record).toHaveCount(1)
    expect(notices[0]).toContain('模型没有返回正文，请重试或更换模型')
    await expect(detail.getByText('写作未成功，请检查模型后重试。')).toHaveCount(0)
    // 空响应可能触发链内重试，单独计数作者点击后发出的模型请求。
    const beforeRetry = writingPrompts.length
    expect(beforeRetry).toBeGreaterThan(0)
    retry = true
    await status.getByRole('button', { name: '重试', exact: true }).click()
    await expect(detail.getByTestId('manuscript-panel')).toContainText('守夜人找到了密信。')
    expect(writingPrompts).toHaveLength(beforeRetry + 1)
    for (const prompt of writingPrompts) expect(prompt).toContain(authorRequest)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      if (blocks.some(block => block.type === 'text' && block.text?.includes(story))) {
        writingPrompts.push(blocks.map(block => block.text).join('\n'))
        return retry ? '守夜人找到了密信。' : ''
      }
      const index = blocks.findLastIndex(block => block.text === request)
      if (index < 0) return options.defaultReply
      const context = writingContext(blocks.slice(index))
      if (blocks.slice(index + 1).some(block => block.type === 'tool_result')) {
        notices.push(blocks.map(block => block.text).join('\n'))
        return '写作未成功，请检查模型后重试。'
      }
      if (!context) return '没有收到当前步骤'
      return { name: 'playbook_run', input: {
        scriptId: context.scriptId, expectedRevision: context.expectedRevision, position: context.position, authorRequest, requestId: 'failed-synopsis',
      } }
    }),
  })
})

test('写作时稿件逐段显示，途中插话接着写，停下后内容仍在', async () => {
  test.setTimeout(180_000)
  const request = '节奏快一点'
  const early = '写的时候加点悬念'
  const adjust = '后面再紧凑一点'
  const thinking = '原文只有两集的事件，先确定受众和核心悬念，再决定从密信还是从失联的渡船写起。'
  const scene = (from: number, count: number) => Array.from({ length: count }, (_, index) =>
    `第 ${String(from + index)} 段：林岚沿着栈桥往雾里走，每一步都听见木板下的潮声，灯塔的光从她肩上扫过去。`).join('\n\n') + '\n\n'
  const first = stagedText()
  const second = stagedText()
  const third = stagedText()
  const rewrite = stagedText()
  const resumed = stagedText()
  const drafts = [first, second, third, rewrite, resumed]
  const requests: string[] = []
  await withApp(async app => {
    const { page } = app
    const { open, primary, send } = workbench(app, scriptedModel(() => ({ scriptId: '', revision: 0 })))
    await app.resizeWindow(1440, 900)
    await useChinese(page)
    await app.openCanvas()
    await open()
    await page.getByTestId('playbooks-new-script-button').click()
    const form = page.getByTestId('create-script-modal')
    await form.getByTestId('create-script-title').fill('雾港密信')
    await form.getByTestId('create-script-story').fill(story)
    await form.getByRole('button', { name: '新建作品', exact: true }).click()
    const detail = page.getByTestId('playbook-script-detail')
    const card = detail.getByTestId('writing-card')
    const live = detail.getByTestId('live-manuscript')
    const stop = detail.getByRole('button', { name: '停止', exact: true })
    await expect(detail.getByRole('navigation', { name: '阶段' }).getByRole('button')).toHaveCount(2)
    await expect(detail.getByText('0 / 2', { exact: true })).toBeVisible()

    // 没有正文前就能看到进行到哪里、读了什么、在想什么。
    await primary(/^开始写作：/).click()
    await expect(live).toHaveText('写出的正文会显示在这里。')
    await expect(card.getByText('正在思考', { exact: true })).toBeVisible()
    await card.getByRole('button', { name: '过程', exact: true }).click()
    await expect(card.getByText('已读取：原文')).toBeVisible()
    await expect(card.getByText(thinking)).toBeVisible()
    await expect(stop).toHaveCount(1)
    await expect(detail.getByTestId('writing-primary')).toHaveCount(0)
    await captureThemes(page, 'writing-1-thinking')
    await card.getByRole('button', { name: '过程', exact: true }).click()

    await send(early)
    await expect(detail.getByText('还没写出正文，写完再按要求增加悬念。')).toBeVisible()
    expect(requests).toHaveLength(1)
    await expect(stop).toBeVisible()
    first.write('# 雾港密信\n\n## 一句话故事\n\n失去记忆的灯塔守夜人林岚，要在渡船失联的雨夜查出一封密信的来历。\n\n## 梗概\n\n' + scene(1, 4))
    await expect(live).toContainText('第 4 段')
    await expect(card.getByText('正在写正文', { exact: true })).toBeVisible()
    await expect(detail.getByTestId('live-characters')).toHaveText(/^\d+ 字符$/)
    const height = await card.evaluate(element => element.getBoundingClientRect().height)
    expect(height).toBeGreaterThanOrEqual(38)
    expect(height).toBeLessThanOrEqual(42)
    await captureThemes(page, 'writing-2-text', () => expectWritingAlignment(page))

    const outputs = detail.getByRole('complementary', { name: '本阶段产出' })
    await detail.getByRole('button', { name: '收起稿件' }).click()
    await expect(outputs.getByRole('button', { name: /正在写/ })).toBeInViewport()
    await app.resizeWindow(800, 750)
    await expect(outputs).toBeInViewport({ ratio: 1 })
    await outputs.getByRole('button').click()
    await expect(live).toContainText('第 4 段')
    await app.resizeWindow(1440, 900)

    // 逐段内容不进入会话日志。
    expect(sessionLogs(join(app.home, 'dsh'))).not.toContain('第 4 段')

    // 跟随末尾，向上翻后停在原处。
    first.write(scene(5, 16))
    await expect(live.getByText(/^第 20 段/)).toBeInViewport()
    await live.hover()
    await page.mouse.wheel(0, -5000)
    await expect.poll(() => live.evaluate(element => element.scrollTop)).toBe(0)
    first.write(scene(21, 4))
    await expect(live).toContainText('第 24 段')
    expect(await live.evaluate(element => element.scrollTop)).toBe(0)
    await captureThemes(page, 'writing-3-scrolled')
    await detail.getByRole('button', { name: '回到最新', exact: true }).click()
    await expect(live.getByText(/^第 24 段/)).toBeInViewport()

    // 离开再回来仍能看到全文，正文继续增长。
    await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '资产', exact: true }).click()
    await expect(detail).toBeHidden()
    first.write(scene(25, 1))
    await open()
    await expect(live).toContainText('第 25 段')
    await expect(live).toContainText('第 1 段')

    // 直接在对话中提要求，助手停下后从已写出的位置接着写。
    await detail.getByRole('tab', { name: revisionsTabName }).click()
    await send(request)
    await expect.poll(() => requests.length).toBe(2)
    expect(requests[1]).toContain('第 25 段')
    expect(requests[1]).toContain(request)
    second.write('雾散得很快。林岚跑下栈桥，跳上最后一艘快艇。')
    await expect(live).toContainText('跳上最后一艘快艇')
    await expect(live).toContainText('第 1 段')
    await expect(detail.getByText('接着刚才的地方写，节奏会更快。')).toBeVisible()
    await captureThemes(page, 'writing-interjected')

    // 放大后仍只有一个停止按钮。停下的内容标明未完成。
    await detail.getByRole('button', { name: '放大稿件', exact: true }).click()
    await expect(stop).toHaveCount(1)
    await expect(stop).toBeVisible()
    await expect(detail.getByTestId('manuscript-panel').getByTestId('writing-card')).toHaveCount(0)
    await captureThemes(page, 'writing-expanded')
    await detail.getByRole('button', { name: '还原布局', exact: true }).click()
    await stop.click()
    const unfinished = detail.getByTestId('unfinished-manuscript')
    await expect(unfinished).toContainText('跳上最后一艘快艇')
    await expect(detail.getByTestId('manuscript-panel').getByText('没写完', { exact: true })).toBeVisible()
    await expect(card).toHaveCount(0)
    await expect(primary(/^接着写$/)).toBeVisible()
    await captureThemes(page, 'writing-unfinished')
    await app.resizeWindow(1000, 750)
    await expect(primary(/^接着写$/)).toBeInViewport()
    await expect(detail.getByRole('button', { name: '从头写', exact: true })).toBeInViewport()
    await captureThemes(page, 'narrow')
    await detail.getByRole('button', { name: '关闭写作状态' }).click()
    await detail.getByRole('button', { name: /未完成/ }).click()
    await expect(unfinished).toBeVisible()
    await app.resizeWindow(1440, 900)
    await detail.getByRole('button', { name: '收起稿件' }).click()
    await expect(card.getByText('没写完')).toBeVisible()
    await captureThemes(page, 'collapsed', () => expectWritingAlignment(page))
    if (!await page.locator('[data-sidebar-collapsed]').count()) await page.locator('[data-sidebar-toggle]').click()
    await expect(page.locator('[data-sidebar-collapsed]')).toBeAttached()
    await expect(outputs).toBeInViewport({ ratio: 1 })
    const pane = detail.getByTestId('playbooks-conversation-pane')
    await expect.poll(() => pane.evaluate(element => {
      const chat = element.getBoundingClientRect()
      const workspace = element.closest('[data-layout]')!.getBoundingClientRect()
      return chat.width === 680 && Math.abs(chat.left + chat.right - workspace.left - workspace.right) < 2
    })).toBe(true)
    await outputs.getByRole('button', { name: /没写完/ }).click()
    await expect(card).toHaveCount(0)

    // 接着写完后得到完整稿件，确认后进度卡列出已写好的步骤。
    await primary(/^接着写$/).click()
    await expect.poll(() => requests.length).toBe(3)
    expect(requests[2]).toContain('跳上最后一艘快艇。')
    third.write('密信上的字迹，是三年前失踪的姐姐留下的。')
    third.end()
    const manuscript = detail.getByTestId('manuscript-panel')
    await expect(manuscript.getByText('候选稿', { exact: true })).toBeVisible()
    await expect(manuscript).toContainText('第 1 段')
    await expect(manuscript).toContainText('跳上最后一艘快艇。密信上的字迹，是三年前失踪的姐姐留下的')
    await captureThemes(page, 'writing-candidate')

    // 从依据页改写，首段没有换行时插话。停下后必须连同恢复的候选稿一起续写。
    await manuscript.getByRole('tab', { name: '依据' }).click()
    await card.getByRole('button', { name: '重写', exact: true }).click()
    await expect.poll(() => requests.length).toBe(4)
    rewrite.write('她把密信交给了船夫。')
    await expect(live).toContainText('她把密信交给了船夫。')
    await send(adjust)
    await expect.poll(() => requests.length).toBe(5)
    expect(requests[4]).toContain('她把密信交给了船夫。')
    expect(requests[4]).toContain(adjust)
    resumed.write('船离岸了。')
    resumed.end()
    await expect(manuscript.getByText('候选稿', { exact: true })).toBeVisible()
    await expect(manuscript).toContainText('她把密信交给了船夫。船离岸了。')
    await primary(/^确认并继续：/).click()
    await expect.poll(() => requests.length).toBe(6)
    await expect(card.getByRole('list')).toHaveCount(0)
    await card.getByRole('button', { name: '过程', exact: true }).click()
    await expect(card.getByRole('list', { name: '本阶段的稿件' }).getByRole('button')).toHaveCount(2)
    await expect(detail.getByText('写作通知', { exact: true })).toHaveCount(0)
    await captureThemes(page, 'writing-next-step')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      const index = blocks.findLastIndex(block => block.text === request || block.text === early || block.text === adjust)
      if (index >= 0) {
        const results = blocks.slice(index + 1).filter(block => block.type === 'tool_result')
        const context = writingContext(blocks.slice(index))
        const writing = context?.writing as { runId: string, position: unknown, candidateRunId?: string } | undefined
        if (!context || !writing) return '没有收到正在写的位置'
        if (!blocks.some(block => block.text?.includes('continuable 为 true'))) return '没有收到插话处理方式'
        if (results.length === 0) return { name: 'check_task', input: { taskId: writing.runId } }
        if (resultText(results[0]).includes('"continuable":false')) return '还没写出正文，写完再按要求增加悬念。'
        if (!resultText(results[0]).includes('"continuable":true')) return '没有可续写的正文'
        const revising = blocks[index].text === adjust
        if (revising && (!writing.candidateRunId || !resultText(results[0]).includes(writing.candidateRunId))) return '未收到要恢复的候选稿'
        if (results.length === 1) return { name: 'cancel_task', input: { taskId: writing.runId } }
        if (results.length === 2) return { name: 'playbook_run', input: {
          scriptId: context.scriptId, expectedRevision: context.expectedRevision, position: writing.position,
          continueRunId: writing.runId, authorRequest: blocks[index].text, requestId: revising ? 'adjust' : 'faster',
          ...(writing.candidateRunId && { candidateRunId: writing.candidateRunId }),
        } }
        return '接着刚才的地方写，节奏会更快。'
      }
      if (!blocks.some(block => block.type === 'text' && block.text?.includes(story))) return options.defaultReply
      requests.push(blocks.map(block => block.text ?? '').join('\n'))
      const draft = drafts[requests.length - 1]
      return draft ? { ...(requests.length === 1 && { thinking }), chunks: draft.chunks } : { chunks: stagedText().chunks }
    }),
  })
})

test('助手在画布对话中发起的写作同样可看过程，逐集写作时可切换查看其他集', async () => {
  test.setTimeout(180_000)
  const request = '开始写第一集'
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  const episodes = [stagedText(), stagedText()]
  let target = { scriptId: '', revision: 0 }
  let writes = 0
  await withApp(async app => {
    const { page } = app
    const { createScript, chooseEpisode, primary, candidate } = workbench(app, model)
    await useChinese(page)
    await createScript()
    const db = new DatabaseSync(join(app.home, 'hua.db'), { readOnly: true })
    try {
      target = db.prepare('SELECT id AS scriptId, revision FROM scripts').get() as typeof target
    } finally { db.close() }

    // 助手从画布对话发起，点结果卡进入作品即可看到正文。
    await app.reopenCanvas()
    await app.chat(request)
    await expect.poll(() => writes).toBe(1)
    episodes[0].write('第一场 雾港 夜\n\n林岚提灯踏上栈桥。\n\n')
    const conversation = page.locator('main[data-mode] aside')
    await conversation.getByRole('button', { name: /^(Completed in|已完成)/ }).last().click()
    await conversation.getByRole('button', { name: /^(Called tools|已调用工具)$/ }).last().click()
    await conversation.getByRole('button', { name: /^(Open Writing|打开文字创作)$/ }).last().click()
    const detail = page.getByTestId('playbook-script-detail')
    const card = detail.getByTestId('writing-card')
    const live = detail.getByTestId('live-manuscript')
    await expect(live).toContainText('林岚提灯踏上栈桥')
    await expect(card.getByRole('button', { name: /^(Ep 1|第 1 集) · 剧本$/ })).toBeVisible()
    await captureThemes(page, 'episodes', () => expectWritingAlignment(page))
    episodes[0].write('她从船夫手里接过密信。')
    episodes[0].end()

    // 确认后接着写第 2 集。查看第 1 集时仍能看到正在写哪一集，点进度卡回到正文。
    await primary(/^(Confirm and write: |确认并继续：)/).click()
    await expect.poll(() => writes).toBe(2)
    episodes[1].write('第一场 栈桥 夜\n\n渡船失联。\n\n')
    await expect(live).toContainText('渡船失联')
    await chooseEpisode(1)
    await expect(candidate()).toContainText('她从船夫手里接过密信')
    const second = card.getByRole('button', { name: /^(Ep 2|第 2 集) · 剧本$/ })
    await expect(second).toBeVisible()
    await page.getByTestId('writing-episode').click()
    await expect(page.getByRole('menuitem', { name: /^(Ep 2|第 2 集).*(Writing|正在写)$/ })).toBeVisible()
    await captureThemes(page, 'writing-other-episode')
    await page.keyboard.press('Escape')
    await second.click()
    await expect(page.getByTestId('writing-episode')).toHaveAttribute('data-value', '2')
    await expect(live).toContainText('渡船失联')
    episodes[1].end()
    await expect(candidate()).toContainText('渡船失联')
    await expect(primary(/^(Confirm and finish|确认，完成)/)).toBeEnabled()
    expect(writes).toBe(2)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      if (blocks.some(block => block.type === 'text' && block.text?.includes(instruction))) return { chunks: episodes[writes++].chunks }
      const index = blocks.findLastIndex(block => block.text === request)
      if (index < 0) return model.reply(blocks, options.defaultReply)
      return { name: 'playbook_run', input: {
        scriptId: target.scriptId, expectedRevision: target.revision,
        position: { stageId: stage, stepId: step, episode: 1 }, requestId: 'canvas-episode-1',
      } }
    }),
  })
})

test('分集自动连写展示集范围与预计费用，实时推进多集并支持随时停止与助手连写', async () => {
  test.setTimeout(180_000)
  const agentRequest = '帮我继续自动连写到第 3 集'
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  const episodes = [stagedText(), stagedText(), stagedText(), stagedText()]
  let writes = 0
  await withApp(async app => {
    const { page } = app
    const { createScript, chooseEpisode, candidate, send, open } = workbench(app, model)
    const leave = async () => {
      await page.getByTestId('script-detail-back').click()
      await expect(page.getByTestId('playbooks-script-grid')).toBeVisible()
    }
    const resume = () => page.getByTestId('playbooks-script-grid').getByText(title, { exact: true }).click()
    const checkCards = async (count: number) => {
      const cards = app.page.getByTestId('writing-change')
      await expect(cards).toHaveCount(count)
      for (let i = 0; i < count; i++) {
        const card = cards.nth(i)
        await expect(card).toContainText('第 ' + String(i + 1) + ' 集 · 剧本')
        await expect(card).toContainText('v1 · 已应用')
        await card.click()
        await expect(app.page.getByTestId('writing-comparison')).toContainText(['接过密信', '锁定沉船海域', '解开密信'][i]!)
        await app.page.keyboard.press('Escape')
      }
    }
    await app.resizeWindow(1440, 900)
    await useChinese(page)
    await createScript(4)
    const detail = page.getByTestId('playbook-script-detail')
    const live = detail.getByTestId('live-manuscript')

    // 展开集范围选择器，选择连写到第 3 集，确认显示范围、集数、步数与预计费用且无额外弹窗。
    await page.getByTestId('writing-episode').click()
    const popover = page.getByTestId('episode-scope-popover')
    await expect(popover).toBeVisible()
    await expect(popover.getByText('已完成 0 / 4 集', { exact: true })).toBeVisible()
    await popover.getByTestId('auto-write-increase').click()
    await popover.getByTestId('auto-write-increase').click()
    await expect(popover.getByTestId('auto-write-range')).toHaveText('第 1–3 集')
    const estimate = popover.getByTestId('auto-write-estimate')
    await expect(estimate).toContainText('3 集 · 3 步 · 预计不超过 ¥')
    await expect(estimate).not.toContainText('UNPRICED')
    await expect(estimate).not.toContainText('免费')
    await captureThemes(page, 'auto-write-1-picker')

    // 启动自动连写，第 1 集自动采用后直接进入第 2 集并复用实时稿件显示。
    await popover.getByTestId('auto-write-start').click()
    await expect(popover).toHaveCount(0)
    await expect.poll(() => writes).toBe(1)
    await leave()
    episodes[0].write('# 第 1 集 雾港密信\n\n第一场 雾港 夜\n\n林岚提灯踏上栈桥，从船夫手里接过密信。')
    episodes[0].end()
    await expect.poll(() => writes).toBe(2)
    await resume()
    await checkCards(1)
    await chooseEpisode(2)
    episodes[1].write('# 第 2 集 渡船失联\n\n第一场 栈桥 夜\n\n渡船失联，雾笛在海面回响，林岚快步跑向灯塔。\n\n')
    await expect(page.getByTestId('writing-episode')).toHaveAttribute('data-value', '2')
    await expect(live).toContainText('渡船失联，雾笛在海面回响')
    const notice = detail.getByTestId('auto-write-notice')
    await expect(notice).toContainText('第 2 集 · 剧本')
    await expect(notice).toContainText('正在写正文')
    await expect(notice).toContainText(/已用 \d+ 秒/)
    await expect(detail.getByRole('button', { name: /^停止(连写)?$/ })).toHaveCount(1)
    await captureThemes(page, 'auto-write-2-running', () => expectWritingAlignment(page))
    const processToggle = notice.getByRole('button', { name: '过程' })
    await processToggle.click()
    await expect(detail.getByTestId('writing-process')).toContainText('正在连写第 1–3 集 · 当前第 2 集（2/3）')
    await processToggle.click()

    // 连写途中展开集选择器，可查看已完成集数和当前正在写的集。
    await page.getByTestId('writing-episode').click()
    await expect(popover.getByText('已完成 1 / 4 集', { exact: true })).toBeVisible()
    await expect(popover.getByTestId('auto-write-row')).toContainText('正在连写第 1–3 集 · 当前第 2 集（2/3）')
    await expect(page.getByTestId('auto-write-notice-stop')).toHaveCount(1)
    await captureThemes(page, 'auto-write-3-scope-open')
    await page.keyboard.press('Escape')

    // 随时停止连写，第 2 集保留未完成正文，第 1 集已采用稿件完好保留。
    await detail.getByTestId('auto-write-notice-stop').click()
    await expect(notice).toHaveCount(0)
    await expect(detail.getByTestId('unfinished-manuscript')).toContainText('渡船失联，雾笛在海面回响')
    await chooseEpisode(1)
    await expect(candidate().getByText('已采用 v1', { exact: true })).toBeVisible()
    await expect(candidate()).toContainText('从船夫手里接过密信')

    // 会话切换到「直接生成」后，助手复用同一 Host 连写操作推进完第 2–3 集且无需额外审批。
    await page.getByRole('button', { name: /^(Access mode|访问模式)/ }).click()
    await page.getByRole('menuitem', { name: '直接生成', exact: true }).click()
    await send(agentRequest)
    await expect.poll(() => writes).toBe(3)
    await leave()
    episodes[2].write('# 第 2 集 渡船失联\n\n第一场 栈桥 夜\n\n林岚在灯塔顶层截获求救信号，锁定沉船海域。')
    episodes[2].end()
    await expect.poll(() => writes).toBe(4)
    await resume()
    await checkCards(2)
    await chooseEpisode(3)
    episodes[3].write('# 第 3 集 暗礁孤灯\n\n第一场 暗礁 黎明\n\n破晓时分，林岚在暗礁旁救起船长并解开密信。')
    // 等工作台收到最后一集的运行帧，再让模拟模型结束，验证连写期间的跟随。
    await expect(live).toContainText('解开密信')
    episodes[3].end()
    await expect(page.getByTestId('writing-episode')).toHaveAttribute('data-value', '3')
    await expect(candidate().getByText('已采用 v1', { exact: true })).toBeVisible()
    await expect(candidate()).toContainText('解开密信')
    await page.getByTestId('writing-episode').click()
    await expect(popover.getByText('已完成 3 / 4 集', { exact: true })).toBeVisible()
    await captureThemes(page, 'auto-write-4-completed')
    await page.keyboard.press('Escape')
    await checkCards(3)
    await app.restart()
    await open()
    await checkCards(3)
    expect(writes).toBe(4)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      if (blocks.some(block => block.type === 'text' && block.text?.includes(instruction))) {
        const current = episodes[writes++] ?? stagedText()
        return { chunks: current.chunks }
      }
      const index = blocks.findLastIndex(block => block.text === agentRequest)
      if (index < 0) return model.reply(blocks, options.defaultReply)
      const results = blocks.slice(index + 1).filter(block => block.type === 'tool_result')
      if (results.length > 0) return '已启动自动连写到第 3 集。'
      const context = writingContext(blocks.slice(index))
      if (!context) return '未收到当前作品位置'
      return {
        name: 'playbook_auto_write',
        input: {
          scriptId: context.scriptId,
          expectedRevision: context.expectedRevision,
          stageId: stage,
          toEpisode: 3,
          requestId: 'e2e-agent-auto-3',
        },
      }
    }),
  })
})

test('作品对话和模型上下文相互隔离，排队的改稿意见在切换作品后仍修改原候选稿', async () => {
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  const busy = '先帮我想一个片名'
  const revision = '把手改的开头写得更紧张'
  const edited = '一艘快艇从雾中冲出。'
  const other = '渡船失联'
  const question = '这条渡船叫什么名字'
  const answer = '白鹭号'
  let otherRequest = ''
  const release = Promise.withResolvers<string>()
  let context: Record<string, unknown> | undefined
  await withApp(async app => {
    const { createScript, addScript, primary, candidate, send } = workbench(app, model)
    const { page } = app
    const back = () => page.getByTestId('script-detail-back').click()
    const open = async (name: string) => {
      await back()
      await page.getByTestId('playbooks-script-grid').getByText(name, { exact: true }).click()
      await expect(page.getByTestId('script-detail-title')).toHaveText(name)
    }
    const write = async (text: string) => {
      await primary(/^(Start writing: |开始写作：)剧本$/).click()
      await expect(candidate()).toContainText(text)
    }
    const pending = (name: string) => {
      const db = new DatabaseSync(join(app.home, 'hua.db'), { readOnly: true })
      try {
        return db.prepare(`SELECT s.id AS scriptId, s.revision AS expectedRevision, r.id AS candidateRunId
          FROM scripts s JOIN script_runs r ON r.script_id = s.id WHERE s.title = ? AND r.state = 'awaiting_checkpoint'`).get(name)
      } finally { db.close() }
    }
    await createScript()
    await write('从船夫手里接过密信')
    await back()
    await addScript(other)
    await write('林岚望着远处的船灯')
    const original = pending(title)
    const untouched = pending(other)
    expect(original).toBeDefined()
    expect(untouched).toBeDefined()
    await open(title)
    await candidate().locator('[contenteditable="true"]').getByText('从船夫手里接过密信').click()
    await page.keyboard.press('End')
    await page.keyboard.type(edited)
    await expect(candidate()).toContainText(edited)
    try {
      await send(busy)
      await expect(page.getByTestId('playbooks-conversation-pane').getByText(busy, { exact: true })).toBeVisible()
      await send(revision)
      await expect(page.locator('[data-queue-dock] li:not([data-submission-echo])')).toContainText(revision)
      await open(other)
      await expect(candidate()).toContainText('林岚望着远处的船灯')
      const pane = page.getByTestId('playbooks-conversation-pane')
      await send(question)
      await expect(pane).toContainText(answer)
      await expect(pane).not.toContainText(busy)
      await expect(pane).not.toContainText(revision)
      expect(otherRequest).toContain(question)
      for (const text of [busy, revision, edited]) expect(otherRequest).not.toContain(text)
    } finally {
      release.resolve('可以叫《雾港》。')
    }
    await expect.poll(() => context).toBeDefined()
    expect(context).toMatchObject({
      ...original, title, stage: '初稿', step: '剧本', position: { stageId: stage, stepId: step, episode: 1 },
      candidateText: expect.stringContaining(edited),
    })
    await expect.poll(() => {
      const next = pending(title)
      return next && next.candidateRunId !== original?.candidateRunId
    }).toBe(true)
    expect(pending(other)).toEqual(untouched)
    await expect(candidate()).toContainText('林岚望着远处的船灯')
    await open(title)
    await expect(candidate()).toContainText('汽笛骤响')
    await expect(page.getByTestId('playbooks-conversation-pane')).not.toContainText(question)
    const cards = page.getByTestId('writing-change')
    await expect(cards).toHaveCount(2)
    await cards.last().click()
    await expect(page.getByTestId('writing-comparison')).toContainText(/手改候选稿 → 候选稿|Edited draft → Draft to review/)
    await expect(page.getByTestId('writing-comparison')).toContainText(edited)
    await page.keyboard.press('Escape')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      if (blocks.some(block => block.text?.includes(instruction))) {
        return model.writes.length === 2 ? '第一场 雾港 夜\n汽笛骤响，快艇冲出浓雾。' : model.reply(blocks, options.defaultReply)
      }
      if (blocks.some(block => block.text === question)) {
        otherRequest = JSON.stringify(blocks)
        return answer
      }
      const index = blocks.findLastIndex(block => block.text === revision)
      if (index < 0) return blocks.some(block => block.text === busy) ? release.promise : model.reply(blocks, options.defaultReply)
      if (blocks.slice(index + 1).some(block => block.type === 'tool_result')) return options.defaultReply
      context = writingContext(blocks.slice(index))
      return context ? revisionReply(context, revision) : '没有收到当前步骤'
    }),
  })
})

test('产品 profile 中新建作品、写作并采用，助手可用工作台工具，重启后回到原位置', async () => {
  test.setTimeout(180_000)
  let target = { scriptId: '', revision: 0 }
  const model = scriptedModel(() => target)
  await withApp(async app => {
    const { home } = app
    let page = app.page
    const { shot, open: openWorkbench, primary, candidate, chooseEpisode, send, createScript } = workbench(app, model)
    const toolResult = async (prompt: keyof typeof prompts) => {
      await expect.poll(() => model.tools.get(prompt)?.text ?? '').not.toBe('')
      const result = model.tools.get(prompt)!
      expect(result.failed, result.text).toBe(false)
      return JSON.parse(result.text) as Record<string, unknown>
    }

    await createScript()
    const detail = page.getByTestId('playbook-script-detail')

    // 点击即开始写作，写好后停在候选稿等作者确认。
    await expect(page.getByTestId('manuscript-panel')).toHaveCount(0)
    await expect(page.getByTestId('writing-episode')).toHaveText(/^(Ep 1|第 1 集)$/)
    await shot('workspace-ready')
    await primary(/^(Start writing: |开始写作：)剧本$/).click()
    await expect(candidate()).toContainText('从船夫手里接过密信')
    expect(model.writes).toHaveLength(1)
    await expect(detail.getByText(/CNY/)).toHaveCount(0)
    await shot('workspace-candidate')
    await primary(/^(Confirm and write: |确认并继续：)/).click()
    await expect(page.getByTestId('writing-episode')).toHaveAttribute('data-value', '2')
    await expect(candidate()).toContainText('林岚望着远处的船灯')
    expect(model.writes).toHaveLength(2)

    // 放弃第 2 集的候选稿只释放这次运行，不重新写，第 1 集的采用版本不变。
    await detail.getByTestId('writing-card').getByRole('button', { name: /^(Discard draft|放弃候选稿)$/ }).click()
    await expect(page.getByTestId('manuscript-panel')).toHaveCount(0)
    await expect(primary(/^(Start writing: |开始写作：)剧本$/)).toBeEnabled()
    await chooseEpisode(1)
    await expect(page.getByTestId('manuscript-panel').getByText(/^(Adopted|已采用) v1$/)).toBeVisible()
    await expect(primary(/^(Next step: |进入下一步：)/)).toBeEnabled()
    const checkChanges = async () => {
      const cards = page.getByTestId('playbooks-conversation-pane').getByTestId('writing-change')
      await expect(cards).toHaveCount(2)
      await expect(cards.first()).toContainText(/v1 · (Applied|已应用)/)
      await expect(cards.last()).toContainText(/Discarded|已放弃/)
      await cards.last().click()
      await expect(page.getByTestId('writing-comparison')).toContainText('林岚望着远处的船灯')
      await page.keyboard.press('Escape')
    }
    await checkChanges()
    await shot('workspace-adopted')

    const stored = () => {
      const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
      try {
        return {
          scripts: db.prepare(`SELECT id, title, revision, json_extract(characters_json, '$.cards[0].name') AS character
            FROM scripts`).all() as { id: string; title: string; revision: number; character: string | null }[],
          checkpoints: db.prepare('SELECT id, script_id, episode_no, seq, author FROM script_checkpoints').all(),
          runs: db.prepare('SELECT id, state FROM script_runs').all() as { id: string; state: string }[],
        }
      } finally {
        db.close()
      }
    }
    // 采用与人物整理分别提交一次修订，整理也可能在放弃第二集后才结算。
    await expect.poll(() => stored().scripts).toEqual([{ id: expect.any(String), title, revision: 4, character: '林岚' }])
    const before = stored()
    expect(before.checkpoints).toEqual([expect.objectContaining({ episode_no: 1, seq: 1 })])
    expect(before.runs.map(({ state }) => state).sort()).toEqual(['adopted', 'rejected'])
    expect(model.writes).toHaveLength(2)
    const [script] = before.scripts
    target = { scriptId: script!.id, revision: script!.revision }

    page = await app.restart()
    await app.resizeWindow(1440, 900)
    expect(stored()).toEqual(before)
    expect(model.writes).toHaveLength(2)
    await openWorkbench()
    await expect(page.getByTestId('writing-episode')).toHaveAttribute('data-value', '1')
    await expect(page.getByTestId('manuscript-panel').getByText(/^(Adopted|已采用) v1$/)).toBeVisible()
    await checkChanges()
    await shot('restarted')

    // 重启后的助手读到同一检查点，直接续写下一集，工作区跟随到该集。
    await send(prompts.read)
    expect(await toolResult('read')).toMatchObject({
      status: 'script', scriptId: target.scriptId, revision: target.revision, checkpointId: (before.checkpoints[0] as { id: string }).id,
    })
    await send(prompts.run)
    await expect.poll(() => model.writes.length).toBe(3)
    await expect.poll(() => stored().runs).toContainEqual(expect.objectContaining({ state: 'awaiting_checkpoint' }))
    await expect(page.getByTestId('writing-episode')).toHaveAttribute('data-value', '2')
    await expect(candidate()).toContainText('林岚望着远处的船灯')
    await expect(page.getByTestId('writing-change')).toHaveCount(3)
    await shot('agent-candidate')
    expect(stored().checkpoints).toEqual(before.checkpoints)
    await chooseEpisode(1)
    await expect(primary(/^(Go to: |查看：)/)).toBeVisible()
    await page.getByTestId('script-detail-back').click()
    await expect(page.getByTestId('playbooks-new-script-button')).toBeVisible()
    await expect(page.getByTestId('writing-documents')).toHaveCount(0)
    await expect(page.getByTestId('writing-episodes')).toHaveCount(0)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, (blocks, tools) =>
      lighthouseCharacters(blocks, tools, scripts)?.reply ?? model.reply(blocks, options.defaultReply)),
  })
})

/** 去掉 mock 链路由价格；模型声明了输出上限、没有内置价格，因此只缺价格。 */
const UNPRICED_MODEL_PATCH = `
- id: hua-chains
  config:
    routes: []
- id: llm-pi-ai
  config:
    providers:
      hua-mock:
        displayName: Hua mock
        api: anthropic-messages
        baseURL: !!js process.env.HUA_MOCK_LLM_URL
        headers:
          x-api-key: !!js process.env.HUA_MOCK_API_KEY
        models:
          - id: mock-model
            maxTokens: 4096
`

test('未设会话预算时，缺价模型可直接写作并记录 token，对话可保存风格', async () => {
  test.setTimeout(180_000)
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  await withApp(async app => {
    const { shot, primary, candidate, requestStyle, createScript } = workbench(app, model)
    await createScript()
    await primary(/^(Start writing: |开始写作：)剧本$/).click()
    await expect(candidate()).toContainText('从船夫手里接过密信')
    const manuscript = app.page.getByTestId('manuscript-panel')
    await manuscript.getByRole('tab', { name: /^(Sources|依据)$/ }).click()
    await expect(manuscript.getByText(/^(Unpriced|未计价) · /)).toBeVisible()
    await expect(primary(/^(Confirm and |确认)/)).toBeEnabled()
    expect(model.writes).toHaveLength(1)
    await shot('workbench-unpriced-candidate')

    const conversation = await requestStyle()
    expect(model.tools.get('chain')).toMatchObject({ failed: false, text: expect.stringContaining('style id=') })
    await expect(conversation.locator('[data-card-kind="chain"]')).toBeVisible()
    await shot('chain-card-unpriced')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => model.reply(blocks, options.defaultReply)),
    patch: UNPRICED_MODEL_PATCH,
  })
})

test('设定会话预算后缺价时对话和工作区均提示补价，填写价格并重启后可直接写作', async () => {
  test.setTimeout(180_000)
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  await withApp(async app => {
    let page = app.page
    const { shot, open, primary, candidate, requestStyle, createScript } = workbench(app, model)
    const detail = page.getByTestId('playbook-script-detail')
    const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
    const priceForm = settings.getByRole('form', { name: /^(Price of|价格) mock-model$/ })
    const closeSettings = async () => {
      await page.keyboard.press('Escape')
      await expect(settings).toHaveCount(0)
    }

    await createScript()

    // 此前没有链运行解析过该模型，首次写作就要指明缺价的模型。
    await primary(/^(Start writing: |开始写作：)剧本$/).click()
    const missing = detail.getByRole('alert').filter({ hasText: /mock-model/ })
    await expect(missing).toContainText(/has no price|还没有价格|没有设置价格|缺少价格/)
    await shot('workbench-price-missing')

    const conversation = await requestStyle()
    expect(model.tools.get('chain')).toMatchObject({ failed: true, text: expect.stringContaining('缺少模型价格') })
    await expect(conversation.locator('[data-card-kind="price-missing"]')).toContainText('mock-model')
    await shot('chain-card-price-missing')

    await open()
    await primary(/^(Start writing: |开始写作：)剧本$/).click()
    await missing.getByRole('button', { name: /^(Set model price|填写模型价格)$/ }).click()
    await expect(priceForm).toBeVisible()
    await shot('price-form')
    await priceForm.getByLabel(/^(Input|输入)$/).fill('1')
    await priceForm.getByLabel(/^(Output|输出)$/).fill('2')
    await priceForm.getByRole('button', { name: /^(Save price|保存价格)$/ }).click()
    const row = settings.locator('[data-model-key="hua-mock/mock-model"]')
    await expect(row).toHaveAttribute('data-price-source', 'user')
    await expect(row.getByRole('status')).toContainText(/Price saved|价格已保存/)
    await closeSettings()

    // 重启后直接回到这部作品，并使用已保存的价格写作。
    page = await app.restart()
    await app.resizeWindow(1440, 900)
    await open()
    expect(model.writes).toHaveLength(0)
    await primary(/^(Start writing: |开始写作：)剧本$/).click()
    await expect(candidate()).toContainText('从船夫手里接过密信')
    await expect(page.getByTestId('playbook-script-detail').getByRole('alert')).toHaveCount(0)
    expect(model.writes).toHaveLength(1)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => model.reply(blocks, options.defaultReply)),
    patch: `${UNPRICED_MODEL_PATCH}
- id: hua-policy
  config:
    sessionBudget: 50
`,
  })
})

test('逐集写作改稿并采用，重启后交给画布制作分镜，在画布生成并导出成片', async () => {
  test.setTimeout(180_000)
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  const revision = '改成灯灭后再接信'
  const revised = '第一场 雾港 夜\n灯塔熄灭，林岚接过密信。'
  const goal = '找到失踪的妹妹'
  const suggestion = '接过密信'
  const cut = '按分镜顺序剪成一条，放回画布供我下载'
  const handoff = /(?:Work ID: |作品编号：)([\da-f-]{36})/
  const shots = [
    '#shot 1 [sh_dock] - 灯塔熄灭', 'duration: 5s', '---', '雾港栈桥，灯塔熄灭。',
    '#shot 2 [sh_note] - 接过密信', 'duration: 5s', '---', '黑暗中林岚接过密信。',
  ].join('\n')
  const llm = ({ apiKey, defaultReply }: { apiKey: string, defaultReply: string }) => createScriptedLlmServer({ apiKey }, (blocks, tools) => {
    const extraction = lighthouseCharacters(blocks, tools, [revised])
    if (extraction) return '- ' + JSON.stringify({
      name: '林岚', goal: suggestion, personality: '沉着', relationships: '', address: '守夜人', quote: revised.split('\n')[1],
    })
    const text = blocks.map(block => block.text ?? '').join('\n')
    if (text.includes(instruction)) {
      if (!text.includes(goal)) return '未收到默认参考的人物目标。'
      return text.includes(revision) ? revised : scripts[0]
    }
    const start = blocks.findLastIndex(block => block.text?.includes(cut) || handoff.test(block.text ?? '') || block.text === revision)
    if (start < 0) return model.reply(blocks, defaultReply)
    const request = blocks[start].text!
    const calls = collectInvocations(blocks.slice(start))
    const failure = calls.find(call => call.failed)
    if (failure) return failure.text
    if (request.includes(cut)) return cutShots()[calls.length] ?? '成片已放回画布。'
    const scriptId = handoff.exec(request)?.[1]
    if (scriptId) {
      if (!calls.length) return { name: 'playbook_read', input: { view: 'script', id: scriptId, position: { stageId: stage, stepId: step, episode: 1 } } }
      if (calls.length === 1) {
        const { document } = JSON.parse(calls[0].text) as { document: { documentId: string, version: number } }
        return { name: 'doc_read', input: document }
      }
      if (!calls[1].text.includes('灯塔熄灭')) return '未读到采用稿。'
      if (calls.length === 2) return { name: 'doc_create', input: { kind: 'storyboard', title: '雾港分镜', content: shots } }
      if (calls.length === 3) {
        const documentId = /documentId ([\da-f-]{36})/.exec(request)?.[1]
        if (!documentId || !request.includes('split_text_to_canvases')) return '缺少定稿文档。'
        return { name: 'split_text_to_canvases', input: {
          source: { kind: 'work', id: scriptId, documentId, version: Number(/v(\d+)[，,]\s*documentId/.exec(request)?.[1]) }, parts: [{ title: '第 1 集', start: 1 }],
        } }
      }
      if (calls.length === 4) {
        const { canvases } = JSON.parse(calls[3].text) as { canvases: { canvasId: string }[] }
        return { name: 'open_canvas', input: { canvasId: canvases[0].canvasId } }
      }
      if (calls.length === 5) return { name: 'compile_shots', input: {
        storyboard: { documentId: /[\da-f-]{36}/.exec(calls[2].text)?.[0], version: 1 }, shotIds: ['sh_dock', 'sh_note'],
        video: { model: THREE_SHOT_VIDEO_MODEL_KEY, params: {} },
      } }
      if (calls.length === 6) {
        const profiles = /设定数据：(\[.*\])/.exec(request)?.[1]
        if (!profiles?.includes(goal) || profiles.includes(suggestion) || !profiles.includes('沉着')) return '未收到确认后的人物设定。'
        return { name: 'canvas_add_nodes', input: { nodes: [{ nodeType: 'text', title: '人物设定', text: profiles }] } }
      }
      return '已放入目标画布。'
    }
    if (calls.length) return '已修改。'
    const context = writingContext(blocks.slice(start))
    return context ? revisionReply(context, revision) : '没有收到当前步骤'
  })
  await withApp(async app => {
    const { createScript, primary, candidate, send, open } = workbench(app, model)
    const shot = (name: string) => captureThemes(app.page, name)
    await useChinese(app.page)
    await createScript(1)
    await app.page.getByRole('button', { name: '人物', exact: true }).click()
    const cast = app.page.getByTestId('writing-characters')
    await cast.getByRole('button', { name: '新增人物' }).click()
    await cast.getByRole('textbox', { name: '姓名', exact: true }).fill('林岚')
    await cast.getByRole('textbox', { name: '目标' }).fill(goal)
    await cast.getByRole('textbox', { name: '性格' }).fill('寡言')
    await cast.getByRole('button', { name: '保存' }).click()
    await expect(cast.getByRole('heading', { level: 2 })).toHaveText('人物')
    await expect(cast.getByRole('checkbox', { name: '参考林岚' })).toBeChecked()
    await expect(cast.getByText(goal)).toBeVisible()
    await cast.getByRole('button', { name: '关闭' }).click()
    await primary(/^(Start writing: |开始写作：)剧本$/).click()
    await expect(candidate()).toContainText('从船夫手里接过密信')
    await send(revision)
    await expect(candidate()).toContainText('灯塔熄灭')
    await primary(/^(Confirm and finish|确认，完成)/).click()
    await expect(candidate()).toContainText(/Adopted|已采用/)
    await expect(candidate()).toContainText('灯塔熄灭')
    await shot('adopted')
    await app.page.getByRole('button', { name: /^人物 1/ }).click()
    await expect(cast.getByText('守夜人', { exact: true })).toBeVisible()
    await expect(cast.getByText(goal)).toBeVisible()
    await expect(cast.getByText(suggestion, { exact: true })).toBeVisible()
    await expect(cast.getByText('寡言')).toBeVisible()
    await shot('character-review')
    await cast.getByRole('button', { name: '保留当前内容' }).first().click()
    await expect(cast.getByText(suggestion, { exact: true })).toHaveCount(0)
    await cast.getByRole('button', { name: '采用建议' }).click()
    await expect(cast.getByText('寡言')).toHaveCount(0)
    await cast.getByRole('button', { name: '关闭' }).click()
    const page = await app.restart()
    await app.resizeWindow(1440, 900)
    await open()
    await expect(page.getByTestId('script-detail-title')).toHaveText(title)
    await expect(candidate()).toContainText('灯塔熄灭')
    await expect(page.locator('[data-row-key^="session:writing-"]')).toHaveCount(0)
    await expect(page.getByTestId('playbooks-conversation-pane')).not.toContainText('默认工作区')
    await expect(page.getByTestId('playbooks-conversation-pane').getByRole('button', { name: '访问模式，当前：受限修改' })).toBeVisible()
    await page.getByRole('button', { name: '搜索会话', exact: true }).click()
    const search = page.getByRole('textbox', { name: '搜索会话名称' })
    await search.fill('writing-')
    await expect(page.getByText('无匹配会话', { exact: true })).toBeVisible()
    await search.press('Escape')
    await page.getByTestId('script-detail-back').click()
    await expect(page.getByTestId('playbooks-script-grid')).toBeVisible()
    await expect(page.getByRole('button', { name: '按工作区筛选' })).toHaveCount(0)
    await expect(page.getByTestId('playbooks-script-grid')).not.toContainText('默认工作区')
    await shot('works')
    await page.getByTestId('playbooks-script-grid').getByText(title, { exact: true }).first().click()
    await expect(candidate()).toContainText('灯塔熄灭')
    await shot('writing')
    await page.getByRole('button', { name: '人物 1' }).click()
    const restored = page.getByTestId('writing-characters')
    await expect(restored.getByText(goal)).toBeVisible()
    await expect(restored.getByText('沉着')).toBeVisible()
    await expect(restored.getByText('有出入')).toHaveCount(0)
    await shot('character-profile')
    await restored.getByRole('button', { name: '关闭' }).click()
    await page.getByRole('button', { name: /Send to canvas|交给画布/ }).click()
    const destination = page.getByTestId('handoff-workspace')
    await expect(destination).toContainText('默认文件夹')
    await expect(page.getByTestId('handoff-dialog')).not.toContainText(/工作区|文档/)
    await destination.click()
    await expect(page.getByRole('menuitem', { name: /默认文件夹/ })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: /添加文件夹/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await shot('destination')
    await app.resizeWindow(1024, 700)
    await shot('destination-narrow')
    await page.getByRole('button', { name: '填入对话' }).click()
    const input = page.locator('[data-ordinary=true] [data-composer-input]')
    await expect(input).toContainText('第 1 集')
    await expect(input).not.toContainText(/documentId|split_text_to_canvases|作品编号/u)
    await shot('handoff-narrow')
    await app.resizeWindow(1440, 900)
    await shot('production')
    await input.press('Enter')
    await expect(page.getByText('已放入目标画布。', { exact: true })).toBeVisible()
    await expect(page.locator('[data-card-kind=split]').getByRole('button', { name: '打开第 1 集' })).toBeVisible()
    await expect(page.locator('[data-row-key^="session:"]').filter({ hasText: '制作《雨夜灯塔》第 1 集' })).toBeVisible()
    await shot('production-sent')
    await open()
    await expect(page.getByRole('button', { name: '制作画布' })).toHaveCount(0)
    await page.getByRole('button', { name: '交给画布' }).click()
    await expect(page.getByRole('dialog')).toContainText('当前定稿')
    await shot('linked')
    await page.getByRole('dialog').getByRole('button', { name: '打开画布' }).click()
    await expect(page.getByRole('heading', { name: '第 1 集' })).toBeVisible()
    const script = page.locator('.react-flow__node-text').getByRole('textbox')
    await expect(script).toHaveCount(2)
    await expect.poll(() => script.evaluateAll(nodes => nodes.map(node => (node as HTMLTextAreaElement).value)))
      .toEqual(expect.arrayContaining([revised, expect.stringContaining(goal)]))
    await expect(page.locator('.react-flow__node-node_group')).toHaveCount(0)
    const videos = page.locator('.react-flow__node-video_generation')
    await expect(videos).toHaveCount(2)
    await shot('storyboard')
    await app.resizeWindow(1024, 700)
    await shot('storyboard-narrow')
    await app.resizeWindow(1440, 900)
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    for (const video of await videos.all()) {
      await video.click({ position: { x: 32, y: 24 } })
      await page.getByTestId('node-run-button').click()
      await expect(video.locator('[data-run-status=succeeded]').first()).toBeVisible()
    }
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await expect(page.getByTestId('canvas-compose')).toBeEnabled()
    await shot('generated')
    await page.locator('.react-flow__pane').click({ position: { x: 32, y: 120 } })
    await app.chat(cut)
    await expect(page.getByText('成片已放回画布。', { exact: true })).toBeVisible()
    const movie = page.locator('.react-flow__node-local_upload').filter({ hasText: '顺剪成片' })
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).click()
    await movie.locator('footer').click()
    await expect(movie.locator('video')).toHaveJSProperty('duration', 4)
    await page.locator('[data-node-toolbar] a[download]').click()
    const saved = join(app.home, 'movie.webm')
    await expect.poll(() => existsSync(saved)).toBe(true)
    expectShotSequence(saved)
    await shot('movie')
  }, { llm, mediaImport: true, downloadFile: 'movie.webm', asyncProviders: { videoPollsBeforeSuccess: 1, videoClips: [1, 2] } })
})
