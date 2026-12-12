import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { I18nProvider } from '../../../app/i18n-provider'
import { SeriesCinemaGeometry } from './SeriesProjectsPage'

test('production cards use one cinema geometry for projects and creation', () => {
  const existing = renderToStaticMarkup(
    <I18nProvider><SeriesCinemaGeometry frames={3} progress={0.5} /></I18nProvider>,
  )
  const draft = renderToStaticMarkup(<I18nProvider><SeriesCinemaGeometry draft /></I18nProvider>)

  expect(existing).toContain('data-visual="cinema-screen"')
  expect(existing).toContain('width:50%')
  expect(existing).toContain('role="img"')
  expect(draft).toContain('data-visual="cinema-screen"')
  expect(draft).toContain('<svg')
})
