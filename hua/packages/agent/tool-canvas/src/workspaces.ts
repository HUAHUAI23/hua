/** 换片子时查看、沿用或新建工作区。目录登记与会话由底座负责。 */
import { mkdir } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-api-workspace-controller'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type {} from '@deepseek-ai/dsh-subagent'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-workspace'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type { CanvasWorkspace } from '@hua/canvas'
import type {} from '@hua/documents'
import { runWithPlaybookToolInvocation } from '@hua/playbooks'
import { CanvasToolError, requireAgent } from './tool-utils.ts'
import { writtenDirectory } from './written-directory.ts'

/** 每类内容最多列出的条数，足够判断是不是同一部片子。 */
const LISTED = 20
const text = { type: 'string', required: true } as const
const names = { type: 'array', required: true, items: { type: 'string' } } as const

function workspaceOf(ctx: Context, { session }: Agent): CanvasWorkspace | undefined {
  const items = ctx.canvas.workspaces?.() ?? []
  const projectId = items.length && ctx.canvas.projectForSession?.(session.id, session.header.cwd)
  return items.find(item => item.projectId === projectId)
}

function requireWorkspace(ctx: Context, agent: Agent): CanvasWorkspace {
  const workspace = workspaceOf(ctx, agent)
  if (workspace) return workspace
  throw new CanvasToolError('HUA_WORKSPACE_REQUIRED', '当前对话不在工作区内。请用户先打开工作区内的对话。')
}

/** 先去掉空画布再计数，最近新建的空画布不会挡住更早的内容。 */
function filledCanvases(ctx: Context, projectId: CanvasWorkspace['projectId']): string[] {
  const titles: string[] = []
  for (const { id, title } of ctx.canvas.list({ projectId })) {
    if (titles.length === LISTED) break
    if (ctx.canvas.read(id).nodes.length > 0) titles.push(title)
  }
  return titles
}

function content(ctx: Context, owner: Agent, callId: ToolExecution['callId'], { projectId }: CanvasWorkspace) {
  const scope = { kind: 'project', id: projectId } as const
  return {
    works: runWithPlaybookToolInvocation({ author: { author: 'agent', sessionId: owner.session.id, callId }, scope, owner, approved: () => false },
      () => ctx.get('playbooks')?.list(scope, { limit: LISTED }).items.map(item => item.title) ?? []),
    documents: ctx.get('documents')?.list(scope).slice(0, LISTED).map(item => item.title) ?? [],
    canvases: filledCanvases(ctx, projectId),
    assets: ctx.storyAssets.list(scope).slice(0, LISTED).map(item => item.name),
  }
}

async function userMessages({ session }: Agent): Promise<readonly UserMessage[]> {
  return (await session.readEvents())
    .flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user' ? [event.data] : [])
}

const compact = (value: string): string => value.replace(/\s+/gu, '')

/** 正文和附件由程序逐字转交，模型只指出是哪一条。 */
function findMessage(messages: readonly UserMessage[], opening: string): UserMessage {
  const key = compact(opening)
  const found = key ? messages.findLast(({ content }) => compact(extractTextContent(content)).startsWith(key)
    || content.some(block => block.type === 'file' && compact(block.attachment.name) === key)) : undefined
  if (found) return found
  throw new ToolArgsError([`没有找到以「${opening}」开头的用户消息。请照抄那条消息开头的文字，或填写附件文件名。`])
}

const DIRECTORY_REJECTED = {
  relative: '请让用户提供完整的目录路径。',
  root: '不能把根目录作为工作区。请用户换一个目录。',
  unwritten: 'directory 只能填写用户在对话中给出的完整目录，不能是上级目录或路径的一部分。用户没有指定时请省略。如果路径中有空格，或前后紧跟其他文字，请用户给完整路径加上引号重新发送。',
} as const

/** 只接受用户写出的完整目录，避免助手自行扩大可写范围。 */
function namedDirectory(messages: readonly UserMessage[], directory: string): string {
  const result = writtenDirectory(messages.map(({ content }) => extractTextContent(content)), directory)
  if ('rejected' in result) throw new ToolArgsError([DIRECTORY_REJECTED[result.rejected]])
  return result.path
}

async function openConversation(ctx: Context, workspace: { readonly id: NonNullable<CanvasWorkspace['workspaceId']>; readonly title: string }, from: Agent, messages: readonly UserMessage[]) {
  const { sessionId } = await ctx.sessionController.create({ workspaceId: workspace.id })
  const target = await ctx.sessionController.resolveAgent(sessionId)
  if ('error' in target) throw target.error
  await ctx.sessionController.rename({ sessionId, title: workspace.title })
  target.agent.steer(createUserMessage({
    source: { kind: 'agent-message', form: 'relay', senderSessionId: from.id },
    content: [
      { type: 'text', text: '用户同意在这个新工作区制作这部片子。以下是用户在原对话中的消息，由程序逐字转交，请从这里继续：\n\n' },
      ...messages.flatMap(({ content }) => content),
    ],
  }))
  return sessionId
}

