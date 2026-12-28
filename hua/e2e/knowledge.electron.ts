/** 真实桌面工作区、文件工具和 @ 文件引用共用同一份资料。 */
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { createScriptedLlmServer } from './fixtures/three-shot-llm.ts'

test('知识库按需创建，助手用文件工具维护并通过 @ 引用外部修改的资料', async () => {
  const path = '知识库/港口/灯塔.md'
  const create = '把灯塔的设定存入知识库'
  const update = '请核对并修改这份资料'
  const external = '外部编辑器写入的雾笛'
  let beforeRead = ''
  let result = ''
  const failures: string[] = []
  await withApp(async ({ openCanvas, page, chat, home }) => {
    await openCanvas()
    const cwd = join(home, 'Documents', 'deepseek-harness', 'default-workspace')
    expect(existsSync(join(cwd, '知识库'))).toBe(false)
    await chat(create)
    await expect(page.getByText('资料已创建', { exact: true })).toBeVisible()
    expect(failures).toEqual([])
    expect(await readFile(join(cwd, path), 'utf8')).toBe('港口灯塔')
    await writeFile(join(cwd, path), external)

    const input = page.locator('main[data-mode] aside [data-composer-input][contenteditable=true]')
    await input.fill(update + ' @灯塔')
    await page.getByRole('option', { name: /灯塔\.md/ }).click()
    await expect(input.locator('[data-composer-chip]')).toContainText('灯塔.md')
    await page.getByRole('button', { name: /^(Send message|发送消息)$/ }).click()
    await expect(page.getByText('资料已更新', { exact: true })).toBeVisible()
    expect(failures).toEqual([])
    expect(beforeRead).toContain('工作区知识库清单')
    expect(beforeRead).toContain(path)
    expect(beforeRead).not.toContain(external)
    expect(result).toContain(external)
    expect(await readFile(join(cwd, path), 'utf8')).toBe('外部编辑器写入的灯光')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      const turn = blocks.findLastIndex(block => block.text?.includes(create) || block.text?.includes(update))
      if (turn < 0) return '好的'
      const results = blocks.slice(turn).filter(block => block.type === 'tool_result')
      failures.push(...results.filter(block => block.is_error).map(block => JSON.stringify(block.content)))
      if (blocks[turn]?.text?.includes(create)) {
        return results.length ? '资料已创建' : { name: 'write', input: { file_path: path, content: '港口灯塔' } }
      }
      if (!results.length) {
        beforeRead = blocks.map(block => block.text).join('\n')
        return { name: 'grep', input: { pattern: '雾笛', path: '知识库' } }
      }
      if (results.length === 1) return { name: 'read', input: { file_path: path } }
      if (results.length === 2) {
        result = JSON.stringify(results[1]?.content)
        return { name: 'edit', input: { file_path: path, old_string: '雾笛', new_string: '灯光' } }
      }
      return '资料已更新'
    }),
  })
})

test('启动时把旧资料迁入已登记的默认工作区', async () => {
  await withApp(async ({ openCanvas, home, restart }) => {
    await openCanvas()
    const original = '\uFEFF# 灯塔\r\n夜景  \r\n'
    const db = new DatabaseSync(join(home, 'hua.db'))
    try {
      db.exec("INSERT INTO knowledge_collections (id,name,created_at,updated_at,rev,origin_device_id) VALUES ('c','场景',1,1,1,'d')")
      db.prepare("INSERT INTO knowledge_entries VALUES ('e','c','file','灯塔.md',?,'h',1,1,NULL,1,'d')").run(original)
    } finally {
      db.close()
    }
    await restart()
    const path = join(home, 'Documents', 'deepseek-harness', 'default-workspace', '知识库', '场景', '灯塔.md')
    await expect.poll(() => existsSync(path)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(original)
    const migrated = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      expect(migrated.prepare('SELECT * FROM knowledge_entries').all()).toEqual([])
    } finally {
      migrated.close()
    }
  })
})
