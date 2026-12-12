import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { SendSmsCodeResponse } from '@mina/contracts/modules/accounts'
import { ApiClientError } from '../../../lib/http'
import { sendPasswordSetupCode, setInitialPassword } from '../api/account.client'

export function usePasswordSetup() {
  const client = useQueryClient()
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState<SendSmsCodeResponse & { expiresAt: number }>()
  const [retryAt, setRetryAt] = useState(0)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!retryAt && !challenge) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [retryAt, challenge])
  const send = useMutation({
    mutationFn: sendPasswordSetupCode,
    onSuccess: response => {
      const sentAt = Date.now()
      setNow(sentAt)
      setChallenge({ ...response, expiresAt: sentAt + response.expiresInSeconds * 1000 })
      setRetryAt(sentAt + response.retryAfterSeconds * 1000)
      setCode('')
    },
    onError: error => {
      if (error instanceof ApiClientError && error.retryAfterSeconds) {
        setNow(Date.now())
        setRetryAt(Date.now() + error.retryAfterSeconds * 1000)
      }
    },
  })
  const save = useMutation({
    mutationFn: setInitialPassword,
    onSuccess: () => {
      setCode('')
      setChallenge(undefined)
      client.setQueryData(['auth', 'methods'], { hasPassword: true })
    },
    onError: error => {
      if (error instanceof ApiClientError && error.code === 'ACCOUNT_PASSWORD_ALREADY_SET') void client.invalidateQueries({ queryKey: ['auth', 'methods'] })
    },
  })
  const remaining = Math.max(0, Math.ceil((retryAt - now) / 1000))
  const expired = Boolean(challenge && challenge.expiresAt <= now)
  const busy = send.isPending || save.isPending
  const canSend = !busy && remaining === 0
  return {
    code, setCode, challenge, expired, remaining, busy, canSend, send, save,
    canSubmit: !busy && Boolean(challenge) && !expired && /^\d{6}$/.test(code),
    requestCode: (captchaVerifyParam?: string) => {
      if (!canSend) return
      setChallenge(undefined)
      setCode('')
      save.reset()
      send.mutate(captchaVerifyParam ? { captchaVerifyParam } : {})
    },
  }
}
