import { describe, expect, test } from 'bun:test'
import { StyleLibraryAdminInputSchema, StyleLibraryImportSchema } from '@mina/contracts/modules/style-library'

const input = { name: 'Ink', summary: 'Restrained ink wash.', imagePrompt: 'Soft ink textures.', videoPrompt: 'Slow camera.' }

describe('style template JSON import', () => {
  test('accepts a portable style without any images and defaults reference notes', () => {
    const imported = StyleLibraryImportSchema.parse(input)
    expect(imported.referenceNotes).toEqual([])
    expect(StyleLibraryAdminInputSchema.parse(imported)).toMatchObject({ status: 'draft', visible: false, media: [], tagIds: [] })
  })

  test('treats an empty, whitespace or null cover as omitted', () => {
    for (const coverUrl of ['', '  ', null]) expect(StyleLibraryImportSchema.parse({ ...input, coverUrl }).coverUrl).toBeUndefined()
  })

  test('accepts HTTP and HTTPS links, trims blanks and deduplicates previews', () => {
    const result = StyleLibraryImportSchema.parse({ ...input, coverUrl: ' https://images.example/cover.png ', previewUrls: ['', ' http://images.example/preview.png ', 'http://images.example/preview.png'] })
    expect(result.coverUrl).toBe('https://images.example/cover.png')
    expect(result.previewUrls).toEqual(['http://images.example/preview.png'])
  })

  test('rejects invalid URLs, non-web schemes and credentials', () => {
    for (const url of ['broken', '/api/secret', 'file:///etc/passwd', 'data:image/png;base64,abc', 'javascript:alert(1)', 'https://user:password@images.example/a.png']) {
      expect(StyleLibraryImportSchema.safeParse({ ...input, coverUrl: url }).success).toBe(false)
      expect(StyleLibraryImportSchema.safeParse({ ...input, previewUrls: [url] }).success).toBe(false)
    }
  })

  test('rejects missing style fields, oversized values and more than eight previews', () => {
    expect(StyleLibraryImportSchema.safeParse({ name: 'Ink' }).success).toBe(false)
    expect(StyleLibraryImportSchema.safeParse({ ...input, name: 'x'.repeat(161) }).success).toBe(false)
    expect(StyleLibraryImportSchema.safeParse({ ...input, previewUrls: Array.from({ length: 9 }, (_, i) => `https://images.example/${i}.png`) }).success).toBe(false)
  })

  test('rejects arrays and internal or unknown fields instead of silently dropping them', () => {
    expect(StyleLibraryImportSchema.safeParse([input]).success).toBe(false)
    for (const key of ['id', 'status', 'visible', 'media', 'tagIds', 'imagePromt']) {
      expect(StyleLibraryImportSchema.safeParse({ ...input, [key]: 'unexpected' }).success).toBe(false)
    }
  })
})
