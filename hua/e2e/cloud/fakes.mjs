/** Replay the saved OpenAI connection, including the tool result and the separate title request. */
async function byokChat(request) {
  if (request.headers.get('authorization') !== 'Bearer local-only-test-key') return new Response(null, { status: 401 })
  const { model, messages, tools } = await request.json()
  const name = 'canvas_add_nodes'
  const text = '清晨的湖泊'
  const id = 'call_lake'
  const finished = messages.some(message => message.role === 'tool' && message.tool_call_id === id)
  const addNode = !finished && tools?.some(tool => tool.function.name === name)
    && messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('在画布上添加文本节点：' + text))
  const delta = addNode
    ? { tool_calls: [{ index: 0, id, type: 'function', function: {
      name, arguments: JSON.stringify({ nodes: [{ title: text, text }] }),
    } }] }
    : { content: finished ? '已在画布上添加文本节点「清晨的湖泊」。' : text }
  const chunk = {
    id: 'byok-' + crypto.randomUUID(), object: 'chat.completion.chunk', created: 1, model,
    choices: [{ index: 0, delta, finish_reason: addNode ? 'tool_calls' : 'stop' }],
  }
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
}

/** Reuse the compose providers on loopback, with text-to-image and a controlled video completion. */
const serve = Bun.serve
Bun.serve = options => {
  const routes = options.routes
  const video = '/media/api/v3/contents/generations/tasks/:id'
  const completed = routes[video]
  let byokCalls = 0
  routes['/byok/v1/models'] = () => Response.json({ data: [{ id: 'gpt-4o' }] })
  routes['/byok/v1/chat/completions'] = { POST: request => {
    byokCalls++
    return byokChat(request)
  } }
  routes['/byok/v1/*'] = () => {
    byokCalls++
    return new Response('Unexpected BYOK request', { status: 400 })
  }
  routes['/byok/count'] = () => Response.json(byokCalls)
  let released = false
  let images = 0
  const submitted = routes['/media/submitted']
  routes['/media/api/v3/images/generations'] = { POST: () => {
    images++
    return Response.json({ data: [{ url: 'https://media.invalid/image.png' }] })
  } }
  routes['/media/submitted'] = async () => Response.json({ ...await submitted().json(), image: images })
  routes[video] = request => released ? completed(request) : Response.json({ id: request.params.id, status: 'running' })
  routes['/media/finish'] = { POST: () => {
    released = true
    return new Response('ok')
  } }
  return serve({ ...options, hostname: '127.0.0.1', port: Number(process.env.HUA_CLOUD_FAKES_PORT) })
}
await import('../../../cloud/gateway/local/fakes.ts')
