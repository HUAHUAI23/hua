import { KERNEL_TOOLS } from '../tools/kernel-tools'
import type { ResolvedAgent } from './manifest'

/** What every provider accepts as a function name (OpenAI chat and Responses, Anthropic, Gemini). */
export const TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/

/**
 * Words some relays mangle inside a function name, so a name that holds one fails on them though
 * it is valid. Learned from relays seen failing (docs/design/agent-plaza/13 §1); extend when another
 * is found.
 */
export const RELAY_UNSAFE_NAME_WORDS: readonly string[] = ['reference']

/** Why a tool name could fail on some provider, or undefined when it is safe. */
export const toolNameProblem = (name: string): string | undefined => {
  if (!TOOL_NAME_PATTERN.test(name)) return `"${name}" is not 1–64 letters, digits, "_" or "-"`
  const word = RELAY_UNSAFE_NAME_WORDS.find(entry => name.toLowerCase().includes(entry))
  return word ? `"${name}" contains "${word}", which some relays reject in function names` : undefined
}

/** Every tool name the model of an agent's session sees: the kernel's own and its packs'. */
export const modelToolNames = (agent: ResolvedAgent): string[] =>
  [...KERNEL_TOOLS.map(tool => tool.name), ...agent.tools.filter(entry => !entry.tool.personOnly).map(entry => entry.tool.name)]
