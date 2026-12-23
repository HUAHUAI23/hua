/** 注册单链目录、草稿预览、审批运行、分页读取、本地应用与取消工具。 */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type { ApplyReceipt, AssetCandidateId, ChainRun, Selection } from '@hua/chains'
import { isPlanItemBlocked } from '@hua/contracts'
import { assertNever, rejectExtraKeys, spendDenied, toChainToolError } from './errors.ts'
import { buildChainReadView, extractPlanSkipped, receiptToJson, type ChainReadMeta, type PlanSkippedSummary } from './read.ts'
import { parseChainRunRequest, prepareChainRun, requireScopedRun, resolveBinding, type ChainRunQuote } from './request.ts'

export { buildChainReadView, DEFAULT_ITEM_LIMIT, DEFAULT_TEXT_LIMIT, MAX_ITEM_LIMIT, MAX_TEXT_LIMIT } from './read.ts'
export type { ChainReadMeta, ChainReadOptions, ChainReadPage, ChainReadView, PlanSkippedSummary, ReceiptSummary } from './read.ts'
export { approvalTarget, parseChainRunRequest, quoteChainRun, resolveBinding, sameScope } from './request.ts'
export type { BoundScope, ChainRunQuote } from './request.ts'

/** Cordis 插件名。 */
export const name = 'hua-tool-chains'
/** 工具注册依赖 Host 工具表与画布绑定；按工具所需的链服务分别挂载。 */
export const inject = ['huaTools', 'canvas']

const requiredString = { type: 'string', required: true } as const
const requiredInt = { type: 'integer', required: true } as const
const progressSchema = {
  type: 'object',
  required: true,
  additionalProperties: false,
  properties: { completed: requiredInt, total: requiredInt },
} as const
const estimateSchema = {
  type: 'object',
  required: true,
  additionalProperties: false,
  properties: { amount: { type: 'number', required: true }, currency: requiredString },
} as const

interface CatalogRow {
  readonly key: string
  readonly inputs: readonly string[]
  readonly resultKind: string
  readonly available: boolean
  readonly reason?: string
}

function renderCatalog(chains: readonly CatalogRow[]): string {
  const lines = [`可用链目录（${chains.length}）：`]
  for (const item of chains) {
    const status = item.available ? '可用' : `不可用(${item.reason ?? 'HUA_CHAIN_MODEL_UNAVAILABLE'})`
    lines.push(`- ${item.key} [${item.resultKind}] ${status}｜输入：${item.inputs.join(', ')}`)
  }
  return lines.join('\n')
}

function renderApplySummary(runId: string, receipt: ApplyReceipt, skipped?: PlanSkippedSummary): string {
  switch (receipt.kind) {
    case 'document':
      return `已应用链运行 ${runId} 到文档 ${receipt.documentId} 第 ${receipt.version} 版。`
    case 'style':
      return `已应用链运行 ${runId} 到风格档案 ${receipt.id} 修订 ${receipt.rev}。`
    case 'asset':
      return `已应用资产候选项 ${receipt.itemId}：${receipt.refKey}（${receipt.assetId}）。`
    case 'plan': {
      let created = 0
      let updated = 0
      let skippedCount = 0
      for (const item of receipt.result.items) {
        for (const node of item.nodes) {
          if (node.action === 'created') created++
          else if (node.action === 'updated') updated++
          else skippedCount++
        }
      }
      const orphans = skipped?.orphanNodeIds.length ?? receipt.result.orphanNodeIds.length
      const section = receipt.result.sectionNodeId ? `，分镜视频分区 ${receipt.result.sectionNodeId}` : ''
      return `已插入计划到画布 ${receipt.result.canvasId}（seq ${receipt.result.seq}${section}）：${receipt.result.items.length} 镜，新建 ${created}、更新 ${updated}、跳过 ${skippedCount}，孤儿节点 ${orphans}。`
    }
    default:
      return assertNever(receipt)
  }
}

function register(ctx: Context, tool: Parameters<typeof ctx.huaTools.register>[0]): void {
  ctx.effect(() => ctx.huaTools.register(tool), tool.name)
}

