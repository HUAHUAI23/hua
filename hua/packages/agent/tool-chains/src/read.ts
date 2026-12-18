/** 链结果摘要、长正文与逐镜/观察报告分页以及应用回执整理。 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ApplyReceipt, ChainCandidate, ChainOutcome, ChainRun } from '@hua/chains'
import { isPlanItemBlocked } from '@hua/contracts'
import { assertNever } from './errors.ts'

/** 正文分页默认与最大 UTF-16 单元数。 */
export const DEFAULT_TEXT_LIMIT = 1024
export const MAX_TEXT_LIMIT = 4096

/** 列表与报告分页默认与最大条数。 */
export const DEFAULT_ITEM_LIMIT = 5
export const MAX_ITEM_LIMIT = 20

const MAX_PREVIEW_CHARS = 120
const MAX_SUMMARY_KEYS = 8

/** `chain_read` 的分页与定位选项。 */
export interface ChainReadOptions {
  readonly view?: 'summary' | 'detail'
  readonly itemKey?: string
  readonly offset?: number
  readonly limit?: number
}

/** 面向模型和卡片的紧凑回执摘要。 */
export interface ReceiptSummary {
  kind: ApplyReceipt['kind']
  targetId: string
  detail: string
}

/** 计划插入后保留的跳过节点与孤儿节点信息。 */
export interface PlanSkippedSummary {
  skippedNodes: {
    shotId: string
    key: string
    nodeId: string
    action: 'updated' | 'skipped'
    skipReason: 'unchanged' | 'prompt_edited'
    staleOutput: boolean
  }[]
  orphanNodeIds: string[]
}

/** `chain_read` 的卡片与回放元数据。 */
export interface ChainReadMeta {
  schema: 'hua.chain.read.v1'
  version: 1
  runId: string
  chain: ChainRun['chain']
  status: ChainRun['status']
  stage: ChainRun['stage']
  attempt: number
  progress: { completed: number; total: number }
  application: ChainRun['application']
  usage?: { currency: string; amount: number }
  errorCode?: string
  diagnosticCount: number
  blockedShotIds: string[]
  receiptCount: number
}

/** `chain_read` 的分页载荷。 */
export interface ChainReadPage {
  kind: 'text' | 'items' | 'style' | 'diagnostics'
  itemKey?: string
  offset: number
  total: number
  nextOffset?: number
  content?: string
  items?: Record<string, JsonValue>[]
  profile?: Record<string, JsonValue>
}

/** `chain_read` 整理后的结构化返回与展示文案。 */
export interface ChainReadView {
  runId: string
  chain: ChainRun['chain']
  status: ChainRun['status']
  stage: ChainRun['stage']
  attempt: number
  seq: number
  progress: { completed: number; total: number }
  application: ChainRun['application']
  mode: 'summary' | 'detail'
  usage?: { currency: string; amount: number; metrics: Record<string, JsonValue> }
  errorCode?: string
  diagnostics: { code: string; message: string; shotId?: string }[]
  receipts: ReceiptSummary[]
  summaryText: string
  page?: ChainReadPage
  meta: ChainReadMeta
}

function invalidArgs(message: string): never {
  throw new HarnessError(message, 'HUA_CHAIN_INVALID_INPUT')
}

function toJsonObject(value: object): Record<string, JsonValue> {
  const cloned = JSON.parse(JSON.stringify(value)) as JsonValue
  if (cloned === null || typeof cloned !== 'object' || Array.isArray(cloned)) {
    throw new HarnessError('结果对象无法序列化为 JSON。', 'HUA_CHAIN_OUTCOME_UNKNOWN')
  }
  return cloned
}

function truncate(text: string, limit = MAX_PREVIEW_CHARS): string {
  const normalized = text.replaceAll(/\s+/gu, ' ').trim()
  const chars = Array.from(normalized)
  return chars.length <= limit ? chars.join('') : `${chars.slice(0, limit - 1).join('')}…`
}

function validatePage(offset: number | undefined, limit: number | undefined, defaultLimit: number, maxLimit: number, total: number) {
  const start = offset ?? 0
  const size = limit ?? defaultLimit
  if (!Number.isSafeInteger(start) || start < 0) {
    invalidArgs('offset 必须是非负整数。')
  }
  if (!Number.isSafeInteger(size) || size < 1 || size > maxLimit) {
    invalidArgs(`limit 必须是 1 到 ${maxLimit} 之间的整数。`)
  }
  if (total === 0 ? start > 0 : start >= total) {
    invalidArgs(`offset 超出范围（总计 ${total}）。`)
  }
  return { start, size }
}

