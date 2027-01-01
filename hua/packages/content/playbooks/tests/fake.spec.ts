/** 将 PLY 内存服务绑定到独立的 Host 上下文。 */
import { Context } from '@deepseek-ai/cordis'
import { createFakePlaybooks } from '@hua/playbooks'
import { describe, onTestFinished } from 'vitest'
import { playbooksContract } from './contract.ts'

describe('ctx.playbooks 内存服务', () => {
  playbooksContract(options => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('playbooks', createFakePlaybooks(options))
    return { service: ctx.playbooks }
  })
})
