import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { baseMessages } from '../../../lib/i18n-messages'
import { ProductShowcase } from './home-page'

test('homepage showcase keeps the workflow overview first and follows with the real product journey', () => {
  const html = renderToStaticMarkup(<ProductShowcase m={baseMessages} />)
  const slides = ['overview', 'script', 'style', 'episodes', 'assets', 'video']

  slides.forEach((slide, index) => {
    expect(html).toContain(`data-showcase-slide="${slide}"`)
    if (index > 0) {
      expect(html.indexOf(`data-showcase-slide="${slides[index - 1]!}"`)).toBeLessThan(html.indexOf(`data-showcase-slide="${slide}"`))
    }
  })
  expect((html.match(/src="\/images\/mina-cinematic-wall.webp"/g) ?? [])).toHaveLength(6)
  expect(html).toContain('aria-current="true"')
  expect(html).toContain(`aria-label="${baseMessages.home_showcase_previous()}"`)
  expect(html).toContain(`aria-label="${baseMessages.home_showcase_next()}"`)
})

test('every showcase slide is drawn in the product, not pasted in as a screenshot', () => {
  const html = renderToStaticMarkup(<ProductShowcase m={baseMessages} />)

  expect(html).not.toContain('/images/home/')
  // Each mock is one labelled image to a screen reader, so the fake UI copy
  // inside it never gets announced as if it were real product state.
  expect((html.match(/role="img"/g) ?? [])).toHaveLength(6)
  expect(html).toContain(`aria-label="${baseMessages.home_showcase_script_alt()}"`)
  expect(html).toContain(`aria-label="${baseMessages.home_showcase_video_alt()}"`)
})
