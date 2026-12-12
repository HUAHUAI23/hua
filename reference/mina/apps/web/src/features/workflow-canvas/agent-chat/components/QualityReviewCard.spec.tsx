import { describe, expect, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nProvider } from '../../../../app/i18n-provider'
import { QualityReviewCard } from './QualityReviewCard'
import { reviewFixture } from '../domain/quality-review-repair.spec'

if (!globalThis.navigator?.languages) Object.defineProperty(globalThis, 'navigator', {
  configurable: true, value: { language: 'en', languages: ['en'] },
})
describe('QualityReviewCard', () => {
  const render = (report = reviewFixture) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><I18nProvider><QualityReviewCard report={report}
    messageId="assistant_1" threadId="thread_1" streaming={false} parts={[]} /></I18nProvider></QueryClientProvider>)
  test('advice displays evidence, uncertainty and no preselected repair', () => {
    const html = render()
    expect(html).toContain('See you tomorrow.')
    expect(html).toContain('Needs confirmation')
    expect(html).toContain('Dismiss all')
    expect(html).not.toContain('checked=""')
    expect(html).toContain('disabled=""')
    expect(html).toContain('not actual images, audio or video')
  })
  test('partial review shows grounded findings with an incomplete notice, never an empty passing verdict', () => {
    const html = render({ ...reviewFixture, status: 'partial', reason: 'invalid_response' })
    expect(html).toContain('Review partially completed')
    expect(html).toContain('has not passed review')
    expect(html).toContain('See you tomorrow.')
    expect(html).toContain('data-quality-review="partial"')
    const empty = render({ ...reviewFixture, status: 'partial', reason: 'invalid_response', findings: [] })
    expect(empty).not.toContain('No supported concern was found')
    expect(empty).toContain('Review partially completed')
  })
  test('a failed review distinguishes a network interruption and an unconfirmed upstream result', () => {
    const html = render({ ...reviewFixture, status: 'unavailable', reason: 'provider_error', findings: [],
      failureDetails: { failureSource: 'network', networkCode: 'ECONNRESET', requestOutcome: 'unknown' } })
    expect(html).toContain('The connection to the AI service failed')
    expect(html).toContain('Generation was not automatically repeated')
    expect(html).not.toContain('AI review request failed')
  })
  test('a review that did not finish can be run again on the current content; a finished one cannot', () => {
    expect(render({ ...reviewFixture, status: 'unavailable', reason: 'provider_error', findings: [] })).toContain('Review again')
    expect(render({ ...reviewFixture, status: 'partial' })).toContain('Review again')
    expect(render(reviewFixture)).not.toContain('Review again')
  })
  for (const [code, message] of [
    ['invalid_json', 'contains invalid JSON'],
    ['invalid_shape', 'missing required fields'],
    ['unknown_target', 'target that does not exist'],
    ['unknown_source', 'source that was not supplied'],
    ['unsupported_quote', 'does not match the corresponding source text'],
    ['dropped_findings', 'dropped findings or previously verified evidence'],
  ] as const) {
    test(`${code} shows the specific final validation failure and failed repair`, () => {
      const html = render({ ...reviewFixture, status: 'unavailable', reason: 'invalid_response', findings: [],
        diagnostics: { attempts: 2, issues: [
          { attempt: 1, code: 'invalid_json', path: '$' }, { attempt: 2, code, path: '$', detail: 'PRIVATE_DIAGNOSTIC' },
        ], normalizedFields: [] } })
      expect(html).toContain(message)
      expect(html).toContain('remained after automatic report repair')
      expect(html).toContain('has not passed review')
      if (code !== 'invalid_json') expect(html).not.toContain('contains invalid JSON')
      expect(html).not.toContain('PRIVATE_DIAGNOSTIC')
    })
  }
  test('partial advice includes only final failure explanations without repeating identical issues', () => {
    const html = render({ ...reviewFixture, status: 'partial', reason: 'invalid_response',
      diagnostics: { attempts: 2, issues: [
        { attempt: 1, code: 'unknown_target', path: 'findings[1].targetIds[0]' },
        { attempt: 2, code: 'unsupported_quote', path: 'findings[1].evidence[0].quote' },
        { attempt: 2, code: 'unsupported_quote', path: 'findings[2].evidence[0].quote' },
      ], normalizedFields: [] } })
    expect(html).toContain('See you tomorrow.')
    expect(html).toContain('Review partially completed')
    expect(html.match(/does not match the corresponding source text/g)).toHaveLength(1)
    expect(html).not.toContain('target that does not exist')
  })
  test('successful recovered reports do not show historical errors or a failed repair notice', () => {
    const html = render({ ...reviewFixture, diagnostics: { attempts: 2, issues: [{ attempt: 1, code: 'invalid_json', path: '$' }],
      normalizedFields: [], normalizations: [{ attempt: 2, code: 'trailing_closers_removed', removedCharacters: 2 }] } })
    expect(html).not.toContain('contains invalid JSON')
    expect(html).not.toContain('after automatic report repair')
    expect(html).toContain('See you tomorrow.')
  })
  for (const [reason, message] of [
    ['timeout', 'AI review timed out'],
    ['invalid_response', 'format or quoted evidence could not be verified'],
    ['provider_error', 'AI review request failed'],
    ['time_budget', 'insufficient time remaining'],
  ] as const) {
    test(`${reason} explains why review did not complete without presenting a passing verdict`, () => {
      const html = render({ ...reviewFixture, status: reason === 'time_budget' ? 'skipped' : 'unavailable', reason, findings: [] })
      expect(html).toContain(message)
      expect(html).toContain('has not passed review')
      expect(html).not.toContain('Revise selected findings')
    })
  }
})
