import { describe,expect,test } from 'bun:test';

const root = new URL('./', import.meta.url)
const sources = async () => {
  const items: Array<{ path: string; source: string }> = []
  for await (const path of new Bun.Glob('**/*.ts').scan({ cwd: root.pathname })) {
    if (path.endsWith('.test.ts')) continue
    items.push({ path, source: await Bun.file(new URL(path, root)).text() })
  }
  return items
}

describe('screenwriting import boundaries', () => {
  test('the independent writing agent never imports production, canvas chat, or agent-chain internals', async () => {
    for (const file of await sources()) {
      expect(file.source.match(/modules\/(?:series|chat|agent)\//g) ?? []).toHaveLength(0)
    }
  })

  test('vendor SDK imports stay in the single gateway adapter', async () => {
    for (const file of await sources()) {
      if (['capability/ai-sdk-model-gateway.ts', 'capability/structured-output.ts'].includes(file.path)) continue
      expect(file.source.match(/from ['"](?:ai|@ai-sdk\/[^'"]+)['"]/g) ?? []).toHaveLength(0)
    }
  })

  test('the engine reads stage capabilities, never which template a stage came from', async () => {
    // Episode outlines and scripts are templates in method-pack; behaviour follows `episodic`,
    // `context` and the last stage. Only method assembly and storage may name a template or its
    // result types; the overview passes `preset` through to the UI as provenance.
    const assembly = ['services/script-playbooks.service.ts', 'playbooks.drizzle-repository.ts', 'services/scripts.service.ts']
    for (const file of await sources()) {
      if (file.path.startsWith('method-pack/') || assembly.includes(file.path)) continue
      expect([file.path, file.source.match(/\.preset\b|episode_beatsheet|episode_screenplay|episode_outline|episode_script/g) ?? []]).toEqual([file.path, []])
    }
  })

  test('runtime code never imports the build-time method compiler', async () => {
    for (const file of await sources()) {
      if (file.path.startsWith('method-pack/')) continue
      expect(file.source).not.toContain('method-pack/compile')
      expect(file.source).not.toContain('method-pack/loader')
    }
  })
})
