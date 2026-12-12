import { describe, expect, test } from 'bun:test'

import { parseScreenplayOutputEnvelope } from './output-envelope'

describe('parseScreenplayOutputEnvelope', () => {
  test('returns AI outline metadata and screenplay text', () => {
    const parsed = parseScreenplayOutputEnvelope([
      '<mina-outline>',
      '[{"level":"episode","title":"相遇","anchor":"第1集 相遇"}]',
      '</mina-outline>',
      '<mina-batch-summary>',
      '{"storySummary":"两人相遇。","continuityNotes":["二人初识"],"episodes":[{"episodeNumber":1,"title":"相遇","synopsis":"两人在车站相遇。"}]}',
      '</mina-batch-summary>',
      '<mina-script>',
      '第1集 相遇\n\n1-1 车站 日 外\n两人第一次见面。',
      '</mina-script>',
    ].join('\n'))

    expect(parsed).toEqual({
      ok: true,
      value: {
        outline: [{ anchor: '第1集 相遇', level: 'episode', title: '相遇' }],
        script: '第1集 相遇\n\n1-1 车站 日 外\n两人第一次见面。',
        summary: {
          continuityNotes: ['二人初识'],
          episodes: [{ episodeNumber: 1, synopsis: '两人在车站相遇。', title: '相遇' }],
          storySummary: '两人相遇。',
        },
      },
    })
  })

  test('rejects model-authored anchors that are absent from the screenplay', () => {
    const parsed = parseScreenplayOutputEnvelope([
      '<mina-outline>',
      '[{"level":"episode","title":"相遇","anchor":"第1集"}]',
      '</mina-outline>',
      '<mina-batch-summary>{"storySummary":"摘要","continuityNotes":[],"episodes":[]}</mina-batch-summary>',
      '<mina-script>第2集</mina-script>',
    ].join('\n'))

    expect(parsed.ok).toBe(false)
  })

  test('does not infer an outline from unwrapped screenplay text', () => {
    expect(parseScreenplayOutputEnvelope('第1集\n1-1 车站 日 外').ok).toBe(false)
  })

  test('fenced JSON inside frames is normalized without changing screenplay strings', () => {
    const result = parseScreenplayOutputEnvelope('<mina-outline>```json\n[{"level":"episode","title":"出门","anchor":"第1集"}]\n```</mina-outline>'
      + '<mina-batch-summary>```JSON\n{"storySummary":"出门","continuityNotes":[],"episodes":[{"episodeNumber":1,"title":"出门","synopsis":"他出门。"}]}\n```</mina-batch-summary>'
      + '<mina-script>第1集\n甲：```json 是原话。</mina-script>')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.script).toBe('第1集\n甲：```json 是原话。')
  })
})
