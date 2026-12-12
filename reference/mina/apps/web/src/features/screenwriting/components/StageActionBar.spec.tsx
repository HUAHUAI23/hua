import { expect,test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { I18nProvider } from '../../../app/i18n-provider'
import { detectBrowserLocale } from '../../../app/locale-storage'
import { bindMessages } from '../../../lib/i18n-messages'
import { StageActionBar } from './StageActionBar'

test('checkpoint action names the configured next step instead of saying next step', () => {
  const m = bindMessages(detectBrowserLocale())
  const html = renderToStaticMarkup(
    <I18nProvider>
      <StageActionBar
        attempt={0}
        busy={false}
        canExport={false}
        canHandoff={false}
        confirmTarget="next_step"
        currentStepTitle="创意检测与受众定位"
        documentOpen
        episodeCount="40"
        hasBlockingViolations={false}
        onConfirm={() => undefined}
        onEpisodeCount={() => undefined}
        onExport={() => undefined}
        onGate={() => undefined}
        onReopen={() => undefined}
        onRetry={() => undefined}
        onRun={() => undefined}
        onHandoff={() => undefined}
        nextStepTitle="原型定型与驱动匹配"
        running={false}
        stageTitle="梗概"
        status="awaiting_checkpoint"
        step={1}
        totalSteps={5}
      />
    </I18nProvider>,
  )

  expect(html).toContain(m.script_workbench_confirm_and_run_named({ step: '原型定型与驱动匹配' }))
})

test('a checkpoint with unresolved required findings cannot be confirmed', () => {
  const html = renderToStaticMarkup(
    <I18nProvider>
      <StageActionBar
        attempt={2}
        busy={false}
        canExport={false}
        canHandoff={false}
        canConfirm={false}
        pauseExplanation="Required data is missing. Edit the draft and check again."
        confirmTarget="next_episode"
        currentStepTitle="转场剪辑与最终交付"
        documentOpen
        episodeCount="40"
        hasBlockingViolations
        onConfirm={() => undefined}
        onEpisodeCount={() => undefined}
        onExport={() => undefined}
        onGate={() => undefined}
        onReopen={() => undefined}
        onRetry={() => undefined}
        onRun={() => undefined}
        onHandoff={() => undefined}
        nextStepTitle="视听化改编"
        running={false}
        stageTitle="视听剧本"
        status="awaiting_checkpoint"
        step={6}
        totalSteps={6}
      />
    </I18nProvider>,
  )

  expect(html).not.toMatch(/忽略校验|Ignore validation/i)
  expect(html).toContain('disabled=""')
  expect(html).toContain('Required data is missing. Edit the draft and check again.')
})
