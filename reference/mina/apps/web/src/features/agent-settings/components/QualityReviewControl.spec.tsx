import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { I18nProvider } from '../../../app/i18n-provider'
import { QualityReviewControl } from './QualityReviewControl'

const render = (props: Partial<Parameters<typeof QualityReviewControl>[0]>) => renderToStaticMarkup(
  <I18nProvider>
    <QualityReviewControl available inherited inheritsFromProject={false} onChange={() => undefined} value={null} {...props} />
  </I18nProvider>,
)

test('the switch is a labelled select that can be changed while the platform offers review', () => {
  const html = render({})
  expect(html).toMatch(/aria-label="(AI 质检|AI quality review)"/)
  expect(html).not.toContain('disabled=""')
})

test('while the platform has review off the switch cannot be changed and says why', () => {
  const html = render({ available: false, value: true })
  expect(html).toContain('disabled=""')
  expect(html).toMatch(/title="(平台已关闭|Off on this platform)"/)
})
