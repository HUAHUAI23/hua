/** 剧本工作台的产品装配验收。服务、Remote 与 Agent 工具来自产品 profile，只有模型回复来自本地回放。 */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { expect, test, type Page } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { createScriptedLlmServer, type ScriptedLlmReply, type ScriptedMessageBlock } from './fixtures/three-shot-llm.ts'

const prompts = {
  publish: '发布逐集写作方法',
  read: '查看作品当前进度',
  run: '续写第二集',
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
    const { scriptId, revision } = target()
    if (prompt === 'read') return { name: 'playbook_read', input: { view: 'script', id: scriptId, position: { stageId: stage, stepId: step, episode: 1 } } }
    return {
      name: 'playbook_run',
      input: { scriptId, expectedRevision: revision, position: { stageId: stage, stepId: step, episode: 2 }, requestId: 'e2e-episode-2' },
    }
  }
  function reply(blocks: readonly ScriptedMessageBlock[], defaultReply: string): ScriptedLlmReply {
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

test('产品 profile 中新建作品、批准单步写作并采纳，Agent 可用工作台工具，重启后作品与检查点仍在', async () => {
  test.setTimeout(180_000)
  let target = { scriptId: '', revision: 0 }
  const model = scriptedModel(() => target)
  await withApp(async app => {
    const { home } = app
    let page = app.page
    const shot = async (name: string) => {
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await page.waitForTimeout(150)
        await page.screenshot({ path: test.info().outputPath(`${name}-${colorScheme}.png`) })
      }
      await page.emulateMedia({ colorScheme: 'light' })
    }
    const openWorkbench = () => page.getByRole('navigation', { name: /^(Global panels|全局面板)$/ })
      .getByRole('button', { name: /^(Playbooks|剧本工作台)$/ }).click()
    const button = (name: RegExp) => page.getByTestId('playbook-script-detail').getByRole('button', { name })
    const send = async (text: string) => {
      const composer = page.getByTestId('playbooks-conversation-pane').getByRole('textbox', { name: /Message or run a task|发消息或创建任务/ })
      await composer.fill(text)
      await composer.press('Enter')
    }
    const toolResult = async (prompt: keyof typeof prompts) => {
      await expect.poll(() => model.tools.get(prompt)?.text ?? '').not.toBe('')
      const result = model.tools.get(prompt)!
      expect(result.failed, result.text).toBe(false)
      return JSON.parse(result.text) as Record<string, unknown>
    }

    await app.resizeWindow(1440, 900)
    await app.openCanvas()

    // 原文由作者在文档面板创建。
    await page.getByRole('navigation', { name: /^(Global panels|全局面板)$/ }).getByRole('button', { name: /^(Documents|文档)$/ }).click()
    await page.getByRole('button', { name: /^(New document|新建文档)$/ }).click()
    const documentForm = page.getByTestId('create-document-modal')
    await documentForm.getByLabel(/^(Title|标题)$/).fill('雨夜灯塔原文')
    await documentForm.getByLabel(/Document type|文档类型/).selectOption('text')
    await documentForm.getByLabel(/Initial content|初始正文/).fill('第一集林岚抵达雾港接下密信。第二集渡船失联。')
    await documentForm.getByRole('button', { name: /^(Create|创建)$/ }).click()
    await expect(documentForm).toHaveCount(0)

    // Agent 用工作台工具发布方法，界面从同一服务读到它。
    await openWorkbench()
    await send(prompts.publish)
    expect(await toolResult('publish')).toMatchObject({ status: 'method', stageCount: 1 })

    await page.getByTestId('playbooks-new-script-button').click()
    const form = page.getByTestId('create-script-modal')
    await form.locator('#playbook-create-title').fill(title)
    await form.getByTestId('playbook-method-picker-trigger').click()
    await form.getByRole('option', { name: /逐集写作/ }).getByRole('button').click()
    await expect(form.locator('#playbook-create-source')).toContainText('雨夜灯塔原文')
    await form.getByLabel(/^(Episode count|Episodes|集数)$/).fill('2')
    await form.getByTestId('create-script-submit').click()
    const detail = page.getByTestId('playbook-script-detail')
    await expect(page.getByTestId('script-detail-title')).toHaveText(title)

    // 估价不调用模型，批准后才写作。
    await button(/^(Estimate cost|估算费用)$/).click()
    await expect(detail.getByText(/(Cost limit|费用上限) · [\d.]+ CNY/)).toBeVisible()
    expect(model.writes).toHaveLength(0)
    await shot('workbench-estimate')
    await button(/^(Approve and write|批准并写作)$/).click()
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

    // 重启后的 Agent 读到同一检查点，并经费用审批续写下一集。
    await send(prompts.read)
    expect(await toolResult('read')).toMatchObject({
      status: 'script', scriptId: target.scriptId, revision: 2, checkpointId: (before.checkpoints[0] as { id: string }).id,
    })
    await send(prompts.run)
    await app.waitForApprovalPrompt()
    expect(model.writes).toHaveLength(1)
    await app.approveSpend()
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
