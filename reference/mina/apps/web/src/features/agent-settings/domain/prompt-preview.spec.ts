import { describe, expect, test } from 'bun:test'

import { baseMessages } from '../../../lib/i18n-messages'
import {
  enabledPromptModules,
  promptModulesPayload,
  renderPromptModulesForPreview,
  renderPromptPreviewText,
} from './prompt-preview'

describe('prompt preview domain', () => {
  test('filters empty or disabled modules for payloads and preview rendering', () => {
    const modules = [
      { content: '  Keep this  ', id: 'module_1', isEnabled: true, name: '  Style  ' },
      { content: 'Disabled content', id: 'module_2', isEnabled: false, name: 'Disabled' },
      { content: '', isEnabled: true, name: 'Empty' },
    ]

    expect(enabledPromptModules(modules)).toEqual([modules[0]])
    expect(promptModulesPayload(modules)).toEqual({
      items: [
        {
          content: '  Keep this  ',
          id: 'module_1',
          isEnabled: true,
          name: '  Style  ',
        },
        {
          content: 'Disabled content',
          id: 'module_2',
          isEnabled: false,
          name: 'Disabled',
        },
      ],
    })
    expect(renderPromptModulesForPreview(modules, baseMessages)).toBe('### 1. Style\nKeep this')
  })

  test('replaces the module section while preserving system and output protocol text', () => {
    const systemMarker = baseMessages.agent_settings_prompt_preview_system_protocol()
    const modulesMarker = baseMessages.agent_settings_prompt_preview_modules()
    const outputMarker = baseMessages.agent_settings_prompt_preview_output_protocol()
    const prompt = [
      systemMarker,
      'System protocol text',
      modulesMarker,
      'Old module text from server',
      outputMarker,
      'Output protocol text',
    ].join('\n\n')

    const preview = renderPromptPreviewText(prompt, [
      { content: 'Use concise scene descriptions.', isEnabled: true, name: 'Writing style' },
    ], baseMessages)

    expect(preview).toBe([
      baseMessages.agent_settings_prompt_preview_root_title(),
      systemMarker,
      'System protocol text',
      modulesMarker,
      '### 1. Writing style\nUse concise scene descriptions.',
      outputMarker,
      'Output protocol text',
    ].join('\n\n'))
  })

  test('returns the raw prompt when preview markers are not recognized', () => {
    expect(renderPromptPreviewText('raw prompt', [], baseMessages)).toBe('raw prompt')
  })
})
