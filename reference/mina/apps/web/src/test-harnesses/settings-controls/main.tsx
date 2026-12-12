import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { PasswordInput } from '@mina/ui/components/password-input'
import { SelectField } from '@mina/ui/components/select-field'
import { I18nProvider, useI18n, useMessages } from '../../app/i18n-provider'
import { DurationPicker } from '../../features/agent-settings/components/DurationPicker'
import { AgentDocumentProgress } from '../../features/workflow-canvas/agent-chat/components/AgentDocumentProgress'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import '@mina/ui/globals.css'
import '../../app/styles.css'

function Harness() {
  const m = useMessages(), { setLocale } = useI18n()
  const [visible, setVisible] = useState(false), [password, setPassword] = useState('')
  const [seconds, setSeconds] = useState(13), [model, setModel] = useState('range'), [submitted, setSubmitted] = useState('')
  const [repairState, setRepairState] = useState<'streaming' | 'failed'>('streaming')
  const now = new Date().toISOString()
  const message = { status: repairState, createdAt: now, updatedAt: now } as ChatMessage
  return <main className="grid max-w-lg gap-5 p-4">
    <div><Button onClick={() => setLocale('zh-Hans')}>中文</Button><Button onClick={() => setLocale('en')}>English</Button></div>
    <PasswordInput aria-label="Password" visible={visible} onVisibleChange={setVisible} toggleLabel={visible ? m.auth_hide_password() : m.auth_show_password()} value={password} onChange={event => setPassword(event.target.value)} />
    <SelectField aria-label="Model" value={model} onValueChange={value => { setModel(value); setSeconds(8) }} options={[{ value: 'range', label: 'Range' }, { value: 'fixed', label: 'Fixed' }]} />
    <DurationPicker key={model} disabled={false} field={model === 'range'
      ? { key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', min: 4, max: 15, step: 1 }
      : { key: 'durationSeconds', label: 'Duration', kind: 'select', section: 'basic', options: [4, 8].map(value => ({ value: String(value), label: String(value) })) }} value={seconds} onChange={setSeconds} />
    <output data-testid="saved-duration">{seconds}</output>
    <form onSubmit={event => { event.preventDefault(); setSubmitted(String(new FormData(event.currentTarget).get('folder'))) }}>
      <SelectField aria-label="Folder" name="folder" defaultValue="" options={[{ value: '', label: 'No folder' }, { value: 'folder', label: 'Folder A' }]} />
      <Button type="submit">Submit</Button><output data-testid="submitted">{submitted}</output>
    </form>
    <div data-testid="clipping" className="ml-auto flex h-24 w-40 items-end justify-end overflow-hidden border p-1">
      <HoverTooltip label={m.ai_credentials_estimate_byok()} side="top"><Button aria-label="Generate">↑</Button></HoverTooltip>
    </div>
    <AgentDocumentProgress message={message} timeline={{ runId: 'run', threadId: 'thread', updatedAt: Date.now(), steps: [{ stepId: 'storyboard.timing.repair', kind: 'llm', state: repairState === 'streaming' ? 'running' : 'failed', startedAt: Date.now(), sequence: 1, lastEventSequence: 1, data: { repairAttempt: 2, repairMaximum: 2 } }] }} />
    <Button onClick={() => setRepairState('failed')}>Fail repair</Button>
  </main>
}
createRoot(document.getElementById('root')!).render(<I18nProvider><Harness /></I18nProvider>)
