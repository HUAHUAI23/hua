// @vitest-environment jsdom
/** Behavior of the shared dialog and form components. */
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AdvancedSettings, Button, ConfirmDeleteDialog, Dialog, EmptyState, Field, FormDialog, isSaveShortcut, kitZh, KnowledgeCover, knowledgeCovers, PopoverPortal, ProjectTime, RadioCards, SecretInput, Select,
  Steps, TextArea, TextInput, type KitTranslate,
} from '../src/client/index.ts'

const t: KitTranslate = key => kitZh[key]

afterEach(cleanup)

it('formats gallery times by local calendar day across a year boundary', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date(2026, 0, 1, 0, 10))
    const { rerender } = render(<ProjectTime t={t} updatedAt={new Date(2026, 0, 1, 0, 5).getTime()} />)
    expect(screen.getByText('今天 00:05')).toBeTruthy()
    rerender(<ProjectTime t={t} updatedAt={new Date(2025, 11, 31, 23, 59).getTime()} />)
    expect(screen.getByText('昨天 23:59')).toBeTruthy()
    rerender(<ProjectTime t={t} updatedAt={new Date(2025, 11, 30, 12, 57).getTime()} />)
    expect(screen.getByText('2025年12月30日 12:57')).toBeTruthy()
  } finally {
    vi.useRealTimers()
  }
})

it('names what an empty area will hold, how to add it, and offers the optional action', () => {
  const run = vi.fn()
  const { rerender } = render(<EmptyState icon={<svg />} title="归档的作品会放在这里" description="在作品的菜单里选择归档。" />)
  expect(screen.getByRole('heading', { name: '归档的作品会放在这里' })).toBeTruthy()
  expect(screen.getByText('在作品的菜单里选择归档。')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  rerender(<EmptyState inline testId="empty" icon={<svg />} title="画布会放在这里" description="新建画布以开始创作。"
    action={<Button onClick={run}>新建画布</Button>} />)
  fireEvent.click(within(screen.getByTestId('empty')).getByRole('button', { name: '新建画布' }))
  expect(run).toHaveBeenCalledOnce()
})

it('recognizes Ctrl or Command with S across keyboard layouts, including held keys', () => {
  const matches = (init: KeyboardEventInit) => isSaveShortcut(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, ...init }))
  expect(matches({})).toBe(true)
  expect(matches({ ctrlKey: false, metaKey: true, key: 'S' })).toBe(true)
  expect(matches({ key: 'ы', code: 'KeyS' })).toBe(true)
  expect(matches({ repeat: true })).toBe(true)
  expect(matches({ ctrlKey: false })).toBe(false)
  expect(matches({ key: 'd' })).toBe(false)
  expect(matches({ altKey: true })).toBe(false)
  expect(matches({ shiftKey: true })).toBe(false)
  expect(matches({ isComposing: true })).toBe(false)
  const handled = new KeyboardEvent('keydown', { key: 's', metaKey: true, cancelable: true })
  handled.preventDefault()
  expect(isSaveShortcut(handled)).toBe(false)
})

it('keeps the picker within the viewport on the roomier side of its trigger', () => {
  const anchor = document.createElement('button')
  const rect = vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(4, 10, 32, 30))
  const close = vi.fn()
  render(<PopoverPortal open anchorRef={{ current: anchor }} ariaLabel="选择" onClose={close}>内容</PopoverPortal>)
  const panel = screen.getByRole('dialog')
  expect(panel.style.left).toBe('12px')
  expect(panel.style.top).toBe('48px')
  expect(panel.style.maxHeight).toBe(`${window.innerHeight - 60}px`)
  rect.mockReturnValue(new DOMRect(80, window.innerHeight - 50, 32, 30))
  fireEvent.resize(window)
  expect(panel.style.top).toBe('')
  expect(panel.style.bottom).toBe('58px')
  expect(panel.style.maxHeight).toBe(`${window.innerHeight - 70}px`)
  fireEvent.pointerDown(document.body)
  expect(close).toHaveBeenCalledOnce()
})

const mask = (): HTMLElement => {
  const element = screen.getByRole('dialog').previousElementSibling
  if (!(element instanceof HTMLElement)) throw new Error('dialog has no mask')
  return element
}

