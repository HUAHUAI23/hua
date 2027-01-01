import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicy, { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { brandString } from '@deepseek-ai/dsh-brand'
import { newProjectId, uuidv7 } from '@hua/ids'
import { defaultMethod, exportMethod, PlaybookError, writingSessionId, type CheckpointId, type RunId, type ScriptId } from '@hua/playbooks'
import * as tools from '../src/index.ts'
import { expect, it, vi } from 'vitest'
import { host, method } from './fixture.ts'

it('普通会话回执指向文字创作，模型摘要不含导航字段', async () => {
  const projectId = newProjectId()
  const { invoke, scope } = await host(projectId)
  expect(await invoke('read', { view: 'models' })).toMatchObject({ value: { status: 'models', items: [] } })
  const list = await invoke('read', { view: 'scripts' })
  expect(list).toMatchObject({ meta: { scope } })
  expect(list.content).toEqual([{ type: 'text', text: JSON.stringify({ status: 'scripts', items: [] }) }])
})

it.each(['zh-Hans', 'en'] as const)('空项目能查询、导出并复制 %s 内置原文，只有个人副本写入方法库', async language => {
  const { ctx, invoke, service, scope } = await host(newProjectId())
  const original = defaultMethod(language)
  const options = language === 'en' ? { language } : {}
  const methodId = 'builtin'
  const list = await invoke('read', { view: 'methods', ...options })
  expect(list.value).toMatchObject({ status: 'methods', items: [
    { id: methodId, name: original.name, stageCount: 4, builtin: true, isDefault: true },
  ] })
  const detail = await invoke('read', { view: 'method', id: methodId, ...options, offset: 22 })
  expect(detail.value).toMatchObject({ methodId, items: [{ stepId: original.stages.at(-1)?.steps.at(-1)?.id }] })
  const expected = exportMethod(original)
  let json = ''
  while (json.length < expected.length) {
    const page = await invoke('export', { methodId, ...options, offset: json.length })
    const data: unknown = JSON.parse(page.content[0]?.type === 'text' ? page.content[0].text : '{}')
    if (!data || typeof data !== 'object' || !('json' in data) || typeof data.json !== 'string' || !data.json) {
      throw new Error('缺少导出片段')
    }
    json += data.json
    if (json.length < expected.length) expect(data).toMatchObject({ next: { offset: json.length, ...options } })
    else expect(data).not.toHaveProperty('next')
  }
  expect(json).toBe(expected)
  expect(service.listMethods(scope).items).toEqual([])
  const name = '我的副本'
  const copy = await invoke('copy', { methodId, ...options, name })
  const { items } = service.listMethods(scope)
  expect(items).toHaveLength(1)
  const personal = items[0]!
  expect(copy.value).toMatchObject({ methodId: personal.id })
  expect(exportMethod(service.method(personal.id))).toBe(exportMethod({ ...original, name }))
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  expect(await invoke('rename_method', { methodId, name: '改名' })).toMatchObject({ isError: true })
  expect(await invoke('delete_method', { methodId })).toMatchObject({ isError: true })
  expect(service.list(scope).items).toEqual([])
  expect(service.listMethods(scope).items).toEqual(items)
  expect((await invoke('read', { view: 'methods', ...options })).value).toMatchObject({
    items: [{ id: methodId, name: original.name }, { id: personal.id, isDefault: true }],
  })
  expect(defaultMethod(language)).toEqual(original)
})

it('分页返回方法、集与位置，缺稿时交接只报告阻塞位置', async () => {
  const { invoke, create, service, scope } = await host()
  const { result, methodId, scriptId, step } = await create()
  expect(result).toMatchObject({ isError: false, meta: { schema: 'hua.playbook.v1', tool: 'playbook_create', scriptId, revision: 1 } })
  const detail = await invoke('read', { view: 'method', id: methodId })
  expect(detail).toMatchObject({ value: { stageCount: 1, items: [{ stepId: 'write' }] } })
  expect(JSON.stringify(detail)).not.toContain('PRIVATE')
  await invoke('publish', method)
  const list = await invoke('read', { view: 'methods', limit: 1 })
  const cursor = { limit: 1, before: { id: 'builtin', updatedAt: 0 } }
  expect(list.value).toMatchObject({ items: [{ id: 'builtin' }], next: cursor })
  const second = await invoke('read', { view: 'methods', ...cursor })
  const { next } = service.listMethods(scope, { limit: 1 })
  expect(next?.before?.id).toBeTypeOf('string')
  expect(second.value).toHaveProperty('next', next)
  expect(await invoke('read', { view: 'methods', ...next })).toMatchObject({ value: { items: [{ id: methodId }] } })
  expect(await invoke('read', { view: 'episodes', id: scriptId, offset: 1 })).toMatchObject({ value: { items: [{ episode: 2 }] } })
  expect(await invoke('read', { view: 'script', id: scriptId })).toMatchObject({ value: { position: step.position, actions: ['estimate'] } })
  expect(await invoke('handoff', { scriptId, episode: 1 })).toMatchObject({ meta: { status: 'blocked', waiting: [step.position] } })
  expect(await invoke('read', { view: 'scripts', limit: 21 })).toMatchObject({ isError: true })
})

it('拒绝伪造作用域及步骤前向引用，切换画布不影响作品，底层错误不泄露正文', async () => {
  const { invoke, service, create, ctx } = await host()
  const { scriptId } = await create()
  expect(await invoke('read', { view: 'scripts', scope: {} })).toMatchObject({ isError: true })
  const bad = structuredClone(method)
  bad.stages[0]!.steps[0]!.context = [{ kind: 'step', ...method.delivery }]
  expect(await invoke('publish', bad)).toMatchObject({ isError: true, error: { info: { code: 'HUA_PLY_INVALID_METHOD' } } })
  vi.spyOn(service, 'list').mockImplementationOnce(() => { throw new Error('PRIVATE-DB-PATH') })
  const failure = await invoke('read', { view: 'scripts' })
  expect(failure.isError).toBe(true)
  expect(JSON.stringify(failure)).not.toContain('PRIVATE')
  vi.spyOn(ctx.canvas, 'canvasForSession').mockReturnValue(ctx.canvas.create({ title: '其他' }).id)
  expect(await invoke('read', { view: 'script', id: scriptId })).toMatchObject({ isError: false })
})

it('方法包预览拒批不写库，激活和重命名沿用新标识，删除不影响旧作品', async () => {
  const { ctx, invoke, create, service, scope } = await host()
  const { methodId, scriptId } = await create()
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('rejected')
  const file = await invoke('export', { methodId })
  const result: unknown = JSON.parse(file.content[0]?.type === 'text' ? file.content[0].text : '{}')
  const json = result && typeof result === 'object' && 'json' in result ? result.json : undefined
  expect(json).toContain('hua.script-playbook.v1')
  expect(await invoke('import', { json })).toMatchObject({ isError: true })
  expect(approval.mock.calls[0]?.[0].reason).toContain('逐集写作')
  expect(service.listMethods(scope).items).toHaveLength(1)
  approval.mockResolvedValue('allowed-once')
  expect(await invoke('import', { json })).toMatchObject({ isError: false })
  expect(await invoke('copy', { methodId, name: '副本' })).toMatchObject({ isError: false })
  expect(await invoke('rename_method', { methodId, name: '海' })).toMatchObject({ isError: false })
  const renamed = service.listMethods(scope).items.find(item => item.name === '海')
  expect(renamed?.id).toBeTruthy()
  expect(await invoke('activate', { methodId: null })).toMatchObject({ isError: false })
  expect(service.listMethods(scope).defaultMethod).toBeUndefined()
  expect(await invoke('activate', { methodId: renamed?.id })).toMatchObject({ isError: false })
  expect(service.listMethods(scope).defaultMethod?.id).toBe(renamed?.id)
  expect(await invoke('delete_method', { methodId: renamed?.id })).toMatchObject({ isError: false })
  expect(service.listMethods(scope).items).toHaveLength(2)
  expect(service.read(scriptId).method.id).toBe(methodId)
})

it('助手读写和清除作品长期要求，拒绝超长或过期写入', async () => {
  const { invoke, create } = await host()
  const { scriptId } = await create()
  const set = (expectedRevision: number, text: string) => invoke('set_creative_notes', { scriptId, expectedRevision, text })
  const read = async () => (await invoke('read', { view: 'script', id: scriptId })).value
  expect(await set(2, '长'.repeat(4001))).toMatchObject({ isError: true })
  expect(await set(2, ' 克制 ')).toMatchObject({ value: { revision: 3 } })
  expect(await set(2, '')).toMatchObject({ isError: true })
  expect(await read()).toMatchObject({ creativeNotes: '克制' })
  expect(await set(3, '')).toMatchObject({ value: { revision: 4 } })
  expect(await read()).not.toHaveProperty('creativeNotes')
})

it('工作台写作无需审批，超预算和伪造许可不派发', async () => {
  const { invoke, ctx, agent, create, price, execute, service } = await host()
  const { step } = await create()
  const request = { ...step, requestId: 'one' }
  expect(ctx.huaTools.list(agent).map(t => [t.name, t.hua.kind, t.hua.sideEffect]).sort()).toEqual([
    ['cancel_task', 'instant', 'draft'], ['check_task', 'instant', 'read'],
    ['playbook_activate', 'instant', 'draft'], ['playbook_amend', 'instant', 'draft'],
    ['playbook_archive', 'instant', 'draft'], ['playbook_auto_write', 'job', 'spend'],
    ['playbook_character_add', 'instant', 'draft'], ['playbook_character_delete', 'instant', 'draft'],
    ['playbook_character_edit', 'instant', 'draft'], ['playbook_character_merge', 'instant', 'draft'],
    ['playbook_character_retry', 'instant', 'draft'], ['playbook_character_select', 'instant', 'draft'],
    ['playbook_continue', 'instant', 'draft'], ['playbook_copy', 'instant', 'draft'],
    ['playbook_create', 'instant', 'draft'], ['playbook_create_from_text', 'instant', 'draft'],
    ['playbook_decide', 'instant', 'draft'], ['playbook_delete', 'instant', 'draft'],
    ['playbook_delete_method', 'instant', 'draft'], ['playbook_episode_add', 'instant', 'draft'],
    ['playbook_episode_count', 'instant', 'draft'],
    ['playbook_episode_delete', 'instant', 'draft'], ['playbook_episode_rename', 'instant', 'draft'],
    ['playbook_export', 'instant', 'read'], ['playbook_export_work', 'instant', 'draft'], ['playbook_handoff', 'instant', 'read'],
    ['playbook_import', 'instant', 'draft'],
    ['playbook_material_add', 'instant', 'draft'], ['playbook_material_remove', 'instant', 'draft'],
    ['playbook_material_rename', 'instant', 'draft'], ['playbook_material_replace', 'instant', 'draft'],
    ['playbook_material_select', 'instant', 'draft'], ['playbook_publish', 'instant', 'draft'],
    ['playbook_read', 'instant', 'read'], ['playbook_redo_change', 'instant', 'draft'],
    ['playbook_redo_step', 'instant', 'draft'], ['playbook_rename', 'instant', 'draft'],
    ['playbook_rename_method', 'instant', 'draft'], ['playbook_revisions', 'instant', 'read'],
    ['playbook_rewrite_selection', 'instant', 'draft'], ['playbook_run', 'job', 'model'],
    ['playbook_set_creative_notes', 'instant', 'draft'],
    ['playbook_unarchive', 'instant', 'draft'], ['playbook_undo_change', 'instant', 'draft'],
  ])
  const run = vi.spyOn(service, 'run')
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('rejected')
  expect(await invoke('run', { ...request, approved: true })).toMatchObject({ isError: true })
  expect(approval).not.toHaveBeenCalled()
  price.amount = 51
  expect(await invoke('run', request)).toMatchObject({ isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } } })
  expect(run).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
})

