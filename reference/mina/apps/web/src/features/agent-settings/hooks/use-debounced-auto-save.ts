import { useCallback, useEffect, useRef, useState } from 'react'

const AUTO_SAVE_DELAY_MS = 700

interface AutoSaveState {
  error: unknown
  isError: boolean
  isPending: boolean
}

interface AutoSaveOptions<TPayload, TResult> {
  baselinePayload?: TPayload
  enabled?: boolean
  getLastSavedPayload?: (result: TResult, payload: TPayload) => TPayload
  onSuccess?: (result: TResult, payload: TPayload) => void
  resetKey?: string
  save(payload: TPayload): Promise<TResult>
  serialize(payload: TPayload): string
}

export function useDebouncedAutoSave<TPayload, TResult>(
  payload: TPayload | undefined,
  options: AutoSaveOptions<TPayload, TResult>,
): AutoSaveState {
  const optionsRef = useRef(options)
  optionsRef.current = options
  const { baselinePayload, resetKey, serialize } = options
  const [state, setState] = useState<AutoSaveState>({
    error: undefined,
    isError: false,
    isPending: false,
  })
  const lastSavedPayloadRef = useRef<string | undefined>(baselinePayload ? serialize(baselinePayload) : undefined)
  const latestSaveRef = useRef<{ payload: TPayload; serialized: string } | undefined>(undefined)
  const payloadRef = useRef<TPayload | undefined>(payload)
  const saveInFlightRef = useRef(false)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  payloadRef.current = payload
  const serializedPayload = payload ? serialize(payload) : undefined

  useEffect(() => {
    lastSavedPayloadRef.current = baselinePayload ? serialize(baselinePayload) : undefined
    latestSaveRef.current = undefined
    saveInFlightRef.current = false
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
    }
    setState({ error: undefined, isError: false, isPending: false })
  }, [resetKey])

  const flushSave = useCallback(() => {
    const {
      enabled = true,
      getLastSavedPayload,
      onSuccess,
      save,
      serialize,
    } = optionsRef.current
    const pendingSave = latestSaveRef.current
    if (!enabled || !pendingSave || pendingSave.serialized === lastSavedPayloadRef.current || saveInFlightRef.current) {
      return
    }
    const attemptedSerialized = pendingSave.serialized
    saveInFlightRef.current = true
    setState({ error: undefined, isError: false, isPending: true })
    void save(pendingSave.payload)
      .then((result) => {
        const savedPayload = getLastSavedPayload ? getLastSavedPayload(result, pendingSave.payload) : pendingSave.payload
        lastSavedPayloadRef.current = serialize(savedPayload)
        onSuccess?.(result, pendingSave.payload)
        setState({ error: undefined, isError: false, isPending: false })
      })
      .catch((error: unknown) => {
        setState({ error, isError: true, isPending: false })
      })
      .finally(() => {
        saveInFlightRef.current = false
        const latestSave = latestSaveRef.current
        if (
          latestSave &&
          latestSave.serialized !== lastSavedPayloadRef.current &&
          latestSave.serialized !== attemptedSerialized
        ) {
          if (saveTimerRef.current) {
            clearTimeout(saveTimerRef.current)
          }
          saveTimerRef.current = setTimeout(flushSave, 0)
        }
      })
  }, [])

  useEffect(() => {
    const enabled = options.enabled ?? true
    const currentPayload = payloadRef.current
    if (!enabled || !currentPayload || !serializedPayload) {
      return
    }
    latestSaveRef.current = { payload: currentPayload, serialized: serializedPayload }
    if (lastSavedPayloadRef.current === undefined) {
      lastSavedPayloadRef.current = serializedPayload
      return
    }
    if (serializedPayload === lastSavedPayloadRef.current) {
      return
    }
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
    }
    saveTimerRef.current = setTimeout(flushSave, AUTO_SAVE_DELAY_MS)
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current)
      }
    }
  }, [flushSave, options.enabled, serializedPayload])

  useEffect(() => () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
    }
  }, [])

  return state
}
