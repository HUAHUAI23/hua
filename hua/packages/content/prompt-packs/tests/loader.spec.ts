/** Markdown 分段、模块标识和默认启用状态。 */
import { describe, expect, test } from 'vitest'
import { parseModules } from '../src/loader.ts'

describe('prompt module Markdown', () => {
  test('drops the preamble and metadata, retaining authored order and normalized bodies', () => {
    const source = '# Notes\n\n## [z] Last\n<!-- enabled: false -->\nabc\n\n## [a] First\n正文\n'
    const modules = parseModules(source, 'sample.md')
    expect(modules).toEqual([
      {
        key: 'z', name: 'Last', content: 'abc', isEnabled: false,
        digest: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      },
      { key: 'a', name: 'First', content: '正文', isEnabled: true, digest: 'd661c3d96d53ebc0ca8a55aae24b5df4a4d1bf28d37337b982fe8ebf54846eeb' },
    ])
    expect(parseModules(source.replaceAll('\n', '\r\n'), 'sample.md')).toEqual(modules)
  })

  test.each(['~~~~', '````'])('keeps headings and disabled markers inside %s fences', fence => {
    const example = [fence + 'markdown', fence.slice(1), '## Example', '<!-- enabled: false -->', fence].join('\n')
    const modules = parseModules(`## [a] A\n${example}\n## [b] B\nBody`, 'sample.md')
    expect(modules).toHaveLength(2)
    expect(modules[0]).toMatchObject({ content: example, isEnabled: true })
  })

  test.each([
    ['## [a] A\nOne\n## [a] B\nTwo', 'duplicate module key a'],
    ['## [a] A\nOne\n## [b] A\nTwo', 'duplicate module name A'],
    ['## Missing key\nBody', 'expected ## [key] name'],
    ['## [a] Empty\n## [b] B\nBody', 'empty module a'],
    ['## [a] Off\n<!-- enabled: false -->\nBody', 'no enabled modules'],
    ['# Preamble', 'no enabled modules'],
    ['## [a] A\n~~~', 'unclosed code fence'],
  ])('reports the file and invalid section for %s', (source, reason) => {
    expect(() => parseModules(source, 'sample.md')).toThrow(`sample.md: ${reason}`)
  })
})
