/** 只从采用稿采集人物。没有自动花费授权时也能读取中英文人物表。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { uuidv7 } from '@hua/ids'
import type { Documents } from '@hua/documents'
import { applyFinding, finding, type CharacterJob, type CharacterStore, type Finding } from './characters.ts'
import { PlaybookError } from './errors.ts'
import type { CharacterField, Checkpoint } from './types.ts'

const labels = new Map<string, CharacterField>([
  ['目标', 'goal'], ['goal', 'goal'], ['性格', 'personality'], ['personality', 'personality'],
  ['关系', 'relationships'], ['relationships', 'relationships'], ['称呼', 'address'], ['address', 'address'],
])

function localFindings(content: string): Finding[] {
  const results: Finding[] = []
  let title = ''
  for (const raw of content.split(/\r?\n/u)) {
    const line = raw.replace(/^[\s#>*-]+/u, '').replaceAll('**', '').trim()
    const heading = /^(?:姓名|人物|角色|name|character)\s*[:：]\s*([^，,。；;|\n]{1,120})/iu.exec(line)
    if (heading?.[1]) title = heading[1].trim()
    const matches = [...line.matchAll(/(目标|性格|关系|称呼|goal|personality|relationships|address)\s*[:：]\s*/giu)]
    const first = matches[0]
    if (!first) {
      if (!heading) title = ''
      continue
    }
    const prefix = line.slice(0, first.index).replace(/[\s:：，,。；;|（(-]+$/u, '')
    if (!heading && prefix) title = prefix
    if (!title || title.length > 120 || line.length > 500) continue
    const result = { name: title, goal: '', personality: '', relationships: '', address: '', quote: raw.trim().slice(0, 500) }
    for (const [i, match] of matches.entries()) {
      const field = labels.get(match[1]?.toLowerCase() ?? '')
      if (!field) continue
      result[field] = line.slice(match.index + match[0].length, matches[i + 1]?.index).replace(/[\s，,。；;|）)]+$/u, '')
    }
    if (result.goal || result.personality || result.relationships || result.address) results.push(result)
  }
  return results
}

/** @param reply - 每行一个 Markdown 列表项，载荷是具有原文证据的人物。
 * @param content - 指定版本原文。整批核对后才允许写入。
 * @returns 通过校验的候选。
 */
export function modelFindings(reply: string, content: string): Finding[] {
  if (reply.trim() === 'NONE') return []
  const lines = reply.trim().split(/\r?\n/u).filter(line => line.trim())
  if (!lines.length || lines.length > 100) throw new PlaybookError('HUA_PLY_CHAIN_FAILED')
  return lines.map(line => {
    const result = finding.parse(JSON.parse(line.replace(/^\s*[-*]\s+/u, '')))
    if (!content.includes(result.quote) || !content.includes(result.name) || !result.quote.trim()) {
      throw new PlaybookError('HUA_PLY_CHAIN_FAILED')
    }
    return result
  })
}

/** @param store - 当前作品人物。
 * @param job - 尚未取代的检查点任务。
 * @param results - 整批通过校验的候选。
 */
export function integrate(store: CharacterStore, job: CharacterJob, results: Finding[]): void {
  if (!results.length) {
    store.jobs = store.jobs.filter(item => item !== job)
    return
  }
  const cards = structuredClone(store.cards)
  const { documentId, version } = job
  for (const result of results) applyFinding(cards, result, { documentId, version, quote: result.quote }, job.ignored)
  store.cards = cards
  store.jobs = store.jobs.filter(item => item !== job)
}

/** @param store - 与检查点一并提交的作品状态。
 * @param cp - 已确认的确切版本。
 * @param docs - 作品文档服务。
 * @param useModel - 只在写作会话允许自动花费时登记模型任务。
 */
export function collectCharacters(store: CharacterStore, cp: Checkpoint, docs: Pick<Documents, 'read'>, useModel: () => boolean): void {
  store.jobs = store.jobs.filter(job => job.documentId !== cp.documentId)
  if (cp.kind === 'reopen') return
  const job: CharacterJob = {
    checkpointId: cp.id, documentId: cp.documentId, version: cp.version, runId: brandString<CharacterJob['runId']>(uuidv7()), state: 'pending', model: false, ignored: [],
  }
  store.jobs.push(job)
  try {
    job.model = useModel()
    if (job.model) return
    const { content } = docs.read(cp.documentId, { version: cp.version })
    integrate(store, job, localFindings(content))
  } catch {
    // 整理失败不回滚已采用的正文，保留检查点供显式重试。
    job.state = 'failed'
  }
}
