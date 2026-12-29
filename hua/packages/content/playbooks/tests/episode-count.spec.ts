/** 总数识别沿用 mina revision-presentation.spec，原文还可按集号推断。 */
import { expect, it } from 'vitest'
import { detectEpisodeCount } from '../src/episode-count.ts'

it.each([
  ['本剧共 50 集，节奏紧凑。第 3 集出现反转。', 50],
  ['一部 80 集的竖屏剧', 80],
  ['A 40-episode series about a reunion.', 40],
  ['The story runs 24 episodes in total.', 24],
  ['总集数：十二', 12],
  ['第 3 集：重逢。Episode 12 ends on a cliffhanger.', undefined],
] as const)('大纲中只取明示的总集数 %s', (text, count) => {
  expect(detectEpisodeCount(text, false)).toBe(count)
})

it('原文可按集号推断，明确写出的总数优先', () => {
  expect(detectEpisodeCount('第一集抵达。第十二集失联。第两集返航。', true)).toBe(12)
  expect(detectEpisodeCount('全剧共 8 集。第十集', true)).toBe(8)
  expect(detectEpisodeCount('第一百零五集', true)).toBe(100)
  expect(detectEpisodeCount('Episode 3: The ferry', true)).toBe(3)
  expect(detectEpisodeCount('她在第三天收到信。', true)).toBeUndefined()
})
