// The database owns execution; this local heartbeat keeps a live worker from
// being reclaimed and cancels its provider request when ownership is lost.
export const SCRIPT_STEP_LEASE_MS = 90_000
export const SCRIPT_STEP_HEARTBEAT_MS = 15_000
const activeSteps = new Map<string, AbortController>()
export const cancelLocalScriptStep = (key: string) => activeSteps.get(key)?.abort(new Error('SCRIPT_STEP_CANCELLED'))

export const keepScriptStepLease = (input: {
  heartbeat: () => Promise<boolean>
  intervalMs?: number
  leaseMs?: number
  cancellationKey?: string
}) => {
  const controller = new AbortController()
  if (input.cancellationKey) activeSteps.set(input.cancellationKey, controller)
  const lost = () => controller.abort(new Error('SCRIPT_STEP_LEASE_LOST'))
  let stopped = false
  let checking = false
  let expiry = setTimeout(lost, input.leaseMs ?? SCRIPT_STEP_LEASE_MS)
  expiry.unref()
  const timer = setInterval(() => {
    if (checking || stopped || controller.signal.aborted) return
    checking = true
    void Promise.resolve().then(input.heartbeat).then((owned) => {
      if (stopped || controller.signal.aborted) return
      if (!owned) { lost(); return }
      clearTimeout(expiry)
      expiry = setTimeout(lost, input.leaseMs ?? SCRIPT_STEP_LEASE_MS)
      expiry.unref()
    }, () => { if (!stopped) lost() }).finally(() => { checking = false })
  }, input.intervalMs ?? SCRIPT_STEP_HEARTBEAT_MS)
  timer.unref()
  return {
    signal: controller.signal,
    stop() {
      stopped = true; clearInterval(timer); clearTimeout(expiry)
      if (input.cancellationKey && activeSteps.get(input.cancellationKey) === controller) activeSteps.delete(input.cancellationKey)
    },
  }
}
