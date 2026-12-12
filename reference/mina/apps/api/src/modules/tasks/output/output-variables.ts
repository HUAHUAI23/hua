import type { NodeExecutionOutput, NodeOutputResource } from '@mina/contracts/modules/tasks'

const mediaVariableKeys = ['imageUrls', 'videoUrls', 'videoCoverUrls', 'audioUrls', 'firstFrameUrls', 'lastFrameUrls'] as const

export const buildOutputVariables = (resources: NodeOutputResource[]): NodeExecutionOutput['variables'] => {
  const imageUrls = resources.filter((resource) => resource.kind === 'image').map((resource) => resource.url)
  const videoUrls = resources.filter((resource) => resource.kind === 'video').map((resource) => resource.url)
  const videoCoverUrls = resources.filter((resource) => resource.role === 'video_cover').map((resource) => resource.url)
  const audioUrls = resources.filter((resource) => resource.kind === 'audio').map((resource) => resource.url)
  const firstFrameUrls = resources.filter((resource) => resource.role === 'first_frame').map((resource) => resource.url)
  const lastFrameUrls = resources.filter((resource) => resource.role === 'last_frame').map((resource) => resource.url)

  return {
    ...(imageUrls.length > 0 ? { imageUrls } : {}),
    ...(videoUrls.length > 0 ? { videoUrls } : {}),
    ...(videoCoverUrls.length > 0 ? { videoCoverUrls } : {}),
    ...(audioUrls.length > 0 ? { audioUrls } : {}),
    ...(firstFrameUrls.length > 0 ? { firstFrameUrls } : {}),
    ...(lastFrameUrls.length > 0 ? { lastFrameUrls } : {}),
  }
}

/** Media variables are derived from resources, including when resuming an older saved output. */
export const normalizeOutputVariables = (output: NodeExecutionOutput): NodeExecutionOutput => {
  const mediaVariables = buildOutputVariables(output.resources)
  const unchanged = mediaVariableKeys.every((key) => {
    const current = output.variables[key], next = mediaVariables[key]
    return current === next || (current !== undefined && next !== undefined
      && current.length === next.length && current.every((url, index) => url === next[index]))
  })
  if (unchanged) return output

  const variables = { ...output.variables }
  // A category with no resource must lose its old URLs, too; reversing two spreads is insufficient.
  for (const key of mediaVariableKeys) delete variables[key]
  return { ...output, variables: { ...variables, ...mediaVariables } }
}
