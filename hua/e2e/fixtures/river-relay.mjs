/** 仅供本机备案回放。消费上传流，模拟临时地址，不把文件发出本机。 */
export const inject = ['mediaReview']

export function apply(ctx) {
  ctx.effect(() => ctx.mediaReview.registerRelay(async (file, signal) => {
    const bytes = await new Response(file.stream).arrayBuffer()
    signal.throwIfAborted()
    if (!bytes.byteLength || bytes.byteLength !== file.object.bytes) throw new Error('中转图片不完整')
    return { url: 'https://temporary.invalid/' + file.object.id, dispose: async () => {} }
  }), 'river.test-relay')
}