function registerCatalog(ctx: Context): void {
  register(ctx, defineHuaTool({
    name: 'chain_list',
    description: '列出当前可用的单链目录、所需输入和结果类别。只读免费。',
    parameters: {},
    hua: { sideEffect: 'read', kind: 'instant', requires: ['canvas', 'chains'], produces: ['chain-catalog'] },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          chains: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: requiredString,
                promptKey: requiredString,
                inputs: { type: 'array', required: true, items: { type: 'string' } },
                resultKind: requiredString,
                available: { type: 'boolean', required: true },
                reason: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => huaToolText(renderCatalog(value.chains)),
      presentationMeta: (_args, value) => ({ schema: 'hua.chain.catalog.v1', version: 1, chains: value.chains }),
    },
    execute(args, exec) {
      rejectExtraKeys(args, [])
      resolveBinding(ctx, exec)
      try {
        const descriptors = ctx.chains.list()
        return Promise.resolve({
          chains: descriptors.map(item => ({
            key: item.key,
            promptKey: item.promptKey,
            inputs: [...item.inputs],
            resultKind: item.resultKind,
            available: item.available,
            ...(!item.available ? { reason: item.reason } : {}),
          })),
        })
      } catch (error) {
        throw toChainToolError(error)
      }
    },
  }))
}

function registerCompile(ctx: Context): void {
  register(ctx, defineHuaTool({
    name: 'chain_compile',
    description: '按已存分镜直接编译本地计划预览，免费，不写画布。需要模型补写时单独请求 chain_run 的 shots_compile 审批。',
    parameters: {
      locale: { type: 'string', required: true, enum: ['zh-Hans', 'en'] },
      intent: {
        type: 'object', required: true, additionalProperties: true,
        description: '提供 storyboard {documentId, version}、shotIds、assets、video {model, params}，可选 firstFrame、style、uploads、episodeId {scriptId, episode}。剧本分集的镜头须带 episodeId（取自 playbook_handoff），插入时新节点会落入该集的分镜视频分区。',
      },
    },
    hua: { sideEffect: 'draft', kind: 'instant', requires: ['canvas', 'chains', 'chainPreview'], produces: ['chain-run'] },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          runId: requiredString, planId: requiredString, shotCount: requiredInt,
          blockedShotIds: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => huaToolText(
        `计划 ${value.planId} 共 ${value.shotCount} 镜，阻塞镜号 ${value.blockedShotIds.join('、') || '无'}。用 chain_read 查询运行 ${value.runId} 的逐镜报告。`,
      ),
    },
    execute(args, exec) {
      rejectExtraKeys(args, ['locale', 'intent'])
      const bound = resolveBinding(ctx, exec)
      const request = parseChainRunRequest({
        ...args, chain: 'shots_compile', idempotencyKey: `${bound.sessionId}:${exec.callId}`,
      }, bound)
      if (request.chain !== 'shots_compile') {
        throw new HarnessError('本地预览只支持分镜编译。', 'HUA_CHAIN_INVALID_INPUT')
      }
      exec.signal.throwIfAborted()
      try {
        const { run, planId } = ctx.chainPreview.preview(request, {
          author: 'agent', sessionId: bound.sessionId, callId: exec.callId,
        })
        const outcome = ctx.chains.outcome(run.id)
        if (outcome?.status !== 'succeeded' || outcome.candidate.chain !== 'shots_compile') {
          throw new HarnessError('请核对预览运行结果。', 'HUA_CHAIN_OUTCOME_UNKNOWN')
        }
        const { items } = outcome.candidate.graph
        return Promise.resolve({
          runId: run.id, planId, shotCount: items.length,
          blockedShotIds: items.filter(isPlanItemBlocked).map(item => item.identity.shotId),
        })
      } catch (error) {
        throw toChainToolError(error)
      }
    },
  }))
}

