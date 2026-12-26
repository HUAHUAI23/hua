/** 文字创作的产品装配验收。服务、Remote 与 Agent 工具来自产品 profile，只有模型回复来自本地回放。 */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { createScriptedLlmServer, type ScriptedLlmReply, type ScriptedMessageBlock } from './fixtures/three-shot-llm.ts'

const prompts = {
  publish: '发布逐集写作方法',
  read: '查看作品当前进度',
  run: '续写第二集',
  chain: '归纳画面风格',
} as const
const instruction = '把原文写成本集剧本，保留人物与地点。'
const title = '雨夜灯塔'
const scripts = ['第一场 雾港 夜\n林岚提灯踏上栈桥，从船夫手里接过密信。', '第一场 栈桥 夜\n渡船失联，林岚望着远处的船灯。'] as const
const stage = 'drafts'
const step = 'write'

interface ToolResult { readonly text: string; readonly failed: boolean }

function resultText(block: ScriptedMessageBlock): string {
  if (typeof block.content === 'string') return block.content
  return (block.content ?? []).map(item => item.text ?? '').join('\n')
}

/** 对话请求按最后一条作者指令回放工具调用，写作请求按方法指令回放正文。 */
function scriptedModel(target: () => { readonly scriptId: string; readonly revision: number }) {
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
    if (prompt === 'chain') {
      return {
        name: 'set_style', input: { description: '雨夜冷色调水墨风' },
      }
    }
    const { scriptId, revision } = target()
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
    const start = blocks.findLastIndex(block => block.type === 'text' && Object.values(prompts).some(prompt => block.text?.includes(prompt)))
    if (start < 0) return defaultReply
    const prompt = (Object.keys(prompts) as (keyof typeof prompts)[]).find(key => blocks[start]!.text!.includes(prompts[key]))!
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
  const panel = (name: RegExp) => app.page.getByRole('navigation', { name: /^(Global panels|全局面板)$/ })
    .getByRole('button', { name }).click()
  const open = () => panel(/^(Writing|文字创作)$/)
  const button = (name: RegExp) => app.page.getByTestId('playbook-script-detail').getByRole('button', { name })
  const send = async (text: string) => {
    const composer = app.page.getByTestId('playbooks-conversation-pane').getByRole('textbox', { name: /Message or run a task|发消息或创建任务/ })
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
  /** 原文由作者在文档面板创建，方法由 Agent 发布，作品在工作台新建。 */
  const createScript = async () => {
    await app.resizeWindow(1440, 900)
    await app.openCanvas()
    await panel(/^(Documents|文档)$/)
    await app.page.getByRole('button', { name: /^(New document|新建文档)$/ }).click()
    const documentForm = app.page.getByTestId('create-document-modal')
    await documentForm.getByLabel(/^(Title|标题)$/).fill('雨夜灯塔原文')
    await documentForm.getByLabel(/Document type|文档类型/).click()
    await app.page.getByRole('menuitem', { name: /^(Text|文本)$/ }).click()
    await documentForm.getByLabel(/Initial content|初始正文/).fill('第一集林岚抵达雾港接下密信。第二集渡船失联。')
    await documentForm.getByRole('button', { name: /^(Create|创建)$/ }).click()
    await expect(documentForm).toHaveCount(0)

    // Agent 用工作台工具发布方法，界面从同一服务读到它。
    await app.reopenCanvas()
    await app.chat(prompts.publish)
    await expect.poll(() => model.tools.get('publish')?.text ?? '').not.toBe('')
    const published = model.tools.get('publish')!
    expect(published.failed, published.text).toBe(false)
    expect(JSON.parse(published.text)).toMatchObject({ status: 'method', stageCount: 1 })

    await open()
    await app.page.getByTestId('playbooks-new-script-button').click()
    const form = app.page.getByTestId('create-script-modal')
    await form.getByTestId('create-script-title').fill(title)
    await form.getByRole('radio', { name: /^(Existing document|已有文档)$/ }).click()
    await expect(form.getByTestId('create-script-document')).toContainText('雨夜灯塔原文')
    // 默认取最近发布的方法，集数由原文写明的两集决定。
    await expect(form.getByTestId('playbook-method-picker-trigger')).toContainText('逐集写作')
    await expect(form.getByTestId('create-script-episode-count')).toHaveValue('2')
    await form.getByRole('button', { name: /^(Create work|新建作品)$/ }).click()
    await expect(app.page.getByTestId('script-detail-title')).toHaveText(title)
  }
  return { shot, open, button, send, requestStyle, createScript }
}

test('没有任何文档和方法时，粘贴一段故事就能建好作品并进入文字创作', async () => {
  test.setTimeout(180_000)
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  await withApp(async app => {
    const { page } = app
    const { open, shot } = workbench(app, model)
    await app.resizeWindow(1440, 900)
    await app.openCanvas()
    await open()
    await shot('list-empty-1440')
    await page.getByTestId('playbooks-new-script-card').click()
    const form = page.getByTestId('create-script-modal')
    await form.getByTestId('create-script-title').fill('雾港密信')
    await form.getByTestId('create-script-story').fill('第一集林岚抵达雾港接下密信。第二集渡船失联。')
    await expect(form.getByTestId('create-script-episode-count')).toHaveValue('2')
    await shot('create-1440')
    await app.resizeWindow(1100, 800)
    await shot('create-1100')
    await form.getByRole('button', { name: /^(Create work|新建作品)$/ }).click()
    await expect(page.getByTestId('script-detail-title')).toHaveText('雾港密信')

    await page.getByTestId('script-detail-back').click()
    const card = page.getByTestId(/^playbook-script-card-/)
    await expect(card).toContainText('第一集林岚抵达雾港')
    await expect(card).toContainText(/共 2 集|2 episodes/)
    await shot('list-1100')
    await app.resizeWindow(1440, 900)
    await shot('list-1440')

    // 作品保存的原文不在方法库中重复显示。
    await page.getByTestId('playbooks-tab-methods').click()
    await page.getByRole('button', { name: /^(查看短剧创作|View Short drama)$/ }).click()
    await expect(page.getByTestId('method-snapshot-detail')).toContainText(/短剧创作|Short drama/)
    await shot('methods-1440')
    await app.resizeWindow(1100, 800)
    await shot('methods-1100')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => model.reply(blocks, options.defaultReply)),
  })
})