function sliceText(content: string, offset: number | undefined, limit: number | undefined) {
  const { start, size } = validatePage(offset, limit, DEFAULT_TEXT_LIMIT, MAX_TEXT_LIMIT, content.length)
  let end = Math.min(start + size, content.length)
  if (end < content.length && /[\uD800-\uDBFF]/u.test(content.charAt(end - 1))) {
    if (--end === start) invalidArgs('当前字符需要两个 UTF-16 单元，请增大 limit。')
  }
  return {
    offset: start,
    total: content.length,
    content: content.slice(start, end),
    ...(end < content.length ? { nextOffset: end } : {}),
  }
}

function sliceItems<T>(items: readonly T[], offset: number | undefined, limit: number | undefined) {
  const { start, size } = validatePage(offset, limit, DEFAULT_ITEM_LIMIT, MAX_ITEM_LIMIT, items.length)
  const end = Math.min(start + size, items.length)
  return {
    offset: start,
    total: items.length,
    items: items.slice(start, end),
    ...(end < items.length ? { nextOffset: end } : {}),
  }
}

function rejectPaginationForSingleItem(options: ChainReadOptions): void {
  if (options.offset !== undefined || options.limit !== undefined) {
    invalidArgs('按具体 itemKey 读取单个条目时无需传 offset 或 limit。')
  }
}

/**
 * 将单条应用回执整理为紧凑摘要。
 * @param receipt - 已提交的应用回执。
 * @returns 可序列化回执摘要。
 */
export function summarizeReceipt(receipt: ApplyReceipt): ReceiptSummary {
  switch (receipt.kind) {
    case 'document':
      return { kind: 'document', targetId: receipt.documentId, detail: `文档 ${receipt.documentId} v${receipt.version}` }
    case 'style':
      return { kind: 'style', targetId: receipt.id, detail: `风格 ${receipt.id} r${receipt.rev}` }
    case 'asset':
      return { kind: 'asset', targetId: receipt.assetId, detail: `${receipt.itemId}→${receipt.refKey}` }
    case 'plan': {
      const skipped = extractPlanSkipped(receipt)
      return {
        kind: 'plan',
        targetId: receipt.result.canvasId,
        detail: `画布 ${receipt.result.canvasId} seq ${receipt.result.seq}（${receipt.result.items.length} 镜，跳过 ${skipped.skippedNodes.length}，孤儿 ${skipped.orphanNodeIds.length}）`,
      }
    }
    default:
      return assertNever(receipt)
  }
}

/**
 * 将应用回执规范化为可序列化的纯 JSON 对象，移除值为 undefined 的可选键。
 * @param receipt - 应用回执。
 * @returns 可用于工具输出与 presentationMeta 的纯 JSON 对象。
 */
export function receiptToJson(receipt: ApplyReceipt): Record<string, JsonValue> {
  return toJsonObject(receipt)
}

/**
 * 从计划插入回执中提取跳过节点与孤儿节点列表。
 * @param receipt - 计划插入回执。
 * @returns 跳过节点与孤儿节点摘要。
 */
export function extractPlanSkipped(receipt: Extract<ApplyReceipt, { readonly kind: 'plan' }>): PlanSkippedSummary {
  const skippedNodes: PlanSkippedSummary['skippedNodes'] = []
  for (const item of receipt.result.items) {
    for (const node of item.nodes) {
      if (node.action !== 'created' && node.skipReason !== undefined) {
        skippedNodes.push({
          shotId: item.identity.shotId,
          key: node.key,
          nodeId: node.nodeId,
          action: node.action,
          skipReason: node.skipReason,
          staleOutput: node.staleOutput,
        })
      }
    }
  }
  return { skippedNodes, orphanNodeIds: [...receipt.result.orphanNodeIds] }
}

function blockedShotsOf(candidate: ChainCandidate | undefined): string[] {
  if (candidate?.chain !== 'shots_compile') return []
  return candidate.graph.items.filter(isPlanItemBlocked).map(item => item.identity.shotId)
}

