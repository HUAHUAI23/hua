/** Explicit disposal keeps completed requests from retaining timers and parent listeners. */
export const requestDeadline = (timeoutMs: number, parent?: AbortSignal) => {
  const controller = new AbortController()
  const abort = () => controller.abort(parent?.reason)
  if (parent?.aborted) abort()
  else parent?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(new DOMException('Request timed out.', 'TimeoutError')), timeoutMs)
  timer.unref()
  return { signal: controller.signal, dispose: () => {
    clearTimeout(timer)
    parent?.removeEventListener('abort', abort)
  } }
}

/** Enforce the actual streamed size, including responses without a Content-Length header. */
export async function readResponseBytes(response: Response, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error('Response byte limit must be a nonnegative integer.')
  const reader = response.body?.getReader()
  const cancel = () => { void reader?.cancel(signal?.reason).catch(() => undefined) }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted()
    const length = Number(response.headers.get('content-length'))
    if (length > maxBytes) throw new Error('Response exceeds the maximum allowed size.')
    const chunks: Uint8Array[] = []
    let size = 0
    while (reader) {
      const chunk = await reader.read()
      signal?.throwIfAborted()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maxBytes) throw new Error('Response exceeds the maximum allowed size.')
      chunks.push(chunk.value)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return bytes
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal?.removeEventListener('abort', cancel)
    reader?.releaseLock()
  }
}