const escape = (): void => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) }

describe('closing a dialog', () => {
  it('closes from the mask, Escape, and the close button when nothing would be lost', () => {
    const onClose = vi.fn()
    render(<Dialog description="说明" onClose={onClose} t={t} title="标题">内容</Dialog>)
    const dialog = screen.getByRole('dialog', { name: '标题' })
    expect(document.getElementById(dialog.getAttribute('aria-describedby') ?? '')?.textContent).toBe('说明')
    fireEvent.click(mask())
    escape()
    fireEvent.click(screen.getByRole('button', { name: kitZh.kitClose }))
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('asks before discarding input and returns focus when editing continues', () => {
    const onClose = vi.fn()
    render(
      <FormDialog dirty onClose={onClose} onSubmit={vi.fn()} submitLabel="保存" t={t} title="标题">
        <Field label="名称"><TextInput defaultValue="草稿" /></Field>
      </FormDialog>,
    )
    const input = screen.getByLabelText<HTMLInputElement>('名称')
    expect(document.activeElement).toBe(input)

    fireEvent.click(mask())
    expect(screen.getByText(kitZh.kitDiscardQuestion)).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: kitZh.kitDiscardKeep }))
    // A second accidental dismissal keeps the input too.
    fireEvent.click(mask())
    expect(screen.queryByText(kitZh.kitDiscardQuestion)).toBeNull()
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('草稿')
    expect(onClose).not.toHaveBeenCalled()

    escape()
    fireEvent.click(screen.getByRole('button', { name: kitZh.kitDiscardConfirm }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('drops the discard question when typing continues, so Enter submits again', () => {
    const onSubmit = vi.fn()
    render(
      <FormDialog dirty onClose={vi.fn()} onSubmit={onSubmit} submitLabel="保存" t={t} testId="form" title="标题">
        <Field label="名称"><TextInput defaultValue="草稿" /></Field>
      </FormDialog>,
    )
    fireEvent.click(mask())
    const input = screen.getByLabelText('名称')
    input.focus()
    fireEvent.input(input, { target: { value: '草稿二' } })
    expect(screen.queryByText(kitZh.kitDiscardQuestion)).toBeNull()
    expect(document.activeElement).toBe(input)
    fireEvent.submit(screen.getByTestId('form'))
    expect(onSubmit).toHaveBeenCalledOnce()
  })

  it('stays open while busy', () => {
    const onClose = vi.fn()
    const onSubmit = vi.fn()
    render(
      <FormDialog busy onClose={onClose} onSubmit={onSubmit} submitLabel="保存" t={t} testId="form" title="标题">
        <Field label="名称"><TextInput /></Field>
      </FormDialog>,
    )
    fireEvent.click(mask())
    escape()
    fireEvent.submit(screen.getByTestId('form'))
    expect(onClose).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
    const save = screen.getByRole<HTMLButtonElement>('button', { name: '保存' })
    expect(save.disabled).toBe(true)
    expect(save.getAttribute('aria-busy')).toBe('true')
  })
})

describe('submitting a form', () => {
  function NameForm({ onSave }: { readonly onSave: (name: string) => void }) {
    const [name, setName] = useState('')
    const [error, setError] = useState<string>()
    return (
      <FormDialog
        onClose={vi.fn()}
        onSubmit={() => {
          if (name) onSave(name)
          else setError('请输入名称')
        }}
        submitLabel="保存"
        t={t}
        title="标题"
      >
        <Field label="备注"><TextArea /></Field>
        <Field error={error} hint="会显示在列表中" label="名称">
          <TextInput onChange={event => { setName(event.target.value); setError(undefined) }} value={name} />
        </Field>
      </FormDialog>
    )
  }

  it('shows the problem under its field and focuses it, also on a repeated submit', () => {
    const onSave = vi.fn()
    render(<NameForm onSave={onSave} />)
    const input = screen.getByLabelText('名称')
    const save = screen.getByRole('button', { name: '保存' })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      save.focus()
      fireEvent.click(save)
      expect(document.activeElement).toBe(input)
    }
    expect(input.getAttribute('aria-invalid')).toBe('true')
    const described = (input.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent)
    expect(described).toEqual(['会显示在列表中', '请输入名称'])

    fireEvent.change(input, { target: { value: '林晚' } })
    expect(input.getAttribute('aria-invalid')).toBeNull()
    fireEvent.click(save)
    expect(onSave).toHaveBeenCalledExactlyOnceWith('林晚')
  })

  it('focuses a field whose error arrives after the request settles', () => {
    const form = (busy: boolean, error?: string) => (
      <FormDialog busy={busy} onClose={vi.fn()} onSubmit={vi.fn()} submitLabel="保存" t={t} testId="form" title="标题">
        <Field label="备注"><TextInput disabled={busy} /></Field>
        <Field error={error} label="地址"><TextInput disabled={busy} /></Field>
      </FormDialog>
    )
    const view = render(form(false))
    fireEvent.submit(screen.getByTestId('form'))
    view.rerender(form(true))
    view.rerender(form(false, '地址无法访问'))
    expect(document.activeElement).toBe(screen.getByLabelText('地址'))
  })

  it('focuses the Tab stop of a radio group with an error', () => {
    const form = (error?: string) => (
      <FormDialog onClose={vi.fn()} onSubmit={vi.fn()} submitLabel="保存" t={t} testId="form" title="标题">
        <Field label="备注"><TextInput /></Field>
        <Field error={error} label="类型">
          <RadioCards onChange={vi.fn()} options={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }]} value="b" />
        </Field>
      </FormDialog>
    )
    const view = render(form())
    fireEvent.submit(screen.getByTestId('form'))
    view.rerender(form('请重新选择'))
    expect(screen.getByRole('radiogroup').getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: '乙' }))
  })

  it('keeps Tab inside the dialog when the first stop is a radio group', () => {
    render(
      <FormDialog onClose={vi.fn()} onSubmit={vi.fn()} submitLabel="保存" t={t} title="标题">
        <Field label="类型">
          <RadioCards onChange={vi.fn()} options={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }]} value="b" />
        </Field>
      </FormDialog>,
    )
    const chosen = screen.getByRole('radio', { name: '乙' })
    const close = screen.getByRole('button', { name: kitZh.kitClose })
    chosen.focus()
    fireEvent.keyDown(chosen, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Tab' })
    expect(document.activeElement).toBe(chosen)
  })
})