function candidateSummaryLine(candidate: ChainCandidate, receipts: readonly ApplyReceipt[]): string {
  switch (candidate.chain) {
    case 'screenplay': {
      const basis = candidate.basisRefs.map(ref => `${ref.documentId}@v${ref.version}`).join(',')
      return `剧本候选 ${candidate.content.length} 字符${basis ? `，依据 ${basis}` : ''}，摘要「${truncate(candidate.content, 60)}」，用 itemKey="content" 分页读取。`
    }
    case 'style': {
      const notes = candidate.profile.referenceNotes?.length ?? 0
      return `风格候选「${truncate(candidate.profile.summary, 60)}」（含画面与视频提示，参考说明 ${notes} 条），用 itemKey="profile" 查看详情。`
    }
    case 'assets_extract': {
      const keys = candidate.items.slice(0, MAX_SUMMARY_KEYS).map(item => item.itemId).join(', ')
      const more = candidate.items.length > MAX_SUMMARY_KEYS ? ` 等共 ${candidate.items.length} 项` : ''
      return `资产候选 ${candidate.items.length} 项（已应用 ${receipts.length}）：${keys || '无'}${more}；用 offset/limit 或 itemKey 分页读取。`
    }
    case 'storyboard': {
      const ids = candidate.shots.slice(0, MAX_SUMMARY_KEYS).map(shot => shot.shotId).join(', ')
      const more = candidate.shots.length > MAX_SUMMARY_KEYS ? ` 等共 ${candidate.shots.length} 镜` : ''
      return `分镜候选 ${candidate.shots.length} 镜（${candidate.content.length} 字符）：${ids || '无'}${more}；用 offset/limit、itemKey=镜号 或 itemKey="content" 分页读取。`
    }
    case 'shots_compile': {
      const blocked = blockedShotsOf(candidate)
      const total = candidate.graph.items.length
      const ready = total - blocked.length
      const blockedText = blocked.length
        ? `阻塞 ${blocked.length}（${blocked.slice(0, MAX_SUMMARY_KEYS).join(', ')}${blocked.length > MAX_SUMMARY_KEYS ? '…' : ''}），暂不可插入`
        : '全部可插入'
      return `编译计划 ${total} 镜（就绪 ${ready}，${blockedText}）；用 offset/limit 或 itemKey=镜号 查看逐镜报告。`
    }
    case 'review': {
      const deviations = candidate.shots.reduce((sum, shot) => sum + shot.deviations.length, 0)
      const unknowns = candidate.shots.reduce((sum, shot) => sum + shot.unknowns.length, 0)
      const ids = candidate.shots.slice(0, MAX_SUMMARY_KEYS).map(shot => shot.shotId).join(', ')
      return `审阅报告 ${candidate.shots.length} 镜（偏差 ${deviations}，未知 ${unknowns}）：${ids || '无'}${candidate.shots.length > MAX_SUMMARY_KEYS ? '…' : ''}；用 offset/limit 或 itemKey=镜号 分页读取。`
    }
    case 'watch': {
      const diffs = candidate.observations.reduce((sum, item) => sum + item.differences.length, 0)
      const unknowns = candidate.observations.reduce((sum, item) => sum + item.unknowns.length, 0)
      return `看片报告 ${candidate.observations.length} 段（差异 ${diffs}，未知 ${unknowns}）；用 offset/limit 或 itemKey=段号（0 起）分页读取。`
    }
    default:
      return assertNever(candidate)
  }
}

