/** 原件下载与导出使用可跨平台保存的标题。 */
import { expect, it } from 'vitest'
import { mediaFileName, reserveMediaName } from '../src/library-types.ts'

it('保留可读标题，按原件修正扩展名并处理空名、内部编号和设备名', () => {
  expect(mediaFileName(' ../雪:山?*|夜景.MOV ', 'video/mp4')).toBe('雪-山-夜景.mp4')
  expect(mediaFileName('con.png', 'image/jpeg')).toBe('_con.jpg')
  expect(mediaFileName(' LPT1. ', 'image/webp')).toBe('_LPT1.webp')
  expect(mediaFileName('... ', 'audio/wav')).toBe('素材.wav')
  expect(mediaFileName('019392aa-781c-7900-acde-123456789012', 'video/mp4')).toBe('成片.mp4')
  expect(Buffer.byteLength(mediaFileName('🌊'.repeat(100), 'video/mp4', 120))).toBeLessThan(255)
})

it('同一批或目标文件夹内按规范化后的名称加序号', () => {
  const used = new Set(['café.png'])
  expect(reserveMediaName(used, 'Cafe\u0301', 'image/png')).toBe('Café (1).png')
  expect(reserveMediaName(used, 'CAFÉ.PNG', 'image/png')).toBe('CAFÉ (2).png')
  expect(reserveMediaName(used, 'Café', 'image/jpeg')).toBe('Café.jpg')
})
