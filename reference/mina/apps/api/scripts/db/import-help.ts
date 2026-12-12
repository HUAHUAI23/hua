/** Imports docs/help/<locale>/*.md as help article drafts. Publish them from 帮助发布 in the admin console. */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { HelpLocaleSchema } from '@mina/contracts/modules/product-help'

import { apiEnv } from '../../src/config/env'
import type { MinaDbClient } from '../../src/db/client'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { importHelpArticles, parseHelpArticleFile, type HelpArticleFile } from '../../src/modules/product-help/content/article-files'
import { HelpContentService } from '../../src/modules/product-help/content/content.service'
import { HelpContentStore } from '../../src/modules/product-help/content/snapshot'
import { HelpRepository } from '../../src/modules/product-help/help.repository'
import type { HelpIndexService } from '../../src/modules/product-help/retrieval/index.service'

const root = resolve(process.argv[2] ?? join(import.meta.dir, '../../../../docs/help'))
const files: HelpArticleFile[] = []
for (const entry of readdirSync(root, { withFileTypes: true })) {
  const locale = HelpLocaleSchema.safeParse(entry.name)
  if (!entry.isDirectory() || !locale.success) continue
  for (const name of readdirSync(join(root, entry.name)).filter(file => file.endsWith('.md')).sort()) {
    const path = join(root, entry.name, name)
    files.push(parseHelpArticleFile(readFileSync(path, 'utf8'), locale.data, path))
  }
}

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  const repository = new HelpRepository(drizzle({ client }) as unknown as MinaDbClient)
  // Importing touches neither the index nor models: those belong to publishing and answering.
  const content = new HelpContentService(repository, new HelpContentStore(repository), undefined as unknown as HelpIndexService, { platformModels: async () => [] })
  const result = await importHelpArticles(content, { userId: 'help-import', accountId: 'help-import', role: 'admin' }, files)
  console.log(`Help articles from ${root}: ${files.length} files, ${result.created} new articles, ${result.saved} saved, ${result.unchanged} unchanged. Publish them from 帮助发布.`)
} finally { await client.end({ timeout: 1 }) }