it('删除前一集后，交接回执区分显示集号与画布分区的永久集键', async () => {
  const { ctx, service, invoke, create } = await host()
  const { scriptId, step } = await create()
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  await invoke('run', { ...step, position: { ...step.position, episode: 2 }, requestId: 'write-second' })
  const runId = service.read(scriptId).activeRun!.id
  await vi.waitFor(async () => {
    expect(await invoke('check_task', { taskId: runId })).toMatchObject({ meta: { status: 'awaiting_checkpoint' } })
  })
  await invoke('decide', { scriptId, expectedRevision: 2, runId, action: 'adopt' })
  const episodeId = { scriptId, episode: 2 }
  expect(await invoke('handoff', episodeId)).toMatchObject({ value: { episodeId, status: 'handoff' } })
  await invoke('episode_delete', { scriptId, expectedRevision: 3, episode: 1 })
  expect(await invoke('handoff', { scriptId, episode: 1 })).toMatchObject({
    value: { episodeId, status: 'handoff', position: { episode: 1 } },
  })
})

it('采纳与手改分别确认，重读和交接不能把历史摘要替换成新稿', async () => {
  const { ctx, service, invoke, create, documents, doc, execute, scope } = await host()
  const { scriptId, step } = await create()
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const started = await invoke('run', { ...step, requestId: 'first', authorRequest: '以雨夜开场' })
  const { id: runId, jobId, chainRunId } = service.read(scriptId).activeRun!
  expect(jobId).toBeTypeOf('string')
  expect(chainRunId).toBeTypeOf('string')
  expect(started).toMatchObject({ isError: false, meta: {
    scope,
    status: 'running', estimate: { amount: 2, currency: 'CNY' }, jobId, chainRunId,
  } })
  expect(tools.getPlaybookToolAccess()).toBeUndefined()
  await vi.waitFor(async () => {
    expect(await invoke('check_task', { taskId: runId })).toMatchObject({ meta: { status: 'awaiting_checkpoint' } })
  })
  expect(execute.mock.calls[0]?.[0].intent).toMatchObject({ authorRequest: '以雨夜开场' })
  const candidate = await invoke('read', { view: 'script', id: scriptId })
  expect(candidate).toMatchObject({ meta: { status: 'awaiting_checkpoint', actions: ['adopt', 'reject'] } })
  expect(estimateMessage(createToolResultMessage({
    callId: ToolCallId('candidate'), content: candidate.content, isError: false,
  }))).toBeLessThanOrEqual(200)
  const decision = { scriptId, expectedRevision: 2, runId, action: 'adopt' }
  approval.mockResolvedValueOnce('rejected')
  expect(await invoke('decide', decision)).toMatchObject({ isError: true })
  expect(service.read(scriptId).checkpoints).toHaveLength(0)
  const adopted = await invoke('decide', decision)
  const original = service.handoff(scriptId, 1)
  expect(adopted).toMatchObject({ meta: { status: 'adopted', document: original, revision: 3 } })
  expect(JSON.stringify(adopted)).not.toContain('PRIVATE')
  documents.save(original.documentId, 'PRIVATE-NEW-DRAFT', { author: 'person', expectedVersion: 1 })
  const stale = await invoke('handoff', { scriptId, episode: 1 })
  expect(stale).toMatchObject({ meta: { status: 'stale', changes: [{ version: 1, currentVersion: 2 }] } })
  const draft = { documentId: original.documentId, version: 2 }
  const amend = { ...step, expectedRevision: 3, draft }
  approval.mockResolvedValueOnce('rejected')
  expect(await invoke('amend', amend)).toMatchObject({ isError: true })
  expect(await invoke('amend', amend)).toMatchObject({ meta: { status: 'amended', revision: 4, document: draft } })
  expect(await invoke('handoff', { scriptId, episode: 1 })).toMatchObject({ value: { document: draft } })
  expect(adopted.meta).toMatchObject({ document: original })
  expect(approval.mock.calls.map(([req]) => req.toolName)).toEqual([
    'playbook_decide', 'playbook_decide', 'playbook_amend', 'playbook_amend',
  ])
  expect(execute).toHaveBeenCalledTimes(1)

  expect(service.read(scriptId).focus.episode).toBe(2)
  const page = { id: scriptId, position: step.position, limit: 1 }
  const next = { offset: 1, limit: 1 }
  expect(await invoke('read', { ...page, view: 'history' })).toMatchObject({
    meta: { position: step.position, items: [{ document: original }], next },
  })
  expect(await invoke('read', { ...page, view: 'history', ...next })).toMatchObject({
    meta: { position: step.position, items: [{ document: draft }] },
  })

  documents.save(draft.documentId, 'PRIVATE-NEWER-DRAFT', { author: 'person', expectedVersion: 2 })
  documents.save(doc.id, 'PRIVATE-NEW-SOURCE', { author: 'person', expectedVersion: 1 })
  expect(await invoke('read', { ...page, view: 'changes' })).toMatchObject({
    meta: { position: step.position, items: [{ ...draft, currentVersion: 3 }], next },
  })
  expect(await invoke('read', { ...page, view: 'changes', ...next })).toMatchObject({
    meta: { position: step.position, items: [{ documentId: doc.id, position: null }] },
  })
})

