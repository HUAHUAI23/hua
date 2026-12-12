/** Generation zero retains the original durable key for existing tasks. */
export const knowledgeModelRequestKey = (kind: string, jobId: string, itemKey: string, generation: number) => `${kind}:${jobId}:${itemKey}${generation ? `:retry${generation}` : ''}`
