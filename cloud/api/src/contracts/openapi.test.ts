import { expect, it } from 'bun:test'
import { generateOpenApi, output } from './openapi.ts'

it('keeps the published OpenAPI in sync and resolves every local reference', async () => {
  const text = await generateOpenApi()
  expect(await Bun.file(output).text()).toBe(text)
  const document = JSON.parse(text)
  for (const path of Object.keys(document.paths)) {
    for (const operation of Object.values(document.paths[path])) {
      expect(operation).toMatchObject({ summary: expect.stringMatching(/\S/) })
    }
  }
  for (const [, ref] of text.matchAll(/"\$ref": "#\/([^"]+)"/g)) {
    expect(document).toHaveProperty(ref!.split('/').join('.'))
  }
  const plans = document.paths['/v1/membership/plans'].get
  expect(plans.security).toEqual([])
  expect(plans.responses['401']).toBeUndefined()
  expect(plans.responses['429']).toEqual({ $ref: '#/components/responses/RateLimited' })
  const schemas = document.components.schemas
  const order = schemas.Order.properties
  expect(order.method_id.enum).toEqual(['alipay', 'wechat'])
  expect(schemas.CreateOrder.properties.method_id).toEqual(order.method_id)
  expect(order.checkout.required).toEqual(['kind', 'content', 'expires_at'])
  expect(order.checkout.properties.kind.const).toBe('qr')
  expect(order.product.oneOf.map((variant: { properties: { kind: { const: string } } }) => variant.properties.kind.const))
    .toEqual(['membership', 'space_addon', 'credit_top_up'])
  expect(schemas.Order.required).not.toContain('product')
  expect(order.status.enum).toEqual(['pending', 'cancel_requested', 'paid', 'cancelled', 'closed'])
  expect(order.payment_status.enum).toEqual(['unpaid', 'paid', 'closed'])
  expect(order.grant_status.enum).toEqual(['pending', 'granted', 'failed'])
  expect(schemas.Orders.properties.items.items.properties).toEqual(order)
  expect(document.paths['/v1/orders'].get.parameters).toContainEqual(
    expect.objectContaining({ name: 'status', schema: order.status }),
  )
  expect(schemas.CreateOrder.additionalProperties).toBe(false)
  expect(schemas.ExchangeAuthorizationCodeRequest.properties.device_info.additionalProperties).toBe(false)
  expect(schemas.CurrentAccount.additionalProperties).toBeUndefined()
})

it('retains M0 operation definitions, required fields and optional response properties', async () => {
  const original = Bun.YAML.parse(await Bun.file(new URL('auth.yaml', output)).text()) as {
    paths: object
    components: { schemas: Record<string, { required: string[]; properties: object }> }
  }
  const generated = JSON.parse(await generateOpenApi())
  expect(generated.paths).toMatchObject(original.paths)
  for (const [name, schema] of Object.entries(original.components.schemas)) {
    const current = generated.components.schemas[name]
    expect([...current.required].sort()).toEqual([...schema.required].sort())
    for (const key of Object.keys(schema.properties)) expect(current.properties).toHaveProperty(key)
  }
})
