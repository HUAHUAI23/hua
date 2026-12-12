import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { I18nProvider } from '../../../../app/i18n-provider'
import { MediaTaskFormProvider } from '../../composer/media-task-form'
import { useCanvasUiStore, type ComposerDraftState } from '../../store/canvas-ui-store'
import type { TaskParams } from '../model-form-utils'
import { listAllClientModels, type ClientModelSpec } from './client-model-registry'
import './index'

if (!globalThis.navigator?.languages) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      ...globalThis.navigator,
      language: globalThis.navigator?.language ?? 'en',
      languages: ['en'],
    },
  })
}

const renderBasicFields = (spec: ClientModelSpec, params: TaskParams = {}): string => {
  const draft: ComposerDraftState = {
    expanded: true,
    mediaSlots: {},
    task: {
      kind: spec.key.kind,
      model: spec.key.model,
      params: { ...spec.defaults, ...params },
      prompt: 'A frame picker draft',
      provider: spec.key.provider,
    },
    uploads: {},
  }
  useCanvasUiStore.setState({ composerDraft: draft })

  return renderToStaticMarkup(
    <I18nProvider>
      <QueryClientProvider client={new QueryClient()}>
        <MediaTaskFormProvider kind="draft" draft={draft} onSubmitDraft={async () => undefined}>
          {({ form }) => (spec.BasicFields ? <spec.BasicFields fields="params" form={form} /> : null)}
        </MediaTaskFormProvider>
      </QueryClientProvider>
    </I18nProvider>,
  )
}

test('every model picks its frame through the same grid, never a flat size list', () => {
  const specs = [...listAllClientModels('image_generation'), ...listAllClientModels('video_generation')]
  expect(specs.length).toBeGreaterThan(5)

  for (const spec of specs) {
    const html = renderBasicFields(spec)
    const trigger = /aria-label="(Image size|Resolution)"/.test(html)
    expect(`${spec.displayName}: ${trigger}`).toBe(`${spec.displayName}: true`)
    // The flat "1K · 4:3 · 1152x864" option list is what the grid replaced.
    expect(html).not.toMatch(/· \d+x\d+/)
  }
})

test('Seedream 5.0 Pro reads its stored size as a resolution and a ratio', () => {
  const pro = listAllClientModels('image_generation')
    .find((spec) => spec.displayName === 'Seedream 5.0 Pro')
  expect(pro).toBeDefined()

  // Pro's own table: 2K · 4:3 is 2368x1776, where 5.0 Lite's is 2304x1728.
  expect(renderBasicFields(pro!, { size: '2368x1776' })).toContain('4:3 · 2K')
  expect(renderBasicFields(pro!, { size: '1424x800' })).toContain('16:9 · 1K')
  // Layer decomposition keeps the label-only frame, `auto` included.
  expect(renderBasicFields(pro!, { layerDecomposition: true, size: 'auto' })).toContain('Auto')
})

test('a model that folds the ratio into the size and one that splits it read the same way', () => {
  const lite = listAllClientModels('image_generation').find((spec) => spec.displayName === 'Seedream 5.0 Pro')
  const seedance = listAllClientModels('video_generation').find((spec) => spec.displayName === 'Seedance 2.0')
  const veo = listAllClientModels('video_generation').find((spec) => spec.displayName === 'Veo 3.1')

  expect(renderBasicFields(lite!, { size: '2368x1776' })).toContain('4:3 · 2K')
  expect(renderBasicFields(seedance!, { ratio: '9:16', resolution: '1080p' })).toContain('9:16 · 1080p')
  expect(renderBasicFields(veo!, { aspectRatio: '9:16', resolution: '1080p' })).toContain('9:16 · 1080p')
})
