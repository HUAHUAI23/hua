import { describe, expect, test } from 'bun:test'

import { bindMessages } from '../../../lib/i18n-messages'
import { mediaReviewFailureDetailLines } from './media-review-copy'

const m = bindMessages('zh-Hans')

describe('media review failure detail', () => {
  test('reads what the upstream answered, one fact per line', () => {
    const lines = mediaReviewFailureDetailLines({
      action: 'ListAssets', httpStatus: 400, upstreamCode: 'MissingParameter.Filter.GroupType',
      message: 'The required parameter Filter.GroupType is missing.', requestId: 'req-1', at: '2026-11-24T08:46:45.130Z',
    }, m, 'zh-Hans')
    expect(lines.slice(0, 4)).toEqual([
      '调用：ListAssets', '上游返回：400 MissingParameter.Filter.GroupType', 'The required parameter Filter.GroupType is missing.', '请求 ID：req-1',
    ])
    expect(lines[4]).toMatch(/^时间：/)
  })

  test('nothing to show without a recorded answer', () => {
    expect(mediaReviewFailureDetailLines(undefined, m, 'zh-Hans')).toEqual([])
    expect(mediaReviewFailureDetailLines({ at: '2026-11-24T08:46:45.130Z' }, m, 'en')).toHaveLength(1)
  })
})
