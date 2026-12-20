/** mina production.review 的单镜分块与参考镜头范围，使用 hua 的稳定镜号。 */
import { newChainRunId, type ChainIntents, type WatchObservation } from '@hua/chains'
import { ShotIdSchema } from '@hua/contracts'
import { newDocumentId } from '@hua/documents'
import { newMediaObjectId } from '@hua/ids'
import { expect, it } from 'vitest'
import { reviewMaterials } from '../src/production/review/evidence.ts'

const a = ShotIdSchema.parse('sh_aaaa')
const b = ShotIdSchema.parse('sh_bbbb')
const c = ShotIdSchema.parse('sh_cccc')
const intent: ChainIntents['review'] = {
  storyboard: { documentId: newDocumentId(), version: 1 }, shotIds: [b, a, c],
  subject: { kind: 'watch', runId: newChainRunId() }, requirements: '看运镜',
}
const first = '#shot 1 [sh_aaaa]\nduration: 12s\n---\n参考镜头: R2–R4\n办公室'
const second = '#shot 2 [sh_bbbb]\n---\nReference shots: R5-R6\n街道'
const content = [first, second].join('\n')
function segment(observation: string): WatchObservation {
  return { mediaId: newMediaObjectId(), fromMs: 500, toMs: 2000, observation, matches: [], differences: [], unknowns: [] }
}

it('选镜顺序独立于文档和观察顺序，不把无镜号或跨镜观察分配给某一镜', () => {
  const observations = [
    segment('sh_aaaa 推镜'), segment('静止'), segment('sh_bbbb 摇镜'), segment('sh_aaaa 和 sh_bbbb'),
  ]
  const shots = reviewMaterials(intent, content, { chain: 'watch', observations })
  expect(shots).toMatchObject([
    { shotId: b, storyboard: second, referenceShots: [5, 6], requirements: '看运镜', subject: { observations: ['0.5s–2s sh_bbbb 摇镜'] } },
    { shotId: a, storyboard: first, referenceShots: [2, 3, 4], subject: { observations: ['0.5s–2s sh_aaaa 推镜'] } },
    { shotId: c, storyboard: '', referenceShots: [], subject: { observations: [] } },
  ])
})

it('重复镜号或混入其他镜头的正文不可引用，不影响独立镜头', () => {
  const repeated = '#shot 3 [sh_aaaa]\n---\n走廊'
  const malformed = '#shot 4 [sh_cccc]\n---\n车站\n[sh_dddd]\n码头'
  const shots = reviewMaterials(intent, [content, repeated, malformed].join('\n'), { chain: 'watch', observations: [] })
  expect(shots.map(shot => shot.storyboard)).toEqual([second, '', ''])
})

it('单镜保留已观察的区间和未知项，排除其他镜号、缺画面标记和无效参考范围', () => {
  const observations = [
    { ...segment('推镜'), unknowns: ['声音'] }, segment('sh_bbbb 摇镜'), segment('NO_VIDEO_RECEIVED'),
  ]
  const shots = reviewMaterials({ ...intent, shotIds: [a] }, first.replace('R2–R4', 'R2–R42'), { chain: 'watch', observations })
  expect(shots).toMatchObject([{
    referenceShots: [], subject: { observations: ['0.5s–2s 推镜'], unknowns: ['声音'] },
  }])
})
