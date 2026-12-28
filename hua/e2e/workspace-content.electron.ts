/** 桌面上的工作区切换、纯文字创作与旧数据恢复。 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'

test('工作区隔离，同域画布共用角色，旧资产重启后归属稳定', async () => {
  test.setTimeout(150_000)
  await withApp(async app => {
    await app.resizeWindow(1360, 840)
    const panel = (name: RegExp) => app.page.getByRole('navigation', { name: /^(Global panels|全局面板)$/u }).getByRole('button', { name }).click()
    const button = (name: RegExp) => app.page.getByRole('button', { name, exact: true })
    const showAllWorkspaces = async () => {
      await button(/Filter by workspace|按工作区筛选/u).click()
      await app.page.getByRole('menuitem', { name: /^(All workspaces|全部工作区)$/u }).click()
    }
    const shot = (name: string) => app.page.screenshot({ animations: 'disabled', path: test.info().outputPath(name + '.png') })
    const rows = (sql: string, ...params: string[]) => {
      const db = new DatabaseSync(join(app.home, 'hua.db'), { readOnly: true })
      try { return db.prepare(sql).all(...params) } finally { db.close() }
    }
    const write = async (title: string) => {
      await panel(/^(Writing|文字创作)$/u)
      await expect(app.page.getByRole('button', { name: /Filter by workspace|按工作区筛选/u })).toBeVisible()
      await app.page.getByTestId('playbooks-new-script-card').click()
      const modal = app.page.getByTestId('create-script-modal')
      await modal.getByTestId('create-script-title').fill(title)
      await modal.getByTestId('create-script-story').fill('风雪将至，林岚收到了来自海边的信。')
      await modal.getByRole('button', { name: /^(Create work|新建作品)$/u }).click()
      await expect(app.page.getByTestId('script-detail-title')).toHaveText(title)
      await app.page.getByTestId('script-detail-back').click()
    }
    const role = async (workspace: RegExp, description: string) => {
      await expect(button(/^(Choose workspace|选择工作区)$/u)).toHaveText(workspace)
      await app.openCanvas()
      await app.openAssetsBoard()
      await expect(app.page.getByTestId('hua-assets-empty')).toBeVisible()
      await app.page.getByTestId('hua-assets-board').getByRole('button', { name: /^(New|新建)$/u }).click()
      await app.page.getByPlaceholder(/Enter a clear name|输入清晰/u).fill('林岚')
      await app.page.getByPlaceholder(/Describe appearance|补充外貌/u).fill(description)
      await button(/^(Create asset|创建资产)$/u).click()
      await expect(app.page.getByTestId('hua-asset-detail-panel')).toContainText('林岚')
    }
    // 首次导航前等默认工作区的空会话出现，切换后再核对新会话和目录归属。
    const session = app.page.locator('[data-row-key^="session:"]')
    await expect(session).toBeVisible()
    const original = await session.getAttribute('data-row-key')
    if (!original) throw new Error('未找到默认工作区的会话')
    await write('海边来信')
    expect(rows('SELECT id FROM canvases')).toHaveLength(0)
    await role(/^(Default workspace|默认工作区)$/u, '守塔人')
    await panel(/^(Assets|资产)$/u)
    await expect(app.page.getByTestId('hua-assets-list')).toContainText('林岚')
    await app.openCanvas()
    const [first, second] = rows('SELECT id,project_id FROM canvases ORDER BY created_at,id')
    expect(first?.project_id).toBeTruthy()
    expect(second?.project_id).toBe(first?.project_id)
    expect(rows('SELECT scope_id FROM story_assets')).toEqual([{ scope_id: first?.project_id }])

    const path = join(app.home, '雪原')
    await mkdir(path)
    await app.page.keyboard.press('ControlOrMeta+o')
    const picker = app.page.getByRole('dialog')
    await picker.getByText('雪原', { exact: true }).click()
    await picker.getByRole('button', { name: /^(Open|打开) 雪原$/u }).click()
    await expect(button(/^(Choose workspace|选择工作区)$/u)).toHaveText('雪原')
    await expect(session).toHaveAttribute('aria-selected', 'true')
    await expect(session).not.toHaveAttribute('data-row-key', original)
    await role(/^雪原$/u, '列车长')
    const snow = rows('SELECT project_id FROM canvas_workspaces WHERE path=?', path)[0]?.project_id
    expect(snow).toBeTruthy()
    expect(rows("SELECT scope_id FROM story_assets WHERE description='列车长'")).toEqual([{ scope_id: snow }])
    await panel(/^(Assets|资产)$/u)
    const roles = app.page.getByTestId(/^hua-library-story-/u)
    await expect(roles).toHaveCount(2)
    const library = app.page.getByTestId('hua-library')
    await library.getByRole('button', { name: /^(Workspace |工作区 )/u }).click()
    await app.page.getByRole('menuitem', { name: '雪原' }).click()
    await expect(roles).toHaveCount(1)
    await library.getByRole('button', { name: /^(Canvas |所属画布 )/u }).click()
    await app.page.getByRole('menuitem', { name: /Untitled canvas|未命名画布/u }).click()
    await library.getByRole('searchbox').fill('列车长')
    await expect(roles).toHaveCount(1)
    await expect(roles).toContainText('雪原')
    await roles.getByRole('button').click()
    await expect(app.page.getByTestId('hua-asset-detail-panel')).toContainText('列车长')
    await write('雪原夜车')
    expect(rows('SELECT title,scope_id FROM scripts ORDER BY title')).toEqual([
      { title: '海边来信', scope_id: first?.project_id },
      { title: '雪原夜车', scope_id: snow },
    ])
    await expect(app.page.getByTestId(/^playbook-script-card-/u)).toHaveCount(1)
    await showAllWorkspaces()
    await expect(app.page.getByTestId(/^playbook-script-card-/u)).toHaveCount(2)
    await expect(app.page.getByTestId(/^playbook-script-card-/u).filter({ hasText: '雪原夜车' })).toContainText('雪原')
    await shot('writing')
    expect(rows('SELECT DISTINCT project_id FROM canvases')).toHaveLength(2)
    const assets = rows('SELECT id,scope_id,name,ref_key,description FROM story_assets ORDER BY id')
    expect(assets).toHaveLength(2)
    expect(assets[0]?.scope_id).not.toBe(assets[1]?.scope_id)
    expect(assets[0]?.ref_key).toBe(assets[1]?.ref_key)

    // 复原旧版独立画布的数据布局，保留其主会话。
    const db = new DatabaseSync(join(app.home, 'hua.db'))
    try {
      db.exec('BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON')
      for (const table of ['story_assets', 'story_asset_variants']) {
        db.prepare(`UPDATE ${table} SET scope_kind='canvas',scope_id=? WHERE scope_id=?`).run(String(first?.id), String(first?.project_id))
      }
      db.prepare('UPDATE canvases SET project_id=NULL WHERE id=?').run(String(first?.id))
      db.exec('COMMIT')
    } finally {
      db.close()
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      await app.restart()
      await panel(/^(Canvas|画布)$/u)
      await showAllWorkspaces()
      await expect(button(/^(Untitled canvas|未命名画布)/u)).toHaveCount(3)
      expect(rows('SELECT id,scope_id,name,ref_key,description FROM story_assets ORDER BY id')).toEqual(assets)
      expect(rows("SELECT id FROM story_asset_variants WHERE scope_kind='canvas'")).toHaveLength(0)
      if (attempt === 0) await shot('canvases')
    }
  })
})
