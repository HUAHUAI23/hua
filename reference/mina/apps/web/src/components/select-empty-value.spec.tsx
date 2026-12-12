import { expect, test } from 'bun:test'
import { SelectItem } from '@mina/ui/components/select'

test('an item with an empty value is skipped instead of crashing the page', () => {
  const errors: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => { errors.push(args) }
  try {
    expect(SelectItem({ value: '', children: '空选项' })).toBeNull()
  } finally {
    console.error = original
  }
  expect(errors[0]?.[1]).toBe('空选项')
})
