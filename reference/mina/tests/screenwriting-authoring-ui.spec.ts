import { expect, test, type Page } from '@playwright/test'
import { normalizeScriptStage, type PlaybookStage } from '../packages/contracts/src/modules/screenwriting'

const now = '2026-09-24T00:00:00.000Z'
async function setup(page: Page, locale: 'zh-Hans' | 'en', uiLocale = locale) {
  const zh = locale === 'zh-Hans'
  const auth = { session: { id: 'session', userId: 'user', token: 'x'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { id: 'user', email: 'test@example.com', role: 'user', createdAt: now, updatedAt: now } }
  await page.addInitScript(({ auth, locale }) => { localStorage.setItem('mina.auth.session', JSON.stringify(auth)); localStorage.setItem('mina.locale', locale) }, { auth, locale: uiLocale })
  const playbook = { id: 'guided', accountId: 'account', name: zh ? '我的创作方法' : 'My writing method', description: '', locale, isDefault: false, isSystem: false, revision: 1, createdAt: now, updatedAt: now }
  const stages = [undefined, undefined, 'episode_outline' as const, 'episode_script' as const].map((preset, index) => {
    const stage = index + 1
    const docType = ['synopsis_package', 'story_outline', 'episode_beatsheet', 'episode_screenplay'][index]!
    const titles = index === 1 ? (zh ? ['初稿', '人物分析', '完成大纲'] : ['First draft', 'Character analysis', 'Complete outline']) : [zh ? '完成阶段成果' : 'Complete result']
    return normalizeScriptStage({ stage, locale, ...(preset ? { preset } : {}), source: 'override', title: (zh ? ['梗概', '大纲', '分集细纲', '分集正文'] : ['Synopsis', 'Outline', 'Episode outlines', 'Episode scripts'])[index], instruction: zh ? '保留作者已确认的设定。' : 'Respect confirmed story decisions.',
      deliverable: [{ id: 'sec_body', docType, title: zh ? `阶段 ${stage} 成果` : `Stage ${stage} result`, placeholder: '' }],
      steps: titles.map((title, position) => ({ id: `s${stage}-${position}`, no: position + 1, title, instruction: zh ? '完成这一步的创作。' : 'Complete this writing task.', modules: stage === 2 && position === 0 ? ['M10'] : [], mayActivate: [], writes: [], checkpoint: 'required' })),
      ...(index >= 2 ? { episodic: { batchSize: index === 2 ? 5 : 1, resumeStep: 1, continuity: index === 3 ? 2 : 0 } } : {}),
    } as PlaybookStage)
  })
  const module = (key: string, stage: number, name: string) => ({ key, stage, locale, name, activateWhen: [] as string[], params: {},
    body: name, completeness: 'complete', isEnabled: true, source: 'builtin', version: 1 })
  const modules = [module('M01', 1, '受众共鸣'), module('M10', 2, '事件骨架'), module('M30', 3, '集尾承接'), module('X_old', 9, '旧阶段方法')]
  const summary = ({ body, params: _params, version: _version, ...rest }: (typeof modules)[number]) => ({ ...rest, bodyLength: body.length })
  const saves: PlaybookStage[] = [], workflows: PlaybookStage[][] = [], errors: string[] = []
  let revision = 1
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/auth/session') return route.fulfill({ json: auth })
    if (path === '/api/script-playbooks') return route.fulfill({ json: { items: [playbook] } })
    if (path.endsWith('/workflow')) {
      if (route.request().method() !== 'GET') { const body = route.request().postDataJSON(); workflows.push(body.stages); stages.splice(0, stages.length, ...body.stages); revision += 1 }
      return route.fulfill({ json: { revision, locale, fingerprint: 'fixture', stages, modules: modules.map(summary) } })
    }
    const previewMatch = path.match(/\/stages\/(\d+)\/steps\/(\d+)\/preview$/)
    if (previewMatch) return route.fulfill({ json: { stage: Number(previewMatch[1]), step: Number(previewMatch[2]), modelTier: 'main', systemChars: 120, onDemand: [],
      inputs: [{ kind: 'initial_input' }, { kind: 'current_text', title: '初稿' }],
      sections: [{ kind: 'system_protocol', text: 'Platform rules', chars: 14 }, { kind: 'module', moduleKey: 'M10', moduleName: '事件骨架', text: '# Methods\n## 事件骨架\n事件骨架', chars: 20 }] } })
    const stageMatch = path.match(/\/stages\/(\d+)$/)
    if (stageMatch) {
      const index = stages.findIndex(stage => stage.stage === Number(stageMatch[1]))
      if (route.request().method() !== 'GET') {
        const { expectedRevision, ...body } = route.request().postDataJSON()
        if (expectedRevision !== undefined && expectedRevision !== revision) return route.fulfill({ status: 409, json: { error: { code: 'SCRIPT_PLAYBOOK_VERSION_CONFLICT', message: 'conflict' } } })
        saves.push(body); stages[index] = body; revision += 1
      }
      return route.fulfill({ json: { item: stages[index], revision } })
    }
    if (path.endsWith('/modules')) return route.fulfill({ json: { items: modules.map(summary) } })
    const moduleMatch = path.match(/\/modules\/([^/]+)$/)
    if (moduleMatch) {
      if (route.request().method() === 'PUT') { const { expectedRevision: _expected, ...body } = route.request().postDataJSON(); modules.push({ ...body, source: 'custom' }); revision += 1 }
      return route.fulfill({ json: { item: modules.find(item => item.key === decodeURIComponent(moduleMatch[1]!)), overridden: false, revision } })
    }
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto('/script/methods/guided?stage=2')
  await expect(page.getByRole('heading', { name: uiLocale === 'zh-Hans' ? '步骤编排' : 'Step sequence', exact: true })).toBeVisible()
  return { stages, saves, workflows, errors, modules }
}

for (const [locale, mobile] of [['zh-Hans', false], ['zh-Hans', true], ['en', false]] as const) test(`guided rewrite and continuation keep the source explicit and save independent outputs (${locale}, mobile=${mobile})`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: mobile ? 390 : 1440, height: mobile ? 844 : 1000 })
  const zh = locale === 'zh-Hans', t = (ch: string, en: string) => zh ? ch : en
  const { saves, errors, stages } = await setup(page, locale)
  const original = structuredClone(stages[1]!.steps[0])
  const first = page.locator('[data-step-id="s2-0"]')
  await first.getByRole('button').first().click()
  await first.getByRole('button', { name: t('基于此结果添加', 'Build on this result') }).click()
  await page.getByRole('menuitem', { name: t('改写', 'Rewrite'), exact: true }).click()
  const dialog = page.getByRole('dialog')
  const source = dialog.getByRole('combobox', { name: t('要改写哪份原稿', 'Which text should be rewritten?') })
  await expect(source).toContainText(t('初稿', 'First draft'))
  // The source text is a reference that stays; the rest are chosen in the inline picker.
  await expect(dialog.getByRole('region', { name: t('参考内容', 'Reference material') }).getByRole('button', { name: /初稿|First draft/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: t('添加参考', 'Add reference'), exact: true }).click()
  await dialog.getByRole('button', { name: t('只保留原稿', 'Source only'), exact: true }).click()
  await expect(dialog.getByRole('checkbox', { name: t('1. 初稿', '1. First draft'), exact: true })).toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: t('1. 初稿', '1. First draft'), exact: true })).toBeDisabled()
  await dialog.getByRole('combobox', { name: t('放在哪里', 'Place in the sequence') }).click()
  await page.getByRole('option').nth(0).click()
  await expect(source).toContainText(t('选择一份前序文本…', 'Choose an earlier text…'))
  await expect(dialog.getByRole('button', { name: t('添加到流程', 'Add to workflow') })).toBeDisabled()
  await dialog.getByRole('combobox', { name: t('放在哪里', 'Place in the sequence') }).click()
  await page.getByRole('option').nth(1).click()
  await expect(source).toContainText(t('初稿', 'First draft'))
  await dialog.getByRole('textbox', { name: t('步骤与结果名称', 'Step and result name') }).fill(t('增强冲突的第二稿', 'Second draft with stronger conflict'))
  await dialog.getByRole('textbox', { name: t('本步指导', 'Step guidance'), exact: true }).fill(t('保留人物关系，用对话展现冲突。', 'Keep the relationships and reveal conflict through dialogue.'))
  await page.screenshot({ path: testInfo.outputPath('rewrite-guide.png') })
  const buttonStyle = await dialog.getByRole('button', { name: t('添加到流程', 'Add to workflow') }).evaluate(element => {
    const style = getComputedStyle(element)
    return { height: style.height, fontSize: style.fontSize, radius: style.borderRadius }
  })
  expect(buttonStyle).toEqual({ height: '32px', fontSize: '14px', radius: '6px' })
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: t('添加到流程', 'Add to workflow') }).click()
  const revision = page.locator('[data-step-id]').nth(1)
  await expect(revision.getByRole('textbox', { name: t('本步指导', 'Step guidance') })).toContainText(t('改写原稿', 'Rewrite'))
  await revision.getByRole('button', { name: t('基于此结果添加', 'Build on this result') }).click()
  await page.getByRole('menuitem', { name: t('续写', 'Continue'), exact: true }).click()
  await dialog.getByRole('textbox', { name: t('步骤与结果名称', 'Step and result name') }).fill(t('第二幕后续', 'Act two continuation'))
  await dialog.getByRole('radio', { name: t('原文 + 续写，输出完整稿', 'Original + continuation as a complete draft'), exact: true }).check()
  await dialog.getByRole('button', { name: t('添加到流程', 'Add to workflow') }).click()
  // No save button: the step sequence saves itself shortly after the last edit.
  await expect(page.getByRole('button', { name: t('保存', 'Save'), exact: true })).toHaveCount(0)
  await expect.poll(() => saves.at(-1)?.steps.length).toBe(5)
  await expect(page.getByRole('status').filter({ hasText: t('已自动保存', 'Saved automatically') })).toBeVisible()
  const saved = saves.at(-1)!
  expect(saved.steps).toHaveLength(5)
  expect(saved.steps[0]).toEqual(original)
  expect(saved.steps[1]!.context).toEqual({ includeInitialInput: false, sources: [{ kind: 'step_final', stage: 2, step: 1, stepId: 's2-0' }] })
  expect(saved.steps[1]!.writes[0]!.ownerStepId).toBe(saved.steps[1]!.id)
  expect(saved.steps[1]!.writes[0]!.docType).toBe('step_result')
  expect(saved.steps[2]!.instruction).toContain(t('保留原文并衔接续写内容，输出完整稿', 'Keep the original text and append the continuation'))
  expect(saved.steps.at(-1)!.id).toBe('s2-2')
  expect(saved.steps.at(-1)!.writes[0]!.docType).toBe('story_outline')
  await page.reload()
  await expect(page.locator('[data-step-id]')).toHaveCount(5)
  await expect(page.locator('[data-step-id]').nth(1)).toContainText(t('初稿', 'First draft'))
  expect(errors).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('step-sequence.png') })
})

