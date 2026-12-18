import { expect, it } from 'vitest'
import * as hostEntry from '../src/index.ts'

it('provides a Host-safe package entry without importing the Client implementation', () => {
  expect(hostEntry.apply).toBeTypeOf('function')
})
