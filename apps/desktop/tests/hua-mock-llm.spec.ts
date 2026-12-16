import { afterEach, describe, expect, it } from 'vitest'
import { resolveHuaMockResponse, startHuaMockLlmServer, type HuaMockLlmServer } from '../scripts/hua-mock-llm.ts'

const servers: HuaMockLlmServer[] = []

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.close()
  }
})

describe('resolveHuaMockResponse', () => {
  it('returns the default reply for ordinary prompts', () => {
    expect(resolveHuaMockResponse({
      messages: [{ role: 'user', content: '你好' }],
      tools: [{ name: 'canvas_add_nodes' }],
    }, '这是 Hua 本地 mock 回复。')).toEqual({
      kind: 'text',
      text: '这是 Hua 本地 mock 回复。',
    })
  })

  it('calls canvas_add_nodes with quoted text when the prompt asks to place a canvas node', () => {
    expect(resolveHuaMockResponse({
      messages: [{ role: 'user', content: '在画布上放一个写着『你好 Hua』的文本节点' }],
      tools: [{ name: 'canvas_add_nodes' }],
    }, '这是 Hua 本地 mock 回复。')).toEqual({
      kind: 'tool_use',
      name: 'canvas_add_nodes',
      input: { nodes: [{ title: '你好 Hua', text: '你好 Hua' }] },
    })
  })

  it('does not call canvas_add_nodes when the tool is not advertised in the request', () => {
    expect(resolveHuaMockResponse({
      messages: [{ role: 'user', content: '在画布上放一个写着『你好 Hua』的文本节点' }],
      tools: [],
    }, '这是 Hua 本地 mock 回复。')).toEqual({
      kind: 'text',
      text: '这是 Hua 本地 mock 回复。',
    })
  })

  it('returns a confirmation message after a successful tool_result turn', () => {
    expect(resolveHuaMockResponse({
      messages: [
        { role: 'user', content: '在画布上放一个写着『你好 Hua』的文本节点' },
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_1', name: 'canvas_add_nodes', input: { nodes: [{ title: '你好 Hua', text: '你好 Hua' }] } }],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'Added 1 text node' }],
        },
      ],
      tools: [{ name: 'canvas_add_nodes' }],
    }, '这是 Hua 本地 mock 回复。')).toEqual({
      kind: 'text',
      text: '已在画布上添加文本节点「你好 Hua」。',
    })
  })

  it('calls canvas_add_nodes even when harness appends a trailing system-reminder user message', () => {
    expect(resolveHuaMockResponse({
      messages: [
        { role: 'user', content: [{ type: 'text', text: '在画布上放一个写着『你好 Hua』的文本节点' }] },
        { role: 'user', content: [{ type: 'text', text: '<system-reminder>\nCurrent working directory: "/tmp"\n</system-reminder>' }] },
      ],
      tools: [{ name: 'canvas_add_nodes' }],
    }, '这是 Hua 本地 mock 回复。')).toEqual({
      kind: 'tool_use',
      name: 'canvas_add_nodes',
      input: { nodes: [{ title: '你好 Hua', text: '你好 Hua' }] },
    })
  })

  it('returns a confirmation message after a tool_result followed by a trailing system-reminder', () => {
    expect(resolveHuaMockResponse({
      messages: [
        { role: 'user', content: '在画布上放一个写着『你好 Hua』的文本节点' },
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_1', name: 'canvas_add_nodes', input: { nodes: [{ title: '你好 Hua', text: '你好 Hua' }] } }],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'Added 1 text node' }],
        },
        { role: 'user', content: [{ type: 'text', text: '<system-reminder>\nSession info\n</system-reminder>' }] },
      ],
      tools: [{ name: 'canvas_add_nodes' }],
    }, '这是 Hua 本地 mock 回复。')).toEqual({
      kind: 'text',
      text: '已在画布上添加文本节点「你好 Hua」。',
    })
  })

  it('reports tool errors cleanly after a failed tool_result turn', () => {
    expect(resolveHuaMockResponse({
      messages: [
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: 'HUA_CANVAS_NOT_BOUND' }],
        },
      ],
      tools: [{ name: 'canvas_add_nodes' }],
    }, '这是 Hua 本地 mock 回复。')).toEqual({
      kind: 'text',
      text: '调用画布工具失败，请检查画布状态后重试。',
    })
  })
})

describe('startHuaMockLlmServer', () => {
  it('streams Anthropic SSE tool_use and follow-up text responses over /v1/messages', async () => {
    const server = await startHuaMockLlmServer({
      apiKey: 'test-key',
      defaultReply: '这是 Hua 本地 mock 回复。',
    })
    servers.push(server)

    const unauthorized = await fetch(`${server.baseURL}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'wrong' },
      body: JSON.stringify({ messages: [] }),
    })
    expect(unauthorized.status).toBe(401)

    const toolTurn = await fetch(`${server.baseURL}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'test-key' },
      body: JSON.stringify({
        model: 'mock-model',
        messages: [{ role: 'user', content: [{ type: 'text', text: '在画布上放一个写着『你好 Hua』的文本节点' }] }],
        tools: [{ name: 'canvas_add_nodes' }],
      }),
    })
    expect(toolTurn.status).toBe(200)
    const toolBody = await toolTurn.text()
    expect(toolBody).toContain('"type":"tool_use"')
    expect(toolBody).toContain('"name":"canvas_add_nodes"')
    expect(toolBody).toContain('你好 Hua')
    expect(toolBody).toContain('"stop_reason":"tool_use"')

    const finalTurn = await fetch(`${server.baseURL}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'test-key' },
      body: JSON.stringify({
        model: 'mock-model',
        messages: [
          { role: 'user', content: '在画布上放一个写着『你好 Hua』的文本节点' },
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'toolu_hua_mock_1', name: 'canvas_add_nodes', input: { nodes: [{ title: '你好 Hua', text: '你好 Hua' }] } }],
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'toolu_hua_mock_1', content: 'Added 1 text node' }],
          },
        ],
        tools: [{ name: 'canvas_add_nodes' }],
      }),
    })
    expect(finalTurn.status).toBe(200)
    const finalBody = await finalTurn.text()
    expect(finalBody).toContain('已在画布上添加文本节点「你好 Hua」。')
    expect(finalBody).toContain('"stop_reason":"end_turn"')
  })
})