it('助手分页查看更新建议，按作者确认的序号采纳', async () => {
  const { ctx, service, invoke, create, documents, doc, execute } = await host()
  const { scriptId, step } = await create()
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const position = service.read(scriptId).focus
  for (const version of [1, 2]) {
    const previous = service.read(scriptId, position).checkpoints.at(-1)
    execute.mockResolvedValueOnce({
      status: 'succeeded', diagnostics: [], usage: { currency: 'CNY', amount: 1, metrics: {} },
      candidate: { chain: 'screenplay', content: previous ? '晴天\n渡口\n重逢' : '雨夜\n渡口\n离别', basisRefs: [{ documentId: doc.id, version }] },
    })
    const edit = { scriptId, expectedRevision: version + 1 }
    await invoke('run', { ...step, ...edit, requestId: 'update-' + String(version), ...(previous && { syncDrafts: [previous.id] }) })
    const runId = service.read(scriptId).activeRun!.id
    await vi.waitFor(() => { expect(service.reconcile(runId).state).toBe('awaiting_checkpoint') })
    if (previous) {
      expect(await invoke('read', { id: scriptId, view: 'suggestions', limit: 1, offset: 1 })).toMatchObject({
        meta: { runId, items: [{ index: 2, beforeText: '离别', afterText: '重逢' }] },
      })
    }
    expect(await invoke('decide', { ...edit, runId, action: 'adopt', ...(previous && { acceptChanges: [2] }) })).toMatchObject({ isError: false })
    if (previous) {
      const reason = approval.mock.calls.at(-1)?.[0].reason
      expect(reason).toContain('第 2 处\n− 离别\n+ 重逢')
      expect(reason).not.toContain('晴天')
      expect(documents.read(previous.documentId).content).toBe('雨夜\n渡口\n重逢')
    } else documents.save(doc.id, '新原文', { author: 'person', expectedVersion: 1 })
  }
})

