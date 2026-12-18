/**
 * 路线 A：AIGC 导演路线（`hua-director`）离线验收固定输入、脚本化回放与预期账本。
 * 覆盖 DIRECTOR.md §1/§10、CHN.md §1/§10、CMP.md §1/§10：
 * - 预设选择与按阶段加载 skills（不修改默认 `hua-general`）
 * - screenplay → style → assets_extract → storyboard → shots_compile → canvas.insertPlan
 * - 人在审阅点改稿触发下游过期，重编收敛插入并保留手改项
 * - 预算拒绝零扣费，批准后三镜头生成、选版切换、看片审片、离线合成与重启对账
 */

import type { ScriptedLlmReply, ScriptedMessageBlock } from '../../fixtures/three-shot-llm.ts'
import type { M3RouteScenario } from '../types.ts'

/** 路线 A 固定创作意图（对齐 DIRECTOR.md §1）。 */
export const DIRECTOR_ROUTE_PROMPT = '做一段雨夜送信的三镜头短片'

/** 路线 A 完整离线验收规格与预期版本/计费账本。 */
export const DIRECTOR_ROUTE_SCENARIO: M3RouteScenario = {
  id: 'director',
  title: 'AIGC 导演：一句话到雨夜送信三镜头成片',
  summary:
    '从 hua-director 预设出发，依次完成剧本、风格、资产、分镜、确定性编译、改稿重编收敛插入、预算拒绝与批准生成、第 2 镜选版、看片审片、离线合成与重启对账。',
  entryPoint: 'preset:hua-director',
  initialInput: {
    prompt: DIRECTOR_ROUTE_PROMPT,
    locale: 'zh-Hans',
    assets: ['@char_lin', '@scene_harbor', '@prop_lantern'],
  },
  steps: [
    {
      id: 'dir-01-select-preset',
      phase: 'setup',
      label: '绑定 hua-director 预设并加载 director-brief 指南',
      actor: 'agent',
      toolOrMethod: 'skill(director-brief)',
      approval: 'not_required',
      payloadSample: '已绑定 hua-director（首轮锁定，hua-general 保持默认不变），读取 director-brief 指南。',
    },
    {
      id: 'dir-02-screenplay',
      phase: 'chain',
      label: '审批通过后执行 screenplay 链并应用剧本 v1',
      actor: 'agent',
      toolOrMethod: 'chain_run(screenplay) -> chain_apply',
      idempotencyKey: 'm3-dir:screenplay:1',
      approval: 'approved',
      billing: { category: 'llmChain', count: 1 },
      documentUpdates: { 'doc:script': 1 },
      payloadSample: '雨夜老港口，林岚提旧铜灯笼赴栈桥送信（3 镜头剧本 v1）。',
    },
    {
      id: 'dir-03-style-and-assets',
      phase: 'chain',
      label: '审批通过后执行 style 与 assets_extract 链，绑定稳定 @ref',
      actor: 'agent',
      toolOrMethod: 'chain_run(style) + chain_run(assets_extract)',
      idempotencyKey: 'm3-dir:look:1',
      approval: 'approved',
      billing: { category: 'llmChain', count: 2 },
      documentUpdates: { 'style:profile': 1 },
      payloadSample: '风格档案 rev=1；已确认资产引用 @char_lin、@scene_harbor、@prop_lantern。',
    },
    {
      id: 'dir-04-storyboard-v1',
      phase: 'chain',
      label: '审批通过后执行 storyboard 链并应用分镜 v1',
      actor: 'agent',
      toolOrMethod: 'chain_run(storyboard) -> chain_apply',
      idempotencyKey: 'm3-dir:storyboard:1',
      approval: 'approved',
      billing: { category: 'llmChain', count: 1 },
      documentUpdates: { 'doc:storyboard': 1 },
      payloadSample: '分镜 v1：s01（3s 远景）、s02（3s 中景接续 s01）、s03（2s 特写接续 s02）。',
    },
    {
      id: 'dir-05-compile-and-insert-v1',
      phase: 'insert',
      label: '编译三镜头计划并插入画布（插入后零自动生成）',
      actor: 'agent',
      toolOrMethod: 'chain_run(shots_compile) -> canvas.insertPlan',
      idempotencyKey: 'm3-dir:compile:1',
      approval: 'approved',
      billing: { category: 'llmChain', count: 1 },
      planInsertion: {
        shotIdentities: ['doc:storyboard:s01', 'doc:storyboard:s02', 'doc:storyboard:s03'],
        converged: false,
        preservedManualEdits: [],
        autoStartedGenerations: 0,
      },
      payloadSample: 'PlanGraph 已插入 3 个镜头节点，停在画布预览，未启动任何生成任务。',
    },
    {
      id: 'dir-06-manual-revision',
      phase: 'revision',
      label: '人在审阅点修改剧本并修订分镜第 2 镜（v1 -> v2），触发下游过期',
      actor: 'person',
      toolOrMethod: 'documents.save(doc:script, v2) + documents.save(doc:storyboard, v2)',
      approval: 'not_required',
      documentUpdates: { 'doc:script': 2, 'doc:storyboard': 2 },
      staleTargets: ['plan:s02'],
      payloadSample: '人工修订第 2 镜：细雨中林岚举高 @prop_lantern 辨认渡船信号，分镜升至 v2，plan:s02 标为过期。',
    },
    {
      id: 'dir-07-recompile-converge',
      phase: 'insert',
      label: '重编分镜 v2 并收敛插入画布，保留镜头身份与手改提示词',
      actor: 'agent',
      toolOrMethod: 'chain_run(shots_compile) -> canvas.insertPlan(converge)',
      idempotencyKey: 'm3-dir:compile:2',
      approval: 'approved',
      billing: { category: 'llmChain', count: 1 },
      clearedStaleTargets: ['plan:s02'],
      planInsertion: {
        shotIdentities: ['doc:storyboard:s01', 'doc:storyboard:s02', 'doc:storyboard:s03'],
        converged: true,
        preservedManualEdits: ['s02:manual-lighting-note'],
        autoStartedGenerations: 0,
      },
      payloadSample: '重编收敛完成：节点仍为 3 个，保留 s02 手改项，不触发自动生成。',
    },
    {
      id: 'dir-08-budget-reject',
      phase: 'approval',
      label: '首次批量视频生成遭遇预算拒绝，保留画布计划且零计费',
      actor: 'person',
      toolOrMethod: 'flows.run(canvas, three-shots) [rejected]',
      idempotencyKey: 'm3-dir:flow:reject',
      approval: 'rejected',
      billing: { category: 'videoGen', count: 0 },
      payloadSample: '预算策略拒绝本次批量派发：保留画布计划，新增生成任务数 0，计费次数 0。',
    },
    {
      id: 'dir-09-approved-generate-3-shots',
      phase: 'generate',
      label: '批准预算后生成三镜头视频（s01/s02/s03 各 v1）',
      actor: 'agent',
      toolOrMethod: 'flows.run(canvas, three-shots)',
      idempotencyKey: 'm3-dir:flow:1',
      approval: 'approved',
      billing: { category: 'videoGen', count: 3 },
      versionSelection: { s01: 1, s02: 1, s03: 1 },
      payloadSample: '三镜头异步视频生成提交并完成，各镜产出 v1 媒体对象。',
    },
    {
      id: 'dir-10-restart-reconcile',
      phase: 'restart',
      label: '生成回执投递前重启应用，核对任务与投递去重、无重复计费',
      actor: 'host',
      toolOrMethod: 'host.restart -> genTasks.reconcile',
      approval: 'not_required',
      restartCheckpoint: {
        interruptedStage: 'video_delivery_pending',
        expectedRecoveredTasks: 3,
        expectedDeliveries: 3,
        duplicateBillingCalls: 0,
        unknownOutcomeFrozen: true,
      },
      payloadSample: '重启后恢复 3 个任务和 3 条投递回执，不重发生成请求，重复计费为 0。',
    },
    {
      id: 'dir-11-shot2-redo-and-select-v2',
      phase: 'versionSelect',
      label: '单镜重做第 2 镜产出 v2 并手动选版切换为 v2',
      actor: 'person',
      toolOrMethod: 'generate_video(s02) -> canvas.selectVersion(s02, v2)',
      idempotencyKey: 'm3-dir:video:s02:v2',
      approval: 'approved',
      billing: { category: 'videoGen', count: 1 },
      versionSelection: { s02: 2 },
      payloadSample: '第 2 镜新增 v2 并选为生效版本（s01=v1, s02=v2, s03=v1）。',
    },
    {
      id: 'dir-12-watch-and-review',
      phase: 'review',
      label: '执行 watch 与 review 链（只出报告，不改画布）',
      actor: 'agent',
      toolOrMethod: 'chain_run(watch) + chain_run(review)',
      idempotencyKey: 'm3-dir:review:1',
      approval: 'approved',
      billing: { category: 'llmChain', count: 2 },
      payloadSample: '看片与审片完成：三镜头构图与接续一致，可进入本地合成。',
    },
    {
      id: 'dir-13-offline-compose',
      phase: 'compose',
      label: '按选定版本生成 EDL v1 并本地离线合成 8 秒成片（免费）',
      actor: 'agent',
      toolOrMethod: 'compose.create(edl-v1)',
      idempotencyKey: 'm3-dir:compose:1',
      approval: 'not_required',
      billing: { category: 'compose', count: 0 },
      composeCheck: {
        clipCount: 3,
        durationMs: 8000,
        dissolveMs: 1000,
        selectedVersions: { s01: 1, s02: 2, s03: 1 },
      },
      payloadSample: '本地 ffmpeg 合成完成，产出可播放 MP4 媒体 ID，外部计费为 0。',
    },
  ],
  expectedFinalVersions: {
    'doc:script': 2,
    'style:profile': 1,
    'doc:storyboard': 2,
  },
  expectedCanvasShotIdentities: ['doc:storyboard:s01', 'doc:storyboard:s02', 'doc:storyboard:s03'],
  expectedSelectedVersions: { s01: 1, s02: 2, s03: 1 },
  expectedBilling: {
    llmChainCalls: 8,
    visionAnalysisCalls: 0,
    imageGenCalls: 0,
    videoGenCalls: 4,
    composeCalls: 0,
    rejectedOrBlockedCalls: 0,
    restartDuplicateCalls: 0,
    totalBilledCalls: 12,
  },
  expectedComposedDurationMs: 8000,
}

