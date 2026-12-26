/**
 * M3「一句话成片」离线验收编排器、EDL v1 校验器与无密钥断言工具。
 */

import assert from 'node:assert/strict'
import { EditListSchema, type EditList } from '@hua/compose'
import type { MediaObjectId } from '@hua/ids'
import type { M3ExpectedBillingLedger, M3RouteExecutionReport, M3RouteScenario } from './types.ts'

/** 离线验收禁止读取的真实密钥环境变量清单。 */
export const FORBIDDEN_SECRET_ENV_KEYS = [
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ARK_API_KEY',
  'VOLCENGINE_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_API_KEY',
  'HUA_API_KEY',
] as const

const SECRET_LEAK_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
]

/**
 * 断言给定文本或序列化对象不包含真实密钥、私钥或 Bearer 凭据。
 * @param label - 断言标签。
 * @param value - 待检查字符串或可序列化对象。
 */
export function assertNoSecretLeakage(label: string, value: unknown): void {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value)
  for (const pattern of SECRET_LEAK_PATTERNS) {
    assert.doesNotMatch(serialized, pattern, `${label}: 检测到疑似密钥泄漏 (${pattern.source})`)
  }
}

/**
 * 在清空全部真实厂商密钥环境变量的隔离作用域中执行回调，并在结束后恢复原环境变量。
 * @param fn - 需要验证无密钥读取的异步或同步函数。
 * @returns 回调返回值。
 */
