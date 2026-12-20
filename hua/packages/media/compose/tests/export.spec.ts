import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { exportMovie } from '../src/export.ts'

it('取消选择、中断或原件截短均保留目标，只有完整复制才替换', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hua-export-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'original')
  const target = join(dir, 'movie.mp4')
  await writeFile(source, 'movie')
  await writeFile(target, 'old')
  const choose = async () => target
  const { signal } = new AbortController()
  expect(await exportMovie(source, 5, signal, async () => '')).toBe('cancelled')
  await expect(exportMovie(source, 5, AbortSignal.abort(), choose)).rejects.toThrow('HUA_COMPOSE_EXPORT_FAILED')
  await expect(exportMovie(source, 6, signal, choose)).rejects.toThrow('HUA_COMPOSE_EXPORT_FAILED')
  expect(await readFile(target, 'utf8')).toBe('old')
  expect(await readdir(dir)).toHaveLength(2)
  expect(await exportMovie(source, 5, signal, choose)).toBe('saved')
  expect(await readFile(target, 'utf8')).toBe('movie')
  expect(await readFile(source, 'utf8')).toBe('movie')
})