/**
 * 路线 A 脚本化 LLM 回放响应器，可直接挂载到 `createScriptedLlmServer`。
 * @param blocks - 当前请求中展平后的消息块。
 * @returns 确定的工具调用或中文导演回复。
 */
export function resolveDirectorRouteReply(blocks: readonly ScriptedMessageBlock[]): ScriptedLlmReply {
  const texts = blocks.map(block => block.text ?? '').join('\n')
  const toolUses = blocks.filter(block => block.type === 'tool_use')

  if (texts.includes('预算拒绝') || texts.includes('rejected')) {
    return '已记录预算拒绝，画布中的三镜头计划保持不变，未发起任何生成任务。'
  }
  if (toolUses.length === 0) {
    return {
      name: 'skill',
      input: { name: 'director-brief' },
    }
  }
  if (toolUses.length === 1) {
    return {
      name: 'chain_run',
      input: {
        chain: 'screenplay',
        intent: DIRECTOR_ROUTE_PROMPT,
        locale: 'zh-Hans',
        idempotencyKey: 'm3-dir:screenplay:1',
      },
    }
  }
  if (texts.includes('重编')) {
    return {
      name: 'chain_run',
      input: {
        chain: 'shots_compile',
        documentId: 'doc:storyboard',
        version: 2,
        locale: 'zh-Hans',
        idempotencyKey: 'm3-dir:compile:2',
      },
    }
  }
  if (texts.includes('合成')) {
    return {
      name: 'compose_create',
      input: {
        edlVersion: 1,
        selectedVersions: { s01: 1, s02: 2, s03: 1 },
        idempotencyKey: 'm3-dir:compose:1',
      },
    }
  }
  return '雨夜送信三镜头计划已推进完成，可在画布与工作台中查看各镜版本与成片预览。'
}