function readCandidatePage(candidate: ChainCandidate, receipts: readonly ApplyReceipt[], options: ChainReadOptions): ChainReadPage {
  const { itemKey, offset, limit } = options
  switch (candidate.chain) {
    case 'screenplay': {
      if (itemKey !== undefined && itemKey !== 'content') {
        invalidArgs('screenplay 仅支持省略 itemKey 或传 itemKey="content"。')
      }
      return { kind: 'text', itemKey: 'content', ...sliceText(candidate.content, offset, limit) }
    }
    case 'style': {
      if (itemKey !== undefined && itemKey !== 'profile') {
        invalidArgs('style 仅支持省略 itemKey 或传 itemKey="profile"。')
      }
      rejectPaginationForSingleItem(options)
      return { kind: 'style', itemKey: 'profile', offset: 0, total: 1, profile: toJsonObject(candidate.profile) }
    }
    case 'assets_extract': {
      if (itemKey !== undefined) {
        rejectPaginationForSingleItem(options)
        const item = candidate.items.find(entry => entry.itemId === itemKey)
        if (!item) invalidArgs(`未找到资产候选项 ${itemKey}。`)
        const receipt = receipts.find(entry => entry.kind === 'asset' && entry.itemId === item.itemId)
        return {
          kind: 'items',
          itemKey,
          offset: 0,
          total: 1,
          items: [toJsonObject({ ...item, ...(receipt ? { receipt: summarizeReceipt(receipt) } : {}) })],
        }
      }
      const paged = sliceItems(candidate.items, offset, limit)
      return {
        kind: 'items',
        offset: paged.offset,
        total: paged.total,
        ...(paged.nextOffset !== undefined ? { nextOffset: paged.nextOffset } : {}),
        items: paged.items.map(item => {
          const receipt = receipts.find(entry => entry.kind === 'asset' && entry.itemId === item.itemId)
          return toJsonObject({ ...item, ...(receipt ? { receipt: summarizeReceipt(receipt) } : {}) })
        }),
      }
    }
    case 'storyboard': {
      if (itemKey === 'content') {
        return { kind: 'text', itemKey: 'content', ...sliceText(candidate.content, offset, limit) }
      }
      if (itemKey !== undefined) {
        rejectPaginationForSingleItem(options)
        const shot = candidate.shots.find(entry => entry.shotId === itemKey)
        if (!shot) invalidArgs(`未找到分镜镜头 ${itemKey}。`)
        return { kind: 'items', itemKey, offset: 0, total: 1, items: [toJsonObject(shot)] }
      }
      const paged = sliceItems(candidate.shots, offset, limit)
      return {
        kind: 'items',
        offset: paged.offset,
        total: paged.total,
        ...(paged.nextOffset !== undefined ? { nextOffset: paged.nextOffset } : {}),
        items: paged.items.map(shot => toJsonObject(shot)),
      }
    }
    case 'shots_compile': {
      const toView = (item: (typeof candidate.graph.items)[number]) => toJsonObject({
        shotId: item.identity.shotId,
        documentId: item.identity.documentId,
        inputFingerprint: item.inputFingerprint,
        blocked: isPlanItemBlocked(item),
        nodeCount: item.nodes.length,
        edgeCount: item.edges.length,
        ...(item.group ? { group: item.group } : {}),
        report: item.report,
      })
      if (itemKey !== undefined) {
        rejectPaginationForSingleItem(options)
        const found = candidate.graph.items.find(entry => entry.identity.shotId === itemKey)
        if (!found) invalidArgs(`未找到编译镜头 ${itemKey}。`)
        return { kind: 'items', itemKey, offset: 0, total: 1, items: [toView(found)] }
      }
      const paged = sliceItems(candidate.graph.items, offset, limit)
      return {
        kind: 'items',
        offset: paged.offset,
        total: paged.total,
        ...(paged.nextOffset !== undefined ? { nextOffset: paged.nextOffset } : {}),
        items: paged.items.map(toView),
      }
    }
    case 'review': {
      if (itemKey !== undefined) {
        rejectPaginationForSingleItem(options)
        const found = candidate.shots.find(entry => entry.shotId === itemKey)
        if (!found) invalidArgs(`未找到审阅镜头 ${itemKey}。`)
        return { kind: 'items', itemKey, offset: 0, total: 1, items: [toJsonObject(found)] }
      }
      const paged = sliceItems(candidate.shots, offset, limit)
      return {
        kind: 'items',
        offset: paged.offset,
        total: paged.total,
        ...(paged.nextOffset !== undefined ? { nextOffset: paged.nextOffset } : {}),
        items: paged.items.map(item => toJsonObject(item)),
      }
    }
    case 'watch': {
      if (itemKey !== undefined) {
        rejectPaginationForSingleItem(options)
        if (!/^(?:0|[1-9]\d*)$/u.test(itemKey)) invalidArgs('watch 的 itemKey 必须是从 0 开始的区间序号。')
        const index = Number(itemKey)
        const found = candidate.observations[index]
        if (!found) invalidArgs(`未找到看片区间 ${itemKey}。`)
        return { kind: 'items', itemKey, offset: index, total: candidate.observations.length, items: [toJsonObject(found)] }
      }
      const paged = sliceItems(candidate.observations, offset, limit)
      return {
        kind: 'items',
        offset: paged.offset,
        total: paged.total,
        ...(paged.nextOffset !== undefined ? { nextOffset: paged.nextOffset } : {}),
        items: paged.items.map(item => toJsonObject(item)),
      }
    }
    default:
      return assertNever(candidate)
  }
}

/**
 * 将链运行与终态整理为紧凑摘要或分页详情，同时输出可回放的 presentationMeta。
 * @param run - 当前链运行快照。
 * @param outcome - 终态与候选（运行中为 undefined）。
 * @param options - 视图模式、定位键与分页选项。
 * @returns 可供工具返回、模型渲染与卡片回放的视图。
 */
