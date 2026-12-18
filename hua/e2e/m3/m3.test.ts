import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { newMediaObjectId } from '@hua/ids'
import {
  ASYNC_PROVIDER_LOGICAL_ORIGIN,
  SAMPLE_SHOT_METADATA,
  SAMPLE_SHOT_MP4_PATH,
  createScriptedLlmServer,
  startAsyncProviderReplay,
  type ScriptedMessageBlock,
} from '../fixtures/index.ts'
import { DISSOLVE_8S_CHECKPOINTS } from '../compose-fixtures/index.ts'
import {
  DIRECTOR_ROUTE_PROMPT,
  DIRECTOR_ROUTE_SCENARIO,
  FORBIDDEN_SECRET_ENV_KEYS,
  PLAYBOOK_ROUTE_SCENARIO,
  PLAYBOOK_SOURCE_OUTLINE,
  REFERENCE_ROUTE_PROMPT,
  REFERENCE_ROUTE_SCENARIO,
  TURN_REPLAY_REGRESSION_CASES,
  assertNoSecretLeakage,
  buildM3ThreeShotEdl,
  evaluateDeterministicShotCompile,
  executeRouteScenario,
  parseAndRepairTurnActions,
  resolveDirectorRouteReply,
  resolvePlaybookRouteReply,
  resolveReferenceRouteReply,
  withClearedSecretEnv,
  type M3RouteScenario,
} from './index.ts'