test('creation guides preserve drafts across template changes and cancellation adds nothing', async ({ page }) => {
  const { saves } = await setup(page, 'zh-Hans')
  await page.getByRole('button', { name: '新增步骤', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /分析 找出问题/ }).click()
  await dialog.getByRole('textbox', { name: '本步指导', exact: true }).fill('先找出主角动机中的缺口')
  await dialog.getByRole('button', { name: '上一步', exact: true }).click()
  await dialog.getByRole('button', { name: /整合 把多份/ }).click()
  await dialog.getByRole('button', { name: '上一步', exact: true }).click()
  await dialog.getByRole('button', { name: /分析 找出问题/ }).click()
  await expect(dialog.getByRole('textbox', { name: '本步指导', exact: true })).toHaveValue('先找出主角动机中的缺口')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.locator('[data-step-id]')).toHaveCount(3)
  await page.waitForTimeout(1_500)
  expect(saves).toHaveLength(0)
})

test('a stage template explains its deliverable and opens its own sequence after saving on mobile', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { workflows, errors } = await setup(page, 'zh-Hans')
  await page.getByRole('button', { name: '编排创作流程', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '添加阶段', exact: true }).click()
  await dialog.getByRole('button', { name: /人物设计 梳理动机/ }).click()
  await expect(dialog.getByRole('textbox', { name: '阶段名称', exact: true })).toHaveValue('人物设计')
  // No separate result name: the stage's one step carries it, and the preview says so.
  await expect(dialog.getByRole('textbox', { name: '阶段成果名称' })).toHaveCount(0)
  await expect(dialog.getByText(/将自动创建一个步骤「人物设定」/)).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('stage-guide-mobile.png') })
  await dialog.getByRole('button', { name: '添加阶段', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '保存流程', exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: '完成', exact: true }).click()
  await expect.poll(() => workflows.length).toBeGreaterThan(0)
  const added = workflows.at(-1)!.find(stage => stage.title === '人物设计')!
  expect(added.steps).toHaveLength(1)
  expect(added.steps[0]!.title).toBe('人物设定')
  expect(added.deliverable[0]!.title).toBe('人物设定')
  expect(added.steps[0]!.writes[0]!.ownerStepId).toBe(added.steps[0]!.id)
  await expect(page).toHaveURL(new RegExp(`stage=${added.stage}`))
  await expect(page.getByRole('heading', { name: '人物设计', exact: true })).toBeVisible()
  await expect(page.locator('[data-step-id]')).toHaveCount(1)
  expect(errors).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})


