/** 用首次启动的数据库快照检查 hua profile 与会话插件的迁移清单。 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'

function versions(path: string) {
  const database = new DatabaseSync(path, { readOnly: true })
  try {
    return database.prepare('SELECT module, version FROM hua_migrations ORDER BY module, version').all()
  } finally {
    database.close()
  }
}

test('hua profile 与会话工具注册时没有待执行迁移', async () => {
  await withApp(async ({ home, openCanvas, chat, page }) => {
    await openCanvas()
    await chat('讲一个雨夜灯塔的故事')
    await expect(page.locator('.react-flow__node [data-author="agent"]')).toBeVisible()

    // 全新目录中，hua-db 在提供服务时同步备份。此时依赖它的插件还没有注册迁移。
    const backups = join(home, 'backups')
    const first = readdirSync(backups).filter(name => name.startsWith('hua-') && name.endsWith('.db')).sort()[0]
    if (!first) throw new Error('未找到首次启动备份')
    const before = versions(join(backups, first))
    expect(before).toContainEqual(expect.objectContaining({ module: 'asset_image_requests' }))
    expect(versions(join(home, 'hua.db'))).toEqual(before)
  })
})
