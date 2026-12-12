import { expect, test } from 'bun:test'

import { ANALYSIS_DIGEST_BUDGET_CHARS, episodeAnalysisDigest } from './episode-digest'

const episode = (number: number, chars: number) => ({
  episodeNumber: number,
  scriptText: `第${number}集\n${'台词内容。'.repeat(Math.ceil(chars / 5))}`,
  title: `第 ${number} 集标题`,
})

test('the digest is bounded by its budget, not by the batch', () => {
  const small = episodeAnalysisDigest([episode(1, 40_000)], 'zh-Hans')
  const many = episodeAnalysisDigest(
    Array.from({ length: 40 }, (_unused, index) => episode(index + 1, 40_000)),
    'zh-Hans',
  )
  // 40 episodes of 40k characters is 1.6M of script; the ask stays small.
  expect(small.length).toBeLessThan(ANALYSIS_DIGEST_BUDGET_CHARS * 1.2)
  expect(many.length).toBeLessThan(ANALYSIS_DIGEST_BUDGET_CHARS * 2)
})

test('an excerpt keeps the opening and the ending of its episode', () => {
  const scriptText = `第1集\n${'开头。'.repeat(200)}${'结尾。'.repeat(200)}收束在这一句。`
  const digest = episodeAnalysisDigest([{ episodeNumber: 1, scriptText, title: '标题' }], 'zh-Hans', 400)
  expect(digest).toContain('第1集')
  expect(digest).toContain('收束在这一句。')
  expect(digest).toContain('……')
})

test('a short episode is carried whole, without an elision mark', () => {
  const digest = episodeAnalysisDigest([{ episodeNumber: 1, scriptText: '第1集\n很短的一集。', title: '标题' }], 'zh-Hans')
  // The instruction header explains the elision mark, so only the
  // episode body can say whether anything was actually elided.
  const body = digest.slice(digest.indexOf('### '))
  expect(body).toContain('很短的一集。')
  expect(body).not.toContain('……')
})

test('每集标题进入摘录，便于模型对齐集号', () => {
  const digest = episodeAnalysisDigest([episode(1, 100), episode(2, 100)], 'zh-Hans')
  expect(digest).toContain('第 1 集标题')
  expect(digest).toContain('第 2 集标题')
})
