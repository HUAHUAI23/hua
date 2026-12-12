import { expect, test } from 'bun:test'

import { isReasonlessUpstreamMessage, upstreamFailureFromParams } from './UpstreamFailureDetails'

test('a relay that only passes on a status has given no reason', () => {
  expect(isReasonlessUpstreamMessage('upstream create failed: status 400')).toBe(true)
  expect(isReasonlessUpstreamMessage('HTTP status 502')).toBe(true)
  expect(isReasonlessUpstreamMessage(undefined)).toBe(true)
  expect(isReasonlessUpstreamMessage('The request failed because the output video may be related to copyright restrictions.')).toBe(false)
  expect(isReasonlessUpstreamMessage('InvalidParameter: ratio 9:16 is not supported, status 400')).toBe(false)
})

test('the failure names the upstream it came from', () => {
  expect(upstreamFailureFromParams({ provider: '蘑菇云', upstreamCode: 'upstream_create_failed', upstreamMessage: 'upstream create failed: status 400' }))
    .toEqual({ code: 'upstream_create_failed', message: 'upstream create failed: status 400', source: '蘑菇云' })
  expect(upstreamFailureFromParams({ provider: '蘑菇云', model: 'doubao-seedance-2-0' })).toBeUndefined()
})
