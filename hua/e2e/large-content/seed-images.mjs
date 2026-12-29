/** 在两次启动之间用普通 Node 导入图片，避免把 sharp 加载到 Electron。 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { claimDataDirectory, Config, HuaDatabase, resolveConfig } from '../../packages/foundation/db/lib/types/index.js'
import { Store } from '../../packages/media/media-store/lib/types/store.js'
import { Config as MediaConfig } from '../../packages/media/media-store/lib/types/types.js'

const sharp = createRequire(new URL('../../packages/media/media-store/package.json', import.meta.url))('sharp')

/**
 * @param {string} home - 已完成首次启动的临时目录。
 * @param {string[]} projects - 当前工作区的项目 ID。
 * @returns {Promise<void>} 所有原件与引用写入并释放数据库锁后结束。
 */
export async function seedImages(home, projects) {
  const config = resolveConfig(Config({}), { HUA_HOME: home })
  const release = await claimDataDirectory(config.path, 'cli')
  try {
    const db = HuaDatabase.open(config)
    try {
      db.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
      db.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
      const store = new Store(db, home, MediaConfig({}))
      store.registerOwnerKind('library_upload', 'backup')
      store.registerOwnerScope('library_upload', id => id)
      const signal = new AbortController().signal
      for (let i = 0; i < 2000; i++) {
        const background = { r: i % 256, g: Math.floor(i / 256) * 32, b: (i * 31) % 256 }
        const png = await sharp({ create: { width: 320, height: 180, channels: 3, background } }).png().toBuffer()
        await store.importStream(new Blob([png]).stream(), {
          purpose: 'upload', mimeHint: 'image/png', signal,
          owner: { kind: 'library_upload', id: projects[i % projects.length], role: `海港-${i}.png` },
        })
      }
      const ids = new Set()
      let cursor
      do {
        const page = store.list({ limit: 100, cursor })
        for (const item of page.items) ids.add(item.id)
        cursor = page.next
      } while (cursor)
      assert.equal(ids.size, 2000)
    } finally {
      db.close()
    }
  } finally {
    release()
  }
}