test('interface language and authored instructions use their own locale', async ({ page }) => {
  const { saves } = await setup(page, 'zh-Hans', 'en')
  const first = page.locator('[data-step-id="s2-0"]')
  await first.getByRole('button').first().click()
  await first.getByRole('button', { name: 'Build on this result' }).click()
  await page.getByRole('menuitem', { name: 'Rewrite', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Add step · Rewrite', exact: true })).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: 'Step guidance', exact: true })).toHaveValue('保留原稿的核心设定和有效内容，改善冲突、节奏与表达。')
  await dialog.getByRole('button', { name: 'Add to workflow', exact: true }).click()
  await expect.poll(() => saves.length).toBe(1)
  expect(saves[0]!.locale).toBe('zh-Hans')
  expect(saves[0]!.steps[1]!.instruction).toContain('改写原稿')
  expect(saves[0]!.steps[1]!.instruction).not.toContain('Rewrite')
})

test('references and modules are always visible in a step and modules come from the method-wide library', async ({ page }, testInfo) => {
  const { saves, errors, modules } = await setup(page, 'zh-Hans')
  // The library is its own page: every module with where it is used.
  await page.getByRole('button', { name: /模块库/ }).click()
  await expect(page.getByRole('heading', { name: '模块库', exact: true })).toBeVisible()
  await page.getByRole('radio', { name: '未使用', exact: true }).click()
  await expect(page.getByText('未被任何步骤使用', { exact: true })).toHaveCount(3)
  await expect(page.getByText('X_old')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('module-library.png') })
  await page.getByRole('button', { name: /2\s*大纲/ }).click()

  const first = page.locator('[data-step-id="s2-0"]')
  await expect(first).toContainText('模块 1')
  await first.getByRole('button').first().click()
  const references = first.getByRole('region', { name: '参考内容' })
  await expect(references.getByText('初始素材', { exact: true })).toBeVisible()
  const stepModules = first.getByRole('region', { name: '参与模块' })
  await expect(stepModules.getByRole('button', { name: '事件骨架', exact: true })).toBeVisible()
  await expect(stepModules.getByRole('radio', { name: '固定', exact: true })).toHaveAttribute('aria-checked', 'true')

  await stepModules.getByRole('button', { name: '添加模块', exact: true }).click()
  await stepModules.getByRole('textbox', { name: '搜索模块库' }).fill('集尾')
  await stepModules.getByRole('button', { name: '集尾承接', exact: true }).click()
  await stepModules.getByRole('button', { name: '新增模块', exact: true }).click()
  const create = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '新增模块', exact: true }) })
  await create.getByRole('textbox').first().fill('分镜节奏')
  await create.getByRole('button', { name: '新增模块', exact: true }).click()
  await expect(stepModules.getByRole('button', { name: '分镜节奏', exact: true })).toBeVisible()
  expect(modules.some(item => item.name === '分镜节奏')).toBe(true)

  // On demand without conditions is allowed while editing, and flagged until it has them.
  await stepModules.getByRole('radiogroup', { name: '「集尾承接」的使用方式' }).getByRole('radio', { name: '按需', exact: true }).click()
  await expect(stepModules.getByText('还没有激活条件，按需模块需要条件才能判断。')).toBeVisible()
  await expect(first.getByText('1 个问题')).toBeVisible()
  await expect.poll(() => saves.at(-1)?.steps[0]?.mayActivate).toEqual(['M30'])
  await first.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('step-expanded.png'), fullPage: true })
  expect(saves.at(-1)!.steps[0]!.modules[0]).toBe('M10')
  expect(saves.at(-1)!.steps[0]!.modules[1]).toMatch(/^X_/)

  // A structural edit can be undone.
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect.poll(() => saves.at(-1)?.steps[0]?.mayActivate).toEqual([])
  expect(errors).toEqual([])
})

test('a step previews its prompt without calling a model', async ({ page }) => {
  await setup(page, 'zh-Hans')
  const first = page.locator('[data-step-id="s2-0"]')
  await first.getByRole('button').first().click()
  await first.getByRole('button', { name: '预览提示词', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '第 1 步的提示词预览' })).toBeVisible()
  await expect(dialog.getByText('模块：事件骨架')).toBeVisible()
  await expect(dialog.getByText('本步现稿')).toBeVisible()
})
