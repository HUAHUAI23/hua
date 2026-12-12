import { expect,test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { I18nProvider } from '../../../app/i18n-provider'
import { StepRail } from './StepRail'

test('many named steps stay on one locally scrollable rail', () => {
  const items = Array.from({ length: 12 }, (_, index) => ({
    no: index + 1,
    state: index < 7 ? 'done' as const : index === 7 ? 'current' as const : 'pending' as const,
    title: `步骤 ${index + 1} 的较长名称`,
  }))
  const html = renderToStaticMarkup(
    <I18nProvider>
      <StepRail items={items} />
    </I18nProvider>,
  )

  expect(html).toContain('flex-nowrap')
  expect(html).toContain('overflow-x-auto')
  expect(html).not.toContain('flex-wrap')
  expect(html).toContain('aria-current="step"')
  expect(html).toContain('步骤 12 的较长名称')
})
