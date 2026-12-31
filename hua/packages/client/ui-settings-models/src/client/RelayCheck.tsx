/** 中转站只用免费查询。输入变动后旧结果立即失效。 */
import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react'
import type { ConnectionVendorView, RelayMatch, RelayProbeInput, RelayProbeResult } from '@hua/connections/types'
import { IconCheckOutlineRegular, IconClockOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, Field, Notice, Select, TextInput } from '@hua/ui-kit/client'
import { addressError } from './connection-dialog-domain.ts'
import { serviceName } from './GenerationServices.tsx'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

type Translate = (key: ModelsSettingsLocaleKey) => string
type Probe = (input: RelayProbeInput) => Promise<RelayProbeResult>
const errors = {
  auth: 'testAuth', endpoint: 'testEndpoint', unreachable: 'testUnreachable',
  unavailable: 'testUnavailable', cancelled: 'testCancelled', skipped: 'testSkipped',
} as const

/** @param probe Host 免费识别。
 * @param address 当前地址。
 * @param key 当前密钥。
 * @returns 只属于当前输入的结果和重试操作。
 */
export function useRelayCheck(probe: Probe | undefined, address: string, key: string) {
  const [revision, retry] = useState(0)
  const input = useMemo(() => ({ baseUrl: address.trim(), secret: key.trim() }), [address, key, revision])
  const [checked, finish] = useState<{ input: RelayProbeInput; result: RelayProbeResult }>()
  const invalid = input.baseUrl && addressError(input.baseUrl)
    || (input.secret && !/^[!-~]{1,4096}$/u.test(input.secret) ? 'errorSecretInvalid' : undefined)
  const ready = !!input.baseUrl && !!input.secret && !invalid
  useEffect(() => {
    finish(undefined)
    if (!ready || !probe) return
    let active = true
    const run = async () => {
      let result: RelayProbeResult
      try { result = await probe(input) } catch { result = { outcome: 'unreachable' } }
      if (active) finish({ input, result })
    }
    const timer = setTimeout(() => { void run() }, 450)
    return () => { active = false; clearTimeout(timer) }
  }, [input, probe, ready])
  const result = probe && checked?.input === input ? checked.result : undefined
  return { result, ready, invalid, retry: () => { retry(count => count + 1) } }
}

/** @param value 用户填写的文档链接。
 * @param secret 当前密钥，不得作为链接的一部分进入对话。
 * @returns 不含凭据、查询参数或片段的 HTTPS 链接。
 */
export function documentationLink(value: string, secret: string): string | undefined {
  const url = URL.parse(value.trim())
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !secret) return
  if (value.length > 4096 || /\s/u.test(value.trim())) return
  const key = secret.trim().toLowerCase()
  let decoded = url.href
  while (decoded.includes('%')) {
    if (decoded.toLowerCase().includes(key)) return
    try { decoded = decodeURIComponent(decoded) } catch { return }
  }
  if (decoded.toLowerCase().includes(key)) return
  return url.href
}

function RelayDocs({ secret, assist, t }: { secret: string; assist: (prompt: string) => boolean; t: Translate }) {
  const [docs, setDocs] = useState('')
  const [error, setError] = useState<ModelsSettingsLocaleKey>()
  const change = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setDocs(event.target.value)
    setError(undefined)
  }, [])
  const open = useCallback(() => {
    const url = documentationLink(docs, secret)
    if (!url) setError('relayDocsError')
    else if (!assist(t('relayPrompt') + url)) setError('relayAssistError')
  }, [assist, docs, secret, t])
  return <div className={styles.relayDocs}>
    <strong>{t('relayMismatch')}</strong>
    <Field label={t('relayDocs')} error={error && t(error)}>
      <TextInput inputMode="url" autoComplete="off" spellCheck={false} value={docs}
        onChange={change} />
    </Field>
    <Button variant="primary" onClick={open}>{t('relayAssist')}</Button>
  </div>
}

/** @param props 当前检查、匹配的服务和助手入口。
 * @returns 可确认的能力和待确认项，或原位接入表单。
 */
export function RelayCheck({ check, match, vendors, choose, secret, assist, language, t }: {
  language: 'zh' | 'en'
  check: ReturnType<typeof useRelayCheck>; match: RelayMatch | undefined; vendors: readonly ConnectionVendorView[]
  choose: (id: string) => void; secret: string; assist: (prompt: string) => boolean; t: Translate
}) {
  const { result, invalid, ready, retry } = check
  if (invalid) return <Notice tone="error">{t(invalid)}</Notice>
  if (!ready) return null
  if (!result) return <span role="status">{t('relayChecking')}</span>
  if (result.outcome === 'mismatch') return <RelayDocs secret={secret} assist={assist} t={t} />
  if (result.outcome !== 'compatible' || !match) return <Notice tone="error">
    {t(result.outcome === 'compatible' ? 'testUnavailable' : errors[result.outcome])}
    <Button onClick={retry}>{t('retry')}</Button>
  </Notice>
  const options = result.matches.flatMap(item => {
    const found = vendors.find(v => v.id === item.vendor)
    return found ? [{ value: found.id, label: t('serviceCompatible').replace('{name}', () => serviceName(found, language)) }] : []
  })
  const vendor = vendors.find(item => item.id === match.vendor)
  const row = (label: ModelsSettingsLocaleKey, text: string, available: boolean) => {
    const Icon = available ? IconCheckOutlineRegular : IconClockOutlineRegular
    return <div key={label} data-available={available}>
      <Icon size={16} aria-hidden="true" /><strong>{t(label)}</strong><span>{text}</span>
    </div>
  }
  return <div className={styles.relayResult} role="status">
    <div className={styles.pageHeader}>
      {options.length > 1 ? <Select aria-label={t('serviceRelays')} options={options} value={match.vendor} onChange={choose} />
        : <strong>{options[0]?.label}</strong>}
      <span>{t('relayFree')}</span>
    </div>
    <div className={styles.services}>
      {(['image', 'video'] as const).map(kind => {
        const capability = match[kind]
        if (capability.status === 'unsupported') return null
        const models = vendor?.offers.find(item => item.kind === kind)?.models
        const names = capability.status === 'available'
          ? capability.models.map(key => models?.find(item => item.id === key)?.name ?? key).join(' · ') : t('relayFirst')
        return row(kind === 'image' ? 'kindImage' : 'kindVideo', names, capability.status === 'available')
      })}
      {match.review !== 'unsupported' && row('serviceReview', t(match.review === 'available' ? 'relaySameKey'
        : match.review === 'auth' ? 'serviceInvalidKey' : 'relayFirst'), match.review === 'available')}
    </div>
  </div>
}
