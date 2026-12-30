import { expect, it } from 'vitest'
import { COMPATIBLE_VENDOR_ID, CONNECTION_VENDORS, findConnectionVendor } from '../src/index.ts'

it('gives every named vendor a key page and an official address source', () => {
  for (const vendor of CONNECTION_VENDORS) {
    if (vendor.id === COMPATIBLE_VENDOR_ID) continue
    expect(vendor.keyUrl).toMatch(/^https:/)
    for (const offer of Object.values(vendor.offers)) expect(offer.baseUrl ?? offer.chatCatalog, vendor.id).toBeTruthy()
  }
  expect(findConnectionVendor(undefined)).toBeUndefined()
})
