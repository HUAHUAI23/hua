// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import type { ComponentProps } from 'react'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Card } from '../src/client/index.tsx'
import { en, zh } from '../src/client/locales.ts'
import { names } from '../src/client/meta.ts'

afterEach(cleanup)

interface Result {
  data: {
    message: { toolCallId: string; isError: boolean; content: { text: string }[] }
    meta?: { tool: string; [key: string]: unknown }
  }
}

const records = readFileSync(import.meta.dirname + '/results.jsonl', 'utf8').trim().split('\n')
  .map(line => (JSON.parse(line) as Result).data)

function fixture(language: 'zh' | 'en' = 'zh') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaReference', { zh, en }), 'reference card test')
  locale.setLocale(language)
  const cancel = vi.fn(async (_jobId: string) => 'requested' as const)
  function row({ message, meta }: Result['data'], override?: object) {
    const props = {
      phase: 'result', toolName: meta?.tool ?? 'reference_analyze', callId: message.toolCallId,
      block: { isError: message.isError, meta }, fallback: <span>{message.content[0]?.text}</span>,
      t: locale.bind('huaReference'), cancel, ...override,
    }
    return <Card {...props as ComponentProps<typeof Card>} />
  }
  return { row, cancel }
}

it('从清缓存后的结果重建费用、外发范围、成功和坏批镜头及拒批行，不加载视频', () => {
  const { row, cancel } = fixture()
  const view = render(<>{records.map((record, i) => <div key={i}>{row(record)}</div>)}</>)
  expect(view.getByText(/费用上限 0.004068 CNY/)).toBeTruthy()
  expect(view.getByText(/发送 5 张静帧.*不发送原片或音轨/)).toBeTruthy()
  expect(view.getByText(/第 2 批分析失败/)).toBeTruthy()
  expect(view.getByText(/用户已拒绝/)).toBeTruthy()
  expect(view.getAllByText(/中景 · 固定 · 推门/)).toHaveLength(5)
  expect(view.container.querySelector('video')).toBeNull()
  expect(cancel).not.toHaveBeenCalled()
  expect(view.container.textContent).toMatchSnapshot()
})

it('点击镜号按原片时间定位，收起后移除视频', () => {
  const { row } = fixture()
  const view = render(row(records[3]!))
  const second = view.getAllByRole('button')[1]!
  fireEvent.click(second)
  const player = view.container.querySelector('video')!
  expect(player.getAttribute('src')).toMatch(/^\/hua\/media\/[a-f0-9-]+$/)
  fireEvent.loadedMetadata(player)
  expect(player.currentTime).toBe(1)
  fireEvent.click(second)
  expect(view.container.querySelector('video')).toBeNull()
})

it('取消需确认，失败时显示核对提示，不自动重试', async () => {
  const { row, cancel } = fixture('en')
  cancel.mockRejectedValueOnce(new Error('offline'))
  const view = render(row(records[2]!))
  fireEvent.click(view.getByText('Cancel analysis'))
  fireEvent.click(view.getByText('Keep analyzing'))
  expect(cancel).not.toHaveBeenCalled()
  fireEvent.click(view.getByText('Cancel analysis'))
  fireEvent.click(view.getByText('Confirm cancellation'))
  expect(await view.findByRole('alert')).toBeTruthy()
  expect(cancel).toHaveBeenCalledExactlyOnceWith('hua-reference-0')
})

it('旧七种卡与复刻范围卡按调用名和版本分派，错配回退，保留差异、费用未知和解除说明', () => {
  const { row } = fixture()
  expect(names).toHaveLength(8)
  const item = records[2]!
  const meta = { ...item.meta, schema: 'hua.reference.v1' }
  const view = render(<>
    {row(item, { toolName: 'reference_save' })}
    {row(item, { block: { meta: { ...meta, schema: 'hua.reference.v2' } } })}
    {row({ ...item, meta: { ...meta, tool: 'reference_cancel', unknownSpend: true } })}
    {row({ ...item, meta: { ...meta, tool: 'reference_save', documentId: 'doc', version: 2,
      changes: [{ shotId: 'sh_2', fields: ['videoPrompt'] }] } })}
    {row({ ...item, meta: { ...meta, tool: 'reference_detach', detached: true, retainedDocumentId: 'doc' } })}
  </>)
  expect(view.getAllByText(/runId=/)).toHaveLength(2)
  expect(view.getByText(/部分费用尚未确认/)).toBeTruthy()
  fireEvent.click(view.getByText(/查看差异/))
  expect(view.getByText('sh_2 · 视频提示词')).toBeTruthy()
  expect(view.getByText('已保留分镜文档 doc')).toBeTruthy()
})

it('重放排队卡时已结束的作业不会报告取消成功', async () => {
  const { row } = fixture()
  const view = render(row(records[2]!, { cancel: async () => 'already-finished' }))
  fireEvent.click(view.getByText('取消分析'))
  fireEvent.click(view.getByText('确认取消'))
  expect(await view.findByText('任务已结束')).toBeTruthy()
})

it('缺价失败保留通用行并提供价格设置入口', () => {
  const { row } = fixture()
  const openModelPrice = vi.fn()
  const failed = (text: string) => ({
    openModelPrice,
    block: { isError: true, error: { name: 'ReferenceToolInputError', code: 'HUA_REF_APPROVAL_REQUIRED' }, content: [{ type: 'text', text }] },
  })
  const view = render(row(records[0]!, failed('缺少模型价格，该视觉模型不能外发。（模型：local/vision）')))
  expect(view.getByText(zh.priceMissingAgent.replace('{model}', 'vision'))).toBeTruthy()
  fireEvent.click(view.getByText(zh.priceSettings))
  expect(openModelPrice).toHaveBeenCalledWith('local/vision')
  view.rerender(row(records[0]!, failed('该视觉模型缺少计价配置。')))
  expect(view.queryByText(zh.priceSettings)).toBeNull()
})

it('复刻选择从卡片打开同一份拆解', () => {
  const { row } = fixture()
  const open = vi.fn()
  const meta = { schema: 'hua.reference.v1', tool: 'reference_update', referenceId: 'original', focus: ['cast'], replacements: '旅人换成小林' }
  const view = render(row({ ...records[0]!, meta }, { open }))
  expect(view.getByText('旅人换成小林')).toBeTruthy()
  fireEvent.click(view.getByText(zh.panel))
  expect(open).toHaveBeenCalledWith('original')
})
