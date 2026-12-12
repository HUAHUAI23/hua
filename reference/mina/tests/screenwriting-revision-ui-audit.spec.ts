import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * docs/ui-design.md, checked mechanically on the revision and sync surfaces:
 * tokens only, the type and radius ladders, no decorative effects, project
 * components instead of native controls, labelled icon buttons, copy from i18n.
 */
const components = join(process.cwd(), 'apps/web/src/features/screenwriting/components')
const sources = Object.fromEntries(['revision-ui', 'DocumentRevisionBar', 'RevisionTargetPicker', 'RevisionMessageCard', 'ScriptSyncDialog', 'ScriptEpisodeStructureSheet']
  .map(name => [name, readFileSync(join(components, `${name}.tsx`), 'utf8')]))
const appendForm = readFileSync(join(components, 'EpisodeScopePicker.tsx'), 'utf8').split('function EpisodeAppendForm')[1]!
const audited = { ...sources, EpisodeAppendForm: appendForm }
const classes = (source: string) => [...source.matchAll(/className=(?:"([^"]*)"|\{cn\(([^)]*)\)|\{`([^`]*)`\})/g)].map(match => match.slice(1).join(' ')).join(' ')

for (const [name, source] of Object.entries(audited)) {
  test(`${name}: colours come from tokens in both themes`, () => {
    expect(source).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i)
    expect(classes(source)).not.toMatch(/\b(?:bg|text|border|ring|fill|stroke)-(?:zinc|gray|neutral|slate|stone|red|green|blue|amber|yellow)-\d/)
    expect(classes(source)).not.toMatch(/\bdark:/)
  })
  test(`${name}: type, weight and radius stay on the ladders; no decorative effects`, () => {
    const used = classes(source)
    expect(used).not.toMatch(/\btext-\[\d|font-(?:bold|extrabold|black)\b/)
    expect(used).not.toMatch(/rounded-\[|backdrop-blur|\bblur-|drop-shadow|mix-blend|bg-gradient|\bshadow-(?!floating\b)\w/)
  })
  test(`${name}: project components, never native controls`, () => {
    expect(source).not.toMatch(/<(?:button|input|select|textarea|label|details|summary|ul|ol|li)\b/)
  })
  test(`${name}: text actions carry no decorative icon`, () => {
    // Icons belong to icon-only controls; a labelled action reads better without one.
    for (const action of source.match(/<(?:QuietAction|PrimaryAction)\b[\s\S]*?<\/(?:QuietAction|PrimaryAction)>/g) ?? []) expect(action).not.toMatch(/<[A-Z][A-Za-z0-9]*\s[^>]*aria-hidden/)
  })
  test(`${name}: icon-only buttons are labelled`, () => {
    for (const button of source.match(/<Button\b[^>]*size="icon[^"]*"[^>]*>/g) ?? []) expect(button).toMatch(/aria-label=/)
  })
  test(`${name}: visible copy comes from i18n`, () => {
    const markup = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    expect(markup).not.toMatch(/[一-鿿]/)
    // JSX text between a tag and a closing tag; arrows and generics never get here without braces.
    const texts = [...markup.matchAll(/(?<![=-])>([^<>{}]+)<\//g)].map(match => match[1]!.trim()).filter(text => /[A-Za-z]{2,}/.test(text))
    expect(texts).toEqual([])
  })
}

test('the audit itself catches each kind of violation', () => {
  const bad = `<button className="bg-zinc-100 dark:bg-black text-[15px] font-bold rounded-[7px] shadow-lg backdrop-blur" style={{ color: '#ff0000' }}>
    <Button size="icon-sm"><X /></Button><span>保存</span><p>Save changes</p></button>`
  expect(bad).toMatch(/#[0-9a-f]{3,8}\b/i)
  expect(classes(bad)).toMatch(/\bbg-zinc-\d/)
  expect(classes(bad)).toMatch(/\bdark:/)
  expect(classes(bad)).toMatch(/\btext-\[\d|font-bold/)
  expect(classes(bad)).toMatch(/rounded-\[|backdrop-blur|\bshadow-(?!floating\b)\w/)
  expect(bad).toMatch(/<button\b/)
  expect((bad.match(/<Button\b[^>]*size="icon[^"]*"[^>]*>/g) ?? []).every(button => /aria-label=/.test(button))).toBe(false)
  expect(bad).toMatch(/[一-鿿]/)
  expect([...bad.matchAll(/(?<![=-])>([^<>{}]+)<\//g)].some(match => /[A-Za-z]{2,}/.test(match[1]!))).toBe(true)
})
