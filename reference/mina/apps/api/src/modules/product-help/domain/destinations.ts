/**
 * Places in Mina an answer may offer to open. The web app registers how each
 * one opens; the model sees the key and what is there.
 */
export const HELP_DESTINATIONS: Readonly<Record<string, string>> = {
  'account.ai_credentials': 'Settings → AI connections: add or manage the person\'s own AI keys (BYOK) and choose platform AI or own keys per capability',
  'account.models': 'Settings → models: default language models for script, assistant, review and fast tasks',
  'account.billing': 'Billing: credit balance, top up, usage ledger',
  'account.membership': 'Membership: plans and the current membership',
  'account.settings': 'Account settings: profile, language, theme',
  projects: 'Projects: the person\'s projects and canvases',
  'script.workbench': 'Script workbench: write scripts by steps with its own AI',
  agents: 'Agent plaza: ready-made agents such as the AIGC film agent',
  chat: 'Free chat: a full-screen conversation with an AI model',
  market: 'Creative market: buy or sell prompt packages',
  community: 'Community: the official groups and accounts',
  'canvas_assistant.open': 'Open the canvas assistant beside the current canvas (only meaningful on a canvas page); it edits nodes, this help assistant does not',
}

export const isHelpDestination = (key: string): boolean => Object.hasOwn(HELP_DESTINATIONS, key)
