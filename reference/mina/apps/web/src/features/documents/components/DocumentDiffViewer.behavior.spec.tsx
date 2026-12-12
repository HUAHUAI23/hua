/** Exercises the accessible server-rendered contract of the diff review UI. */
import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { computeStoryDocumentDiff } from '@mina/contracts/modules/series/document-diff'

import { I18nProvider } from '../../../app/i18n-provider'
import { DocumentDiffViewer } from './DocumentDiffViewer'

if (!globalThis.navigator?.languages) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      ...globalThis.navigator,
      language: 'en',
      languages: ['en'],
    },
  })
}

const before = '# Scene one\n\nAlice leaves.\nLong unchanged context.\nEnd.'
const after = '# Scene one\n\nAlice waits, then leaves.\nLong unchanged context.\nEnd.'
const diff = computeStoryDocumentDiff({
  after,
  before,
  format: 'markdown',
  fromVersion: 3,
  toVersion: 4,
})

// `navigator` is one object shared by every spec in the run, so the language
// this test needs is restored before the next file inherits it.
const renderViewer = (proposal: boolean, language = 'en'): string => {
  const previous = [...globalThis.navigator.languages]
  Object.defineProperty(globalThis.navigator, 'languages', { configurable: true, value: [language] })
  Object.defineProperty(globalThis.navigator, 'language', { configurable: true, value: language })
  try {
    return renderToStaticMarkup(
      <I18nProvider>
        <DocumentDiffViewer
          afterContent={after}
          beforeContent={before}
          {...(proposal ? { decisions: {}, onDecision: () => undefined } : {})}
          diff={diff}
        />
      </I18nProvider>,
    )
  } finally {
    Object.defineProperty(globalThis.navigator, 'languages', { configurable: true, value: previous })
    Object.defineProperty(globalThis.navigator, 'language', { configurable: true, value: previous[0] ?? 'en' })
  }
}

test('document diff viewer renders localized gutters, syntax, context controls, and one native scroller', () => {
  const html = renderViewer(true)
  expect(html).toContain('aria-label="Diff layout"')
  expect(html).toContain('aria-label="Change navigation"')
  expect(html).toContain('aria-label="Browse all changes"')
  expect(html).not.toContain('aria-label="Document change minimap"')
  expect(html).toContain('aria-label="Before / After"')
  expect(html).toContain('Accept')
  expect(html).toContain('Reject')
  expect(html).toContain('Pending')
  expect(html).toContain('token title important')
  expect(html).toContain('Alice waits, then leaves.')
  expect(html).toContain('>3</span>')
})

test('ordinary historical comparison does not pretend to have proposal decisions', () => {
  const html = renderViewer(false)
  expect(html).not.toContain('>Accept</button>')
  expect(html).not.toContain('>Reject</button>')
  expect(html).not.toContain('>Pending</span>')
})

test('document diff actions and statuses are localized in Chinese', () => {
  const html = renderViewer(true, 'zh-CN')
  expect(html).toContain('aria-label="差异布局"')
  expect(html).toContain('aria-label="变更导航"')
  expect(html).toContain('aria-label="浏览全部变更"')
  expect(html).not.toContain('aria-label="文档变更导航图"')
  expect(html).toContain('>接受</button>')
  expect(html).toContain('>拒绝</button>')
  expect(html).toContain('>待处理</span>')
  expect(html).toContain('处变更')
})

declare const Bun: { file(path: URL): { text(): Promise<string> } }

test('change navigator keeps its own scroll surface inside the modal review dialog', async () => {
  const source = await Bun.file(new URL('./DocumentDiffViewer.tsx', import.meta.url)).text()
  expect(source).toContain('<Popover modal')
  expect(source).toContain('max-h-[var(--radix-popover-content-available-height)]')
  expect(source).toContain('overflow-y-auto overscroll-contain')
})