async function postMockMessages(
  baseURL: string,
  apiKey: string,
  messages: readonly { readonly role: 'user' | 'assistant'; readonly content: string | readonly ScriptedMessageBlock[] }[],
): Promise<string> {
  const response = await fetch(`${baseURL}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
    },
    body: JSON.stringify({ model: 'hua-mock', messages }),
  })
  assert.equal(response.status, 200)
  return await response.text()
}

describe('E2E-M3a：一句话成片三条路线离线验收脚本与数据', () => {
  it('三条路线（导演、工作台、参考片）完整通过审批、改稿、插入、选版、合成与重启账本断言', async () => {
    await withClearedSecretEnv(async () => {
      const scenarios: readonly M3RouteScenario[] = [
        DIRECTOR_ROUTE_SCENARIO,
        PLAYBOOK_ROUTE_SCENARIO,
        REFERENCE_ROUTE_SCENARIO,
      ]

      for (const scenario of scenarios) {
        const report = executeRouteScenario(scenario)
        assert.equal(report.routeId, scenario.id)
        assert.equal(report.remainingStaleTargets.length, 0)
        assert.equal(report.observedBilling.composeCalls, 0)
        assert.equal(report.observedBilling.rejectedOrBlockedCalls, 0)
        assert.equal(report.observedBilling.restartDuplicateCalls, 0)
      }

      // 核对参考片路线绑定的本地视频样本确实存在于工作区夹具目录
      await access(SAMPLE_SHOT_MP4_PATH)
      assert.equal(REFERENCE_ROUTE_SCENARIO.initialInput.mediaFixturePath, SAMPLE_SHOT_MP4_PATH)
      assert.equal(SAMPLE_SHOT_METADATA.durationSeconds, 2)
    })
  })

  it('校验三条路线对应的 M3 三镜头 8 秒 EDL v1 与 CMP-0 8 秒检查点对齐', () => {
    const edl = buildM3ThreeShotEdl({
      shot1: newMediaObjectId(),
      shot2: newMediaObjectId(),
      shot3: newMediaObjectId(),
    })
    assert.equal(edl.version, 1)
    assert.equal(edl.clips.length, 3)
    const totalRawMs = edl.clips.reduce((sum, clip) => sum + (clip.outMs - clip.inMs), 0)
    const totalDissolveMs = edl.clips.reduce((sum, clip) => sum + clip.dissolveMs, 0)
    assert.equal(totalRawMs - totalDissolveMs, DISSOLVE_8S_CHECKPOINTS.container.durationMs)
    assert.equal(edl.output.size, '1920x1080')
    assert.equal(edl.output.fps, 30)
    assert.equal(edl.output.format, 'mp4')
  })

  it('负例断言：拒批步骤若产生计费或计划插入自动启动生成时立即失败', () => {
    const badReject: M3RouteScenario = {
      ...DIRECTOR_ROUTE_SCENARIO,
      steps: DIRECTOR_ROUTE_SCENARIO.steps.map(step =>
        step.id === 'dir-08-budget-reject'
          ? { ...step, billing: { category: 'videoGen', count: 1 } }
          : step,
      ),
    }
    assert.throws(() => executeRouteScenario(badReject), /拒批步骤不得产生计费/)

    const badAutoStart: M3RouteScenario = {
      ...REFERENCE_ROUTE_SCENARIO,
      steps: REFERENCE_ROUTE_SCENARIO.steps.map(step =>
        step.id === 'ref-05-compile-and-insert' && step.planInsertion
          ? { ...step, planInsertion: { ...step.planInsertion, autoStartedGenerations: 1 } }
          : step,
      ),
    }
    assert.throws(() => executeRouteScenario(badAutoStart), /禁止自动启动生成/)
  })

  it('移植自 mina 的动作块解析/修复回归用例全部通过', () => {
    for (const testCase of TURN_REPLAY_REGRESSION_CASES) {
      const actual = parseAndRepairTurnActions(testCase.raw, testCase.mode)
      assert.equal(actual.text, testCase.expected.text, `${testCase.source}: text`)
      assert.deepEqual(actual.tools, testCase.expected.tools, `${testCase.source}: tools`)
      assert.equal(actual.repaired, Boolean(testCase.expected.repaired), `${testCase.source}: repaired`)
    }
  })

  it('移植自 mina 的确定性编译校验：槽位去重、时长回退、缺失引用阻塞、接续环检测与同输入同指纹', () => {
    const assets = [
      { refKey: 'char_lin', mediaObjectId: 'media_lin_v1' },
      { refKey: 'scene_harbor', mediaObjectId: 'media_harbor_v1' },
      { refKey: 'prop_lantern', mediaObjectId: 'media_lantern_v1' },
    ]
    const shot1 = {
      documentId: 'doc:storyboard',
      shotId: 's01',
      durationSeconds: 5,
      videoPrompt: '远景雨夜 @scene_harbor，@char_lin 提着 @prop_lantern 踏上栈桥。',
    }
    const shot2 = {
      documentId: 'doc:storyboard',
      shotId: 's02',
      durationSeconds: 12,
      videoPrompt: '中景 @char_lin 再次举起 @prop_lantern，@char_lin 望向雾中渡船。',
      continuationFromShotId: 's01',
    }

    const firstZh = evaluateDeterministicShotCompile({
      shot: shot2,
      allShots: [shot1, shot2],
      assets,
      locale: 'zh-Hans',
      maxDurationSeconds: 8,
      maxImageSlots: 4,
      compilerVersion: 'm3-v1',
    })
    const secondZh = evaluateDeterministicShotCompile({
      shot: shot2,
      allShots: [shot1, shot2],
      assets,
      locale: 'zh-Hans',
      maxDurationSeconds: 8,
      maxImageSlots: 4,
      compilerVersion: 'm3-v1',
    })
    assert.deepEqual(secondZh, firstZh)
    assert.equal(firstZh.identityKey, 'doc:storyboard:s02')
    assert.equal(firstZh.imageSlots.length, 2, '重复出现的 @char_lin 仅占 1 个图片槽')
    assert.equal(firstZh.renderedPrompt, '中景 图1 再次举起 图2，图1 望向雾中渡船。')
    assert.deepEqual(firstZh.adjustments, ['duration:12s->8s'])
    assert.deepEqual(firstZh.blockedRefs, [])
    assert.deepEqual(firstZh.issues, [])

    const enResult = evaluateDeterministicShotCompile({
      shot: shot2,
      allShots: [shot1, shot2],
      assets,
      locale: 'en',
      maxDurationSeconds: 8,
      maxImageSlots: 4,
      compilerVersion: 'm3-v1',
    })
    assert.equal(enResult.renderedPrompt, '中景 image1 再次举起 image2，image1 望向雾中渡船。')

    // 缺失引用必须写入 blockedRefs，禁止静默截断
    const blocked = evaluateDeterministicShotCompile({
      shot: { ...shot1, videoPrompt: '@char_lin 走向 @scene_unknown。' },
      allShots: [shot1],
      assets,
      locale: 'zh-Hans',
      maxDurationSeconds: 8,
      maxImageSlots: 4,
      compilerVersion: 'm3-v1',
    })
    assert.deepEqual(blocked.blockedRefs, ['scene_unknown'])

    // 接续环必须被检出
    const cyclicA = { ...shot1, continuationFromShotId: 's02' }
    const cyclicB = { ...shot2, continuationFromShotId: 's01' }
    const cycleResult = evaluateDeterministicShotCompile({
      shot: cyclicA,
      allShots: [cyclicA, cyclicB],
      assets,
      locale: 'zh-Hans',
      maxDurationSeconds: 8,
      maxImageSlots: 4,
      compilerVersion: 'm3-v1',
    })
    assert.ok(cycleResult.issues.includes('continuation_cycle:s01'))
  })

  it('复用现有桌面回环夹具（createScriptedLlmServer + startAsyncProviderReplay + mock.patch.yml）验证离线回放与零真实密钥读取', async () => {
    await withClearedSecretEnv(async () => {
      for (const key of FORBIDDEN_SECRET_ENV_KEYS) {
        assert.equal(process.env[key], undefined)
      }

      const apiKey = randomUUID()
      const directorServer = await createScriptedLlmServer({ apiKey }, resolveDirectorRouteReply)
      const playbookServer = await createScriptedLlmServer({ apiKey }, resolvePlaybookRouteReply)
      const referenceServer = await createScriptedLlmServer({ apiKey }, resolveReferenceRouteReply)
      const asyncReplay = await startAsyncProviderReplay(apiKey)

      try {
        // 1. 验证三条路线的脚本化回环 LLM 服务均可离线响应且仅绑定本地回环
        assert.match(directorServer.baseURL, /^http:\/\/127\.0\.0\.1:\d+$/)
        assert.match(playbookServer.baseURL, /^http:\/\/127\.0\.0\.1:\d+$/)
        assert.match(referenceServer.baseURL, /^http:\/\/127\.0\.0\.1:\d+$/)
        assert.match(asyncReplay.endpoint, /^http:\/\/127\.0\.0\.1:\d+$/)

        const dirStep1 = await postMockMessages(directorServer.baseURL, apiKey, [
          { role: 'user', content: DIRECTOR_ROUTE_PROMPT },
        ])
        assert.ok(dirStep1.includes('director-brief'))
        assertNoSecretLeakage('director-sse', dirStep1)

        const dirReject = await postMockMessages(directorServer.baseURL, apiKey, [
          { role: 'user', content: '预算拒绝' },
        ])
        assert.ok(dirReject.includes('未发起任何生成任务'))

        const plyStep1 = await postMockMessages(playbookServer.baseURL, apiKey, [
          { role: 'user', content: PLAYBOOK_SOURCE_OUTLINE },
        ])
        assert.ok(plyStep1.includes('playbook_read'))

        const plyRedo = await postMockMessages(playbookServer.baseURL, apiKey, [
          { role: 'user', content: '大纲 v1 -> v2，请重做第 2 集' },
        ])
        assert.ok(plyRedo.includes('m3-ply:ep2:redo-v4'))

        const refStep1 = await postMockMessages(referenceServer.baseURL, apiKey, [
          { role: 'user', content: REFERENCE_ROUTE_PROMPT },
        ])
        assert.ok(refStep1.includes('reference_analyze'))

        const refStale = await postMockMessages(referenceServer.baseURL, apiKey, [
          { role: 'user', content: '旧审批失效' },
        ])
        assert.ok(refStale.includes('未发起视觉分析调用'))

        // 2. 验证异步视频回放服务按 submissionToken 去重（模拟重启对账不重复计费）
        const submitPayload = JSON.stringify({
          model: 'doubao-seedance-1-0-pro-250528',
          content: [{ type: 'text', text: '镜头二：林岚举灯' }],
        })
        const submitHeaders = {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
          'x-hua-submission-token': 'm3-restart-token-s02',
        }
        const firstSubmit = await asyncReplay.transport.request(`${ASYNC_PROVIDER_LOGICAL_ORIGIN}/api/v3/contents/generations/tasks`, {
          method: 'POST',
          headers: submitHeaders,
          body: submitPayload,
        })
        const secondSubmit = await asyncReplay.transport.request(`${ASYNC_PROVIDER_LOGICAL_ORIGIN}/api/v3/contents/generations/tasks`, {
          method: 'POST',
          headers: submitHeaders,
          body: submitPayload,
        })
        assert.equal(firstSubmit.status, 200)
        assert.equal(secondSubmit.status, 200)
        const firstBody = await firstSubmit.json() as { id: string }
        const secondBody = await secondSubmit.json() as { id: string }
        assert.equal(secondBody.id, firstBody.id, '相同 submissionToken 重放须返回原任务 ID')
        assert.equal(asyncReplay.videoTaskIds.length, 1, '重启对账重放不得新增底层计费任务')
        assert.equal(asyncReplay.videoRequests[1]?.duplicate, true, '第二次提交须标记为幂等去重')

        // 3. 验证桌面 mock profile 补丁仅引用环境变量与 mock 模型，不含任何硬编码密钥
        const mockPatchPath = resolve(import.meta.dirname, '../../profiles/hua/mock.patch.yml')
        const patchYaml = await readFile(mockPatchPath, 'utf8')
        assert.ok(patchYaml.includes('HUA_MOCK_LLM_URL'))
        assert.ok(patchYaml.includes('HUA_MOCK_API_KEY'))
        assertNoSecretLeakage('mock.patch.yml', patchYaml)
      } finally {
        await Promise.all([
          directorServer.close(),
          playbookServer.close(),
          referenceServer.close(),
          asyncReplay.close(),
        ])
      }
    })
  })
})
