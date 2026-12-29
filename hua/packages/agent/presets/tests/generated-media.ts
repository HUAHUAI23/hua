/** 模拟任务结算前，按真实生成流程先将输出写入 Host 媒体库。 */
import { ReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'

const frame = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4scMCAARkAdlGlfGWAAAAAElFTkSuQmCC', 'base64')
const clip = Buffer.from('0000ftypmp42generated')

/**
 * @param ctx - 已加载媒体库的测试 Host，视频用例需提供模拟的 ffmpeg 探测结果。
 * @param kind - 任务输出类型。
 * @returns 可用于任务结算事件的主输出。
 */
export async function generatedOutput(ctx: Context, kind: 'image' | 'video') {
  const bytes = kind === 'image' ? frame : clip
  const { id } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  return { ordinal: 0, mediaId: id, role: 'output', slot: 'main' } as const
}
