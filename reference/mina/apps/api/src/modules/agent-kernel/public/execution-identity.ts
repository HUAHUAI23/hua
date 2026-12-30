import { digest } from '../../../lib/content-digest'
export { digest }

export const modelCallId = (session: string, step: string, index: number): string =>
  `call_${digest([session, step, index]).slice(0, 32)}`