function registerRun(ctx: Context): void {
  const quotes = new WeakMap<ToolExecution, { initial: ChainRunQuote; latest: ChainRunQuote }>()
  const runCards = new WeakMap<object, { watchSegments?: { mediaId: string; fromMs: number; toMs: number }[] }>()

  register(ctx, defineHuaTool({
    name: 'chain_run',
    description: '纯本地预览用 chain_compile。估算并经审批后在后台运行模型链（剧本、风格、资产抽取、分镜、编译计划、审阅或看片）。可能产生模型费用，仅在用户明确要求推进该阶段时调用；通过后返回 runId 供 chain_read 查询，勿自动重试。',
    parameters: {
      chain: {
        type: 'string',
        required: true,
        enum: ['screenplay', 'style', 'assets_extract', 'storyboard', 'shots_compile', 'review', 'watch'],
        description: '链键，可从 chain_list 获取。',
      },
      locale: { type: 'string', required: true, enum: ['zh-Hans', 'en'], description: '提示词与输出语言。' },
      idempotencyKey: { type: 'string', required: true, description: '同作用域内去重用的非空幂等键；有意重做请换新键。' },
      intent: {
        type: 'object',
        required: true,
        additionalProperties: true,
        description: '该链所需的业务输入（不含作用域、审批或发起人）。shots_compile 可带 episodeId {scriptId, episode}，插入时新节点落入该集的分镜视频分区。',
      },
    },
    hua: {
      sideEffect: 'spend',
      kind: 'job',
      requires: ['canvas', 'chains', 'chainSpend'],
      produces: ['chain-run'],
      async estimate(args, exec) {
        exec.signal.throwIfAborted()
        const { snapshot: latest } = await prepareChainRun(ctx, args, exec)
        const previous = quotes.get(exec)
        quotes.set(exec, { initial: previous?.initial ?? latest, latest })
        return structuredClone(latest.estimate)
      },
      approvalDetails(_args, exec) {
        const current = quotes.get(exec)?.latest
        if (!current) throw spendDenied()
        return Promise.resolve({
          target: current.target,
          model: current.model,
          quotaSource: current.quotaSource,
          snapshot: {
            sessionId: current.sessionId,
            canvasId: current.canvasId,
            request: current.request,
            estimate: current.estimate,
            digest: current.digest,
          },
        })
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: requiredString,
          jobId: { type: 'string' },
          chain: requiredString,
          status: requiredString,
          stage: requiredString,
          attempt: requiredInt,
          progress: progressSchema,
          application: requiredString,
          estimate: estimateSchema,
        },
      },
      render: (_args, value) => huaToolText(
        `链 ${value.chain} 运行 ${value.runId} [${value.status}/${value.stage}] 进度 ${value.progress.completed}/${value.progress.total}（估算 ${value.estimate.amount} ${value.estimate.currency}）。用 chain_read 查看结果。`,
      ),
      presentationMeta(args, value) {
        const extra = runCards.get(args)
        return {
          schema: 'hua.chain.run.v1',
          version: 1,
          ...value,
          ...(extra?.watchSegments ? { watchSegments: extra.watchSegments } : {}),
        }
      },
    },
    async execute(args, exec) {
      const saved = quotes.get(exec)
      quotes.delete(exec)
      if (!saved) throw spendDenied()
      let prepared
      try {
        prepared = await prepareChainRun(ctx, args, exec)
      } catch (error) {
        if (exec.signal.aborted) throw error
        throw spendDenied()
      }
      const { snapshot: current, dispatch } = prepared
      if (!isDeepStrictEqual(saved.initial, current)) throw spendDenied()
      exec.signal.throwIfAborted()
      let run: ChainRun
      try {
        run = dispatch(saved.initial.digest)
      } catch (error) {
        throw toChainToolError(error)
      }
      if (current.watchSegments) {
        runCards.set(args, {
          watchSegments: current.watchSegments.map(({ mediaId, fromMs, toMs }) => ({ mediaId, fromMs, toMs })),
        })
      }
      if (run.status === 'running') exec.concludeTurn()
      return Promise.resolve({
        runId: run.id,
        ...(run.jobId ? { jobId: run.jobId } : {}),
        chain: run.chain,
        status: run.status,
        stage: run.stage,
        attempt: run.attempt,
        progress: { completed: run.progress.completed, total: run.progress.total },
        application: run.application,
        estimate: { amount: current.estimate.amount, currency: current.estimate.currency },
      })
    },
  }))
}

