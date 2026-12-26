import { expect, it } from 'vitest'
import { COMPATIBLE_VENDOR_ID, CONNECTION_VENDORS, GOOGLE_GENAI_MODEL_SPECS, VOLCENGINE_SEEDANCE_SPECS, VOLCENGINE_SEEDREAM_SPECS, findConnectionVendor } from '../src/index.ts'

it('finds a vendor offer for every built-in media model by its key', () => {
  for (const { key, kind } of [...GOOGLE_GENAI_MODEL_SPECS, ...VOLCENGINE_SEEDANCE_SPECS, ...VOLCENGINE_SEEDREAM_SPECS]) {
    expect(findConnectionVendor(String(key).split('/')[1])?.offers[kind], key).toBeDefined()
  }
})

it('gives every named vendor a key page and an official address source', () => {
  for (const vendor of CONNECTION_VENDORS) {
    if (vendor.id === COMPATIBLE_VENDOR_ID) continue
    expect(vendor.keyUrl).toMatch(/^https:/)
    for (const offer of Object.values(vendor.offers)) expect(offer.baseUrl ?? offer.chatCatalog, vendor.id).toBeTruthy()
  }
  expect(findConnectionVendor(undefined)).toBeUndefined()
})
