/** Desktop-only registration replay. The test controls inspection across Host restarts. */
import { existsSync } from 'node:fs'
import { appendFile, readFile } from 'node:fs/promises'
import { ReviewError } from '../packages/generation/media-review/lib/index.js'
import { THREE_SHOT_VIDEO_MODEL_KEY } from './fixtures/three-shot-video-chain.ts'

export const inject = ['mediaReview']

export function apply(ctx, config) {
  if (process.env.HUA_MODEL_MODE !== 'mock') throw new Error('Expected the mock profile')
  const bucket = config.uploads + '.bucket'
  ctx.effect(() => ctx.mediaReview.register({
    apiVersion: 1, id: 'studio', name: 'Studio', source: 'file', credential: 'own',
    instructions: { zh: '先在工作室开通素材审核。', en: 'Enable media review in your studio first.' },
    helpUrl: 'https://example.invalid/guide',
    settings: [
      { type: 'text', key: 'project', label: { zh: '项目代号', en: 'Project code' } },
      { type: 'text', key: 'bucket', default: 'auto', label: { zh: '中转桶名称', en: 'Relay bucket name' },
        hint: { zh: '填 auto 自动查找', en: 'Enter auto to find a bucket automatically' } },
      { type: 'select', key: 'bucketConsent', default: 'deny', createBucket: 'confirm',
        label: { zh: '没有可用的桶时', en: 'When no bucket is available' }, hint: { zh: '新建私有桶将产生存储和流量费用', en: 'Creating a bucket incurs storage and traffic fees' },
        options: [{ value: 'deny', label: { zh: '不新建', en: 'Do not create a bucket' } },
          { value: 'confirm', label: { zh: '新建私有桶', en: 'Create a private bucket' } }] },
      { type: 'secret', key: 'token', label: { zh: '工作室密钥', en: 'Studio key' } },
    ],
    supports: [THREE_SHOT_VIDEO_MODEL_KEY], reviews: ['image'],
    limits: { image: { formats: ['image/png'], maxBytes: 10_000_000 } },
    appliesTo: connection => connection.id === process.env.HUA_MOCK_VIDEO_CONNECTION_ID,
    async setup(context) {
      if (context.settings.project === 'blocked') throw new ReviewError('permission_denied')
      if (context.settings.bucketConsent === 'confirm') await appendFile(bucket, 'created')
      if (!existsSync(bucket) && context.settings.project === 'empty') throw new ReviewError('bucket_missing')
      return context.settings.project
    },
    async submit(_context, upload) {
      await appendFile(config.uploads, upload.name + '\n')
      return upload.name
    },
    find: async () => undefined,
    async remove() {
      if (await readFile(config.decision, 'utf8') === 'deny-delete') throw new ReviewError('permission_denied')
    },
    async inspect(_context, id) {
      const state = await readFile(config.decision, 'utf8')
      if (state === 'denied') throw new ReviewError('permission_denied')
      return state === 'ready' ? { state, ref: 'asset://' + id } : { state }
    },
  }), 'desktop registration replay')
}