it('助手预览参考后可确认保留原稿，过期确认不能覆盖新变化', async () => {
  const { ctx, service, invoke, create, documents, doc } = await host()
  const { scriptId, step } = await create()
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const read = { id: scriptId, position: service.read(scriptId).focus }
  expect(await invoke('read', { ...read, view: 'references' })).toMatchObject({
    meta: { items: [{ documentId: doc.id, version: 1 }], referenceKey: service.read(scriptId).referenceKey },
  })
  await invoke('run', { ...step, requestId: 'keep' })
  const runId = service.read(scriptId).activeRun!.id
  await vi.waitFor(async () => {
    expect(await invoke('check_task', { taskId: runId })).toMatchObject({ meta: { status: 'awaiting_checkpoint' } })
  })
  const reviewedKey = service.read(scriptId, read.position).referenceKey
  expect(reviewedKey).toBeTruthy()
  expect(await invoke('read', { ...read, view: 'references' })).toMatchObject({
    meta: { items: [{ documentId: doc.id, version: 1 }], referenceKey: reviewedKey },
  })
  await invoke('decide', { scriptId, expectedRevision: 2, runId, action: 'adopt' })
  const draft = service.handoff(scriptId, 1)
  documents.save(doc.id, '变化一', { author: 'person', expectedVersion: 1 })
  expect(await invoke('read', { ...read, view: 'affected' })).toMatchObject({
    meta: { items: [{ ...draft, blocked: false, position: read.position, changes: [{ documentId: doc.id, currentVersion: 2 }] }] },
  })
  const confirm = { ...step, expectedRevision: 3, draft, keepChanges: service.read(scriptId, read.position).keepChanges! }
  expect(await invoke('read', { ...read, view: 'script' })).toMatchObject({ meta: { keepChanges: confirm.keepChanges } })
  documents.save(doc.id, '变化二', { author: 'person', expectedVersion: 2 })
  expect(await invoke('amend', confirm)).toMatchObject({ isError: true })
  expect(await invoke('amend', { ...confirm, keepChanges: service.read(scriptId, read.position).keepChanges! }))
    .toMatchObject({ meta: { status: 'amended', document: draft } })
  expect(service.handoff(scriptId, 1)).toEqual(draft)
})

it('切换历史结果需单次确认，审批期间的手改优先，重做不派发模型', async () => {
  const { ctx, service, invoke, create, documents, execute } = await host()
  const { scriptId, step } = await create()
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const position = service.read(scriptId).focus
  await invoke('run', { ...step, requestId: 'history' })
  const runId = service.read(scriptId).activeRun!.id
  await vi.waitFor(() => { expect(service.reconcile(runId).state).toBe('awaiting_checkpoint') })
  expect(await invoke('decide', { scriptId, expectedRevision: 2, runId, action: 'adopt' })).toMatchObject({ isError: false })
  const cp = service.read(scriptId, position).checkpoints[0]!
  const args = { ...step, checkpointId: cp.id, expectedRevision: 3 }
  approval.mockResolvedValueOnce('rejected')
  expect(await invoke('redo_step', args)).toMatchObject({ isError: true })
  expect(approval.mock.calls.at(-1)?.[0].reason).toContain('重做这一步')
  approval.mockImplementationOnce(async () => {
    documents.save(cp.documentId, '最新手改', { author: 'person', expectedVersion: 1 })
    return 'allowed-once'
  })
  expect(await invoke('continue', args)).toMatchObject({ isError: true })
  expect(documents.read(cp.documentId).content).toBe('最新手改')
  expect(await invoke('redo_step', args)).toMatchObject({ meta: { status: 'reopened', revision: 4, position: step.position } })
  expect(await invoke('continue', { ...args, expectedRevision: 4 })).toMatchObject({ meta: { revision: 5, document: { version: 4 } } })
  expect(execute).toHaveBeenCalledTimes(1)
})

it('取消不覆盖已完成候选，拒绝需作者确认且不推进', async () => {
  const { ctx, service, invoke, create, execute } = await host()
  const { scriptId, step } = await create()
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  await invoke('run', { ...step, requestId: 'reject' })
  const runId = service.read(scriptId).activeRun!.id
  await vi.waitFor(async () => {
    expect(await invoke('check_task', { taskId: runId })).toMatchObject({ meta: { status: 'awaiting_checkpoint' } })
  })
  expect(await invoke('cancel_task', { taskId: runId })).toMatchObject({ meta: { status: 'awaiting_checkpoint' } })
  const decision = { scriptId, runId, action: 'reject', expectedRevision: 2 }
  approval.mockResolvedValueOnce('rejected')
  expect(await invoke('decide', decision)).toMatchObject({ isError: true })
  expect(service.read(scriptId).activeRun?.id).toBe(runId)
  expect(await invoke('decide', decision)).toMatchObject({ meta: { status: 'rejected', revision: 2 } })
  expect(service.read(scriptId)).toMatchObject({ activeRun: null, checkpoints: [], progress: { completed: 0 } })
  expect(execute).toHaveBeenCalledTimes(1)
})

it('未设预算时缺价写作只派发一次，等待作者采纳且不申请生成审批', async () => {
  const { invoke, ctx, service, create, price, execute } = await host(undefined, 'unlimited')
  const { step, scriptId } = await create()
  const approval = vi.spyOn(ctx.approval, 'request')
  price.currency = 'UNPRICED'
  price.amount = 0
  const result = await invoke('run', { ...step, requestId: 'unpriced' })
  expect(result).toMatchObject({ isError: false, meta: { status: 'running' } })
  expect(result.meta).not.toHaveProperty('estimate')
  const taskId = service.read(scriptId).activeRun!.id
  await vi.waitFor(async () => {
    expect(await invoke('check_task', { taskId })).toMatchObject({ meta: { status: 'awaiting_checkpoint' } })
  })
  expect(execute).toHaveBeenCalledOnce()
  expect(approval).not.toHaveBeenCalled()
})