describe('Select', () => {
  function Kinds({ onChange, onClose }: { readonly onChange: (value: string) => void; readonly onClose: () => void }) {
    const [value, setValue] = useState('text')
    return (
      <Dialog onClose={onClose} t={t} title="标题">
        <Field label="类型">
          <Select
            onChange={next => { setValue(next); onChange(next) }}
            options={[{ value: 'script', label: '剧本' }, { value: 'text', label: '文本' }]}
            value={value}
          />
        </Field>
      </Dialog>
    )
  }

  it('opens on the chosen option, closes only the list on Escape, and reports a new choice', () => {
    const onChange = vi.fn()
    const onClose = vi.fn()
    render(<Kinds onChange={onChange} onClose={onClose} />)
    const trigger = screen.getByRole('button', { name: '类型 文本' })
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: '文本' }))
    escape()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(trigger)

    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: '剧本' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith('script')
    expect(screen.getByRole('button', { name: '类型 剧本' })).toBeTruthy()
  })

  it('names itself outside a field and shows the placeholder for an unknown value', () => {
    render(<Select aria-label="画布" onChange={vi.fn()} options={[]} placeholder="请选择" value="" />)
    expect(screen.getByRole('button', { name: '画布' }).textContent).toBe('请选择')
  })
})

describe('other controls', () => {
  it('moves and chooses with arrows in radio cards, skipping disabled cards', () => {
    const onChange = vi.fn()
    render(
      <RadioCards
        aria-label="类型"
        onChange={onChange}
        options={[{ value: 'a', label: '甲' }, { value: 'b', label: '乙', disabled: true }, { value: 'c', label: '丙' }]}
        value="a"
      />,
    )
    const first = screen.getByRole('radio', { name: '甲' })
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(onChange).toHaveBeenCalledExactlyOnceWith('c')
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: '丙' }))
  })

  it('hides a secret until asked', () => {
    render(<Field label="密钥"><SecretInput defaultValue="sk-1" t={t} /></Field>)
    const input = screen.getByLabelText<HTMLInputElement>('密钥')
    expect(input.type).toBe('password')
    fireEvent.click(screen.getByRole('button', { name: kitZh.kitShowSecret }))
    expect(input.type).toBe('text')
    fireEvent.click(screen.getByRole('button', { name: kitZh.kitHideSecret }))
    expect(input.type).toBe('password')
  })

  it('keeps advanced input when closed and opens for a field error', () => {
    const section = (invalid: boolean) => (
      <AdvancedSettings customized invalid={invalid} t={t}><TextInput aria-label="地址" defaultValue="a" /></AdvancedSettings>
    )
    const view = render(section(false))
    const toggle = screen.getByRole('button', { name: `${kitZh.kitAdvanced}${kitZh.kitCustomized}` })
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(toggle)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'b' } })
    fireEvent.click(toggle)
    view.rerender(section(true))
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('b')
  })

  it('keeps advanced settings open around the field once typing clears its error', () => {
    function AddressForm() {
      const [error, setError] = useState<string>()
      const clear = (): void => { setError(undefined) }
      return (
        <FormDialog onClose={vi.fn()} onSubmit={() => { setError('请输入地址') }} submitLabel="保存" t={t} testId="form" title="标题">
          <AdvancedSettings invalid={error !== undefined} t={t}>
            <Field error={error} label="地址"><TextInput onChange={clear} /></Field>
          </AdvancedSettings>
        </FormDialog>
      )
    }
    render(<AddressForm />)
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.submit(screen.getByTestId('form'))
    const input = screen.getByRole('textbox', { name: '地址' })
    expect(document.activeElement).toBe(input)

    fireEvent.change(input, { target: { value: 'h' } })
    expect(input.getAttribute('aria-invalid')).toBeNull()
    expect(screen.getByRole('textbox', { name: '地址' })).toBe(input)
    expect(document.activeElement).toBe(input)

    fireEvent.click(screen.getByRole('button', { name: kitZh.kitAdvanced }))
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('marks finished and current steps', () => {
    render(<Steps current={1} labels={['用途', '服务商', '连接']} t={t} />)
    const items = screen.getAllByRole('listitem')
    expect(within(items[0]!).getByRole('img', { name: kitZh.kitStepDone })).toBeTruthy()
    expect(items.map(item => item.getAttribute('aria-current'))).toEqual([null, 'step', null])
  })

  it('focuses cancel first when confirming a deletion', () => {
    const onConfirm = vi.fn()
    render(
      <ConfirmDeleteDialog confirmLabel="删除" description="删除后无法恢复。" error="删除失败" onClose={vi.fn()} onConfirm={onConfirm} t={t} title="删除预设" />,
    )
    expect(document.activeElement).toBe(screen.getByRole('button', { name: kitZh.kitCancel }))
    expect(screen.getByRole('alert').textContent).toBe('删除失败')
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    expect(onConfirm).toHaveBeenCalledOnce()
  })

  it('does not submit a surrounding form by default', () => {
    render(<Button>按钮</Button>)
    expect(screen.getByRole<HTMLButtonElement>('button').type).toBe('button')
  })
})

it('renders distinct miniature covers and never loads a remote image', () => {
  const { container, rerender } = render(<>{knowledgeCovers.map(cover => <KnowledgeCover key={cover} cover={cover} width={18} />)}</>)
  const icons = container.querySelectorAll('svg[width="18"]')
  expect(new Set([...icons].map(icon => icon.querySelector('g')?.innerHTML)).size).toBeGreaterThanOrEqual(12)
  rerender(<KnowledgeCover cover="https://example.org/cover.jpg" />)
  expect(container.querySelector('image')).toBeNull()
  rerender(<KnowledgeCover cover="data:image/webp;base64,YQ==" />)
  expect(container.querySelector('image')?.getAttribute('href')).toBe('data:image/webp;base64,YQ==')
})
