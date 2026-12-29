/** 从已交付的桌面数据启动，继续原会话，再从同一目录重启。 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync } from 'node:zlib'
import { expect, test } from 'playwright/test'
import { projectDir } from '../../packages/session/session-persistence-jsonl/src/format.ts'
import { compressZstdFrame } from '../../packages/session/session-persistence-jsonl/src/zstd.ts'
import { withApp } from './fixtures.ts'
import { createScriptedLlmServer } from './fixtures/three-shot-llm.ts'
import { loadSampleShotMp4, SAMPLE_SHOT_METADATA } from './fixtures/three-shot-media.ts'

const fixtures = join(import.meta.dirname, 'fixtures', 'upgrades')
const workspace = (home: string) => join(home, 'Documents', 'deepseek-harness', 'default-workspace')

async function install(home: string, revision: string) {
  const base = join(fixtures, revision)
  const cwd = workspace(home)
  await mkdir(cwd, { recursive: true })
  const storage = join(home, 'dsh', 'storages')
  await mkdir(storage, { recursive: true })
  const registry = await readFile(base + '.workspace.json', 'utf8')
  await writeFile(join(storage, 'workspace.json'), registry.replace('"/default-workspace"', JSON.stringify(cwd)))
  await writeFile(join(home, 'hua.db'), gunzipSync(await readFile(base + '.db.gz')))
  const db = new DatabaseSync(join(home, 'hua.db'))
  try {
    if (revision === '56b5875a0') db.prepare("UPDATE canvas_workspaces SET path=? WHERE path='/default-workspace'").run(cwd)
  } finally {
    db.close()
  }

  const log = await readFile(base + '.jsonl', 'utf8')
  const start = log.indexOf('\n') + 1
  const header = JSON.parse(log.slice(0, start)) as { id: string; version: number }
  const folder = join(projectDir(join(home, 'dsh', 'sessions'), cwd), header.id)
  await mkdir(folder, { recursive: true })
  // 会话列表只读取第一个压缩帧，事件从下一帧开始。
  await writeFile(join(folder, `session.v${header.version}.jsonl.zstd`), Buffer.concat([
    await compressZstdFrame(JSON.stringify({ ...header, cwd }) + '\n'),
    await compressZstdFrame(log.slice(start)),
  ]))

  const media = [['png', await readFile(join(fixtures, 'map.png'))], ['mp4', await loadSampleShotMp4()]] as const
  for (const [extension, bytes] of media) {
    const hash = createHash('sha256').update(bytes).digest('hex')
    const dir = join(home, 'media', hash.slice(0, 2), hash.slice(2, 4))
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, hash + '.' + extension), bytes)
  }
  if (revision === '24d0b4c84') {
    const existing = join(cwd, '知识库', '潮汐表')
    await mkdir(existing, { recursive: true })
    await writeFile(join(existing, '港口.md'), '保留我的修改')
  }
}

function checkRecords(home: string) {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const current = db.prepare(`SELECT c.id, c.project_id, c.session_id FROM canvases c
      JOIN canvas_workspaces w ON w.project_id=c.project_id WHERE w.path=?`).all(workspace(home))
    expect(current).toEqual([{ id: expect.any(String), project_id: expect.any(String), session_id: expect.any(String) }])
    const project = current[0]!.project_id
    expect(db.prepare('SELECT scope_kind,scope_id,name,description FROM story_assets').all()).toEqual([
      { scope_kind: 'project', scope_id: project, name: '林岚', description: '守塔人' },
    ])
    expect(db.prepare(`SELECT d.scope_id,d.kind,v.content FROM documents d JOIN document_versions v
      ON d.id=v.document_id AND d.current_version=v.version ORDER BY d.kind`).all()).toEqual([
      { scope_id: project, kind: 'script', content: '林岚登上灯塔。' },
      { scope_id: project, kind: 'storyboard', content: '01 空港\n02 灯塔' },
      { scope_id: project, kind: 'text', content: '海上起雾，灯塔亮起。' },
    ])
    expect(db.prepare('SELECT name,category,template FROM prompt_presets').all()).toEqual([
      { name: '镜头指令', category: '故事', template: '从{{开头}}写到{{结局}}。' },
    ])
    expect(db.prepare('SELECT id FROM knowledge_entries').all()).toEqual([])
    const history = db.prepare(`SELECT t.id,t.status,t.attempt,json_extract(t.origin_json,'$.canvasId') AS canvas,
      json_extract(t.draft_json,'$.params.prompt') AS prompt,m.mime FROM gen_tasks t
      LEFT JOIN gen_task_resources r ON r.task_id=t.id AND r.role='output'
      LEFT JOIN media_objects m ON m.id=r.media_id`).all()
    expect(history).toEqual([{ id: expect.any(String), status: 'succeeded', attempt: 1, canvas: current[0]!.id, prompt: '清晨空港', mime: 'image/png' }])
    const connection = db.prepare(`SELECT id, json_extract(record_json,'$.secretRef') AS ref FROM hua_connections
      WHERE json_extract(record_json,'$.upstream')='海风绘图' AND json_extract(record_json,'$.vendor')='volcengine'`).all()
    expect(connection).toEqual([{ id: expect.any(String), ref: expect.stringMatching(/^HUA_CONNECTION_/) }])
    return { current, history, connection }
  } finally {
    db.close()
  }
}

for (const revision of ['24d0b4c84', '2fc622f49', '56b5875a0']) {
  test(`${revision} 的作品、画布与对话在升级和重启后可继续使用`, async () => {
    test.setTimeout(150_000)
    let history = ''
    await withApp(async app => {
      const { home } = app
      const verify = async () => {
        const { page } = app
        await app.reopenCanvas(/潮汐分镜/u)
        const group = page.locator('[data-group-kind="node_group"]')
        await expect(group).toContainText('第一集分镜')
        await expect(group.locator('[data-group-member-count]')).toHaveAttribute('data-group-member-count', '4')
        const first = await app.waitForNode('01 空港')
        const second = await app.waitForNode('02 灯塔')
        expect((await first.boundingBox())!.x).toBeLessThan((await second.boundingBox())!.x)
        const uploads = page.locator('.react-flow__node-local_upload')
        await expect.poll(() => uploads.filter({ hasText: '海图' }).locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1)
        await expect.poll(() => uploads.locator('video').evaluate(el => (el as HTMLVideoElement).videoWidth)).toBe(SAMPLE_SHOT_METADATA.width)
        await expect(page.getByText('谁在灯塔里？', { exact: true })).toBeVisible()
        await expect(page.getByText('林岚在塔顶点灯。', { exact: true })).toBeVisible()

        const root = join(workspace(home), '知识库')
        const conflict = revision === '24d0b4c84'
        const folder = conflict ? '潮汐表 (2)' : '潮汐表'
        expect((await readdir(root)).sort()).toEqual(conflict ? ['潮汐表', folder] : [folder])
        expect(await readdir(join(root, folder))).toEqual(['港口.md'])
        expect(await readFile(join(root, folder, '港口.md'), 'utf8')).toBe('午夜退潮。\n')
        if (conflict) expect(await readFile(join(root, '潮汐表', '港口.md'), 'utf8')).toBe('保留我的修改')
        return checkRecords(home)
      }

      const verifyWork = async () => {
        const { page } = app
        await app.openAssetsBoard()
        await app.expectAssetVisible('林岚')
        await page.getByRole('navigation', { name: /^(Global panels|全局面板)$/u }).getByRole('button', { name: /^(Writing|文字创作)$/u }).click()
        const card = page.getByTestId(/^playbook-script-card-/u)
        await expect(card).toContainText('海雾')
        await expect(card.getByRole('img', { name: /2\/4/u })).toBeVisible()
        await card.click()
        await expect(page.getByTestId('script-detail-title')).toHaveText('海雾')
        await page.getByTestId('writing-episode').click()
        await expect(page.getByRole('menuitem').filter({ hasText: /起雾|归航/u })).toHaveText([/起雾/u, /归航/u])
        await page.keyboard.press('Escape')
        await page.getByTestId('script-detail-back').click()
        await expect(card).toBeVisible()
      }

      const before = await verify()
      await app.chat('后来呢？')
      await expect(app.page.getByText('Hua mock reply', { exact: true })).toBeVisible()
      expect(history).toMatch(/谁在灯塔里？.*林岚在塔顶点灯。.*后来呢？/su)
      await verifyWork()
      await app.restart()
      expect(await verify()).toEqual(before)
      await expect(app.page.getByText('后来呢？', { exact: true })).toBeVisible()
      await expect(app.page.getByText('Hua mock reply', { exact: true })).toBeVisible()
      await verifyWork()
    }, {
      prepareHome: home => install(home, revision),
      imageConnection: false,
      llm: ({ apiKey, defaultReply }) => createScriptedLlmServer({ apiKey }, blocks => {
        const text = blocks.map(block => block.text).join('\n')
        if (text.includes('后来呢？')) history = text
        return defaultReply
      }),
    })
  })
}
