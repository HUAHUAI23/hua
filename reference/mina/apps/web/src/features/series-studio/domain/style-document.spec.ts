import { expect, test } from 'bun:test'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import { draftFrom, styleDocumentText } from './style-document'

const labels = { summary: '项目风格', imagePrompt: '画面风格', imageNegative: '画面避免内容', videoPrompt: '镜头与动态', videoNegative: '镜头与动态避免内容', referenceNotes: '参考说明' }

test('the shared document preserves literal field content and fixed headings across incremental revisions', () => {
  const first = draftFrom({ summary: '暖色电影感', image: { prompt: '自然光\n## 这是正文里的文字' }, video: { prompt: '缓慢推进' }, referenceNotes: ['参考 A', '参考 B'] })
  const second = { ...first, imagePrompt: '冷色自然光\n## 这是正文里的文字' }
  const third = { ...second, videoPrompt: '固定镜头' }
  const before = styleDocumentText(second, labels), after = styleDocumentText(third, labels)
  expect(styleDocumentText(first, labels)).toContain('## 画面风格\n\n自然光\n## 这是正文里的文字')
  expect(before).toContain('## 参考说明\n\n参考 A\n参考 B')
  expect(after).toContain('## 镜头与动态\n\n固定镜头')
  expect(after).toContain('冷色自然光')
  const diff = computeDocumentDiff({ before, after, fromVersion: 2, toVersion: 3 })
  expect(diff.stats.addedLines).toBe(1)
  expect(diff.stats.deletedLines).toBe(1)
  expect(before.split('\n').filter(line => line.startsWith('## '))).toEqual(after.split('\n').filter(line => line.startsWith('## ')))
})
