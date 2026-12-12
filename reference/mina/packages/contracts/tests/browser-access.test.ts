import { describe, expect, test } from 'bun:test'
import { BrowserAccessConfigSchema, BrowserOriginSchema, parseBrowserAllowedOrigins } from '../src/modules/admin/browser-access.schemas'

describe('browser access origins', () => {
  test('normalizes and deduplicates single and multiple environment origins', () => {
    expect(parseBrowserAllowedOrigins('http://localhost:3000')).toEqual(['http://localhost:3000'])
    expect(parseBrowserAllowedOrigins(' https://EXAMPLE.com:443/, https://second.example, https://example.com '))
      .toEqual(['https://example.com', 'https://second.example'])
    expect(BrowserOriginSchema.parse('http://localhost:3118/')).toBe('http://localhost:3118')
    expect(BrowserOriginSchema.parse('https://[::1]:8443')).toBe('https://[::1]:8443')
  })
  test('rejects unsafe or ambiguous origins and empty configurations', () => {
    for (const value of ['', '*', 'https://*.example.com', 'null', 'file:///tmp', 'ftp://example.com', 'wss://example.com', 'example.com',
      'https://user:secret@example.com', 'https://example.com/page', 'https://example.com?q=1', 'https://example.com#page', 'https://exam\nple.com', 'https://example.com\\page']) {
      expect(BrowserOriginSchema.safeParse(value).success).toBe(false)
    }
    expect(BrowserAccessConfigSchema.safeParse({ allowedOrigins: [] }).success).toBe(false)
    expect(BrowserAccessConfigSchema.safeParse({ allowedOrigins: Array.from({ length: 101 }, (_, index) => `https://site-${index}.example`) }).success).toBe(false)
    expect(() => parseBrowserAllowedOrigins('https://example.com,')).toThrow()
  })
})