it('发布带模块的写作方法，摘要仅展示使用方式和末步成果', async () => {
  const { invoke } = await host()
  const stage = method.stages[0]!
  const result = await invoke('publish', {
    ...method, formatVersion: 2,
    modules: [{ key: 'M1', name: '结构', body: 'PRIVATE-BODY', activateWhen: ['转折'], version: 1, isEnabled: true }],
    stages: [{
      ...stage, instruction: 'PRIVATE-GUIDE', openingMessage: '开场', deliverable: '本集正文',
      steps: [{ ...stage.steps[0], model: { provider: 'local', model: 'writer' }, modules: [], mayActivate: ['M1'], checkpoint: 'auto_if_ready' }],
    }],
  })
  expect(result).toMatchObject({ value: {
    formatVersion: 2, items: [{ model: { provider: 'local', model: 'writer' }, modules: [], mayActivate: ['M1'], checkpoint: 'auto_if_ready', deliverable: '本集正文' }],
  } })
  expect(JSON.stringify(result)).not.toContain('PRIVATE')
})

it('助手先建议集数，作者拒绝或等待期间作品有变化时不写入', async () => {
  const { ctx, invoke, service, scope, doc } = await host()
  await invoke('publish', method)
  const methodId = service.listMethods(scope).items[0]!.id
  const source = { documentId: doc.id, version: 1 }
  expect(await invoke('create', { methodId, title: '潮汐', source, episodes: [] })).toMatchObject({ isError: true })
  expect(await invoke('create', { methodId, title: '潮汐', source })).toMatchObject({ value: { suggestedEpisodeCount: 1 } })
  const scriptId = service.list(scope).items[0]!.id
  const edit = { scriptId, expectedRevision: 1 }
  const change = { ...edit, count: 4 }
  expect(await invoke('read', { id: scriptId, view: 'script' })).toMatchObject({ value: { episodeCount: null, suggestedEpisodeCount: 1 } })
  expect(await invoke('episode_add', { ...edit, title: '绕过' })).toMatchObject({ isError: true })
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('rejected')
  expect(await invoke('episode_count', change)).toMatchObject({ isError: true })
  expect(approval.mock.calls[0]?.[0].reason).toContain('4 集')
  expect(service.read(scriptId).episodes).toEqual([])
  approval.mockImplementationOnce(async () => {
    service.update(edit, { kind: 'rename', title: '潮汐改稿' })
    return 'allowed-once'
  })
  expect(await invoke('episode_count', change)).toMatchObject({ isError: true })
  expect(service.read(scriptId).episodes).toEqual([])
  approval.mockResolvedValue('allowed-once')
  expect(await invoke('episode_count', { ...change, expectedRevision: 2 })).toMatchObject({
    value: { episodeCount: 4, revision: 3, position: { episode: 1 } },
  })
})

it('从原文创建并按修订管理作品和分集，删除须单次授权', async () => {
  const { ctx, create, invoke, service, scope } = await host()
  const { methodId, scriptId } = await create()
  const args = { title: '新作', methodId, text: '潮声', requestId: 'create-one' }
  expect(await invoke('create_from_text', args)).toMatchObject({ value: { status: 'created', document: { version: 1 } } })
  await invoke('create_from_text', args)
  expect(service.list(scope).items).toHaveLength(2)
  const change = (name: string, expectedRevision: number, extra = {}) => invoke(name, { scriptId, expectedRevision, ...extra })
  expect(await change('rename', 2, { title: '日出' })).toMatchObject({ value: { title: '日出' } })
  expect(await change('archive', 3)).toMatchObject({ value: { archived: true } })
  expect(await change('unarchive', 4)).toMatchObject({ value: { archived: false } })
  expect(await change('episode_add', 5, { title: '三' })).toMatchObject({ value: { episodeCount: 3 } })
  expect(await change('episode_rename', 6, { episode: 3, title: '尾声' })).toMatchObject({ value: { revision: 7 } })
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('rejected')
  expect(await change('episode_delete', 7, { episode: 3 })).toMatchObject({ isError: true })
  expect(service.read(scriptId).episodes.at(-1)?.title).toBe('尾声')
  approval.mockResolvedValue('allowed-once')
  expect(await change('episode_delete', 7, { episode: 3 })).toMatchObject({ value: { episodeCount: 2 } })
  expect(await change('delete', 8)).toMatchObject({ value: { status: 'deleted', scriptId } })
  expect(approval).toHaveBeenCalledTimes(3)
})

it('未指定方法时使用内置方法创建作品，回执不含模块正文', async () => {
  const { invoke, service, scope, doc } = await host()
  const before = service.listMethods(scope)
  const args = {
    title: '渡口', source: { documentId: doc.id, version: 1 },
  }
  const result = await invoke('create', args)
  expect(result.isError).toBe(false)
  expect((await invoke('create', args)).isError).toBe(false)
  expect(service.list(scope).items).toHaveLength(2)
  expect(service.listMethods(scope)).toEqual(before)
  const work = service.read(service.list(scope).items[0]!.id)
  expect(work.method.modules).toHaveLength(41)
  expect(work.method.stages.map(stage => stage.steps.length)).toEqual([5, 6, 6, 6])
  expect(JSON.stringify(result)).not.toContain('method_reference')
})

it('按位置预览个人版本的固定和按需指导，停用的模块不参与', async () => {
  const { invoke, service, scope } = await host()
  const stage = method.stages[0]!
  const step = stage.steps[0]!
  const modules = ['固定正文', '候选正文', '停用正文'].map((body, i) => ({
    key: String(i), name: body, body, version: 1, activateWhen: ['有伏笔'], isEnabled: i !== 2,
  }))
  const draft = { ...method, purpose: 'activate', formatVersion: 2, modules,
    stages: [{ ...stage, steps: [{ ...step, modules: ['0', '2'], mayActivate: ['1'] }] }] }
  await invoke('publish', draft)
  const id = service.listMethods(scope).defaultMethod?.id
  const args = { view: 'prompt', id, position: { ...method.delivery, episode: 1 } }
  const result = await invoke('read', args)
  expect(JSON.stringify(result.value)).toContain('固定正文')
  expect(JSON.stringify(result.value)).toContain('候选正文')
  expect(JSON.stringify(result.value)).toContain('有伏笔')
  expect(JSON.stringify(result.value)).not.toContain('停用正文')
  expect(await invoke('read', { ...args, offset: 99999 })).toMatchObject({ isError: true })
  expect(await invoke('publish', { ...draft, modules: modules.slice(1) })).toMatchObject({ isError: true })
  expect(service.listMethods(scope).defaultMethod?.id).toBe(id)
})

