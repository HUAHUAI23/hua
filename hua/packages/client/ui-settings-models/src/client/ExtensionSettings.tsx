/** 安装由用户信任的本地技能和 MCP，服务配置、凭据及重连由底座管理。 */
import { useEffect, useState } from 'react'
import type { McpManagedServerView } from '@deepseek-ai/dsh-api-remotes/client'
import type { ApprovalComposerProps, PendingApproval } from '@deepseek-ai/dsh-client-ui-approval/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InstalledSkill, McpInstall } from '@hua/preset-general/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

type Translate = (key: ModelsSettingsLocaleKey) => string

export interface ExtensionActions {
  skills(): Promise<InstalledSkill[]>
  install(name: string, description: string, instructions: string): Promise<void>
  change(id: string, action: 'enable' | 'disable' | 'remove'): Promise<void>
  status(signal: AbortSignal): AsyncIterable<readonly McpManagedServerView[]>
  save(input: McpInstall): Promise<void>
  changeServer(name: string, action: 'enable' | 'disable' | 'remove'): Promise<void>
}

/** @returns 只有受支持的 MCP 查询提供本对话记忆选项。 */
export function selectMcpApproval({ pendingInteraction: item }: ComposerChainProps): PendingApproval | null {
  return item?.kind === 'approval' && item.toolName.startsWith('mcp__')
    && /^(?:list|get|read|search|lookup)(?:_|$)/iu.test(item.toolName.split('__').slice(2).join('__')) ? item : null
}

/** @returns 复用会话审批卡片，授权范围由 Host 校验。 */
export function McpApproval({ matched, t, renderFactorySlot }: Pick<ApprovalComposerProps, 'matched' | 'renderFactorySlot'> & { t: Translate }) {
  return renderFactorySlot('conversation.approval.card', {
    requestKey: matched.key, title: matched.reason ?? matched.toolName, description: t('extRead'),
    ...(matched.callId && { callId: matched.callId }),
    canAnswer: () => matched.answerable,
    onAllow: () => matched.answer('allowed-once'),
    onReject: () => matched.answer('rejected'),
    onAlways: () => matched.answer('allowed-session'),
  })
}

function value(data: FormData, key: string) {
  const field = data.get(key)
  return typeof field === 'string' ? field.trim() : ''
}

function draft(data: FormData, http: boolean): McpInstall {
  return {
    name: value(data, 'name'), transport: http ? 'streamable-http' : 'stdio',
    endpoint: value(data, http ? 'url' : 'command'),
    args: value(data, 'args').split(/\r?\n/u).filter(Boolean),
    variable: value(data, 'variable'), secret: value(data, 'secret'),
  }
}

function statusText(t: Translate, live: McpManagedServerView) {
  const status = live.status
  if (status.state === 'connecting') return t('extBusy')
  if (status.state === 'connected') return t('extConnected')
  if (status.state === 'disabled') return t('extOff')
  const message = 'lastError' in status ? status.lastError : undefined
  if (!message || /\bDSH\b/iu.test(message)) return t('extFailed')
  if (/ENOENT/u.test(message)) return t('extNotFound')
  if (/ECONNREFUSED/iu.test(message)) return t('extRefused')
  return message
}

type Panel = 'skill' | 'server'
type Props = { actions: ExtensionActions; t: Translate }

