/** 从发起会话、其工作区或获准的作品版本读取原文，不接受模型重述的正文。 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-fs'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@hua/attachments-media'
import { MediaObjectIdSchema, ScriptIdSchema } from '@hua/contracts'
import type {} from '@hua/documents'
import type { ProjectId } from '@hua/ids'
import { runWithPlaybookToolInvocation } from '@hua/playbooks'
import { requireAgent } from './tool-utils.ts'

export function invalid(message: string): never {
  throw new ToolArgsError([message])
}

interface Source {
  kind: string
  id?: string
  messageSeq?: number
  documentId?: string
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)

async function read(ctx: Context, exec: ToolExecution, projectId: ProjectId, source: Source) {
  const owner = requireAgent(exec.agent)
  const { session } = owner
  const { signal } = exec
  const { kind, id, documentId, messageSeq } = source
  if ((kind === 'message' ? id !== undefined : !id?.trim()) || (documentId !== undefined && kind !== 'work')
    || (messageSeq !== undefined && kind !== 'message' && kind !== 'attachment')) invalid('请按来源类型提供对应的 ID 或消息序号。')
  if (kind === 'file' && id) {
    const fs = owner.ctx.get('fs')
    const cwd = ctx.canvas.workspaces?.().find(item => item.projectId === projectId)?.path
    if (!fs || !cwd) invalid('请在可读取文件的工作区中操作。')
    const root = await fs.resolve(cwd, { signal })
    const target = await fs.resolve(id, { cwd, signal })
    if (!fs.contains(root, target)) invalid('只能读取当前工作区目录内的文本文件。')
    const info = await fs.stat(target, signal)
    if (info?.type !== 'file' || !info.size) invalid('请指定非空的工作区文本文件。')
    const text = decode(await fs.readBytes(target, signal, info.size))
    return { text, key: 'file:' + fs.processPath(target) }
  }
  if (kind === 'work') {
    const scriptId = ScriptIdSchema.parse(id)
    return runWithPlaybookToolInvocation({
      owner, author: { author: 'agent', sessionId: session.id, callId: exec.rootCallId },
      scope: { kind: 'project', id: projectId }, approved: () => false,
    }, () => {
      const work = ctx.playbooks.read(scriptId)
      if (work.scope.kind !== 'project' || work.scope.id !== projectId) invalid('请选择当前工作区的作品。')
      const ref = documentId === undefined || documentId === work.source.documentId ? work.source
        : work.checkpoints.findLast(item => item.documentId === documentId)
      if (!ref) invalid('请使用该作品的原文或已采用稿件的文档 ID。')
      const { content, document } = ctx.documents.read(ref.documentId, { version: ref.version })
      if (document.scope.kind !== 'project' || document.scope.id !== projectId) invalid('请核对作品所属工作区。')
      return { text: content, key: 'work:' + scriptId + '/' + ref.documentId }
    })
  }
  const events = await session.readEvents()
  for (const event of events.toReversed()) {
    if (event.type !== 'user/message' || event.data.source.kind !== 'user' || (messageSeq !== undefined && event.seq !== messageSeq)) continue
    const blocks = event.data.content
    if (kind === 'message') {
      const texts = blocks.filter(block => block.type === 'text' && !/^Document .* \(media [^)]+\)\n/u.test(block.text))
      if (texts.length !== 1 || texts[0]?.type !== 'text') invalid('请单独粘贴一段原文，或用附件 ID 定位。')
      return { text: texts[0].text, messageSeq: event.seq }
    }
    const matches = blocks.filter(block => block.type === 'file' && (block.attachment.name === id || block.attachment.attachmentId === id))
    if (matches.length > 1) invalid('存在同名附件，请使用附件 ID。')
    const file = matches[0]
    if (file?.type === 'file') {
      const chunks: Uint8Array[] = []
      for await (const chunk of ctx.attachments.readFileStream(file.attachment, signal)) chunks.push(chunk)
      return { text: decode(Buffer.concat(chunks)), messageSeq: event.seq }
    }
    const media = MediaObjectIdSchema.safeParse(id)
    if (!media.success) continue
    for (const block of blocks) {
      if (block.type !== 'text') continue
      const header = /^Document .* \(media ([^)]+)\)\n/u.exec(block.text)
      if (header?.[1] !== media.data) continue
      const original = await ctx.get('mediaAttachments')?.readText(session.id, media.data, signal)
      const projected = block.text.slice(header[0].length)
      if (original === undefined && projected.includes('[Document text truncated at ')) invalid('旧附件不完整，请重新上传原文件。')
      return { text: original ?? projected, messageSeq: event.seq }
    }
  }
  return invalid('找不到对应的用户消息或文字附件，请核对本会话中的消息序号或附件 ID。')
}

/** 取原文并生成重复检查和分页校验使用的摘要。 */
export async function readSource(ctx: Context, exec: ToolExecution, projectId: ProjectId, source: Source) {
  try {
    const value = await read(ctx, exec, projectId, source)
    if (!value.text.trim() || value.text.includes('\0')) invalid('请提供非空的 UTF-8 文字。')
    const hash = digest(value.text)
    return { text: value.text, digest: hash, sourceKey: digest('key' in value ? value.key : hash),
      ...('messageSeq' in value && { messageSeq: value.messageSeq }) }
  } catch (error) {
    exec.signal.throwIfAborted()
    if (error instanceof ToolArgsError) throw error
    return invalid('无法读取原文，请核对当前工作区、作品或附件 ID 和 UTF-8 编码。')
  }
}
