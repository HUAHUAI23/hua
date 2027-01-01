/** 只从采用稿采集人物。先识别明确的人物表，无表时再交给作品模型。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { uuidv7 } from '@hua/ids'
import type { TaskInitiator } from '@hua/contracts'
import type { Documents } from '@hua/documents'
import { applyFinding, finding, type CharacterJob, type CharacterStore, type Finding } from './characters.ts'
import { PlaybookError } from './errors.ts'
import type { CharacterField, Checkpoint } from './types.ts'

const labels = new Map<string, CharacterField>([
  ['目标', 'goal'], ['goal', 'goal'], ['性格', 'personality'], ['personality', 'personality'],
  ['关系', 'relationships'], ['relationships', 'relationships'], ['称呼', 'address'], ['address', 'address'],
])

/** @param content - 采用稿的原文。
 * @returns 只识别明确的姓名栏或「姓名：字段：值」条目。
 */
export function localFindings(content: string): Finding[] {
  const results: Finding[] = []
  let title = ''
  for (const raw of content.split(/\r?\n/u)) {
    const line = raw.replace(/^[\s#>*-]+/u, '').replaceAll('**', '').trim()
    const heading = /^(?:姓名|人物|角色|name|character)\s*[:：]\s*([^，,。；;|:：\n]{1,120})(?:[，,；;|]|$)/iu.exec(line)
    if (heading) title = heading[1]?.trim() ?? ''
    const fields = heading ? line.slice(heading[0].length).trim() : line
    if (heading && !fields) continue
    const entry = /^([^，,。；;|:：\n]{1,120})\s*[:：]\s*(?=(?:目标|性格|关系|称呼|goal|personality|relationships|address)\s*[:：])/iu.exec(fields)
    if (entry) title = entry[1]?.trim() ?? ''
    const body = fields.slice(entry?.[0].length ?? 0)
    const matches = [...body.matchAll(/(?:^|[，,。；;|]\s*|\s+)(目标|性格|关系|称呼|goal|personality|relationships|address)\s*[:：]\s*/giu)]
    if (!title || matches[0]?.index !== 0 || raw.trim().length > 500) {
      title = ''
      continue
    }
    const result = { name: title, goal: '', personality: '', relationships: '', address: '', quote: raw.trim() }
    for (const [i, match] of matches.entries()) {
      const field = labels.get(match[1]?.toLowerCase() ?? '')
      if (!field) continue
      result[field] = body.slice(match.index + match[0].length, matches[i + 1]?.index).replace(/[\s，,。；;|）)]+$/u, '')
    }
    if (result.goal || result.personality || result.relationships || result.address) results.push(result)
  }
  return results
}

function identifies(quote: string, name: string): boolean {
  // 限定为同一句证据，避免把相邻人物的叙述拼进引文。
  if (/[。！？!?\n]\s*\S|\.\s+\S/u.test(quote.trim())) return false
  // 英文名不能只命中另一个名字的一部分。中文名可与动词紧邻。
  const word = /[\p{Script=Latin}\p{N}]/u
  for (let at = quote.indexOf(name); at >= 0; at = quote.indexOf(name, at + 1)) {
    if (word.test(name.charAt(0)) && word.test(quote[at - 1] ?? '')) continue
    if (word.test(name.slice(-1)) && word.test(quote[at + name.length] ?? '')) continue
    return true
  }
  return false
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
    if (!content.includes(result.quote) || !identifies(result.quote, result.name)) {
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
 * @param origin - 本次采用或重试的发起人。
 * @param defer - 连写结束后再解析最后一份采用稿。
 */
export function collectCharacters(store: CharacterStore, cp: Checkpoint, docs: Pick<Documents, 'read'>, origin: TaskInitiator, defer: boolean): void {
  const previous = store.jobs.find(job => job.checkpointId === cp.id)
  store.jobs = store.jobs.filter(job => job.documentId !== cp.documentId && (cp.kind === 'reopen' || job.state !== 'pending'))
  if (cp.kind === 'reopen') return
  const job: CharacterJob = {
    checkpointId: cp.id, documentId: cp.documentId, version: cp.version, runId: brandString<CharacterJob['runId']>(uuidv7()),
    state: 'pending', dispatched: false, origin, ignored: previous?.ignored ?? [],
  }
  store.jobs.push(job)
  if (defer) return
  try {
    const { content } = docs.read(cp.documentId, { version: cp.version })
    const results = localFindings(content)
    if (results.length) integrate(store, job, results)
  } catch {
    // 整理失败不回滚已采用的正文，保留检查点供显式重试。
    job.state = 'failed'
    job.reason = 'invalid_result'
  }
}
