import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { openTestDatabase } from '@hua/db'
import { expect, it, onTestFinished } from 'vitest'
import { listFiles } from '../src/catalog.ts'

const signal = new AbortController().signal

function fixture() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const workspace = dirname(path)
  const root = join(workspace, '知识库')
  return { database, workspace, root }
}

it('lists only library Markdown and text files, without creating directories or following links', async () => {
  const { workspace, root } = fixture()
  const other = fixture()
  expect(await listFiles(workspace, 5, 30, signal)).toEqual({ files: [], truncated: false })
  expect(existsSync(root)).toBe(false)
  mkdirSync(join(root, '一', '二'), { recursive: true })
  mkdirSync(other.root)
  writeFileSync(join(other.root, '其他.txt'), '其他工作区')
  writeFileSync(join(root, '一', '二', '山 谷.MD'), '正文')
  writeFileSync(join(root, '河流.txt'), '')
  writeFileSync(join(root, '录音.wav'), '')
  symlinkSync(other.root, join(root, '外部'), 'junction')
  const catalog = await listFiles(workspace, 2, 30, signal)
  expect(catalog.files).toHaveLength(2)
  expect(catalog.files).toContainEqual({ title: '山 谷', path: '知识库/一/二/山 谷.MD' })
  expect(catalog.files).toContainEqual({ title: '河流', path: '知识库/河流.txt' })
  expect(catalog.truncated).toBe(false)
  expect(await listFiles(workspace, 1, 30, signal)).toMatchObject({ truncated: true })
  expect(await listFiles(workspace, 10, 1, signal)).toMatchObject({ truncated: true })
  await expect(listFiles(workspace, 2, 30, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
})