it('三集作品按集号导出已采用稿，先确认缺稿，拒绝越界与覆盖', async () => {
  const { home, ctx, service, invoke, create, execute } = await host()
  const { scriptId, step } = await create()
  const approve = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  for (const [index, title] of ['相遇', '重逢'].entries()) {
    await invoke('episode_rename', { scriptId, expectedRevision: 2 + index, episode: index + 1, title })
  }
  await invoke('episode_add', { scriptId, expectedRevision: 4, title: '启航' })
  const path = '海上.md'
  expect(await invoke('export_work', { scriptId, path })).toMatchObject({ value: { status: 'blocked' } })
  for (const episode of [3, 1, 2]) {
    const expectedRevision = service.read(scriptId).revision
    execute.mockImplementationOnce(async request => {
      if (request.chain !== 'screenplay') throw new Error('应调用写作链')
      return { status: 'succeeded', usage: { currency: 'CNY', amount: 2, metrics: { calls: 1 } }, diagnostics: [],
        candidate: { chain: 'screenplay', content: '正文' + String(episode), basisRefs: request.intent.source ? [request.intent.source] : [] } }
    })
    await invoke('run', { ...step, expectedRevision, position: { ...step.position, episode }, requestId: 'write-' + String(episode) })
    const runId = service.read(scriptId).activeRun!.id
    await vi.waitFor(async () => {
      expect(await invoke('check_task', { taskId: runId })).toMatchObject({ meta: { status: 'awaiting_checkpoint' } })
    })
    if (episode === 2) {
      approve.mockResolvedValueOnce('rejected')
      expect(await invoke('export_work', { scriptId, path })).toMatchObject({ isError: true })
      expect(approve.mock.calls.at(-1)?.[0].reason).toContain('第 2 集 · 重逢：候选未采用')
      await expect(readFile(join(home, path))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    await invoke('decide', { scriptId, expectedRevision, runId, action: 'adopt' })
    if (episode === 1) {
      expect(await invoke('export_work', { scriptId, path: '部分.txt' })).toMatchObject({
        value: { status: 'exported', warnings: ['初稿 / 第 2 集 · 重逢：缺稿'] },
      })
      expect(await readFile(join(home, '部分.txt'), 'utf8')).toBe('海上\n\n初稿\n\n第 1 集 · 相遇\n\n正文1\n\n第 3 集 · 启航\n\n正文3\n')
    }
  }
  expect(await invoke('export_work', { scriptId, path })).toMatchObject({ value: { status: 'exported', warnings: [] } })
  expect(await invoke('export_work', { scriptId, path })).toMatchObject({ error: { info: { code: 'HUA_PLY_EXPORT_EXISTS' } } })
  expect(await readFile(join(home, path), 'utf8')).toBe('# 海上\n\n## 初稿\n\n### 第 1 集 · 相遇\n\n正文1\n\n### 第 2 集 · 重逢\n\n正文2\n\n### 第 3 集 · 启航\n\n正文3\n')
  expect(await invoke('export_work', { scriptId, path: '../海上.md' })).toMatchObject({ error: { info: { code: 'HUA_PLY_EXPORT_DENIED' } } })
})

it('完全权限下仍询问缺稿，拒绝不写文件，同意只导出已采用稿', async () => {
  const { home, ctx, agent, service, invoke, create } = await host()
  await ctx.plugin(SandboxPolicy, { workspaceRoot: home })
  const { scriptId, step } = await create()
  const prompts: string[] = []
  ctx.on('approval/request', async request => {
    if (request.toolName !== 'playbook_export_work') return 'allowed-once'
    prompts.push(request.reason ?? '')
    return prompts.length === 1 ? 'rejected' : 'allowed-once'
  })
  agent.session.append('turn/start', { turn: 1 })
  await invoke('run', { ...step, requestId: 'write-first' })
  const runId = service.read(scriptId).activeRun!.id
  await vi.waitFor(async () => {
    expect(await invoke('check_task', { taskId: runId })).toMatchObject({ meta: { status: 'awaiting_checkpoint' } })
  })
  await invoke('decide', { scriptId, expectedRevision: 2, runId, action: 'adopt' })

  setSandboxMode(agent.session, 'danger-full-access')
  setApprovalPolicy(agent.session, 'never')
  const path = '海上.md'
  const warning = '初稿 / 第 2 集：缺稿'
  expect(await invoke('export_work', { scriptId, path })).toMatchObject({ isError: true })
  expect(prompts).toEqual([expect.stringContaining(warning)])
  await expect(readFile(join(home, path))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await invoke('export_work', { scriptId, path })).toMatchObject({ value: { status: 'exported', warnings: [warning] } })
  expect(prompts).toEqual([prompts[0], prompts[0]])
  expect(await readFile(join(home, path), 'utf8')).toBe('# 海上\n\n## 初稿\n\n### 第 1 集\n\nPRIVATE-DRAFT\n')
})

it('助手管理作品资料和当前步骤选择，回执带版本但不带正文', async () => {
  const { invoke, create, service, documents } = await host()
  const { scriptId, step } = await create()
  const edit = { scriptId, expectedRevision: 2 }
  const added = await invoke('material_add', { ...edit, title: '港口', text: '旧码头' })
  const { documentId, version } = service.read(scriptId).supplements![0]!
  expect(added.value).toMatchObject({ documentId, version, revision: 3 })
  expect(documents.read(documentId).author).toBe('agent')
  expect((await invoke('material_rename', { ...edit, expectedRevision: 3, documentId, title: '渡口' })).value).toMatchObject({ revision: 4 })
  expect((await invoke('material_select', { ...step, expectedRevision: 4, documentIds: [documentId] })).value).toMatchObject({ revision: 5 })
  const read = await invoke('read', { view: 'materials', id: scriptId, position: step.position })
  expect(read.value).toMatchObject({ items: [{ documentId, version, title: '渡口', selected: true }] })
  expect(JSON.stringify(read.content)).not.toContain('旧码头')
  const replace = { scriptId, expectedRevision: 5, target: { documentId, version }, text: '新码头' }
  expect(await invoke('material_replace', { ...replace, fileName: 'image.png' })).toMatchObject({ isError: true })
  expect((await invoke('material_replace', replace)).value).toMatchObject({ documentId, version: 2 })
  expect((await invoke('material_remove', { ...edit, expectedRevision: 5, documentId })).value).toMatchObject({ revision: 6 })
  expect(service.read(scriptId).supplements).toEqual([])
  expect(documents.read(documentId).content).toBe('新码头')
})

it('显式传空运行 ID 时不报价、不派发写作', async () => {
  const { service, invoke, create, execute } = await host()
  const { step } = await create()
  const estimate = vi.spyOn(service, 'estimate')
  for (const field of ['continueRunId', 'candidateRunId']) {
    for (const id of ['', '  ']) {
      expect(await invoke('run', { ...step, requestId: uuidv7(), [field]: id })).toMatchObject({ isError: true })
    }
  }
  expect(estimate).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
})

it('报告正在写的进度，按运行保留的正文接着写，并可分页读取', async () => {
  const { ctx, service, invoke, create } = await host()
  const { scriptId, step } = await create()
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const runId = uuidv7()
  const read = service.read.bind(service)
  const text = '林舟靠岸。\n'.repeat(1000)
  vi.spyOn(service, 'read').mockImplementation((id, at) => ({
    ...read(id, at), unfinished: { runId: brandString<RunId>(runId), state: 'cancelled', text, continuable: true },
  }))
  expect(await invoke('read', { view: 'script', id: scriptId })).toMatchObject({
    value: { unfinished: { runId, status: 'cancelled', characters: text.length, continuable: true } },
  })
  expect(await invoke('read', { view: 'unfinished', id: scriptId })).toMatchObject({
    value: { runId, text: text.slice(0, 4000), next: { offset: 4000 } },
  })
  const rest = await invoke('read', { view: 'unfinished', id: scriptId, offset: 4000 })
  expect(rest).toMatchObject({ value: { text: text.slice(4000) } })
  expect(rest).not.toHaveProperty('value.next')

  const estimate = vi.spyOn(service, 'estimate')
  const result = await invoke('run', { ...step, requestId: 'continue', authorRequest: '节奏快一点', continueRunId: runId })
  expect(result).toMatchObject({ value: { scriptId } })
  // 本轮继续，由助手说明怎么处理插话。
  expect(result).not.toHaveProperty('concludesTurn')
  expect(estimate).toHaveBeenLastCalledWith(expect.objectContaining({ continueFrom: runId, authorRequest: '节奏快一点' }))

  const reconcile = service.reconcile.bind(service)
  vi.spyOn(service, 'reconcile').mockImplementation(id => ({ ...reconcile(id), state: 'running', progress: { phase: 'writing', characters: 1204, continuable: true, candidateRunId: brandString<RunId>(runId) } }))
  expect(await invoke('check_task', { taskId: read(scriptId).activeRun!.id })).toMatchObject({ meta: { status: 'running', phase: 'writing', characters: 1204, continuable: true, candidateRunId: runId } })
})

it('助手按待审稿修改且不弹写作确认，能查历史并取回', async () => {
  const { ctx, service, invoke, create, execute } = await host()
  const { scriptId, step } = await create()
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  expect(await invoke('run', { ...step, requestId: 'first', authorRequest: '写雨夜' })).toHaveProperty('concludesTurn', true)
  const first = service.read(scriptId).activeRun!.id
  await vi.waitFor(() => { expect(service.reconcile(first).state).toBe('awaiting_checkpoint') })
  const revision = { ...step, requestId: 'revise', authorRequest: '缩短开头', candidateRunId: first, candidateText: '她停下脚步。' }
  expect(await invoke('run', revision)).toMatchObject({ isError: false })
  const next = service.read(scriptId).activeRun!.id
  await vi.waitFor(() => { expect(service.reconcile(next).state).toBe('awaiting_checkpoint') })
  expect(execute.mock.calls[1]?.[0].intent).toMatchObject({
    authorRequest: '缩短开头', step: { current: { text: '她停下脚步。', authorEdits: ['她停下脚步。'], previousRequests: ['写雨夜'] } },
  })
  expect(approval).not.toHaveBeenCalled()
  expect(await invoke('read', { view: 'candidates', id: scriptId })).toMatchObject({ value: { items: [{ runId: first }] } })
  expect(await invoke('decide', { scriptId, expectedRevision: 2, runId: next, action: 'restore', restoreRunId: first }))
    .toMatchObject({ value: { status: 'restored', runId: first } })
  expect(service.read(scriptId).activeRun?.id).toBe(first)
  expect(execute).toHaveBeenCalledTimes(2)
})

it.each(['step', 'auto'] as const)('助手派发 %s 前再次复核资料，过期时不启动写作', async kind => {
  const { ctx, service, invoke, create, execute } = await host()
  const { scriptId, step } = await create()
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const verify = vi.fn().mockRejectedValue(new PlaybookError('HUA_PLY_STALE_INPUT'))
  service.verifyWritingInputs = verify
  const requestId = uuidv7()
  const result = kind === 'step' ? await invoke('run', { ...step, requestId }) : await invoke('auto_write', {
    scriptId, expectedRevision: step.expectedRevision, stageId: step.position.stageId, toEpisode: 2, requestId,
  })
  expect(verify).toHaveBeenCalledWith(scriptId, kind, requestId)
  expect(result.isError).toBe(true)
  expect(execute).not.toHaveBeenCalled()
  expect(service.read(scriptId).autoWrite).toBeUndefined()
})

it('分集连写沿用会话「询问 / 直接生成」权限与预算，支持进度查询与取消', async () => {
  const { ctx, agent, service, invoke, create, price } = await host()
  const { scriptId, step } = await create()
  const approval = vi.spyOn(ctx.approval, 'request')

  // 默认询问：拒批不启动连写。
  approval.mockResolvedValueOnce('rejected')
  expect(await invoke('auto_write', {
    scriptId,
    expectedRevision: step.expectedRevision,
    stageId: step.position.stageId,
    toEpisode: 2,
    requestId: 'aw-rejected',
  })).toMatchObject({ isError: true })
  expect(approval).toHaveBeenCalledTimes(1)
  expect(approval.mock.calls[0]?.[0].reason).toContain('第 1–2 集')
  expect(service.read(scriptId).autoWrite).toBeUndefined()

  // 超出会话预算时直接拦截。
  price.amount = 30
  expect(await invoke('auto_write', {
    scriptId,
    expectedRevision: step.expectedRevision,
    stageId: step.position.stageId,
    toEpisode: 2,
    requestId: 'aw-over-budget',
  })).toMatchObject({ isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } } })

  // 切换为直接生成后无需额外询问即可启动连写，并可通过 check_task / cancel_task 控制。
  price.amount = 2
  ctx.huaPolicy.setDirect(agent.session, true)
  approval.mockClear()
  const started = await invoke('auto_write', {
    scriptId,
    expectedRevision: step.expectedRevision,
    stageId: step.position.stageId,
    toEpisode: 2,
    requestId: 'aw-direct',
  })
  expect(started).toMatchObject({
    isError: false,
    concludesTurn: true,
    value: { status: 'running', fromEpisode: 1, toEpisode: 2, totalSteps: 2 },
  })
  expect(approval).not.toHaveBeenCalled()
  const { autoWriteId } = started.value as { autoWriteId: string }
  expect(await invoke('read', { view: 'script', id: scriptId })).toMatchObject({
    value: { autoWrite: { autoWriteId, status: 'running', toEpisode: 2 } },
  })
  expect(await invoke('check_task', { taskId: autoWriteId })).toMatchObject({
    isError: false,
    value: { autoWriteId, progress: { total: 2 } },
  })
  expect(await invoke('cancel_task', { taskId: autoWriteId })).toMatchObject({
    isError: false,
    value: { autoWriteId, status: 'cancelled' },
  })
  expect(service.read(scriptId).autoWrite).toBeUndefined()
})

