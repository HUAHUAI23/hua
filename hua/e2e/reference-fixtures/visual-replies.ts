import type { RangeMs } from './samples.ts'
import type { VisualBatchReplyInput } from './timeline.ts'

export interface VisualReplyScenarioFixture {
  readonly name: string
  readonly description: string
  readonly range: RangeMs
  readonly sampledFrameMs: readonly number[]
  readonly maxBatchFrames: number
  readonly replies: readonly VisualBatchReplyInput[]
  readonly expectedIntervals: readonly RangeMs[]
  readonly expectedAcceptedCutsMs: readonly number[]
  readonly expectedDeduplicatedCutsMs: readonly number[]
  readonly expectedRejectedCutMs: readonly number[]
  readonly expectedGaps: readonly RangeMs[]
  readonly expectedCanAdoptWholeRun: boolean
}

/**
 * 15 real frame PTS points from `fastCutThreeShot` (`ref-fast-cut-three-shot.mp4`, 25 fps, 6000 ms).
 * With `maxBatchFrames = 8` (`REF.md` §9), this splits into 2 batches sharing the overlap frame `2400 ms`:
 * - Batch 0: `[0, 400, 800, 1200, 1600, 2000, 2200, 2400]`
 * - Batch 1: `[2400, 2560, 2720, 3200, 4000, 4800, 5600, 5960]`
 */
export const TWO_BATCH_FAST_CUT_FRAMES_MS: readonly number[] = [
  0, 400, 800, 1200, 1600, 2000, 2200, 2400,
  2560, 2720, 3200, 4000, 4800, 5600, 5960,
]

/**
 * 20 real frame PTS points from `fastCutThreeShot` (`ref-fast-cut-three-shot.mp4`, 25 fps, 6000 ms).
 * With `maxBatchFrames = 8`, this splits into 3 batches sharing overlap frames `2200 ms` and `4200 ms`:
 * - Batch 0: `[0, 320, 640, 960, 1280, 1600, 1920, 2200]`
 * - Batch 1: `[2200, 2400, 2560, 2720, 3080, 3440, 3800, 4200]`
 * - Batch 2: `[4200, 4600, 5000, 5400, 5720, 5960]`
 */
export const THREE_BATCH_FAST_CUT_FRAMES_MS: readonly number[] = [
  0, 320, 640, 960, 1280, 1600, 1920, 2200,
  2400, 2560, 2720, 3080, 3440, 3800, 4200,
  4600, 5000, 5400, 5720, 5960,
]

/**
 * Offline recorded visual-model reply fixtures covering `REF.md` §3.1 and §10:
 * 1. `crossBatchDuplicateCut`: adjacent batches both report cut `2400 ms` on their shared overlap frame.
 * 2. `fabricatedTimestamps`: replies mix valid sampled cuts with fabricated/out-of-range timestamps.
 * 3. `badBatchMalformedJson`: middle batch returns unparseable JSON; healthy batches stay previewable with explicit gap.
 * 4. `badBatchSchemaInvalid`: middle batch violates schema (empty `videoPrompt`); whole-run adoption is blocked.
 * 5. `singleFrameClip`: 1-frame clip (`[0, 40)`) succeeds with no-camera-motion limitation.
 */
