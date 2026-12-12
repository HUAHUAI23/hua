import { describe, expect, test } from 'bun:test'

import { FakeChatRepository } from './fake-chat.repository'

describe('FakeChatRepository', () => {
  test('paginates active threads by updatedAt and id without dropping equal timestamps', async () => {
    const repository = new FakeChatRepository()
    const timestamp = '2026-01-01T00:00:00.000Z'
    await repository.createThread({
      accountId: 'account_1',
      id: 'thread_a',
      timestamp,
      workflowId: 'workflow_1',
    })
    await repository.createThread({
      accountId: 'account_1',
      id: 'thread_b',
      timestamp,
      workflowId: 'workflow_1',
    })
    await repository.createThread({
      accountId: 'account_1',
      id: 'thread_c',
      timestamp,
      workflowId: 'workflow_1',
    })

    const firstPage = await repository.listThreads({
      accountId: 'account_1',
      limit: 2,
      workflowId: 'workflow_1',
    })
    expect(firstPage.items.map((thread) => thread.id)).toEqual(['thread_c', 'thread_b'])
    expect(firstPage.nextCursor).toBeDefined()

    const secondPage = await repository.listThreads({
      accountId: 'account_1',
      ...(firstPage.nextCursor ? { cursor: firstPage.nextCursor } : {}),
      limit: 2,
      workflowId: 'workflow_1',
    })
    expect(secondPage.items.map((thread) => thread.id)).toEqual(['thread_a'])
    expect(secondPage.nextCursor).toBeUndefined()
  })

  test('finds only the first normalized batch for a project style context', async () => {
    const repository = new FakeChatRepository()
    const timestamp = '2026-01-01T00:00:00.000Z'
    await repository.createThread({
      accountId: 'account_1',
      id: 'series_thread',
      projectId: 'project_1',
      purpose: 'series_script',
      timestamp,
    })
    await repository.createMessage({
      accountId: 'account_1',
      id: 'batch_1_message',
      parts: [{
        batch: { index: 1, label: '第一批' },
        outline: [{ anchor: '第1集', level: 'episode', title: '第一集' }],
        protocol: 'markdown',
        text: '首批剧本',
        type: 'document',
      }],
      role: 'assistant',
      status: 'sent',
      threadId: 'series_thread',
      timestamp,
    })
    await repository.createMessage({
      accountId: 'account_1',
      id: 'batch_2_message',
      parts: [{
        batch: { index: 2, label: '第二批' },
        protocol: 'markdown',
        text: '后续追加剧本',
        type: 'document',
      }],
      role: 'assistant',
      status: 'sent',
      threadId: 'series_thread',
      timestamp: '2026-01-02T00:00:00.000Z',
    })

    await expect(repository.findFirstProjectScriptBatch({
      accountId: 'account_1',
      projectId: 'project_1',
    })).resolves.toMatchObject({
      content: '首批剧本',
      label: '第一批',
    })
  })
})