/** @returns 设置页的安装、启停和删除入口。 */
export function ExtensionSettings({ actions, t }: Props) {
  const [skills, setSkills] = useState<InstalledSkill[]>()
  const [live, setLive] = useState<readonly McpManagedServerView[]>()
  const [revision, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [panel, setPanel] = useState<Panel>()
  const [http, setHttp] = useState(false)
  const [confirm, setConfirm] = useState<string>()

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const fail = () => { if (!signal.aborted) setError(true) }
    async function follow<T>(stream: AsyncIterable<T>, update: (item: T) => void) {
      for await (const item of stream) {
        if (signal.aborted) return
        update(item)
      }
      fail()
    }
    void actions.skills().then(rows => { if (!signal.aborted) setSkills(rows) }, fail)
    void follow(actions.status(signal), setLive).catch(fail)
    return () => { controller.abort() }
  }, [actions, revision])

  async function perform(run: () => Promise<void>) {
    setBusy(true)
    setError(false)
    try {
      await run()
      setPanel(undefined)
      setConfirm(undefined)
      refresh(n => n + 1)
    } catch (_error) {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  function row(id: string, name: string, detail: string, enabled: boolean, change: () => Promise<void>, remove?: () => Promise<void>) {
    return <div key={id} className={styles.row}>
      <div className={styles.rowIdentity}>
        <strong className={styles.rowName}>{name}</strong>
        <span className={styles.rowMeta}>{detail}</span>
      </div>
      <div className={styles.rowActions}>
        {confirm === id && remove ? <>
          <button className={styles.smallButton} disabled={busy} onClick={() => { setConfirm(undefined) }}>{t('extCancel')}</button>
          <button className={styles.smallButton} disabled={busy} onClick={() => { void perform(remove) }}>{t('extConfirm')}</button>
        </> : <>
          <button className={styles.smallButton} disabled={busy} onClick={() => { void perform(change) }}>{t(enabled ? 'extDisable' : 'extEnable')}</button>
          {remove && <button className={styles.smallButton} disabled={busy} onClick={() => { setConfirm(id) }}>{t('extRemove')}</button>}
        </>}
      </div>
    </div>
  }

  function form(kind: Panel) {
    const skill = kind === 'skill'
    const action = t(skill ? 'extSkill' : 'extServer')
    if (panel !== kind) {
      return <button className={styles.secondaryButton} disabled={busy || (!skill && !live)}
        onClick={() => { setPanel(kind); setConfirm(undefined) }}>{action}</button>
    }
    return <form className={styles.extensionForm} onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      if (skill) void perform(() => actions.install(value(data, 'name'), value(data, 'description'), value(data, 'instructions')))
      else void perform(() => actions.save(draft(data, http)))
    }}>
      <label className={styles.field}>{t('extName')}<input className={styles.textInput} name="name" required maxLength={skill ? undefined : 32} pattern="[a-z0-9]+(-[a-z0-9]+)*" /></label>
      {skill ? <>
        <label className={styles.field}>{t('extDescription')}<input className={styles.textInput} name="description" required /></label>
        <label className={styles.field}>{t('extInstructions')}<textarea name="instructions" required rows={6} /></label>
      </> : <>
        <select className={styles.selectInput} aria-label={t('extServers')} value={http ? 'http' : 'stdio'} onChange={event => { setHttp(event.target.value === 'http') }}>
          <option value="stdio">{t('extCommand')}</option><option value="http">HTTP</option>
        </select>
        {http ? <label className={styles.field}>{t('extUrl')}<input className={styles.textInput} name="url" type="url" required /></label> : <>
          <label className={styles.field}>{t('extCommand')}<input className={styles.textInput} name="command" required /></label>
          <label className={styles.field}>{t('extArgs')}<textarea name="args" rows={3} /></label>
          <label className={styles.field}>{t('extVariable')}<input className={styles.textInput} name="variable" pattern="[A-Za-z_][A-Za-z0-9_]*" /></label>
        </>}
        <label key={String(http)} className={styles.field}>{t('extSecret')}<input className={styles.textInput} name="secret" type="password" autoComplete="new-password" /></label>
      </>}
      <label className={styles.checkboxRow}><input type="checkbox" required />{t('extConsent')}</label>
      <div className={styles.rowActions}>
        <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => { setPanel(undefined) }}>{t('extCancel')}</button>
        <button className={styles.primaryButton} disabled={busy}>{action}</button>
      </div>
    </form>
  }

  const source = { hua: 'extHua', project: 'extProject', user: 'extUser' } as const
  return <section className={styles.root} aria-label={t('extensions')} aria-busy={busy}>
    <header className={styles.header}>
      <h1 className={styles.title}>{t('extensions')}</h1>
      <button className={styles.secondaryButton} disabled={busy} onClick={() => { setError(false); refresh(n => n + 1) }}>{t('refresh')}</button>
    </header>
    <p className={styles.subtitle}>{t('extHelp')}</p>
    <p className={styles.subtitle}>{t('extTrust')}</p>
    {error && <div role="alert" className={styles.errorBox}>{t('extError')}</div>}
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>{t('extSkills')}</h2>
      <p className={styles.subtitle}>{t('extShared')}</p>
      {!skills?.length && <p className={styles.subtitle}>{t(skills ? 'extEmpty' : 'loading')}</p>}
      {skills?.map(item => row(item.id, item.name, t(source[item.source]), item.enabled,
        () => actions.change(item.id, item.enabled ? 'disable' : 'enable'), () => actions.change(item.id, 'remove')))}
      {form('skill')}
    </div>
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>{t('extServers')}</h2>
      {!live?.length && <p className={styles.subtitle}>{t(live ? 'extEmpty' : 'loading')}</p>}
      {live?.map(item => row(item.name, item.name, statusText(t, item), item.status.state !== 'disabled',
        () => actions.changeServer(item.name, item.status.state === 'disabled' ? 'enable' : 'disable'),
        () => actions.changeServer(item.name, 'remove')))}
      {form('server')}
    </div>
  </section>
}
