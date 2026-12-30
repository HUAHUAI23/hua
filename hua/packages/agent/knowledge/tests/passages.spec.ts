import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { libraryFixture } from './setup.ts'

const signal = new AbortController().signal

it('uses identical positions, version and original text for literal search and bounded reads', async () => {
  const { files, scope, at } = await libraryFixture()
  const text = '第一行\r\n🌊海风.*aBc\n尾声'
  const path = await files.create(scope, { kind: 'file', name: '外景', folder: '知识库', text })
  const { libraryId } = scope
  const [hit] = (await files.search(scope, '.*ABC', signal)).items
  expect.assert(hit)
  const { version, start, end } = hit.passage
  expect(hit.passage).toEqual({ libraryId, path, version, start: 5, end, text: '🌊海风.*aBc', relevance: 1 })
  const read = await files.passage(libraryId, path, { start, limit: end - start, version }, signal)
  expect(read).toEqual({ passage: hit.passage, nextStart: end })
  for (const range of [{ start: -1 }, { start: 6 }, { start: 5, limit: 1 }, { start: 1000 }, { limit: 0 }]) {
    await expect(files.passage(libraryId, path, range, signal)).rejects.toMatchObject({ code: 'knowledge/invalid-range' })
  }
  writeFileSync(at(path), '已变更')
  await expect(files.passage(libraryId, path, { start, version }, signal)).rejects.toMatchObject({ code: 'knowledge/stale' })
  expect((await files.search(scope, '.*ABC', signal)).items).toHaveLength(0)
  expect((await files.search(scope, '变更', signal)).items[0]?.passage.version).not.toBe(version)
})

it('finds a body-only match among 1000 local files on the first search', async () => {
  const { files, scope, at } = await libraryFixture({ maxScanEntries: 1500, maxFileBytes: 4096 })
  mkdirSync(at('知识库'))
  for (let i = 0; i < 1000; i++) {
    writeFileSync(at('知识库/场景' + String(i) + '.md'), '风向与潮位记录\n'.repeat(100) + (i === 999 ? '唯一灯塔' : ''))
  }
  const before = performance.now()
  const result = await files.search(scope, '唯一灯塔', signal)
  const elapsed = performance.now() - before
  expect(result).toMatchObject({ truncated: false, items: [{ passage: { path: '知识库/场景999.md', text: '唯一灯塔' } }] })
  console.info('首次搜索 1000 份资料耗时', Math.round(elapsed), 'ms')
})
