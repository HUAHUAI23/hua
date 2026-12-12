import { describe, expect, test } from 'bun:test'

import { remarkCjkEmphasis } from './cjk-emphasis'

const paragraph = (value: string) => ({ type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value }] }] })

describe('bold beside CJK punctuation', () => {
  test('a literal pair the parser left becomes bold, with the text around it kept', () => {
    const tree = paragraph('**画幅：**9:16竖屏，**时长：**约30秒')
    remarkCjkEmphasis()(tree)
    expect(tree.children[0]!.children).toEqual([
      { type: 'strong', children: [{ type: 'text', value: '画幅：' }] }, { type: 'text', value: '9:16竖屏，' },
      { type: 'strong', children: [{ type: 'text', value: '时长：' }] }, { type: 'text', value: '约30秒' },
    ])
  })

  test('code and lone asterisks are left alone', () => {
    const tree = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'inlineCode', value: '**x**' }, { type: 'text', value: '2 ** 3 and a*b' }] }] }
    remarkCjkEmphasis()(tree)
    expect(tree.children[0]!.children).toEqual([{ type: 'inlineCode', value: '**x**' }, { type: 'text', value: '2 ** 3 and a*b' }])
  })
})
