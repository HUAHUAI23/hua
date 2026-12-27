/** Reuse the compose providers on loopback, with text-to-image and a controlled video completion. */
const serve = Bun.serve
Bun.serve = options => {
  const routes = options.routes
  const video = '/media/api/v3/contents/generations/tasks/:id'
  const completed = routes[video]
  let byokCalls = 0
  routes['/byok/v1/models'] = () => Response.json({ data: [{ id: 'gpt-4o' }] })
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
