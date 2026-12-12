import { describe, expect, test } from 'bun:test'

import { wholeStoryContextText } from './chain'

describe('what compiling a shot reads besides the shot (design 34 §5.6)', () => {
  test('the script and the whole storyboard, each named as context, the script first', () => {
    const text = wholeStoryContextText('母亲在厨房等儿子回家。', '## 镜头 1\n门口\n\n## 镜头 2\n灶台', 'zh-Hans')
    expect(text.indexOf('## 文案（上下文：这部片里发生了什么）')).toBe(0)
    expect(text).toContain('母亲在厨房等儿子回家。')
    expect(text).toContain('## 全部分镜（上下文：本镜所在的整体；要编译的是后面给出的本镜）')
    expect(text.indexOf('## 镜头 2')).toBeGreaterThan(text.indexOf('母亲在厨房'))
  })

  test('nothing for what does not exist', () => {
    expect(wholeStoryContextText(undefined, '  ', 'en')).toBe('')
    expect(wholeStoryContextText('', 'Shot 1', 'en')).toBe('## The whole storyboard (context: what this shot sits in; the shot to compile is given after)\nShot 1')
  })
})
