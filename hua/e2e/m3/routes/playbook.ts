/**
 * 路线 B：剧本工作台路线（`playbooks`）离线验收固定输入、脚本化回放与预期账本。
 * 覆盖 PLY.md §1/§3.2/§10、CHN.md §1/§10：
 * - 发布不可变方法快照与创建三集作品
 * - UI 采纳第 1 集，Agent 续写第 2、3 集（按集承接）
 * - 拒绝审批零扣费且不推进进度
 * - 改稿第 2 集大纲（v1 -> v2）触发第 2、3 集跨阶段过期，第 1 集仍可交接
 * - 重做第 2 集（v3 -> v4）后第 3 集仍过期直至基于 v4 重做，重启经 reconcile 对账去重
 * - handoff 交接确切版本给分镜链，交接免费且零自动插入/生成
 */

import type { ScriptedLlmReply, ScriptedMessageBlock } from '../../fixtures/three-shot-llm.ts'
import type { M3RouteScenario } from '../types.ts'

/** 路线 B 固定原文输入（三集短剧梗概）。 */
export const PLAYBOOK_SOURCE_OUTLINE =
  '《雨夜灯塔》三集迷你剧原文：第一集林岚抵达雾港接下密信；第二集渡船失联，她在栈桥破译船灯暗号；第三集真相揭晓，林岚护送密信登船离港。'

