import { expect,test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { I18nProvider } from '../../../app/i18n-provider'
import { SelectionAssistantCard } from './SelectionAssistantCard'

test('selection assistant follows the quiet production card header without a robot icon', () => {
  const html = renderToStaticMarkup(
    <I18nProvider>
      <SelectionAssistantCard
        busy={false}
        disabled={false}
        messages={[]}
        onClose={() => undefined}
        onSubmit={async () => undefined}
        selectedText="被选中的剧本文本"
      />
    </I18nProvider>,
  )

  expect(html).toContain('grid-rows-[44px_auto_minmax(0,1fr)_auto]')
  expect(html).toContain('lucide-panel-right-close')
  expect(html).not.toContain('lucide-bot')
})