it.each([0.5, { CNY: 1, USD: 1 }, { CNY: 1, USD: 2 }])('分集连写按币种核对预算 %j 并列出两种费用', async sessionBudget => {
  const { ctx, create, invoke, priceFor, execute } = await host(undefined, sessionBudget)
  const { scriptId, step } = await create()
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('rejected')
  priceFor.mockReturnValueOnce({ currency: 'CNY', amount: 1, metrics: { calls: 1 } })
    .mockReturnValueOnce({ currency: 'USD', amount: 2, metrics: { calls: 1 } })
  await invoke('auto_write', {
    scriptId, expectedRevision: step.expectedRevision, stageId: step.position.stageId, toEpisode: 2, requestId: 'mixed',
  })
  if (typeof sessionBudget === 'number' || sessionBudget.USD < 2) expect(approval).not.toHaveBeenCalled()
  else expect(approval.mock.calls[0]?.[0].reason).toContain('预计不超过 ¥1.00 + 预计不超过 $2.00')
  expect(execute).not.toHaveBeenCalled()
})

it('助手按作品和步骤读写人物，拒绝外部标识，交接人物副本', async () => {
  const { invoke, create, service, execute, ctx } = await host()
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const { scriptId, step } = await create()
  const change = (action: string, params: object) => invoke('character_' + action, {
    scriptId, expectedRevision: service.read(scriptId).revision, ...params,
  })
  const added = await change('add', { name: '阿海', goal: '等船' })
  const id = service.read(scriptId).characters![0]!.id
  expect(added).toMatchObject({ value: { characterId: id } })
  expect(await change('edit', { id, personality: '勇敢' })).toMatchObject({ isError: false })
  expect(await change('add', { name: '船长' })).toMatchObject({ isError: false })
  const remove = service.read(scriptId).characters![1]!.id
  expect(await change('select', { position: step.position, ids: [uuidv7()] })).toMatchObject({ isError: true })
  await change('select', { position: step.position, ids: [id] })
  const read = () => invoke('read', { view: 'characters', id: scriptId, position: step.position })
  expect(await read()).toMatchObject({ value: { items: [
    { name: '阿海', goal: '等船', personality: '勇敢', selected: true }, { name: '船长', selected: false },
  ] } })
  const request = { ...step, expectedRevision: service.read(scriptId).revision, requestId: 'character-test' }
  await invoke('run', request)
  const taskId = service.read(scriptId).activeRun!.id
  await vi.waitFor(async () => {
    expect(await invoke('check_task', { taskId })).toMatchObject({ meta: { status: 'awaiting_checkpoint' } })
  })
  const sent = JSON.stringify(execute.mock.calls[0]?.[0].intent)
  expect(sent).toContain('勇敢')
  expect(sent).not.toContain('船长')
  await invoke('decide', { scriptId, expectedRevision: request.expectedRevision, runId: service.read(scriptId).activeRun!.id, action: 'adopt' })
  await change('merge', { keep: id, remove })
  expect(await invoke('handoff', { scriptId, episode: 1 })).toMatchObject({ value: { characters: [{ id, name: '阿海' }] } })
  await change('delete', { id })
  expect(await read()).toMatchObject({ value: { items: [] } })
})

it('人物工具报告未整理原因，其他作品的写作会话不能登记重试', async () => {
  const { ctx, invoke, create, service } = await host()
  const { scriptId } = await create()
  const work = service.read(scriptId)
  const checkpointId = brandString<CheckpointId>(uuidv7())
  const job = { ...work.source, checkpointId, state: 'failed', reason: 'budget_exceeded' } as const
  vi.spyOn(service, 'read').mockReturnValue({ ...work, characterSync: [job] })
  expect(await invoke('read', { view: 'characters', id: scriptId })).toMatchObject({ value: { sync: [{ ...job, message: '未整理。作品会话剩余预算不足，请在预算足够后重试。' }] } })
  const update = vi.spyOn(service, 'update')
  const { agent } = await ctx.agents.create({
    sessionId: writingSessionId(brandString<ScriptId>(uuidv7())), agentOptions: { provider: 'mock', model: 'recorded' },
    setup: async scoped => { await scoped.plugin(tools) },
  })
  expect(await invoke('character_retry', { scriptId, expectedRevision: work.revision, checkpointId }, agent))
    .toMatchObject({ isError: true, error: { info: { code: 'HUA_PLY_NOT_FOUND' } } })
  expect(update).not.toHaveBeenCalled()
})