/** @param ctx - 同时提供工作区登记与会话服务的 Host。 */
export function workspaceTools(ctx: Context) {
  return [
    defineHuaTool({
      name: 'read_workspace',
      description: '查看本工作区已有的作品、文档、画布和资产名称，以及其他工作区的 ID 和名称。开始一部片子前用它判断是否换了片子。keepHere 为 true 表示用户已同意都放在这里，不再询问。',
      hua: { sideEffect: 'read', kind: 'instant', produces: ['workspace'] },
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {
          title: text, empty: { type: 'boolean', required: true }, keepHere: { type: 'boolean', required: true },
          works: names, documents: names, canvases: names, assets: names,
          others: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { workspaceId: text, title: text } } },
        } },
        render: (_args, value) => huaToolText(JSON.stringify(value)),
      },
      execute(_args, exec) {
        const agent = requireAgent(exec.agent)
        const workspace = requireWorkspace(ctx, agent)
        const listed = content(ctx, agent, exec.callId, workspace)
        return Promise.resolve({
          title: workspace.title, empty: Object.values(listed).every(items => items.length === 0),
          keepHere: workspace.keepHere === true, ...listed,
          others: (ctx.canvas.workspaces?.() ?? []).filter(item => item.projectId !== workspace.projectId)
            .map(({ projectId, title }) => ({ workspaceId: projectId, title })),
        })
      },
    }),
    defineHuaTool({
      name: 'keep_in_workspace',
      description: '用户说新片子就在本工作区做时调用，记住这个选择。以后在本工作区换片子不再询问。',
      hua: { sideEffect: 'draft', kind: 'instant', produces: ['workspace'] },
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { title: text } },
        render: (_args, value) => huaToolText(`已记住，工作区「${value.title}」换片子时不再询问。`),
      },
      execute(_args, exec) {
        const { projectId, title } = requireWorkspace(ctx, requireAgent(exec.agent))
        ctx.canvas.keepWorkspace?.(projectId)
        return Promise.resolve({ title })
      },
    }),
    defineHuaTool({
      name: 'create_workspace',
      description: '用户同意后新建工作区，并在其中开一个新对话继续。用户给出的剧本和附件由程序原样转交，不要复述正文。',
      hua: { sideEffect: 'draft', kind: 'instant', produces: ['workspace'] },
      parameters: {
        title: { ...text, description: '工作区名称，一般用片名。' },
        messages: {
          type: 'array', items: { type: 'string' },
          description: '要转交的用户消息，每项照抄该消息开头约 20 个字，只有附件时填文件名。省略时只新建工作区，不开对话。',
        },
        directory: { type: 'string', description: '用户写出的完整目录，照抄原文，不要改成上级目录。用户没有指定时省略，自动放在默认位置。' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {
          title: text, path: text, sessionId: { type: 'string' }, summary: text,
        } },
        render: (_args, value) => huaToolText(value.summary),
      },
      async execute(args, exec) {
        const agent = requireAgent(exec.agent)
        const title = args.title.replace(/\s+/gu, ' ').trim()
        if (!title || title.length > 80) throw new ToolArgsError(['工作区名称须为 1 至 80 个字符。'])
        const said = await userMessages(agent)
        const relayed = [...new Set((args.messages ?? []).map(opening => findMessage(said, opening)))]
          .toSorted((a, b) => said.indexOf(a) - said.indexOf(b))
        const chosen = args.directory === undefined ? undefined : namedDirectory(said, args.directory)
        if (ctx.workspaceRegistry.list().some(item => item.title === title)) {
          throw new CanvasToolError('HUA_WORKSPACE_EXISTS', `已有名为「${title}」的工作区。请用户打开它继续，或换一个名称。`)
        }
        let path: string
        let workspace: Awaited<ReturnType<typeof ctx.workspaceRegistry.create>>
        try {
          if (chosen) await mkdir(chosen, { recursive: true })
          path = chosen ?? await ctx.workspaceController.createDirectory(title, exec.signal)
          const existing = await ctx.workspaceRegistry.resolveByPath(path)
          if (existing) throw new CanvasToolError('HUA_WORKSPACE_EXISTS', `这个目录已经是工作区「${existing.title}」。请用户打开它继续，或换一个目录。`)
          workspace = await ctx.workspaceRegistry.create(path, title)
        } catch (error) {
          if (error instanceof CanvasToolError || exec.signal.aborted) throw error
          throw new CanvasToolError('HUA_WORKSPACE_CREATE_FAILED', '没能新建工作区。请用户检查目录是否存在且可写，或换一个目录。', { cause: error })
        }
        const created = { title, path: workspace.path }
        if (!relayed.length) return { ...created, summary: `已新建工作区「${title}」，位置 ${workspace.path}。请用户在左侧打开它。` }
        try {
          const sessionId = await openConversation(ctx, workspace, agent, relayed)
          return { ...created, sessionId, summary: `已新建工作区「${title}」，位置 ${workspace.path}。原文已转交给其中的新对话，由它继续制作。请用户在左侧打开它，本对话不再制作这部片子。` }
        } catch (error) {
          ctx.logger('hua-workspace').warn('无法在新工作区开始对话', { error })
          return { ...created, summary: `工作区「${title}」已建好，位置 ${workspace.path}，但没能自动开始对话。请用户在左侧打开它，重新发送剧本。不要再次新建。` }
        }
      },
    }),
  ]
}
