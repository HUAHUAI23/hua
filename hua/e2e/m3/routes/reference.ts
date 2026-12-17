/**
 * 路线 C：参考片复刻路线（`reference-video`）离线验收固定输入、脚本化回放与预期账本。
 * 覆盖 REF.md §1/§3/§10、CHN.md §1/§10、CMP.md §1/§10：
 * - 复用桌面夹具 `sample-shot.mp4` 绑定参考片并本地免费抽帧采样
 * - 换帧/拒批零模型调用；批准后视觉分批分析产出三镜头候选
 * - 人替换资产 `@char_lin` 并手改第 2 镜视频提示词，保存分镜 v2
 * - 按分镜 v2 确定性编译（不把参考片或抽帧用作生成素材），插入画布（零自动生成）
 * - 批准后生成三镜、重启对账去重、第 2 镜选版 v2、离线合成成片
 */

import { SAMPLE_SHOT_MP4_PATH } from '../../fixtures/three-shot-media.ts'
import type { ScriptedLlmReply, ScriptedMessageBlock } from '../../fixtures/three-shot-llm.ts'
import type { M3RouteScenario } from '../types.ts'

/** 路线 C 固定改编提示词。 */
export const REFERENCE_ROUTE_PROMPT =
  '分析本地参考片 [0, 2000) ms 的三镜节奏，将主角替换为 @char_lin 并保持雨夜港口氛围，编译插入画布后生成三镜并合成成片。'