function registerRunActions(ctx: Context): void {
  const readCards = new WeakMap<object, ChainReadMeta>()

  register(ctx, defineHuaTool({
    name: 'chain_read',
    description: '查询当前作用域内链运行的状态、紧凑结果摘要、用量和诊断；传 itemKey、offset、limit 或 view="detail" 可分页读取长正文、资产列表、逐镜编译与审阅报告或看片观察。只读免费。',
    parameters: {
      runId: { type: 'string', required: true, description: 'chain_run 返回的运行 ID。' },
      itemKey: {
        type: 'string',
        description: '可选定位键：文档正文传 "content"，风格传 "profile"，资产传 itemId，分镜/计划/审阅传镜号 shotId，看片传从 0 开始的区间序号。',
      },
      offset: { type: 'integer', description: '分页起点（从 0 开始），续读时传上次返回的 nextOffset。' },
      limit: { type: 'integer', description: '每页大小：正文 1–4096（默认 1024），列表与报告 1–20（默认 5）。' },
      view: { type: 'string', enum: ['summary', 'detail'], description: '默认 summary；传 itemKey、offset 或 limit 时自动按 detail 分页返回。' },
    },
    hua: { sideEffect: 'read', kind: 'instant', requires: ['canvas', 'chains'] },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: requiredString,
          chain: requiredString,
          status: requiredString,
          stage: requiredString,
          attempt: requiredInt,
          seq: requiredInt,
          progress: progressSchema,
          application: requiredString,
          mode: { type: 'string', required: true, enum: ['summary', 'detail'] },
          usage: {
            type: 'object',
            additionalProperties: false,
            properties: {
              currency: requiredString,
              amount: { type: 'number', required: true },
              metrics: { type: 'object', required: true, additionalProperties: true },
            },
          },
          errorCode: { type: 'string' },
          diagnostics: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: { code: requiredString, message: requiredString, shotId: { type: 'string' } },
            },
          },
          receipts: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: { kind: requiredString, targetId: requiredString, detail: requiredString },
            },
          },
          summaryText: requiredString,
          page: {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: requiredString,
              itemKey: { type: 'string' },
              offset: requiredInt,
              total: requiredInt,
              nextOffset: { type: 'integer' },
              content: { type: 'string' },
              items: { type: 'array', items: { type: 'object', additionalProperties: true } },
              profile: { type: 'object', additionalProperties: true },
            },
          },
        },
      },
      render: (_args, value) => huaToolText(value.summaryText),
      presentationMeta(args, value) {
        const meta = readCards.get(args)
        if (meta) return { ...meta }
        return {
          schema: 'hua.chain.read.v1',
          version: 1,
          runId: value.runId,
          chain: value.chain,
          status: value.status,
          stage: value.stage,
          attempt: value.attempt,
          progress: value.progress,
          application: value.application,
          ...(value.errorCode ? { errorCode: value.errorCode } : {}),
          diagnosticCount: value.diagnostics.length,
          blockedShotIds: [],
          receiptCount: value.receipts.length,
        }
      },
    },
    execute(args, exec) {
      rejectExtraKeys(args, ['runId', 'itemKey', 'offset', 'limit', 'view'])
      const { run } = requireScopedRun(ctx, exec, args.runId)
      let outcome
      try {
        outcome = ctx.chains.outcome(run.id)
      } catch (error) {
        throw toChainToolError(error)
      }
      const view = buildChainReadView(run, outcome, {
        ...(args.view !== undefined ? { view: args.view } : {}),
        ...(args.itemKey !== undefined ? { itemKey: args.itemKey } : {}),
        ...(args.offset !== undefined ? { offset: args.offset } : {}),
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
      })
      readCards.set(args, view.meta)
      const { meta: _meta, ...payload } = view
      return Promise.resolve(payload)
    },
  }))

  register(ctx, defineHuaTool({
    name: 'chain_apply',
    description: '将已成功链运行的候选结果应用到本地文档、风格档案、故事资产或当前画布。报告类链和工作台候选不可直接应用。本地写入免费草稿，不重新调用模型。',
    parameters: {
      runId: { type: 'string', required: true, description: '已成功链运行的 ID。' },
      itemId: {
        type: 'string',
        description: '资产抽取链逐项确认时必填的候选项 itemId；文档、风格和编译计划整份确认时省略。',
      },
    },
    hua: { sideEffect: 'draft', kind: 'instant', requires: ['canvas', 'chains'], produces: ['chain-receipt'] },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: requiredString,
          chain: requiredString,
          receipt: { type: 'object', required: true, additionalProperties: true },
          skipped: {
            type: 'object',
            additionalProperties: false,
            properties: {
              skippedNodes: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    shotId: requiredString,
                    key: requiredString,
                    nodeId: requiredString,
                    action: requiredString,
                    skipReason: requiredString,
                    staleOutput: { type: 'boolean', required: true },
                  },
                },
              },
              orphanNodeIds: { type: 'array', required: true, items: { type: 'string' } },
            },
          },
          summary: requiredString,
        },
      },
      render: (_args, value) => huaToolText(value.summary),
      presentationMeta: (_args, value) => ({
        schema: 'hua.chain.apply.v1',
        version: 1,
        runId: value.runId,
        chain: value.chain,
        receipt: value.receipt,
        ...(value.skipped ? { skipped: value.skipped } : {}),
      }),
    },
    execute(args, exec) {
      rejectExtraKeys(args, ['runId', 'itemId'])
      const { bound, run } = requireScopedRun(ctx, exec, args.runId)
      if (run.application !== 'direct') {
        throw new HarnessError('该运行的结果不可直接应用（报告类只读，工作台候选须在工作台采纳）。', 'HUA_CHAIN_FORBIDDEN')
      }
      if (run.chain === 'shots_compile' && run.targetCanvasId !== bound.canvasId) {
        throw new HarnessError('编译计划只能在原目标画布上应用。', 'HUA_CHAIN_FORBIDDEN')
      }
      let selection: Selection
      if (args.itemId !== undefined) {
        const trimmed = args.itemId.trim()
        if (!trimmed || run.chain !== 'assets_extract') {
          throw new HarnessError('仅资产抽取链接受非空 itemId 逐项确认。', 'HUA_CHAIN_INVALID_INPUT')
        }
        selection = { kind: 'asset', itemId: brandString<AssetCandidateId>(trimmed) }
      } else {
        if (run.chain === 'assets_extract') {
          throw new HarnessError('资产抽取候选必须提供 itemId 逐项确认，请先用 chain_read 查看候选项。', 'HUA_CHAIN_INVALID_INPUT')
        }
        selection = { kind: 'all' }
      }
      let receipt: ApplyReceipt
      try {
        receipt = ctx.chains.apply(run.id, selection, {
          author: 'agent',
          sessionId: bound.sessionId,
          callId: exec.callId,
        })
      } catch (error) {
        throw toChainToolError(error)
      }
      const skipped = receipt.kind === 'plan' ? extractPlanSkipped(receipt) : undefined
      return Promise.resolve({
        runId: run.id,
        chain: run.chain,
        receipt: receiptToJson(receipt),
        ...(skipped ? { skipped } : {}),
        summary: renderApplySummary(run.id, receipt, skipped),
      })
    },
  }))

  register(ctx, defineHuaTool({
    name: 'chain_cancel',
    description: '显式请求停止当前作用域内尚未完成的链运行。终态运行保持不变，已发生的用量仍计入。免费本地控制操作。',
    parameters: {
      runId: { type: 'string', required: true, description: '需要停止的链运行 ID。' },
    },
    hua: { sideEffect: 'draft', kind: 'instant', requires: ['canvas', 'chains'] },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: requiredString,
          chain: requiredString,
          status: requiredString,
          stage: requiredString,
          progress: progressSchema,
          summary: requiredString,
        },
      },
      render: (_args, value) => huaToolText(value.summary),
      presentationMeta: (_args, value) => ({
        schema: 'hua.chain.cancel.v1',
        version: 1,
        runId: value.runId,
        chain: value.chain,
        status: value.status,
        stage: value.stage,
        progress: value.progress,
      }),
    },
    execute(args, exec) {
      rejectExtraKeys(args, ['runId'])
      const { run } = requireScopedRun(ctx, exec, args.runId)
      let updated: ChainRun
      try {
        updated = ctx.chains.cancel(run.id)
      } catch (error) {
        throw toChainToolError(error)
      }
      const summary = updated.status === 'cancelled'
        ? `链运行 ${updated.id}（${updated.chain}）已取消，已完成 ${updated.progress.completed}/${updated.progress.total}。`
        : `链运行 ${updated.id}（${updated.chain}）当前状态为 ${updated.status}（已完成 ${updated.progress.completed}/${updated.progress.total}）。`
      return Promise.resolve({
        runId: updated.id,
        chain: updated.chain,
        status: updated.status,
        stage: updated.stage,
        progress: { completed: updated.progress.completed, total: updated.progress.total },
        summary,
      })
    },
  }))
}

/**
 * 在调用方的 Agent 作用域注册单链工具；待 Host 提供 ctx.chains 时自动挂载并随生命周期清理。
 * @param ctx - 提供 huaTools 与 canvas 的上下文。
 */
export function apply(ctx: Context): void {
  ctx.inject(['chains'], scoped => {
    registerCatalog(scoped)
    registerRunActions(scoped)
    scoped.inject(['chainPreview'], registerCompile)
    scoped.inject(['chainSpend'], registerRun)
  })
}
