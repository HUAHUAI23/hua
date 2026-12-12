/**
 * Lets the first call of a parallel batch go alone until its prompt is with the model, so the
 * others find the prefix they share already cached upstream. It opens on the first output, when
 * the first call ends either way, or after `maxMs`, whichever comes first: never a hold that
 * outlasts a slow or failing leader.
 */
export const warmUpGate = (maxMs: number) => {
  let open!: () => void
  const opened = new Promise<void>(resolve => { open = resolve })
  const timer = setTimeout(open, maxMs)
  void opened.then(() => clearTimeout(timer))
  return { opened, open: () => open() }
}

export const WARM_UP_MAX_MS = 30_000
