import { expect, test } from 'bun:test'
import { ChatRunConfirmationPartSchema } from '@mina/contracts/modules/chat'
import { shotSelectionPart } from './shot-selection'

test('image-only selection carries every reference and a valid continuation instruction', () => {
  const images = Array.from({ length: 32 }, (_, index) => ({ type: 'image' as const, mediaObjectId: `image-${index}` }))
  const result = ChatRunConfirmationPartSchema.parse(shotSelectionPart([{ index: 1, shotId: 'sh_0001', body: 'A reaction.', raw: '#shot 1 [sh_0001]\nduration: 5s\n---\nA reaction.' }], {
    images, text: '', locale: 'zh-Hans', documentTarget: { docType: 'storyboard', baseVersion: 3 },
  }))
  expect(result.confirmImages).toEqual(images)
  expect(result.confirmText).toBe('参考图片优化选中的镜头。')
  expect(result.documentTarget?.baseVersion).toBe(3)
})