/** 路线 C 完整离线验收规格与预期版本/计费账本。 */
export const REFERENCE_ROUTE_SCENARIO: M3RouteScenario = {
  id: 'reference',
  title: '参考片复刻：采样抽帧、视觉分析、改稿编译与三镜合成',
  summary:
    '基于现有 sample-shot.mp4 样本完成绑定、本地免费抽帧、换帧拒批零调用、视觉分析、人工替换 @char_lin 与改写第 2 镜提示词、确定性编译插入、三镜生成、选版、重启对账与离线合成。',
  entryPoint: 'panel:reference-video',
  initialInput: {
    prompt: REFERENCE_ROUTE_PROMPT,
    locale: 'zh-Hans',
    assets: ['@char_lin', '@scene_harbor'],
    mediaFixturePath: SAMPLE_SHOT_MP4_PATH,
  },
  steps: [
    {
      id: 'ref-01-attach-and-sample',
      phase: 'setup',
      label: '绑定本地参考片 sample-shot.mp4 并本地采样 [0, 2000) ms 帧带（免费）',
      actor: 'person',
      toolOrMethod: 'reference.attach + reference.sample([0, 2000))',
      approval: 'not_required',
      payloadSample: '参考片已绑定至 doc:ref-storyboard，本地抽帧完成（不上传整片与音轨），费用 0。',
    },
    {
      id: 'ref-02-stale-frame-reject',
      phase: 'approval',
      label: '缩短区间重新采样后旧审批失效/拒批，视觉模型调用次数为 0',
      actor: 'person',
      toolOrMethod: 'reference.analyze(stale-sample-fingerprint) [rejected]',
      idempotencyKey: 'm3-ref:analyze:stale',
      approval: 'rejected',
      billing: { category: 'visionAnalysis', count: 0 },
      payloadSample: '采样帧集指纹已变更且未重新批准：视觉模型调用 0 次。',
    },
    {
      id: 'ref-03-vision-analyze',
      phase: 'chain',
      label: '批准最新帧集报价后分批视觉分析并采纳分镜 v1（3 镜头）',
      actor: 'agent',
      toolOrMethod: 'reference_analyze -> reference_save(v1)',
      idempotencyKey: 'm3-ref:analyze:1',
      approval: 'approved',
      billing: { category: 'visionAnalysis', count: 1 },
      documentUpdates: { 'doc:ref-storyboard': 1 },
      payloadSample: '视觉分批分析产出 r01/r02/r03 三镜候选与局限说明，保存为分镜 v1。',
    },
    {
      id: 'ref-04-manual-edit-and-ref-bind',
      phase: 'revision',
      label: '人替换角色为 @char_lin 并手改第 2 镜提示词，保存分镜 v2',
      actor: 'person',
      toolOrMethod: 'reference.save(expectedVersion=1 -> v2)',
      approval: 'not_required',
      documentUpdates: { 'doc:ref-storyboard': 2 },
      payloadSample: '将 r01–r03 角色映射为 @char_lin，手改 r02 视频提示词，分镜升至 v2。',
    },
    {
      id: 'ref-05-compile-and-insert',
      phase: 'insert',
      label: '按分镜 v2 编译 PlanGraph（仅文本与用户资产）并插入画布（零自动生成）',
      actor: 'agent',
      toolOrMethod: 'chain_run(shots_compile) -> canvas.insertPlan',
      idempotencyKey: 'm3-ref:compile:1',
      approval: 'approved',
      billing: { category: 'llmChain', count: 1 },
      planInsertion: {
        shotIdentities: ['doc:ref-storyboard:r01', 'doc:ref-storyboard:r02', 'doc:ref-storyboard:r03'],
        converged: false,
        preservedManualEdits: ['r02:manual-prompt'],
        autoStartedGenerations: 0,
      },
      payloadSample: '编译仅消费文本与 @char_lin/@scene_harbor，未使用参考片帧作为生成素材；插入后零自动生成。',
    },
    {
      id: 'ref-06-generate-3-shots',
      phase: 'generate',
      label: '获批后调用 flows.run 生成三镜头视频（r01/r02/r03 各 v1）',
      actor: 'agent',
      toolOrMethod: 'flows.run(canvas, ref-three-shots)',
      idempotencyKey: 'm3-ref:flow:1',
      approval: 'approved',
      billing: { category: 'videoGen', count: 3 },
      versionSelection: { r01: 1, r02: 1, r03: 1 },
      payloadSample: '三镜头视频生成完成，各镜产出 v1 媒体对象。',
    },
    {
      id: 'ref-07-restart-reconcile',
      phase: 'restart',
      label: '生成完成后重启应用，核对历史分镜版本与任务恢复，不重复分析或生成',
      actor: 'host',
      toolOrMethod: 'host.restart -> reference.reconcile + genTasks.reconcile',
      approval: 'not_required',
      restartCheckpoint: {
        interruptedStage: 'post_analysis_and_generation',
        expectedRecoveredTasks: 3,
        expectedDeliveries: 3,
        duplicateBillingCalls: 0,
        unknownOutcomeFrozen: true,
      },
      payloadSample: '重启后分镜 v2 与三镜任务完整恢复，重复分析与重复生成次数均为 0。',
    },
    {
      id: 'ref-08-shot2-select-v2',
      phase: 'versionSelect',
      label: '重做第 2 镜产出 v2 并选版切换为 v2',
      actor: 'person',
      toolOrMethod: 'generate_video(r02) -> canvas.selectVersion(r02, v2)',
      idempotencyKey: 'm3-ref:video:r02:v2',
      approval: 'approved',
      billing: { category: 'videoGen', count: 1 },
      versionSelection: { r02: 2 },
      payloadSample: '第 2 镜选定 v2（r01=v1, r02=v2, r03=v1）。',
    },
    {
      id: 'ref-09-offline-compose',
      phase: 'compose',
      label: '按选定版本离线合成 8 秒复刻成片（免费）',
      actor: 'agent',
      toolOrMethod: 'compose.create(edl-v1)',
      idempotencyKey: 'm3-ref:compose:1',
      approval: 'not_required',
      billing: { category: 'compose', count: 0 },
      composeCheck: {
        clipCount: 3,
        durationMs: 8000,
        dissolveMs: 1000,
        selectedVersions: { r01: 1, r02: 2, r03: 1 },
      },
      payloadSample: '参考片复刻成片离线合成完成，外部计费为 0。',
    },
  ],
  expectedFinalVersions: {
    'doc:ref-storyboard': 2,
  },
  expectedCanvasShotIdentities: [
    'doc:ref-storyboard:r01',
    'doc:ref-storyboard:r02',
    'doc:ref-storyboard:r03',
  ],
  expectedSelectedVersions: { r01: 1, r02: 2, r03: 1 },
  expectedBilling: {
    llmChainCalls: 1,
    visionAnalysisCalls: 1,
    imageGenCalls: 0,
    videoGenCalls: 4,
    composeCalls: 0,
    rejectedOrBlockedCalls: 0,
    restartDuplicateCalls: 0,
    totalBilledCalls: 6,
  },
  expectedComposedDurationMs: 8000,
}

/**
 * 路线 C 脚本化 LLM 回放响应器，可直接挂载到 `createScriptedLlmServer`。
 * @param blocks - 当前请求中展平后的消息块。
 * @returns 确定的参考片工具调用或助手回复。
 */
export function resolveReferenceRouteReply(blocks: readonly ScriptedMessageBlock[]): ScriptedLlmReply {
  const texts = blocks.map(block => block.text ?? '').join('\n')
  const toolUses = blocks.filter(block => block.type === 'tool_use')

  if (texts.includes('旧审批失效') || texts.includes('stale-sample')) {
    return '采样帧集已变化，旧审批不可复用，未发起视觉分析调用。'
  }
  if (toolUses.length === 0) {
    return {
      name: 'reference_analyze',
      input: {
        referenceId: 'ref-sample-shot',
        rangeMs: { startMs: 0, endMs: 2000 },
        focus: ['camera', 'structure', 'cast'],
        requestKey: 'm3-ref:analyze:1',
      },
    }
  }
  if (toolUses.length === 1) {
    return {
      name: 'chain_run',
      input: {
        chain: 'shots_compile',
        documentId: 'doc:ref-storyboard',
        version: 2,
        locale: 'zh-Hans',
        idempotencyKey: 'm3-ref:compile:1',
      },
    }
  }
  return '参考片复刻分镜已按 v2 编译并完成三镜合成。'
}