test('产品 profile 中新建作品、启动单步写作并采纳，Agent 可用工作台工具，重启后作品与检查点仍在', async () => {
  test.setTimeout(180_000)
  let target = { scriptId: '', revision: 0 }
  const model = scriptedModel(() => target)
  await withApp(async app => {
    const { home } = app
    let page = app.page
    const { shot, open: openWorkbench, button, send, createScript } = workbench(app, model)
    const toolResult = async (prompt: keyof typeof prompts) => {
      await expect.poll(() => model.tools.get(prompt)?.text ?? '').not.toBe('')
      const result = model.tools.get(prompt)!
      expect(result.failed, result.text).toBe(false)
      return JSON.parse(result.text) as Record<string, unknown>
    }

    await createScript()
    const detail = page.getByTestId('playbook-script-detail')

    await expect(detail.getByText(/^(Target|写入目标) · /)).toBeVisible()
    expect(model.writes).toHaveLength(0)
    await shot('workbench-preview')
    await button(/^(Start writing|开始写作)$/).click()
    await expect(detail.getByText('从船夫手里接过密信')).toBeVisible()
    expect(model.writes).toHaveLength(1)
    await shot('workbench-candidate')
    await button(/^(Adopt|采纳)$/).click()
    await expect(detail.getByText(/^(Adopted|已采纳) v1$/)).toBeVisible()
    await shot('workbench-adopted')

    // 「本集资产」分区由工作台打开。
    await detail.locator('[data-episode-stage="episode_assets"]').click()
    const section = page.locator('.react-flow__node').filter({ has: page.locator('[data-group-header="true"]') })
    await expect(page.getByTestId('episode-stage-bar')).toBeVisible()
    await expect(section).toHaveCount(1)
    await expect(section).toContainText(/第 1 集 · 本集资产|Ep\. 1 · Episode assets/)
    await shot('episode-assets')

    const stored = () => {
      const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
      try {
        return {
          scripts: db.prepare('SELECT id, title, revision FROM scripts').all() as { id: string; title: string; revision: number }[],
          checkpoints: db.prepare('SELECT id, script_id, episode_no, seq, author FROM script_checkpoints').all(),
          runs: db.prepare('SELECT id, state FROM script_runs').all(),
        }
      } finally {
        db.close()
      }
    }
    const before = stored()
    expect(before.scripts).toEqual([{ id: expect.any(String), title, revision: 2 }])
    expect(before.checkpoints).toEqual([expect.objectContaining({ episode_no: 1, seq: 1 })])
    expect(before.runs).toEqual([expect.objectContaining({ state: 'adopted' })])
    const [script] = before.scripts
    target = { scriptId: script!.id, revision: script!.revision }

    page = await app.restart()
    await app.resizeWindow(1440, 900)
    expect(stored()).toEqual(before)
    expect(model.writes).toHaveLength(1)
    await openWorkbench()
    await page.getByTestId(`playbook-script-card-${target.scriptId}`).click()
    const episodes = page.getByRole('combobox', { name: /^(Episode|分集)$/ })
    await episodes.selectOption('1')
    await expect(page.getByTestId('playbook-script-detail').getByText(/^(Adopted|已采纳) v1$/)).toBeVisible()
    await shot('restarted')

    // 重启后的 Agent 读到同一检查点，直接续写下一集。
    await send(prompts.read)
    expect(await toolResult('read')).toMatchObject({
      status: 'script', scriptId: target.scriptId, revision: 2, checkpointId: (before.checkpoints[0] as { id: string }).id,
    })
    await send(prompts.run)
    await expect.poll(() => model.writes.length).toBe(2)
    await expect.poll(() => stored().runs).toContainEqual(expect.objectContaining({ state: 'awaiting_checkpoint' }))
    await episodes.selectOption('2')
    await expect(page.getByTestId('playbook-script-detail').getByText('林岚望着远处的船灯')).toBeVisible()
    await shot('agent-candidate')
    expect(stored().checkpoints).toEqual(before.checkpoints)
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => model.reply(blocks, options.defaultReply)),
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
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  await withApp(async app => {
    const { shot, button, requestStyle, createScript } = workbench(app, model)
    await createScript()
    const detail = app.page.getByTestId('playbook-script-detail')
    await expect(detail.getByText(/^(Target|写入目标) · /)).toBeVisible()
    await button(/^(Start writing|开始写作)$/).click()
    await expect(detail.getByText('从船夫手里接过密信')).toBeVisible()
    await expect(detail.getByText(/^(Unpriced|未计价) · /)).toBeVisible()
    await expect(button(/^(Adopt|采纳)$/)).toBeEnabled()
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

test('设定会话预算后缺价时对话和工作台均提示补价，填写价格并重启后可直接写作', async () => {
  test.setTimeout(180_000)
  const model = scriptedModel(() => ({ scriptId: '', revision: 0 }))
  await withApp(async app => {
    let page = app.page
    const { shot, open, button, requestStyle, createScript } = workbench(app, model)
    const detail = page.getByTestId('playbook-script-detail')
    const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
    const priceForm = settings.getByRole('form', { name: /^(Price of|价格) mock-model$/ })
    const closeSettings = async () => {
      await page.keyboard.press('Escape')
      await expect(settings).toHaveCount(0)
    }

    await createScript()

    const missing = detail.getByRole('alert').filter({ hasText: /mock-model/ })
    await expect(missing).toContainText(/has no price|缺少价格/)
    await shot('workbench-price-missing')

    const conversation = await requestStyle()
    expect(model.tools.get('chain')).toMatchObject({ failed: true, text: expect.stringContaining('缺少模型价格') })
    await expect(conversation.locator('[data-card-kind="price-missing"]')).toContainText('mock-model')
    await shot('chain-card-price-missing')

    await open()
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

    await open()
    await button(/^(Reload|重新读取)$/).click()
    await expect(button(/^(Start writing|开始写作)$/)).toBeEnabled()
    await expect(missing).toHaveCount(0)
    expect(model.writes).toHaveLength(0)
    await shot('workbench-preview-after-price')

    page = await app.restart()
    await app.resizeWindow(1440, 900)
    await open()
    await page.getByTestId(/^playbook-script-card-/).click()
    await expect(button(/^(Start writing|开始写作)$/)).toBeEnabled()
    await shot('workbench-restored-price')
    await button(/^(Start writing|开始写作)$/).click()
    await expect(page.getByTestId('playbook-script-detail').getByText('从船夫手里接过密信')).toBeVisible()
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
