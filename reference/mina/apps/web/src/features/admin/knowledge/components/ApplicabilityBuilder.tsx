import { useState } from 'react'
import { KnowledgeConditionSchema, knowledgeFactCatalog, type KnowledgeCondition, type KnowledgeFactField } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeLabel, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'
import { knowledgeFactLabel } from './KnowledgeConditionView'

const initial = (): KnowledgeCondition => ({ field: 'stage', op: 'eq', value: 'video_prompt' })
export function ApplicabilityBuilder({ value, onChange, depth = 0 }: { value: KnowledgeCondition | null; onChange(value: KnowledgeCondition | null): void; depth?: number }) {
  const m = useMessages()
  const fieldLabel = (field: KnowledgeFactField) => knowledgeFactLabel(m, field)
  if (!value) return <Button type="button" size="sm" variant="outline" onClick={() => onChange(initial())}>{m.knowledge_add_condition()}</Button>
  const mode = 'field' in value ? 'leaf' : 'all' in value ? 'all' : 'any' in value ? 'any' : 'not'
  const children = 'all' in value ? value.all : 'any' in value ? value.any : 'not' in value ? [value.not] : []
  const setChildren = (next: KnowledgeCondition[]) => onChange(next.length ? mode === 'all' ? { all: next } : mode === 'any' ? { any: next } : { not: next[0]! } : null)
  const errors = depth === 0 ? KnowledgeConditionSchema.safeParse(value) : null
  return <div className="grid min-w-0 gap-2 rounded-md border border-border p-3">
    <div className="flex flex-wrap items-center gap-2"><KnowledgeSelect aria-label={m.knowledge_condition_group()} value={mode} className="max-w-48" onValueChange={picked => {
      const child = 'field' in value ? value : initial()
      onChange(picked === 'leaf' ? initial() : picked === 'not' ? { not: child } : picked === 'all' ? { all: [child] } : { any: [child] })
    }}><KnowledgeOption value="leaf">{m.knowledge_condition_single()}</KnowledgeOption>{depth < 3 ? <><KnowledgeOption value="all">{m.knowledge_condition_all()}</KnowledgeOption><KnowledgeOption value="any">{m.knowledge_condition_any()}</KnowledgeOption><KnowledgeOption value="not">{m.knowledge_condition_not()}</KnowledgeOption></> : null}</KnowledgeSelect><Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>{m.knowledge_remove()}</Button></div>
    {'field' in value ? (() => {
      const spec = knowledgeFactCatalog[value.field]
      const ops = spec.type === 'strings' ? ['containsAny', 'exists'] : spec.type === 'number' ? ['eq', 'in', 'gte', 'lte', 'exists'] : ['eq', 'in', 'exists']
      const opLabel: Record<string, string> = { eq: m.knowledge_equals(), in: m.knowledge_one_of(), containsAny: m.knowledge_contains_any(), gte: m.knowledge_at_least(), lte: m.knowledge_at_most(), exists: m.knowledge_is_known() }
      const changeField = (field: KnowledgeFactField) => {
        const next = knowledgeFactCatalog[field]
        onChange({ field, op: next.type === 'strings' ? 'containsAny' : 'eq', value: next.type === 'number' ? 1 : next.type === 'boolean' ? true : next.type === 'enum' ? next.values[0] : next.type === 'strings' ? [''] : '' })
      }
      const isMany = value.op === 'in' || value.op === 'containsAny'
      return <div className="grid min-w-0 gap-2 sm:grid-cols-3">
        <KnowledgeSelect aria-label={m.knowledge_fact()} value={value.field} onValueChange={picked => changeField(picked as KnowledgeFactField)}>{Object.keys(knowledgeFactCatalog).map(field => <KnowledgeOption key={field} value={field}>{fieldLabel(field as KnowledgeFactField)}</KnowledgeOption>)}</KnowledgeSelect>
        <KnowledgeSelect aria-label={m.knowledge_operator()} value={value.op} onValueChange={picked => {
          const op = picked as typeof value.op
          onChange({ ...value, op, value: op === 'exists' ? true : op === 'in' || op === 'containsAny' ? Array.isArray(value.value) ? value.value : [value.value] as string[] | number[] | boolean[] : Array.isArray(value.value) ? value.value[0]! : value.value })
        }}>{ops.map(op => <KnowledgeOption key={op} value={op}>{opLabel[op]}</KnowledgeOption>)}</KnowledgeSelect>
        {value.op === 'exists' || spec.type === 'boolean' && !isMany ? <KnowledgeSelect aria-label={m.knowledge_value()} value={String(value.value)} onValueChange={picked => onChange({ ...value, value: picked === 'true' })}><KnowledgeOption value="true">{m.knowledge_yes()}</KnowledgeOption><KnowledgeOption value="false">{m.knowledge_no()}</KnowledgeOption></KnowledgeSelect>
          : spec.type === 'enum' && !isMany ? <KnowledgeSelect aria-label={m.knowledge_value()} value={String(value.value)} onValueChange={picked => onChange({ ...value, value: picked })}>{spec.values.map(item => <KnowledgeOption key={item} value={item}>{knowledgeLabel(m, item)}</KnowledgeOption>)}</KnowledgeSelect>
          : <ConditionValueInput key={`${value.field}:${value.op}`} value={value.value} type={spec.type} many={isMany} onChange={next => onChange({ ...value, value: next })} />}

      </div>
    })() : <><div className="grid gap-2">{children.map((child, index) => <ApplicabilityBuilder key={index} value={child} depth={depth + 1} onChange={next => setChildren(children.flatMap((item, i) => i === index ? next ? [next] : [] : [item]))} />)}</div>{mode !== 'not' && children.length < 20 ? <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setChildren([...children, initial()])}>{m.knowledge_add_condition()}</Button> : null}</>}
    {errors && !errors.success ? <p role="alert" className="m-0 text-xs text-destructive">{m.knowledge_condition_invalid()}</p> : null}
  </div>
}

function ConditionValueInput({ value, type, many, onChange }: { value: Extract<KnowledgeCondition, { field: string }>['value']; type: string; many: boolean; onChange(value: Extract<KnowledgeCondition, { field: string }>['value']): void }) {
  const m = useMessages(), [text, setText] = useState(Array.isArray(value) ? value.join(', ') : String(value))
  return <Input className="h-8" aria-label={m.knowledge_value()} placeholder={many ? m.knowledge_comma_values() : undefined} type={type === 'number' && !many ? 'number' : 'text'} min={0} value={text} onChange={event => {
    const raw = event.target.value; setText(raw)
    const parts = raw.split(/[,，]/).map(item => item.trim())
    const next = !many ? type === 'number' ? raw === '' ? Number.NaN : Number(raw) : raw : type === 'number' ? parts.map(item => item ? Number(item) : Number.NaN) : type === 'boolean' && parts.every(item => item === 'true' || item === 'false') ? parts.map(item => item === 'true') : parts
    onChange(next)
  }} />
}