export async function withClearedSecretEnv<T>(fn: () => Promise<T> | T): Promise<T> {
  const previous = new Map<string, string | undefined>()
  for (const key of FORBIDDEN_SECRET_ENV_KEYS) {
    previous.set(key, process.env[key])
    delete process.env[key]
  }
  try {
    return await fn()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

/**
 * 构造并通过 `@hua/compose` `EditListSchema` 校验 M3 三镜头 8 秒标准 EDL v1：
 * 镜头 1（3500ms，叠化 500ms）+ 镜头 2（3500ms，叠化 500ms）+ 镜头 3（2000ms，硬切 0ms）= 8000ms。
 * @param media - 三个选定镜头版本对应的媒体对象 ID。
 * @returns 通过严格校验的 EDL v1 对象。
 */
export function buildM3ThreeShotEdl(media: {
  readonly shot1: MediaObjectId
  readonly shot2: MediaObjectId
  readonly shot3: MediaObjectId
}): EditList {
  const candidate: EditList = {
    version: 1,
    clips: [
      { mediaId: media.shot1, inMs: 0, outMs: 3500, audio: 'keep', dissolveMs: 500 },
      { mediaId: media.shot2, inMs: 0, outMs: 3500, audio: 'keep', dissolveMs: 500 },
      { mediaId: media.shot3, inMs: 0, outMs: 2000, audio: 'keep', dissolveMs: 0 },
    ],
    tracks: [],
    captions: [
      { startMs: 500, endMs: 2500, text: '镜头一：雨夜老港口' },
      { startMs: 3500, endMs: 5500, text: '镜头二：林岚举灯望向船灯' },
      { startMs: 6200, endMs: 7800, text: '镜头三：木船破雾靠岸' },
    ],
    output: { size: '1920x1080', fps: 30, format: 'mp4' },
  }
  return EditListSchema.parse(candidate)
}

/**
 * 执行并校验单条 M3 离线验收路线，核对审批、改稿过期、收敛插入、选版、合成、重启与计费账本。
 * @param scenario - 待验证的路线规格。
 * @returns 实际执行核对报告。
 */
export function executeRouteScenario(scenario: M3RouteScenario): M3RouteExecutionReport {
  assertNoSecretLeakage(`${scenario.id}:initialInput`, scenario.initialInput)

  const docVersions = new Map<string, number>()
  const staleSet = new Set<string>()
  const canvasShots: string[] = []
  const selectedVersions = new Map<string, number>()
  const seenIdempotencyKeys = new Set<string>()
  const executedStepIds: string[] = []

  let llmChainCalls = 0
  let visionAnalysisCalls = 0
  let imageGenCalls = 0
  let videoGenCalls = 0
  let composeCalls = 0
  let rejectedOrBlockedCalls = 0
  let restartDuplicateCalls = 0
  let rejectedStepCount = 0
  let restartCheckpointsVerified = 0
  let composedDurationMs: number | null = null

  for (const step of scenario.steps) {
    assertNoSecretLeakage(`${scenario.id}:${step.id}`, step.payloadSample)
    executedStepIds.push(step.id)

    if (step.idempotencyKey !== undefined) {
      assert.equal(
        seenIdempotencyKeys.has(step.idempotencyKey),
        false,
        `${scenario.id}:${step.id} 幂等键重复: ${step.idempotencyKey}`,
      )
      seenIdempotencyKeys.add(step.idempotencyKey)
    }

    if (step.approval === 'rejected') {
      rejectedStepCount += 1
      assert.equal(step.billing?.count ?? 0, 0, `${scenario.id}:${step.id} 拒批步骤不得产生计费`)
      assert.equal(step.documentUpdates, undefined, `${scenario.id}:${step.id} 拒批步骤不得写入文档`)
      assert.equal(step.planInsertion, undefined, `${scenario.id}:${step.id} 拒批步骤不得修改画布`)
      rejectedOrBlockedCalls += step.billing?.count ?? 0
      continue
    }

    if (step.billing) {
      if (step.billing.category === 'compose') {
        assert.equal(step.billing.count, 0, `${scenario.id}:${step.id} 本地合成必须免费`)
        composeCalls += step.billing.count
      } else {
        assert.equal(step.approval, step.billing.category === 'llmChain' && scenario.id === 'director' ? 'not_required' : 'approved', `${scenario.id}:${step.id} 步骤审批状态与动作不符`)
        switch (step.billing.category) {
          case 'llmChain':
            llmChainCalls += step.billing.count
            break
          case 'visionAnalysis':
            visionAnalysisCalls += step.billing.count
            break
          case 'imageGen':
            imageGenCalls += step.billing.count
            break
          case 'videoGen':
            videoGenCalls += step.billing.count
            break
        }
      }
    }

    if (step.documentUpdates) {
      for (const [docKey, nextVersion] of Object.entries(step.documentUpdates)) {
        const prevVersion = docVersions.get(docKey) ?? 0
        assert.ok(
          nextVersion > prevVersion,
          `${scenario.id}:${step.id} 文档 ${docKey} 版本须单调递增 (${String(prevVersion)} -> ${String(nextVersion)})`,
        )
        docVersions.set(docKey, nextVersion)
      }
    }

    if (step.staleTargets) {
      for (const target of step.staleTargets) staleSet.add(target)
    }
    if (step.clearedStaleTargets) {
      for (const target of step.clearedStaleTargets) staleSet.delete(target)
    }

    if (step.planInsertion) {
      assert.equal(
        step.planInsertion.autoStartedGenerations,
        0,
        `${scenario.id}:${step.id} 计划插入/交接禁止自动启动生成`,
      )
      if (step.planInsertion.converged) {
        assert.deepEqual(
          [...step.planInsertion.shotIdentities],
          canvasShots,
          `${scenario.id}:${step.id} 重编收敛插入不得增减已有镜头身份`,
        )
        assert.ok(
          step.planInsertion.preservedManualEdits.length > 0,
          `${scenario.id}:${step.id} 重编收敛须记录保留的人工编辑项`,
        )
      } else if (step.planInsertion.shotIdentities.length > 0) {
        canvasShots.splice(0, canvasShots.length, ...step.planInsertion.shotIdentities)
      }
    }

    if (step.versionSelection) {
      for (const [shotId, version] of Object.entries(step.versionSelection)) {
        selectedVersions.set(shotId, version)
      }
    }

    if (step.restartCheckpoint) {
      restartCheckpointsVerified += 1
      assert.equal(
        step.restartCheckpoint.duplicateBillingCalls,
        0,
        `${scenario.id}:${step.id} 重启对账不得产生重复计费`,
      )
      assert.equal(
        step.restartCheckpoint.unknownOutcomeFrozen,
        true,
        `${scenario.id}:${step.id} 重启时未知状态必须冻结不重发`,
      )
      assert.ok(
        step.restartCheckpoint.expectedRecoveredTasks >= 1,
        `${scenario.id}:${step.id} 重启检查点须覆盖至少 1 个待恢复任务`,
      )
      restartDuplicateCalls += step.restartCheckpoint.duplicateBillingCalls
    }

    if (step.composeCheck) {
      assert.deepEqual(
        Object.fromEntries(selectedVersions),
        step.composeCheck.selectedVersions,
        `${scenario.id}:${step.id} 合成清单必须使用当前选定的镜头版本`,
      )
      composedDurationMs = step.composeCheck.durationMs
    }
  }

  const totalBilledCalls = llmChainCalls + visionAnalysisCalls + imageGenCalls + videoGenCalls
  assert.equal(composeCalls, 0)
  assert.equal(rejectedOrBlockedCalls, 0)
  assert.equal(restartDuplicateCalls, 0)

  const observedBilling: M3ExpectedBillingLedger = {
    llmChainCalls,
    visionAnalysisCalls,
    imageGenCalls,
    videoGenCalls,
    composeCalls: 0,
    rejectedOrBlockedCalls: 0,
    restartDuplicateCalls: 0,
    totalBilledCalls,
  }

  const finalDocumentVersions = Object.fromEntries(docVersions)
  const finalSelectedVersions = Object.fromEntries(selectedVersions)

  assert.deepEqual(finalDocumentVersions, scenario.expectedFinalVersions, `${scenario.id}: 最终文档版本不匹配`)
  assert.deepEqual(canvasShots, [...scenario.expectedCanvasShotIdentities], `${scenario.id}: 画布镜头身份不匹配`)
  assert.deepEqual(finalSelectedVersions, scenario.expectedSelectedVersions, `${scenario.id}: 最终选版不匹配`)
  assert.deepEqual(observedBilling, scenario.expectedBilling, `${scenario.id}: 计费账本不匹配`)
  assert.equal(composedDurationMs, scenario.expectedComposedDurationMs, `${scenario.id}: 成片时长不匹配`)
  assert.equal(staleSet.size, 0, `${scenario.id}: 验收结束时不应残留未解除的过期项`)
  assert.ok(rejectedStepCount >= 1, `${scenario.id}: 必须包含至少 1 次审批拒绝验证`)
  assert.ok(restartCheckpointsVerified >= 1, `${scenario.id}: 必须包含至少 1 次重启对账检查点`)

  return {
    routeId: scenario.id,
    executedStepIds,
    finalDocumentVersions,
    canvasShotIdentities: canvasShots,
    selectedVersions: finalSelectedVersions,
    remainingStaleTargets: [...staleSet],
    observedBilling,
    rejectedStepCount,
    restartCheckpointsVerified,
    composedDurationMs,
  }
}
