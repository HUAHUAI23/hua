import { expect, it } from 'bun:test'
import { generateOpenApi, output } from './openapi.ts'

it('keeps the published OpenAPI in sync and resolves every local reference', async () => {
  const text = await generateOpenApi()
  expect(await Bun.file(output).text()).toBe(text)
  const document = JSON.parse(text)
  for (const [, ref] of text.matchAll(/"\$ref": "#\/([^"]+)"/g)) {
    expect(document).toHaveProperty(ref!.split('/').join('.'))
  }
  const schemas = document.components.schemas
  expect(schemas.CreateOrder.additionalProperties).toBe(false)
  expect(schemas.ExchangeAuthorizationCodeRequest.properties.device_info.additionalProperties).toBe(false)
  expect(schemas.CurrentAccount.additionalProperties).toBeUndefined()
})
