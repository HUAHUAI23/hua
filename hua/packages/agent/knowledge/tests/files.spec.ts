import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { openTestDatabase } from '@hua/db'
import { expect, it, onTestFinished } from 'vitest'
import { listFiles } from '../src/catalog.ts'
import { exportLegacy } from '../src/legacy.ts'
import { migrations } from '../src/migrations.ts'

const signal = new AbortController().signal

function fixture() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const workspace = dirname(path)
  const root = join(workspace, '知识库')
  return { database, workspace, root }
}

it('lists only workspace Markdown and text files, without creating directories or following links', async () => {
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

const body = '\uFEFF\r\n正文 \r\n🦊\t '

function legacy() {
  const setup = fixture()
  const db = setup.database
  const dispose = db.registerMigrations('knowledge', migrations.slice(0, 1))
  db.transaction(sql => {
    sql.exec(`
      INSERT INTO knowledge_collections VALUES
        ('1','场景',1,1,NULL,1,'d'), ('2','场/景',1,1,NULL,1,'d'), ('3','场:景',1,1,NULL,1,'d'),
        ('4','已删除',1,1,1,1,'d'), ('5','..',1,1,NULL,1,'d');
      INSERT INTO knowledge_entries VALUES
        ('2','1','text','海岸.md','另一份','2',1,1,NULL,1,'d'),
        ('3','1','text','CON','保留名','3',1,1,NULL,1,'d'),
        ('4','1','text','废弃','旧文','4',1,1,1,1,'d'),
        ('5','4','text','废弃','旧文','5',1,1,NULL,1,'d'),
        ('6','2','file','原件.txt','内容','6',1,1,NULL,1,'d');
      INSERT INTO cloud_outbox VALUES
        ('a','knowledge_entry','1',1,'upsert',0), ('b','knowledge_collection','1',1,'upsert',0),
        ('c','documents','1',1,'upsert',0);
    `)
    sql.run("INSERT INTO knowledge_entries VALUES ('1','1','file','海岸.markdown',?,'1',1,1,NULL,1,'d')", [body])
    sql.run("INSERT INTO knowledge_entries VALUES ('7','5','text',?,'长文','7',1,1,NULL,1,'d')", ['长'.repeat(255)])
  })
  dispose()
  db.registerMigrations('knowledge', migrations)
  return setup
}

it('upgrades v1, preserves bytes, sanitizes names, separates collisions and retires only legacy backup rows', () => {
  const { database, root, workspace } = legacy()
  mkdirSync(join(root, '场景'), { recursive: true })
  writeFileSync(join(root, '场景', '海岸.md'), '用户文件')
  exportLegacy(database, workspace)
  const folder = join(root, '场景 (2)')
  expect(readFileSync(join(root, '场景', '海岸.md'), 'utf8')).toBe('用户文件')
  expect(readFileSync(join(folder, '海岸.md'))).toEqual(Buffer.from(body))
  expect(readFileSync(join(folder, '海岸 (2).md'), 'utf8')).toBe('另一份')
  expect(readFileSync(join(folder, '_CON.md'), 'utf8')).toBe('保留名')
  expect(readFileSync(join(root, '场_景', '原件.txt'), 'utf8')).toBe('内容')
  expect(readdirSync(join(root, '场_景 (2)'))).toEqual([])
  expect(readdirSync(join(root, '_'))).toHaveLength(1)
  expect(existsSync(join(root, '已删除'))).toBe(false)
  expect(existsSync(join(folder, '废弃.md'))).toBe(false)
  expect(database.read(db => db.all('SELECT entity_type FROM cloud_outbox'))).toEqual([{ entity_type: 'documents' }])
  expect(database.read(db => db.all('SELECT * FROM knowledge_entries'))).toEqual([])
  writeFileSync(join(folder, '海岸.md'), '后来修改')
  exportLegacy(database, workspace)
  expect(readFileSync(join(folder, '海岸.md'), 'utf8')).toBe('后来修改')
  expect(existsSync(join(root, '场景 (3)'))).toBe(false)
})

it('keeps all source data until commit and resumes without overwriting intervening edits', () => {
  const { database, root, workspace } = legacy()
  database.transaction(db => { db.exec(`CREATE TRIGGER interrupt BEFORE DELETE ON knowledge_entries
    BEGIN SELECT RAISE(ABORT,'interrupt'); END;`) })
  expect(() => { exportLegacy(database, workspace) }).toThrow('interrupt')
  expect(database.read(db => db.all('SELECT * FROM knowledge_entries'))).toHaveLength(7)
  expect(database.read(db => db.all('SELECT * FROM cloud_outbox'))).toHaveLength(3)
  database.transaction(db => { db.exec('DROP TRIGGER interrupt') })
  const edited = join(root, '场景', '海岸.md')
  writeFileSync(edited, '手改')
  exportLegacy(database, workspace)
  expect(readFileSync(edited, 'utf8')).toBe('手改')
  expect(readFileSync(join(root, '场景', '海岸 (2).md'), 'utf8')).toBe('另一份')
  expect(readFileSync(join(root, '场景', '海岸 (3).md'), 'utf8')).toBe(body)
  expect(readdirSync(join(root, '场景'))).toHaveLength(4)
})

it('rejects a linked knowledge directory, leaves the destination untouched and retains the source', async () => {
  const { database, workspace, root } = legacy()
  const other = fixture()
  mkdirSync(other.root)
  symlinkSync(other.root, root, 'junction')
  expect(() => { exportLegacy(database, workspace) }).toThrow('链接')
  expect(database.read(db => db.all('SELECT * FROM knowledge_entries'))).toHaveLength(7)
  expect(readdirSync(other.root)).toEqual([])
  expect((await listFiles(workspace, 4, 10, signal)).files).toEqual([])
})
