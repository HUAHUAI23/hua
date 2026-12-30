/**
 * A tool name reaches every provider and relay the person may connect. One that a relay cannot
 * take fails the whole turn there (docs/design/agent-plaza/13 §1), so every name stays inside what
 * all of them accept.
 */
import { expect, test } from 'bun:test'

import { createCapabilityPacks } from '../modules/agent-capabilities'
import { createAgentCatalog } from '../modules/agent-apps/catalog'
import { modelToolNames, toolNameProblem } from '../modules/agent-kernel/public/tool-names'

const inert = new Proxy({}, { get: () => new Proxy({}, { get: () => async () => undefined }) }) as never

test('every tool an agent offers has a name every provider and known relay accepts', () => {
  const packs = createCapabilityPacks({ production: inert, room: inert })
  const catalog = createAgentCatalog(packs)
  const agents = [...catalog.list(), catalog.get('editroom')!]
  expect(agents.length).toBeGreaterThan(0)
  const names = agents.flatMap(agent => [...modelToolNames(agent), ...agent.tools.map(entry => entry.tool.name)])
  expect([...new Set(names)].flatMap(name => toolNameProblem(name) ?? [])).toEqual([])
  // Names a tool went by stay findable but never reach a model.
  expect(agents.flatMap(agent => agent.tools.flatMap(entry => entry.tool.formerNames ?? [])).filter(name => names.includes(name))).toEqual([])
})

test('the rule names what is wrong', () => {
  expect(toolNameProblem('read_ref')).toBeUndefined()
  expect(toolNameProblem('read_reference')).toContain('"reference"')
  expect(toolNameProblem('读取')).toContain('letters, digits')
  expect(toolNameProblem('a'.repeat(65))).toContain('1–64')
})

test('video studio and editor select distinct tools on the same persisted workspace', () => {
  const catalog = createAgentCatalog(createCapabilityPacks({ production: inert, room: inert }))
  const video = catalog.get('aigc')!
  const editor = catalog.get('editroom')!
  expect(video.packs[0]).toMatchObject({ name: 'video-studio', key: 'production' })
  expect(editor.packs[0]).toMatchObject({ name: 'editing', key: 'production' })
  const names = (agent: typeof video) => agent.tools.map(t => t.tool.name)
  for (const name of ['generate_shot_videos', 'handoff_editroom', 'return_pickup']) {
    expect(names(video)).toContain(name)
    expect(names(editor)).not.toContain(name)
  }
  for (const name of ['write_edit', 'propose_pickup', 'import_attachment', 'measure_audio']) {
    expect(names(editor)).toContain(name)
    expect(names(video)).not.toContain(name)
  }
})
