/** 模拟 web_fetch 的文档来源，不连接外网。 */
export const inject = ['web']

export function apply(ctx, { url, baseUrl }) {
  ctx.web.registerFetchProvider({
    id: 'relay-docs',
    available: () => true,
    async fetch(request) {
      if (request.url !== url) throw new Error('Unexpected documentation URL')
      const content = [
        'River ' + baseUrl + '，使用 Bearer 认证，GET /models 免费。',
        'POST /images 提交 still，返回 url。POST /videos 提交 motion，返回 id。',
        '均传 model、prompt、ratio、inputs。GET /videos/{id} 完成后返回 id、status、url 和 seconds。',
      ].join('\n')
      return { url, statusCode: 200, body: { kind: 'text', content }, truncated: false }
    },
  })
}
