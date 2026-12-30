/**
 * The agent's shot is a generation unit (docs/design/agent-plaza/11 §1): nothing it reads may count
 * a video's length in shots, or the orchestrator dictates shot counts to the storyboard again.
 * These phrasings once did; they stay out of guides, tools, pack notes and prompt packs.
 */
import { describe, expect, test } from 'bun:test'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const root = join(import.meta.dir, '../../..')
const sources = async (): Promise<Array<{ file: string; text: string }>> => {
  const files = [
    'modules/agent-apps/aigc/guides.ts', 'modules/agent-apps/aigc/manifest.ts', 'modules/agent-capabilities/video-studio/pack.ts',
    ...(await readdir(join(root, 'modules/agent-capabilities/video-studio/tools'))).filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map(name => `modules/agent-capabilities/video-studio/tools/${name}`),
    ...(await readdir(join(root, 'modules/agent/chains/prompt-pack'), { recursive: true })).filter(name => name.endsWith('.md'))
      .map(name => `modules/agent/chains/prompt-pack/${name}`),
  ]
  return Promise.all(files.map(async file => ({ file, text: await readFile(join(root, file), 'utf8') })))
}

const retired = [/六到九个镜头/, /\d+\s*(?:到|至|-|–)\s*\d+\s*个镜头/, /takes \d+ to \d+ shots/i, /\b(?:six|\d+) to (?:nine|\d+) shots\b/i, /长到足以看清/]

describe('shot counts', () => {
  test('no guide, tool or prompt counts a length in shots', async () => {
    const hits = (await sources()).flatMap(({ file, text }) => retired.filter(pattern => pattern.test(text)).map(pattern => `${file}: ${pattern}`))
    expect(hits).toEqual([])
  })
})