export const VISUAL_REPLY_FIXTURES = {
  crossBatchDuplicateCut: {
    name: 'cross-batch-duplicate-cut',
    description: '邻批在共享重叠帧 2400 ms 上重复报告切点，去重后切点仅归后一个半开区间',
    range: { startMs: 0, endMs: 6000 },
    sampledFrameMs: TWO_BATCH_FAST_CUT_FRAMES_MS,
    maxBatchFrames: 8,
    replies: [
      {
        batchIndex: 0,
        rawJson: JSON.stringify({
          cuts: [2400],
          shots: [
            {
              framing: '中景',
              camera: '固定机位',
              action: '红色开场镜停留，随后在 2400 ms 硬切',
              transition: '硬切',
              refs: ['场景-红幕'],
              imagePrompt: '中景红幕静帧，柔和顶光',
              videoPrompt: '固定机位中景，红幕缓慢呼吸感微动',
              confidence: 'high',
            },
          ],
        }),
      },
      {
        batchIndex: 1,
        rawJson: JSON.stringify({
          cuts: [2400, 2720],
          shots: [
            {
              framing: '特写',
              camera: '急推',
              action: '蓝色快切过渡镜（320 ms）',
              transition: '硬切',
              refs: ['场景-蓝闪'],
              videoPrompt: '极短蓝色闪回特写，强烈节奏切入',
              confidence: 'low',
            },
            {
              framing: '远景',
              camera: '缓慢拉远',
              action: '绿色收尾镜平稳延续至片尾',
              transition: '淡出',
              refs: ['场景-绿幕'],
              imagePrompt: '远景绿幕开阔构图',
              videoPrompt: '镜头缓慢后拉，绿幕稳定收尾',
              confidence: 'high',
            },
          ],
        }),
      },
    ],
    expectedIntervals: [
      { startMs: 0, endMs: 2400 },
      { startMs: 2400, endMs: 2720 },
      { startMs: 2720, endMs: 6000 },
    ],
    expectedAcceptedCutsMs: [2400, 2720],
    expectedDeduplicatedCutsMs: [2400],
    expectedRejectedCutMs: [],
    expectedGaps: [],
    expectedCanAdoptWholeRun: true,
  },

  fabricatedTimestamps: {
    name: 'fabricated-timestamps',
    description: '视觉模型回复混入虚构切点（1234、2555）与越界切点（0、6000、-40、9999），离线校验拒绝虚构时间并保留合法半开区间',
    range: { startMs: 0, endMs: 6000 },
    sampledFrameMs: TWO_BATCH_FAST_CUT_FRAMES_MS,
    maxBatchFrames: 8,
    replies: [
      {
        batchIndex: 0,
        rawJson: JSON.stringify({
          cuts: [-40, 0, 1234, 2400, 3200],
          shots: [
            {
              framing: '中景',
              camera: '固定',
              action: '红色开场镜',
              transition: '硬切',
              refs: [],
              videoPrompt: '固定机位中景红色开场',
              confidence: 'high',
            },
          ],
        }),
      },
      {
        batchIndex: 1,
        rawJson: JSON.stringify({
          cuts: [2400, 2555, 2720, 6000, 9999],
          shots: [
            {
              framing: '特写',
              camera: '快切',
              action: '蓝色快切镜',
              transition: '硬切',
              refs: [],
              videoPrompt: '蓝色快切特写闪过',
              confidence: 'low',
            },
            {
              framing: '全景',
              camera: '稳定平摇',
              action: '绿色收尾镜',
              transition: '硬切',
              refs: [],
              videoPrompt: '绿色全景稳定平摇至结尾',
              confidence: 'high',
            },
          ],
        }),
      },
    ],
    expectedIntervals: [
      { startMs: 0, endMs: 2400 },
      { startMs: 2400, endMs: 2720 },
      { startMs: 2720, endMs: 6000 },
    ],
    expectedAcceptedCutsMs: [2400, 2720],
    expectedDeduplicatedCutsMs: [2400],
    expectedRejectedCutMs: [-40, 0, 1234, 3200, 2555, 6000, 9999],
    expectedGaps: [],
    expectedCanAdoptWholeRun: true,
  },

  badBatchMalformedJson: {
    name: 'bad-batch-malformed-json',
    description: '三批分析中第 2 批返回截断 JSON，保留首尾两批可预览分镜并标出缺口 [2200, 4200)，禁止整批采纳',
    range: { startMs: 0, endMs: 6000 },
    sampledFrameMs: THREE_BATCH_FAST_CUT_FRAMES_MS,
    maxBatchFrames: 8,
    replies: [
      {
        batchIndex: 0,
        rawJson: JSON.stringify({
          cuts: [],
          shots: [
            {
              framing: '中景',
              camera: '固定',
              action: '红色开场镜前半段',
              transition: '延续',
              refs: [],
              videoPrompt: '红色中景稳定保持',
              confidence: 'high',
            },
          ],
        }),
      },
      {
        batchIndex: 1,
        rawJson: '{"cuts": [2400, 2720], "shots": [{"framing": "特写", "videoPrompt": "truncated...',
      },
      {
        batchIndex: 2,
        rawJson: JSON.stringify({
          cuts: [],
          shots: [
            {
              framing: '远景',
              camera: '缓拉',
              action: '绿色尾段镜头',
              transition: '淡出',
              refs: [],
              videoPrompt: '绿色远景缓慢后拉结束',
              confidence: 'high',
            },
          ],
        }),
      },
    ],
    expectedIntervals: [
      { startMs: 0, endMs: 2200 },
      { startMs: 4200, endMs: 6000 },
    ],
    expectedAcceptedCutsMs: [],
    expectedDeduplicatedCutsMs: [],
    expectedRejectedCutMs: [],
    expectedGaps: [{ startMs: 2200, endMs: 4200 }],
    expectedCanAdoptWholeRun: false,
  },

  badBatchSchemaInvalid: {
    name: 'bad-batch-schema-invalid',
    description: '第 2 批返回空 videoPrompt（违反必填约束），保留首尾可预览分镜与缺口并禁止整批采纳',
    range: { startMs: 0, endMs: 6000 },
    sampledFrameMs: THREE_BATCH_FAST_CUT_FRAMES_MS,
    maxBatchFrames: 8,
    replies: [
      {
        batchIndex: 0,
        rawJson: JSON.stringify({
          cuts: [],
          shots: [
            {
              framing: '中景',
              camera: '固定',
              action: '红色开场镜',
              transition: '延续',
              refs: [],
              videoPrompt: '红色中景稳定保持',
              confidence: 'high',
            },
          ],
        }),
      },
      {
        batchIndex: 1,
        rawJson: JSON.stringify({
          cuts: [2400],
          shots: [
            {
              framing: '特写',
              camera: '急推',
              action: '蓝色快切镜',
              transition: '硬切',
              refs: [],
              videoPrompt: '',
            },
          ],
        }),
      },
      {
        batchIndex: 2,
        rawJson: JSON.stringify({
          cuts: [],
          shots: [
            {
              framing: '远景',
              camera: '缓拉',
              action: '绿色收尾镜',
              transition: '淡出',
              refs: [],
              videoPrompt: '绿色远景缓慢后拉结束',
              confidence: 'high',
            },
          ],
        }),
      },
    ],
    expectedIntervals: [
      { startMs: 0, endMs: 2200 },
      { startMs: 4200, endMs: 6000 },
    ],
    expectedAcceptedCutsMs: [],
    expectedDeduplicatedCutsMs: [],
    expectedRejectedCutMs: [],
    expectedGaps: [{ startMs: 2200, endMs: 4200 }],
    expectedCanAdoptWholeRun: false,
  },

  singleFrameClip: {
    name: 'single-frame-clip',
    description: '单帧短片（[0, 40)）产出唯一半开区间并标注无法判断运镜局限',
    range: { startMs: 0, endMs: 40 },
    sampledFrameMs: [0],
    maxBatchFrames: 8,
    replies: [
      {
        batchIndex: 0,
        rawJson: JSON.stringify({
          cuts: [],
          shots: [
            {
              framing: '静帧中景',
              camera: '单帧无法判断',
              action: '单帧红底静画',
              transition: '无',
              refs: [],
              imagePrompt: '单帧红底静画',
              videoPrompt: '保持静帧构图，轻微光影浮动',
              confidence: 'high',
            },
          ],
        }),
      },
    ],
    expectedIntervals: [{ startMs: 0, endMs: 40 }],
    expectedAcceptedCutsMs: [],
    expectedDeduplicatedCutsMs: [],
    expectedRejectedCutMs: [],
    expectedGaps: [],
    expectedCanAdoptWholeRun: true,
  },
} satisfies Record<string, VisualReplyScenarioFixture>
