/** 提问只收集本次缺图的处理方式，生成另走原有花费策略。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-questions'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { visualInputs } from './visual-inputs.ts'

const labels = { upload: '自己上传', generate: '让 AI 补图', ignore: '仅本次忽略并继续' }
const schema = 'hua.visual-inputs.v1'
const text = { type: 'string', required: true } as const
const ids = { type: 'array', items: { type: 'string' } } as const

// 只从当前用户消息之后的成功回执恢复按钮决定，文字回答由助手结合上下文澄清。
async function decisions(agent: Agent) {
  const { session } = agent
  const ignored = new Set<string>()
  const events = await session.readEvents(session.inheritedEventCount)
  for (const event of events.toReversed()) {
    if (event.type === 'user/message' && event.data.source.kind === 'user') return { ignored, seq: event.seq }
    if (event.type !== 'tool/result' || event.data.message.isError) continue
    const { meta } = event.data
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || meta.schema !== schema || !Array.isArray(meta.ignored)) continue
    for (const key of meta.ignored) if (typeof key === 'string') ignored.add(key)
  }
  return { ignored, seq: undefined }
}

type Input = ReturnType<typeof visualInputs>['inputs'][number]

function describe(input: Input) {
  const shots = input.affected.map(item => item.label + ' ' + item.id).join('、')
  const status = [
    input.missing ? '缺参考图' : input.images.map(image => (image.isPrimary ? '主图 ' : '') + image.ref).join('、'),
    ...input.tasks.map(task => task.reason + ' ' + task.taskId),
    ...input.candidates.map(ref => '待选 ' + ref),
  ].join('，')
  return `${input.label}（${input.ref}）${status}，影响${shots}`
}

function review({ target, inputs }: ReturnType<typeof visualInputs>, ignored: ReadonlySet<string>) {
  const related = inputs.filter(item => item.affected.length)
  const gaps = related.filter(item => item.missing && !item.tasks.length && !ignored.has(item.revision))
  const report = related.map(item => describe(item) + (ignored.has(item.revision) ? '（仅本次已忽略）' : '')).join('\n')
  return {
    gaps,
    result: {
      target, inputs, summary: report || '所选镜头未引用资产造型。',
      missing: gaps.map(item => item.ref), ignored: [] as string[],
    },
  }
}

/** 生成视频或分镜图之前核对指定镜头。 */
export function visualTool(ctx: Context) {
  return defineHuaTool({
    name: 'check_visual_inputs',
    description: '生成视频或分镜图前核对造型、缺图和任务，分镜及其编译节点（createdBy=plan）须传原分镜 documentId 和本次 shotIds，独立画布节点才传 nodeIds。只为影响本次且用户尚未决定的缺图传 askRefs，用现有提问卡询问。只读免费，不授权生成。',
    hua: { sideEffect: 'read', kind: 'instant', requires: ['story-assets', 'canvas'] },
    parameters: {
      stage: { ...text, enum: ['storyboard', 'video'], description: '分镜图用 storyboard，视频用 video。' },
      documentId: { type: 'string' }, shotIds: ids, nodeIds: ids,
      askRefs: { ...ids, description: '本次要询问的造型 ref 列表。省略只核对。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        target: text, summary: text, inputs: { type: 'array', items: { type: 'json' }, required: true },
        missing: { ...ids, required: true }, ignored: { ...ids, required: true },
        choice: { type: 'string' }, refs: ids, custom: { type: 'string' },
      } },
      render: (_args, value) => huaToolText(value.summary),
      presentationMeta: (_args, value) => ({ schema, target: value.target, ignored: value.ignored, inputs: value.inputs }),
    },
    async execute(args, exec) {
      const { agent, signal } = exec
      if (!agent) throw new ToolArgsError(['请在对话中核对参考图。'])
      const read = () => {
        const canvasId = ctx.canvasSelection.current(ctx.canvas, agent.session)
        const projectId = ctx.canvas.projectForSession?.(agent.session.id, agent.session.header.cwd)
          ?? (canvasId && ctx.canvas.get(canvasId).projectId)
        if (projectId) return visualInputs(ctx, { kind: 'project', id: projectId }, canvasId, args)
        if (canvasId) return visualInputs(ctx, { kind: 'canvas', id: canvasId }, canvasId, args)
        throw new ToolArgsError(['请先选定分镜所在的工作区或画布。'])
      }
      const previous = await decisions(agent)
      const initial = review(read(), previous.ignored)
      const { target, inputs, summary: report } = initial.result
      const selected = initial.gaps.filter(item => args.askRefs?.includes(item.ref))
      if (args.askRefs && (!args.askRefs.length || args.askRefs.some(ref => !inputs.some(item => item.ref === ref)))) {
        throw new ToolArgsError(['请传核对结果中需要询问的造型 ref。'])
      }
      if (!selected.length) return initial.result
      const service = ctx.get('userQuestions')
      if (!service) throw new ToolArgsError(['当前无法显示提问卡，请先在对话中确认缺图的处理方式。'])
      const stage = args.stage === 'video' ? '视频' : '分镜图'
      const { answers } = await service.ask({ agent, signal, questions: [{
        id: target, header: '参考图', detail: report.split('\n').map(line => '- ' + line).join('\n'),
        question: `${selected.map(item => item.label + '（' + item.affected.map(shot => shot.label).join('、') + '）').join('、')}缺少参考图，外观可能不一致。这次生成${stage}时怎么处理？`,
        options: Object.values(labels).map(label => ({ label })),
      }] })
      signal.throwIfAborted()
      const current = await decisions(agent)
      const { gaps, result } = review(read(), current.ignored)
      if (current.seq !== previous.seq || selected.some(item => !gaps.some(row => row.revision === item.revision))) {
        throw new ToolArgsError(['生成目标、图片或任务已变化，请重新核对参考图。'])
      }
      const answer = answers.find(item => item.id === target)
      const choice = answer && !answer.custom && answer.selected.length === 1
        ? Object.entries(labels).find(([, label]) => label === answer.selected[0])?.[0] : undefined
      const refs = selected.map(item => item.ref)
      const reply = choice ? answer?.selected[0] : answer?.custom
      if (!reply) throw new ToolArgsError(['尚未确定补图方式，请先与用户确认。'])
      if (choice === 'ignore') {
        result.ignored = selected.map(item => item.revision)
        result.missing = result.missing.filter(ref => !refs.includes(ref))
      }
      return { ...result, choice: choice ?? 'custom', refs, ...(answer?.custom && { custom: answer.custom }),
        summary: `${result.summary}\n用户对本次${stage}的 ${refs.join('、')} 选择：${reply}。仅适用于上述造型和本次目标。` }
    },
  })
}
