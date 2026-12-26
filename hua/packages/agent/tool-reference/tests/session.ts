/** 无密钥对话。模型只根据收到的消息决定下一次工具调用。 */
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { formatStoryboardDocument } from '@hua/chains'
import { ShotIdSchema } from '@hua/contracts'
import { z } from 'zod'

function capture(text: string, pattern: RegExp) {
  const value = pattern.exec(text)?.[1]
  if (!value) throw new Error(`未收到 ${pattern.source} 对应的结果`)
  return value
}

/** 在第二轮从作业通知继续，所有业务 ID 均取自模型收到的消息。 */
export class Chat extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private shots: { shotId: z.output<typeof ShotIdSchema>; durationSeconds: number; body: string }[] = []

  override async resolveModel(provider: string, model: string) {
    return { provider, id: model, name: model, inputModalities: ['text'] as const }
  }

  private next(messages: GenerateOptions['messages']) {
    const latest = messages.findLast(message => message.role === 'tool' || message.source?.kind === 'user' || message.source?.kind === 'tool-jobs')
    const text = latest?.content.filter(block => block.type === 'text').map(block => block.text).join('') ?? ''
    switch (this.requests.length) {
      case 1:
        if (!text.includes('照这个节奏做一条新的')) throw new Error('未收到创作请求')
        return { name: 'reference_analyze', args: { attachment: capture(text, /\(media ([^)]+)\)/u), focus: ['structure'] } }
      case 2: {
        if (latest?.role !== 'user' || latest.source?.kind !== 'tool-jobs') throw new Error('未收到作业完成通知')
        const result = messages.find(message => message.role === 'tool')
        const analysis = result?.content.find(block => block.type === 'text')?.text ?? ''
        return { name: 'reference_read', args: { referenceId: capture(analysis, /referenceId=(\S+)/u) } }
      }
      case 3: {
        const page = z.object({
          run: z.object({ state: z.literal('succeeded') }),
          brief: z.object({ focus: z.tuple([z.literal('structure')]) }),
          shots: z.array(z.object({ startMs: z.number(), endMs: z.number() })).length(3),
        }).parse(JSON.parse(text))
        this.shots = page.shots.map(({ startMs, endMs }, i) => ({
          shotId: ShotIdSchema.parse('sh_000' + String(i)), durationSeconds: (endMs - startMs) / 1000, body: '渡船离港' + String(i),
        }))
        return { name: 'canvas_read', args: {} }
      }
      case 4: {
        const { canvasId } = z.object({ canvasId: z.string() }).parse(JSON.parse(text))
        return { name: 'doc_create', args: { kind: 'storyboard', title: '雨夜渡船',
          scope: { kind: 'canvas', id: canvasId }, content: formatStoryboardDocument(this.shots) } }
      }
      case 5:
        return { name: 'compile_shots', args: {
          storyboard: { documentId: capture(text, /已创建文档 (\S+)，/u), version: 1 },
          shotIds: this.shots.map(shot => shot.shotId), assets: { includeImages: true }, video: { model: 'video', params: {} },
        } }
      default:
        return
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const call = this.next(options.messages)
    const first = this.requests.length === 1
    if (!call || first) {
      const text = first ? '我会把采样画面发给所选模型，不发送原片和音轨。' : '新分镜已放到画布。'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    }
    if (call) {
      const id = ToolCallId('assistant-' + String(this.requests.length))
      const index = first ? 1 : 0
      yield { type: 'block-start', index, blockType: 'tool-call' }
      yield { type: 'block-end', index, block: { type: 'tool-call', id, name: call.name, arguments: JSON.stringify(call.args) } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    } else {
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
}
