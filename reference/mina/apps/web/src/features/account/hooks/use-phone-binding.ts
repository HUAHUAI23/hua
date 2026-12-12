import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { SmsPhoneSchema, type SendSmsCodeResponse } from '@mina/contracts/modules/accounts'

import { ApiClientError } from '../../../lib/http'
import { bindPhone, sendPhoneBindingCode } from '../../auth/api/auth.client'
import { useAuth } from '../../auth/components/auth-provider'
import { accountKeys } from '../api/account-keys'

type PhoneChallenge = SendSmsCodeResponse & { phone: string; expiresAt: number }

export function usePhoneBinding() {
  const { updateAuthenticatedUser } = useAuth()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [number, setNumber] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [challenge, setChallenge] = useState<PhoneChallenge>()
  const [retryAt, setRetryAt] = useState(0)
  const [now, setNow] = useState(Date.now)
  const [boundSuccessfully, setBoundSuccessfully] = useState(false)

  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [open])

  const send = useMutation({
    mutationFn: sendPhoneBindingCode,
    onSuccess: (response, input) => {
      const sentAt = Date.now()
      setNow(sentAt)
      setChallenge({ ...response, phone: input.phone, expiresAt: sentAt + response.expiresInSeconds * 1000 })
      setCode('')
      setRetryAt(sentAt + response.retryAfterSeconds * 1000)
    },
    onError: (error) => {
      if (error instanceof ApiClientError && error.retryAfterSeconds) {
        const failedAt = Date.now()
        setNow(failedAt)
        setRetryAt(failedAt + error.retryAfterSeconds * 1000)
      }
    },
  })

  const bind = useMutation({
    mutationFn: bindPhone,
    onError: (error) => {
      if (error instanceof ApiClientError && error.code === 'PHONE_ALREADY_REGISTERED') {
        setChallenge(undefined)
        setCode('')
      }
    },
    onSuccess: async (response) => {
      await queryClient.cancelQueries({ queryKey: accountKeys.profile() })
      queryClient.setQueryData(accountKeys.profile(), response)
      updateAuthenticatedUser(response.user)
      setPassword('')
      setCode('')
      setChallenge(undefined)
      setShowPassword(false)
      setBoundSuccessfully(true)
      setOpen(false)
    },
  })

  const parsed = SmsPhoneSchema.safeParse(number)
  const busy = send.isPending || bind.isPending
  const remaining = Math.max(0, Math.ceil((retryAt - now) / 1000))
  const expired = Boolean(challenge && challenge.expiresAt <= now)
  const validCredentials = parsed.success && password.length >= 8 && password.length <= 256
  const canSend = validCredentials && !busy && remaining === 0
  const canBind = validCredentials && !busy && code.length === 6 && !expired &&
    Boolean(challenge && parsed.success && challenge.phone === parsed.data)

  const changeOpen = (value: boolean) => {
    if (busy) return
    setOpen(value)
    setNow(Date.now())
    setNumber('')
    setPassword('')
    setCode('')
    setShowPassword(false)
    setChallenge(undefined)
    send.reset()
    bind.reset()
    // Keep the resend deadline when the dialog closes and reopens.
  }

  const changeNumber = (value: string) => {
    setNumber(value.replace(/[\s-]/g, '').replace(/^\+?86(?=1[3-9]\d{9}$)/, ''))
    setChallenge(undefined)
    setCode('')
    send.reset()
    bind.reset()
  }

  const requestCode = (captchaVerifyParam?: string) => {
    if (!parsed.success || !canSend) return
    setChallenge(undefined)
    setCode('')
    bind.reset()
    send.mutate({ phone: parsed.data, currentPassword: password, ...(captchaVerifyParam ? { captchaVerifyParam } : {}) })
  }

  const submit = () => {
    if (!parsed.success || !challenge || !canBind) return
    bind.mutate({ phone: parsed.data, currentPassword: password, code, challengeId: challenge.challengeId })
  }

  return {
    open, changeOpen, number, changeNumber, password, showPassword, setShowPassword,
    changePassword: (value: string) => { setPassword(value); send.reset(); bind.reset() },
    code, changeCode: (value: string) => { setCode(value.replace(/\D/g, '')); bind.reset() },
    challenge, remaining, expired, canSend, canBind, busy, boundSuccessfully,
    isSending: send.isPending, isBinding: bind.isPending,
    error: bind.error ?? send.error,
    normalizedPhone: parsed.success ? parsed.data : undefined,
    requestCode, submit,
  }
}
