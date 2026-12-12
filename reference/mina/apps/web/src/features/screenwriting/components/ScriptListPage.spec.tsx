import { expect,test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { I18nProvider } from '../../../app/i18n-provider'
import { getScriptsForLibraryView,ScriptBookGeometry } from './ScriptListPage'

test('script cards use an accessible book geometry for existing and new scripts', () => {
  const existing = renderToStaticMarkup(<I18nProvider><ScriptBookGeometry completedStages={3} /></I18nProvider>)
  const draft = renderToStaticMarkup(<I18nProvider><ScriptBookGeometry draft /></I18nProvider>)

  expect(existing).toContain('data-visual="script-book"')
  expect(existing).toContain('role="img"')
  expect(existing).toContain('04')
  expect(draft).toContain('data-visual="script-book"')
  expect(draft).toContain('<svg')
})

test('archived scripts stay discoverable in the archived view', () => {
  const scripts = [
    { id: 'active', status: 'drafting' },
    { id: 'archived', status: 'archived' },
  ] as Parameters<typeof getScriptsForLibraryView>[0]

  expect(getScriptsForLibraryView(scripts, 'active').map((script) => script.id)).toEqual(['active'])
  expect(getScriptsForLibraryView(scripts, 'archived').map((script) => script.id)).toEqual(['archived'])
})