export function buildChainReadView(run: ChainRun, outcome: ChainOutcome | undefined, options: ChainReadOptions): ChainReadView {
  const detailRequested = options.view === 'detail'
    || options.itemKey !== undefined
    || options.offset !== undefined
    || options.limit !== undefined
  if (options.view === 'summary' && (options.itemKey !== undefined || options.offset !== undefined || options.limit !== undefined)) {
    invalidArgs('view="summary" 不能与 itemKey、offset 或 limit 同传。')
  }
  const mode: 'summary' | 'detail' = detailRequested ? 'detail' : 'summary'
  const receipts = outcome ? outcome.receipts.map(summarizeReceipt) : []
  const errorCode = outcome && 'errorCode' in outcome ? outcome.errorCode : undefined
  const candidate = outcome?.status === 'succeeded' ? outcome.candidate : undefined
  const blockedShotIds = blockedShotsOf(candidate)
  const usage = outcome
    ? { currency: outcome.usage.currency, amount: outcome.usage.amount, metrics: toJsonObject(outcome.usage.metrics) }
    : undefined
  const allDiagnostics = outcome ? outcome.diagnostics.map(item => ({
    code: item.code,
    message: item.message,
    ...(item.shotId ? { shotId: item.shotId } : {}),
  })) : []

  const headerParts = [
    `链 ${run.chain} ${run.id} [${run.status}/${run.stage} #${run.attempt}] 进度 ${run.progress.completed}/${run.progress.total}`,
    ...(usage ? [`用量 ${usage.amount} ${usage.currency}`] : []),
    ...(errorCode ? [`错误 ${errorCode}`] : []),
  ]

  let page: ChainReadPage | undefined
  let diagnostics = allDiagnostics.slice(0, MAX_SUMMARY_KEYS)
  let summaryText: string

  if (mode === 'detail') {
    if (candidate) {
      page = readCandidatePage(candidate, outcome?.receipts ?? [], options)
      summaryText = `${headerParts.join('｜')}\n${JSON.stringify(page)}`
    } else {
      if (options.itemKey !== undefined) {
        invalidArgs(outcome ? '未成功运行不支持按 itemKey 读取候选。' : '运行尚未结束，暂不可按 itemKey 读取候选。')
      }
      const pagedDiag = sliceItems(allDiagnostics, options.offset, options.limit)
      diagnostics = pagedDiag.items
      page = {
        kind: 'diagnostics',
        offset: pagedDiag.offset,
        total: pagedDiag.total,
        ...(pagedDiag.nextOffset !== undefined ? { nextOffset: pagedDiag.nextOffset } : {}),
        items: pagedDiag.items.map(item => toJsonObject(item)),
      }
      summaryText = `${headerParts.join('｜')}\n${JSON.stringify(page)}`
    }
  } else {
    const lines = [headerParts.join('｜')]
    if (candidate) lines.push(candidateSummaryLine(candidate, outcome?.receipts ?? []))
    else if (!outcome) lines.push('运行中，完成后再用 chain_read 查看结果摘要。')
    if (allDiagnostics.length) {
      const diagLine = diagnostics.map(item => `${item.shotId ? `[${item.shotId}] ` : ''}${item.code}: ${truncate(item.message, 40)}`).join('；')
      lines.push(`诊断（${allDiagnostics.length}）：${diagLine}${allDiagnostics.length > diagnostics.length ? '…' : ''}`)
    }
    if (receipts.length) {
      lines.push(`已应用（${receipts.length}）：${receipts.slice(0, 4).map(item => item.detail).join('；')}${receipts.length > 4 ? '…' : ''}`)
    }
    summaryText = lines.join('\n')
  }

  return {
    runId: run.id,
    chain: run.chain,
    status: run.status,
    stage: run.stage,
    attempt: run.attempt,
    seq: run.seq,
    progress: { completed: run.progress.completed, total: run.progress.total },
    application: run.application,
    mode,
    ...(usage ? { usage } : {}),
    ...(errorCode ? { errorCode } : {}),
    diagnostics,
    receipts,
    summaryText,
    ...(page ? { page } : {}),
    meta: {
      schema: 'hua.chain.read.v1',
      version: 1,
      runId: run.id,
      chain: run.chain,
      status: run.status,
      stage: run.stage,
      attempt: run.attempt,
      progress: { completed: run.progress.completed, total: run.progress.total },
      application: run.application,
      ...(usage ? { usage: { currency: usage.currency, amount: usage.amount } } : {}),
      ...(errorCode ? { errorCode } : {}),
      diagnosticCount: allDiagnostics.length,
      blockedShotIds,
      receiptCount: receipts.length,
    },
  }
}
