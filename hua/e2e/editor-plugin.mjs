/** 在原生通道上模拟一个未启动的剪映，保留真实的程序工具和应用授权。 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { CuaConfig, installCua } from '../../packages/experimental/cua/lib/index.js'

export const inject = ['computerUse', 'subprocess', 'tools', 'systemPrompt', 'agents']
export const Config = CuaConfig

function createChannel() {
  const app = { name: '剪映', appHandle: 'fixture-editor', running: false }
  const stdout = new PassThrough()
  const stdin = new Writable({
    write(chunk, _encoding, callback) {
      try {
        const { type, id, method, params } = JSON.parse(chunk.toString())
        if (type === 'cancel') return callback()
        let result
        if (method === 'getCapabilities') {
          result = { sessionLocked: false, permissions: { accessibility: true, screenRecording: true } }
        } else if (method === 'getApp' && params.selector === app.name) {
          result = { ...app, authorization: { id: 'a'.repeat(64), name: app.name, executablePath: '/fixture/editor' } }
        } else if (method === 'launchApp' && params.appHandle === app.appHandle) {
          app.running = true
          appendFileSync(join(process.env.HUA_HOME, 'editor-launches.txt'), app.name + '\n')
          result = app
        } else {
          throw new Error(`Unexpected editor request: ${method}`)
        }
        stdout.write(JSON.stringify({ id, result }) + '\n')
        callback()
      } catch (error) {
        callback(error)
      }
    },
  })
  const done = Promise.all([finished(stdin), finished(stdout)]).then(() => undefined)
  return {
    stdin, stdout, done, waitForClose: () => done,
    close() {
      stdin.end()
      stdout.end()
    },
  }
}

export function apply(ctx, config) {
  installCua(ctx, config, {
    helperPath: process.execPath,
    createChannel,
    getGuidance: () => 'Use await cua.getApp("剪映") to open the editor.',
    permissionParameters: (_method, permission, locale) => ({ permission, locale }),
    capabilities: {
      platform: 'macos', methods: ['getCapabilities', 'getApp', 'launchApp'], appLevelAccessibility: true,
      keyboard: ['app'], browser: false, coordinateSpace: 'screenshot-pixels',
    },
  })
}
