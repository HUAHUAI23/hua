import { audioGraphFor } from '@hua/compose'
import { expect, it } from 'vitest'
import { project } from './fixture.ts'

it('按画面叠化同步交叉淡化原声，并把附加轨按偏移混入', () => {
  const { edl } = project()
  const graph = audioGraphFor(edl)
  expect(graph).toContain('[0:a:0]atrim=duration=5.000000')
  expect(graph).toContain('[clip0][clip1]acrossfade=d=1.000000:c1=tri:c2=tri[timeline1]')
  expect(graph).toContain('[2:a:0]atrim=start=0.000000:end=5.000000')
  expect(graph).toContain('volume=0.800000,adelay=5000:all=1,apad,atrim=duration=8.000000[track0]')
  expect(graph).toContain('amix=inputs=2:duration=longest:dropout_transition=0:normalize=0')
  expect(graph).toContain('alimiter=limit=0.95,apad,atrim=duration=8.000000[audio]')
})

it('硬切使用串联并保持片尾与画面时长一致', () => {
  const { edl } = project()
  const graph = audioGraphFor({ ...edl, tracks: [], clips: edl.clips.map(clip => ({ ...clip, dissolveMs: 0 })) })
  expect(graph).toContain('[clip0][clip1]concat=n=2:v=0:a=1[timeline1]')
  expect(graph).toContain('[timeline1]alimiter=limit=0.95,apad,atrim=duration=9.000000[audio]')
})
