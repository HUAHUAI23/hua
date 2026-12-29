/** Both the current and competing instances use the product's display spelling. */
import { expect, it } from 'vitest'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'

it('names hua consistently in session conflicts', () => {
  for (const messages of [de, en, es, fr, ja, pt, ru, zh]) {
    expect(messages['error.sessionInUse']).toContain('hua')
    expect(messages['error.sessionInUse']).not.toContain('Hua')
  }
})
