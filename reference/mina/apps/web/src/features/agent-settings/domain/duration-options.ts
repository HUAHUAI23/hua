import type { TaskModelField } from '@mina/contracts/modules/tasks/model-catalog'

const commonDurations = [6, 8, 10, 13, 15]

export function durationChoices(field: TaskModelField | undefined) {
  const fixed = field?.options?.map(option => Number(option.value)).filter(value => Number.isInteger(value) && value > 0)
  const min = Math.max(1, field?.min ?? 1)
  const max = Math.min(120, field?.max ?? 120)
  const step = field?.step ?? 1
  const accepts = (value: number) => Number.isInteger(value) && value >= min && value <= max
    && (fixed?.length ? fixed.includes(value) : (value - min) % step === 0)
  return { min, max, step, accepts, custom: !fixed?.length, presets: (fixed?.length ? fixed : commonDurations).filter(accepts) }
}