/** 路线 B 完整离线验收规格与预期版本/计费账本。 */
export const PLAYBOOK_ROUTE_SCENARIO: M3RouteScenario = {
  id: 'playbook',
  title: '剧本工作台：三集按集承接、跨阶段过期传播与精确交接',
  summary:
    '发布本地方法快照并创建三集作品，验证 UI 与 Agent 协同采纳、审批拒绝零调用、第 2 集大纲改稿后的跨阶段过期传播、重启对账去重以及向分镜链交接确切版本。',
  entryPoint: 'panel:playbooks',
  initialInput: {
    prompt: PLAYBOOK_SOURCE_OUTLINE,
    locale: 'zh-Hans',
    assets: ['@char_lin', '@scene_harbor'],
  },
  steps: [
    {
      id: 'ply-01-publish-and-create',
      phase: 'setup',
      label: '发布不可变写作方法快照并创建三集作品（revision=1）',
      actor: 'person',
      toolOrMethod: 'playbooks.publish + playbooks.create',
      approval: 'not_required',
      documentUpdates: { 'doc:source': 1 },
      payloadSample: '方法快照（大纲 -> 分集剧本，continuity=1）已发布，作品修订 1，共 3 集。',
    },
    {
      id: 'ply-02-ep1-adopt-ui',
      phase: 'chain',
      label: 'UI 审批并生成第 1 集大纲 v1 与第 1 集剧本 v2，人工采纳检查点',
      actor: 'person',
      toolOrMethod: 'playbooks.run(ep1) -> playbooks.decide(adopt)',
      idempotencyKey: 'm3-ply:ep1:1',
      approval: 'approved',
      billing: { category: 'llmChain', count: 2 },
      documentUpdates: { 'doc:ep1-outline': 1, 'doc:ep1-script': 2 },
      payloadSample: '第 1 集大纲 v1、剧本 v2 已采纳，检查点 seq=1。',
    },
    {
      id: 'ply-03-ep2-reject-once',
      phase: 'approval',
      label: '第 2 集续写首次审批被拒绝，零计费且不推进作品修订',
      actor: 'person',
      toolOrMethod: 'playbook_run(ep2) [rejected]',
      idempotencyKey: 'm3-ply:ep2:reject',
      approval: 'rejected',
      billing: { category: 'llmChain', count: 0 },
      payloadSample: '第 2 集写作报价被拒绝：未调用模型，计费次数 0，当前采纳检查点不变。',
    },
    {
      id: 'ply-04-ep2-and-ep3-agent',
      phase: 'chain',
      label: '批准后 Agent 续写第 2 集（大纲 v1 + 剧本 v3）与第 3 集（承接第 2 集 v3，剧本 v1）',
      actor: 'agent',
      toolOrMethod: 'playbook_run(ep2) + playbook_run(ep3) -> adopt',
      idempotencyKey: 'm3-ply:ep2-ep3:1',
      approval: 'approved',
      billing: { category: 'llmChain', count: 3 },
      documentUpdates: { 'doc:ep2-outline': 1, 'doc:ep2-script': 3, 'doc:ep3-script': 1 },
      payloadSample: '第 2 集剧本 v3 依据大纲 v1 与第 1 集剧本 v2；第 3 集剧本 v1 承接第 2 集剧本 v3。',
    },
    {
      id: 'ply-05-restart-reconcile',
      phase: 'restart',
      label: '在检查点提交后重启 Host，reconcile 对账确认回执去重且无重复计费',
      actor: 'host',
      toolOrMethod: 'host.restart -> playbooks.reconcile',
      approval: 'not_required',
      restartCheckpoint: {
        interruptedStage: 'checkpoint_post_commit',
        expectedRecoveredTasks: 1,
        expectedDeliveries: 1,
        duplicateBillingCalls: 0,
        unknownOutcomeFrozen: true,
      },
      payloadSample: 'reconcile 只读核对 CHN 回执与 DOC 版本，补记完成，重复计费次数为 0。',
    },
    {
      id: 'ply-06-ep2-outline-amend',
      phase: 'revision',
      label: '作者修改第 2 集大纲（v1 -> v2）并 amend，触发第 2、3 集过期，第 1 集保持有效',
      actor: 'person',
      toolOrMethod: 'documents.save(doc:ep2-outline, v2) -> playbooks.amend',
      approval: 'not_required',
      documentUpdates: { 'doc:ep2-outline': 2 },
      staleTargets: ['ep2:script', 'ep3:script'],
      payloadSample: '第 2 集显示“大纲 v1 -> v2”，承接第 2 集的第 3 集同步过期，第 1 集仍可交接。',
    },
    {
      id: 'ply-07-ep2-redo-v4',
      phase: 'chain',
      label: '基于大纲 v2 重做第 2 集并采纳 v4；第 3 集仍保持过期等待基于 v4 重做',
      actor: 'agent',
      toolOrMethod: 'playbook_run(ep2, basis=v2) -> adopt(v4)',
      idempotencyKey: 'm3-ply:ep2:redo-v4',
      approval: 'approved',
      billing: { category: 'llmChain', count: 1 },
      documentUpdates: { 'doc:ep2-script': 4 },
      clearedStaleTargets: ['ep2:script'],
      payloadSample: '第 2 集剧本采纳 v4，解除 ep2:script 过期；ep3:script 仍基于 v3 保持过期。',
    },
    {
      id: 'ply-08-ep3-redo-v2',
      phase: 'chain',
      label: '基于第 2 集 v4 重做第 3 集并采纳 v2，全部集过期清零',
      actor: 'agent',
      toolOrMethod: 'playbook_run(ep3, basis=ep2:v4) -> adopt(v2)',
      idempotencyKey: 'm3-ply:ep3:redo-v2',
      approval: 'approved',
      billing: { category: 'llmChain', count: 1 },
      documentUpdates: { 'doc:ep3-script': 2 },
      clearedStaleTargets: ['ep3:script'],
      payloadSample: '第 3 集剧本采纳 v2，全部 3 集依据最新且无循环依赖。',
    },
    {
      id: 'ply-09-handoff-exact-version',
      phase: 'insert',
      label: '交接第 2 集确切版本（doc:ep2-script@v4）给分镜链（免费，不自动插画布/生成）',
      actor: 'person',
      toolOrMethod: 'playbooks.handoff(ep=2)',
      approval: 'not_required',
      planInsertion: {
        shotIdentities: [],
        converged: false,
        preservedManualEdits: [],
        autoStartedGenerations: 0,
      },
      payloadSample: 'handoff 返回 { documentId: doc:ep2-script, version: 4 }，免费且不自动写画布或触发生成。',
    },
  ],
  expectedFinalVersions: {
    'doc:source': 1,
    'doc:ep1-outline': 1,
    'doc:ep1-script': 2,
    'doc:ep2-outline': 2,
    'doc:ep2-script': 4,
    'doc:ep3-script': 2,
  },
  expectedCanvasShotIdentities: [],
  expectedSelectedVersions: {},
  expectedBilling: {
    llmChainCalls: 7,
    visionAnalysisCalls: 0,
    imageGenCalls: 0,
    videoGenCalls: 0,
    composeCalls: 0,
    rejectedOrBlockedCalls: 0,
    restartDuplicateCalls: 0,
    totalBilledCalls: 7,
  },
  expectedComposedDurationMs: null,
}

/**
 * 路线 B 脚本化 LLM 回放响应器，可直接挂载到 `createScriptedLlmServer`。
 * @param blocks - 当前请求中展平后的消息块。
 * @returns 确定的工作台工具调用或编剧助手回复。
 */
export function resolvePlaybookRouteReply(blocks: readonly ScriptedMessageBlock[]): ScriptedLlmReply {
  const texts = blocks.map(block => block.text ?? '').join('\n')
  const toolUses = blocks.filter(block => block.type === 'tool_use')

  if (texts.includes('大纲 v1 -> v2') || texts.includes('重做第 2 集')) {
    return {
      name: 'playbook_run',
      input: {
        episode: 2,
        stepId: 'step-script',
        requestId: 'm3-ply:ep2:redo-v4',
      },
    }
  }
  if (toolUses.length === 0) {
    return {
      name: 'playbook_read',
      input: { scope: 'project', includeStaleness: true },
    }
  }
  if (toolUses.length === 1) {
    return {
      name: 'playbook_run',
      input: {
        episode: 2,
        stepId: 'step-script',
        requestId: 'm3-ply:ep2-ep3:1',
      },
    }
  }
  return '工作台三集稿件已对齐至最新版本，可将确切版本交接给分镜链。'
}
